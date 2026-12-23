// Own Your Notes desktop app.
//
// Two modes:
// - "local" (On this computer): we start the bundled Node server (the same one people self-host)
//   on 127.0.0.1 and show it in the window. Notes live in the OS app-data folder.
// - "remote" (Connect to my server): the window shows the user's own server.
//
// Security of the local server (why a random password):
// A server on 127.0.0.1 with no password can be read by any other program on this computer and,
// through DNS rebinding, by web pages in the user's browser. So every launch makes a fresh random
// 256-bit OYN_PASSWORD. Only this app knows it: an init script signs the window in (only on the
// exact http://127.0.0.1:<port> origin). A rebinding page runs on its own origin, gets no cookie and
// can't guess the password, so it gets 401 like anyone else. No server change was needed for this.
//
// Quitting: we close the server's stdin (OYN_EXIT_WITH_STDIN=1). The server then runs the same
// flush-and-close as on SIGTERM. That also works on Windows (no SIGTERM there) and if this app
// crashes, the server still flushes and exits instead of being left behind.

mod quick;

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri_plugin_window_state::StateFlags;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

pub(crate) const MAIN: &str = "main";
const DOWNLOAD_PAGE: &str = "https://ownyournotes.io/download.html";

#[derive(Serialize, Deserialize, Default, Clone)]
struct Settings {
    /// "local" or "remote". None until the first-run chooser is answered.
    mode: Option<String>,
    remote_url: Option<String>,
    /// Kept the same between launches so the page's origin (and its offline copies in
    /// localStorage/IndexedDB) stay the same.
    port: Option<u16>,
}

#[derive(Serialize, Clone)]
struct StartError {
    message: String,
    data_dir: String,
    log_tail: String,
}

pub(crate) struct Local {
    child: Option<Child>,
    pub(crate) port: u16,
    pub(crate) password: String,
    data_dir: PathBuf,
    log_path: PathBuf,
}

pub(crate) struct AppState {
    settings: Mutex<Settings>,
    settings_path: PathBuf,
    pub(crate) local: Mutex<Local>,
    /// The one web origin the window may show (besides our own bundled pages).
    pub(crate) allowed_origin: Arc<Mutex<Option<String>>>,
    last_error: Mutex<Option<StartError>>,
    /// Held while this app runs, so two copies never run two servers on one data folder
    /// (backup for the single-instance plugin, which needs D-Bus on Linux).
    data_lock: Mutex<Option<fs::File>>,
}

impl AppState {
    fn save_settings(&self) {
        let s = self.settings.lock().unwrap().clone();
        if let Some(dir) = self.settings_path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let tmp = self.settings_path.with_extension("tmp");
        if fs::write(&tmp, serde_json::to_vec_pretty(&s).unwrap()).is_ok() {
            let _ = fs::rename(&tmp, &self.settings_path);
        }
    }
    fn local_origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.local.lock().unwrap().port)
    }
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("no OS random source");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn port_is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn pick_port(saved: Option<u16>) -> u16 {
    if let Some(p) = saved {
        if port_is_free(p) {
            return p;
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(37217)
}

/// The bundled pages (chooser, starting, errors) are served from our own scheme.
fn app_page(query: &str) -> Url {
    #[cfg(any(windows, target_os = "android"))]
    let base = "http://tauri.localhost/index.html";
    #[cfg(not(any(windows, target_os = "android")))]
    let base = "tauri://localhost/index.html";
    Url::parse(&format!("{base}{query}")).unwrap()
}

fn is_app_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost") || url.scheme() == "about"
}

fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

fn log_tail(path: &Path, max_bytes: u64) -> String {
    let Ok(mut f) = fs::File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let _ = f.seek(SeekFrom::Start(len.saturating_sub(max_bytes)));
    let mut s = String::new();
    let _ = f.read_to_string(&mut s);
    s
}

fn node_path() -> PathBuf {
    let exe = std::env::current_exe().expect("no current exe");
    let dir = exe.parent().unwrap();
    // Named so it never clashes with a system "node" (Linux packages put it in /usr/bin).
    dir.join(if cfg!(windows) { "own-your-notes-node.exe" } else { "own-your-notes-node" })
}

/// Node can't load ES modules from Windows "\\?\" verbatim paths.
fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => p,
    }
}

fn health_ok(base: &str, timeout: Duration) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new().timeout(timeout).redirects(5).build();
    let res = agent.get(&format!("{base}/api/health")).call().map_err(|e| match e {
        ureq::Error::Status(code, _) => format!("the server answered with error {code}"),
        ureq::Error::Transport(t) => t.to_string(),
    })?;
    let body: serde_json::Value = res
        .into_json()
        .map_err(|_| "that address answered, but it isn't an Own Your Notes server".to_string())?;
    if body.get("ok") == Some(&serde_json::Value::Bool(true)) {
        Ok(())
    } else {
        Err("that address answered, but it isn't an Own Your Notes server".into())
    }
}

/// Close stdin (the server flushes and exits), wait, then fall back to SIGTERM / kill.
fn stop_child(mut child: Child) {
    drop(child.stdin.take());
    let wait = |child: &mut Child, secs: u64| {
        let end = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < end {
            if let Ok(Some(_)) = child.try_wait() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    };
    if wait(&mut child, 20) {
        return;
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    if !wait(&mut child, 5) {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn stop_local(state: &AppState) {
    let child = state.local.lock().unwrap().child.take();
    if let Some(c) = child {
        stop_child(c);
    }
}

fn start_error(state: &AppState, message: String) -> StartError {
    let local = state.local.lock().unwrap();
    StartError {
        message,
        data_dir: local.data_dir.to_string_lossy().into_owned(),
        log_tail: log_tail(&local.log_path, 6000),
    }
}

fn lock_data_dir(state: &AppState) -> Result<(), String> {
    let mut held = state.data_lock.lock().unwrap();
    if held.is_some() {
        return Ok(());
    }
    let dir = state.local.lock().unwrap().data_dir.clone();
    fs::create_dir_all(&dir).map_err(|e| format!("Can't create the data folder: {e}"))?;
    let f = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("desktop.lock"))
        .map_err(|e| format!("Can't open the data folder: {e}"))?;
    match f.try_lock() {
        Ok(()) => {
            *held = Some(f);
            Ok(())
        }
        Err(_) => Err("Own Your Notes is already open on this computer and using this data folder. Close the other window, then try again.".into()),
    }
}

fn spawn_server(app: &AppHandle, state: &AppState) -> Result<(), String> {
    lock_data_dir(state)?;
    let mut local = state.local.lock().unwrap();
    if let Some(child) = local.child.as_mut() {
        if let Ok(None) = child.try_wait() {
            return Ok(()); // already running
        }
        local.child = None;
    }
    fs::create_dir_all(&local.data_dir).map_err(|e| format!("Can't create the data folder: {e}"))?;
    let logs = local.log_path.parent().unwrap().to_path_buf();
    fs::create_dir_all(&logs).map_err(|e| format!("Can't create the log folder: {e}"))?;
    if fs::metadata(&local.log_path).map(|m| m.len() > 5_000_000).unwrap_or(false) {
        let _ = fs::rename(&local.log_path, local.log_path.with_extension("old.log"));
    }
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&local.log_path)
        .map_err(|e| format!("Can't write the server log: {e}"))?;
    let resources = plain_path(app.path().resource_dir().map_err(|e| e.to_string())?);
    let server_dir = resources.join("server");
    let node = plain_path(node_path());
    if !node.exists() {
        return Err(format!("The bundled Node runtime is missing ({}). Reinstall the app.", node.display()));
    }
    if !server_dir.join("server.mjs").exists() {
        return Err(format!("The bundled server is missing ({}). Reinstall the app.", server_dir.display()));
    }
    let mut cmd = Command::new(&node);
    cmd.arg(server_dir.join("server.mjs"));
    // Don't let OYN_* settings from the user's shell change how the desktop server runs.
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().starts_with("OYN_") {
            cmd.env_remove(k);
        }
    }
    cmd.env("OYN_DATA_DIR", &local.data_dir)
        .env("OYN_WEB_DIR", server_dir.join("web"))
        .env("OYN_HOST", "127.0.0.1")
        .env("PORT", local.port.to_string())
        .env("OYN_PASSWORD", &local.password)
        .env("OYN_EXIT_WITH_STDIN", "1")
        .env("NODE_ENV", "production")
        .current_dir(&local.data_dir)
        .stdin(Stdio::piped())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd.spawn().map_err(|e| format!("Couldn't start the notes server: {e}"))?;
    local.child = Some(child);
    Ok(())
}

fn wait_ready(state: &AppState) -> Result<(), String> {
    let base = state.local_origin();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        {
            let mut local = state.local.lock().unwrap();
            match local.child.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => {
                    local.child = None;
                    return Err(format!("The notes server stopped while starting ({status})."));
                }
                None => return Err("The notes server isn't running.".into()),
                _ => {}
            }
        }
        if health_ok(&base, Duration::from_secs(2)).is_ok() {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("The notes server didn't answer within 60 seconds.".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

// ---------- commands for the bundled pages (remote pages can't call these: see capabilities) ----------

#[derive(Serialize)]
struct SetupInfo {
    mode: Option<String>,
    remote_url: Option<String>,
    data_dir: String,
}

#[tauri::command]
fn setup_info(state: tauri::State<AppState>) -> SetupInfo {
    let s = state.settings.lock().unwrap().clone();
    SetupInfo {
        mode: s.mode,
        remote_url: s.remote_url,
        data_dir: state.local.lock().unwrap().data_dir.to_string_lossy().into_owned(),
    }
}

#[tauri::command]
fn last_error(state: tauri::State<AppState>) -> Option<StartError> {
    state.last_error.lock().unwrap().clone()
}

#[tauri::command]
async fn start_local(app: AppHandle) -> Result<String, StartError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let result = spawn_server(&app, &state).and_then(|_| wait_ready(&state));
        match result {
            Ok(()) => {
                {
                    let mut s = state.settings.lock().unwrap();
                    s.mode = Some("local".into());
                }
                state.save_settings();
                let origin = state.local_origin();
                *state.allowed_origin.lock().unwrap() = Some(origin.clone());
                Ok(origin + "/")
            }
            Err(message) => {
                let err = start_error(&state, message);
                *state.last_error.lock().unwrap() = Some(err.clone());
                Err(err)
            }
        }
    })
    .await
    .unwrap()
}

/// Normalizes what the user typed. https only, except plain http to this computer.
fn normalize_server_url(input: &str) -> Result<Url, String> {
    let t = input.trim();
    if t.is_empty() {
        return Err("Type your server's address, like https://notes.example.com".into());
    }
    let with_scheme = if t.contains("://") { t.to_string() } else { format!("https://{t}") };
    let mut url = Url::parse(&with_scheme).map_err(|_| "That doesn't look like a web address.".to_string())?;
    let host = url.host_str().unwrap_or("").to_string();
    let loopback = host == "localhost" || host == "127.0.0.1" || host == "[::1]";
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        "http" => return Err("Use an https:// address, so your password and notes are encrypted on the way.".into()),
        _ => return Err("Use an https:// address.".into()),
    }
    if host.is_empty() {
        return Err("That doesn't look like a web address.".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/').to_string();
    url.set_path(&path);
    Ok(url)
}

#[tauri::command]
async fn connect_remote(app: AppHandle, url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let url = normalize_server_url(&url)?;
        let base = url.as_str().trim_end_matches('/').to_string();
        health_ok(&base, Duration::from_secs(10)).map_err(|e| format!("Couldn't reach {base}: {e}"))?;
        {
            let mut s = state.settings.lock().unwrap();
            s.mode = Some("remote".into());
            s.remote_url = Some(base.clone());
        }
        state.save_settings();
        *state.allowed_origin.lock().unwrap() = Some(origin_of(&url));
        // Not needed any more this session; stopping flushes everything first.
        let app2 = app.clone();
        std::thread::spawn(move || stop_local(&app2.state::<AppState>()));
        Ok(base + "/")
    })
    .await
    .unwrap()
}

#[tauri::command]
fn open_data_folder(state: tauri::State<AppState>) -> Result<(), String> {
    let dir = state.local.lock().unwrap().data_dir.clone();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    tauri_plugin_opener::open_path(dir, None::<&str>).map_err(|e| e.to_string())
}

// ---------- menu ----------

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let change = MenuItem::with_id(app, "change_mode", "Change Where Notes Live…", true, None::<&str>)?;
    let folder = MenuItem::with_id(app, "open_data", "Open Data Folder", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Own Your Notes", true, Some("CmdOrCtrl+Q"))?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
    let fullscreen = MenuItem::with_id(app, "fullscreen", "Toggle Full Screen", true, Some(if cfg!(target_os = "macos") { "Ctrl+Cmd+F" } else { "F11" }))?;
    let sep = || PredefinedMenuItem::separator(app);
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(app, "View", true, &[&reload, &fullscreen])?;
    // No automatic updates yet, and the app never checks by itself: this opens the download page.
    let version = MenuItem::with_id(app, "version", format!("Version {}", app.package_info().version), false, None::<&str>)?;
    let latest = MenuItem::with_id(app, "latest", "Get the Latest Version…", true, None::<&str>)?;
    let help = Submenu::with_items(app, "Help", true, &[&latest, &version])?;
    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "Own Your Notes",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &sep()?,
                &change,
                &folder,
                &sep()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &sep()?,
                &quit,
            ],
        )?;
        let window = Submenu::with_items(
            app,
            "Window",
            true,
            &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?, &PredefinedMenuItem::close_window(app, None)?],
        )?;
        Menu::with_items(app, &[&app_menu, &edit, &view, &window, &help])
    }
    #[cfg(not(target_os = "macos"))]
    {
        let file = Submenu::with_items(app, "File", true, &[&change, &folder, &sep()?, &quit])?;
        Menu::with_items(app, &[&file, &edit, &view, &help])
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    let Some(win) = app.get_webview_window(MAIN) else { return };
    match id {
        "change_mode" => {
            let _ = win.navigate(app_page("?choose=1"));
        }
        "open_data" => {
            let _ = open_data_folder(app.state::<AppState>());
        }
        "reload" => {
            let _ = win.eval("location.reload()");
        }
        "fullscreen" => {
            let fs = win.is_fullscreen().unwrap_or(false);
            let _ = win.set_fullscreen(!fs);
        }
        "latest" => {
            let _ = tauri_plugin_opener::open_url(DOWNLOAD_PAGE, None::<&str>);
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Signs the window in to the local server with this launch's password, before the web app's
/// own scripts run. Does nothing on any other origin.
pub(crate) fn autologin_script(origin: &str, password: &str) -> String {
    format!(
        r#"(function () {{
  if (location.origin !== {origin:?}) return;
  try {{
    var s = new XMLHttpRequest();
    s.open('GET', '/api/session', false);
    s.send();
    if (s.status === 200 && JSON.parse(s.responseText).signedIn) return;
    var x = new XMLHttpRequest();
    x.open('POST', '/api/login', false);
    x.setRequestHeader('Content-Type', 'application/json');
    x.send(JSON.stringify({{ password: {password:?} }}));
  }} catch (e) {{}}
}})();"#
    )
}

/// `dir/name`, or `dir/name (1).ext`, `(2)`… if that exists. Creates `dir` if needed.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let _ = fs::create_dir_all(dir);
    let name = Path::new(name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "download".into());
    let first = dir.join(&name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(&name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|c| !c.exists()).unwrap()
}

/// Links to other sites open in the system browser. Same-tab links are caught by on_navigation;
/// this turns target="_blank" links and window.open() to other sites into same-tab navigations,
/// because WebKitGTK (Linux) doesn't report those as new-window requests.
const EXTERNAL_LINKS_SCRIPT: &str = r#"(function () {
  if (location.protocol === 'tauri:' || location.hostname === 'tauri.localhost') return;
  function outside(href) {
    try {
      var u = new URL(href, location.href);
      return u.origin !== location.origin && /^(https?|mailto):$/.test(u.protocol) ? u.href : null;
    } catch (e) { return null; }
  }
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    var href = a && outside(a.href);
    if (!href) return;
    e.preventDefault();
    location.href = href;
  }, true);
  var open = window.open;
  window.open = function (url) {
    var href = url && outside(String(url));
    if (href) { location.href = href; return null; }
    return open.apply(window, arguments);
  };
})();"#;

/// Watches the local server. If it dies while in use, show the error page instead of a broken app.
fn watch_server(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(1000));
        let state = app.state::<AppState>();
        let died = {
            let mut local = state.local.lock().unwrap();
            match local.child.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => {
                    local.child = None;
                    Some(status)
                }
                _ => None,
            }
        };
        if let Some(status) = died {
            let err = start_error(&state, format!("The notes server stopped unexpectedly ({status})."));
            *state.last_error.lock().unwrap() = Some(err);
            if let Some(win) = app.get_webview_window(MAIN) {
                let _ = win.navigate(app_page("?crashed=1"));
            }
        }
    });
}

pub fn run() {
    let app = tauri::Builder::default()
        // Must be first: a second launch just focuses the existing window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window(MAIN) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(
            // Remember size, position and maximized state. Not visibility: we hide the window while
            // the server flushes on quit, and the next launch must still show it.
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, sc, e| quick::on_shortcut(app, sc, e.state())).build())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                match window.label() {
                    // Closing Quick note only hides it, so it opens instantly next time.
                    quick::QUICK => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    // Closing the main window still quits (the hidden Quick note window would keep the app running).
                    MAIN => {
                        if let Some(q) = window.app_handle().get_webview_window(quick::QUICK) {
                            let _ = q.destroy();
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![setup_info, last_error, start_local, connect_remote, open_data_folder])
        .setup(|app| {
            let handle = app.handle().clone();
            let settings_path = app.path().app_config_dir()?.join("desktop-settings.json");
            let mut settings: Settings = fs::read(&settings_path)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            // Notes go in e.g. ~/Library/Application Support/Own Your Notes (macOS),
            // %APPDATA%\Own Your Notes (Windows), ~/.local/share/Own Your Notes (Linux).
            let data_dir = match std::env::var_os("OYN_DESKTOP_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => app.path().data_dir()?.join("Own Your Notes"),
            };
            let port = pick_port(settings.port);
            settings.port = Some(port);
            let password = random_hex(32);
            let origin = format!("http://127.0.0.1:{port}");
            let state = AppState {
                settings: Mutex::new(settings),
                settings_path,
                local: Mutex::new(Local {
                    child: None,
                    port,
                    password: password.clone(),
                    log_path: data_dir.join("logs").join("desktop-server.log"),
                    data_dir,
                }),
                allowed_origin: Arc::new(Mutex::new(None)),
                last_error: Mutex::new(None),
                data_lock: Mutex::new(None),
            };
            state.save_settings();
            let allowed_nav = state.allowed_origin.clone();
            app.manage(state);

            app.set_menu(build_menu(&handle)?)?;
            app.on_menu_event(|app, e| on_menu(app, e.id().as_ref()));

            let open_outside = |url: &Url| {
                if matches!(url.scheme(), "http" | "https" | "mailto") {
                    let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                }
            };
            let downloads = app
                .path()
                .download_dir()
                .or_else(|_| app.path().home_dir().map(|h| h.join("Downloads")))
                .unwrap_or_else(|_| std::env::temp_dir());
            let last_download: Arc<Mutex<Option<PathBuf>>> = Arc::new(Mutex::new(None));
            WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
                .title("Own Your Notes")
                .inner_size(1200.0, 820.0)
                .min_inner_size(420.0, 500.0)
                .initialization_script(autologin_script(&origin, &password))
                .initialization_script(EXTERNAL_LINKS_SCRIPT)
                .on_navigation(move |url| {
                    if is_app_page(url) {
                        return true;
                    }
                    if allowed_nav.lock().unwrap().as_deref() == Some(origin_of(url).as_str()) {
                        return true;
                    }
                    // Links to anything else open in the system browser.
                    open_outside(url);
                    false
                })
                .on_download(move |_webview, event| {
                    match event {
                        // Exports and files go to the Downloads folder, never over an existing file.
                        DownloadEvent::Requested { url, destination } => {
                            let name = destination
                                .file_name()
                                .map(|n| n.to_string_lossy().into_owned())
                                .or_else(|| url.path_segments().and_then(|mut s| s.next_back()).map(|s| s.to_string()))
                                .filter(|n| !n.is_empty())
                                .unwrap_or_else(|| "download".into());
                            let target = unique_path(&downloads, &name);
                            *last_download.lock().unwrap() = Some(target.clone());
                            *destination = target;
                        }
                        // Show the finished file in Finder / Explorer / the file manager.
                        DownloadEvent::Finished { path, success: true, .. } => {
                            if let Some(p) = path.or_else(|| last_download.lock().unwrap().clone()) {
                                let _ = tauri_plugin_opener::reveal_item_in_dir(p);
                            }
                        }
                        _ => {}
                    }
                    true
                })
                .on_new_window(move |url, _features| {
                    open_outside(&url);
                    NewWindowResponse::Deny
                })
                .build()?;
            // Quick note: tray icon + Ctrl+Alt+N. Neither is needed for the app itself, so a failure only logs.
            if let Err(e) = quick::setup_tray(&handle) {
                eprintln!("No tray icon: {e}");
            }
            quick::register_shortcut(&handle);
            watch_server(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Own Your Notes");

    let stopped = Arc::new(AtomicBool::new(false));
    app.run(move |app, event| match event {
        RunEvent::ExitRequested { api, .. } if !stopped.load(Ordering::SeqCst) => {
            // Hide the window at once, then let the server flush the last edits before we exit.
            api.prevent_exit();
            for w in app.webview_windows().values() {
                let _ = w.hide();
            }
            let app = app.clone();
            let stopped = stopped.clone();
            std::thread::spawn(move || {
                // Give edits already on their way over the WebSocket a moment to arrive.
                std::thread::sleep(Duration::from_millis(400));
                stop_local(&app.state::<AppState>());
                stopped.store(true, Ordering::SeqCst);
                app.exit(0);
            });
        }
        // Last resort (e.g. exit not routed through ExitRequested): still stop cleanly.
        RunEvent::Exit => stop_local(&app.state::<AppState>()),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_urls() {
        assert_eq!(normalize_server_url("notes.example.com").unwrap().as_str(), "https://notes.example.com/");
        assert_eq!(normalize_server_url(" https://n.example.com/notes/ ").unwrap().as_str(), "https://n.example.com/notes");
        assert!(normalize_server_url("http://notes.example.com").is_err());
        assert!(normalize_server_url("http://127.0.0.1:3000").is_ok());
        assert!(normalize_server_url("ftp://x").is_err());
        assert!(normalize_server_url("").is_err());
    }

    #[test]
    fn autologin_only_on_our_origin() {
        let s = autologin_script("http://127.0.0.1:4000", "ab\"c");
        assert!(s.contains(r#"location.origin !== "http://127.0.0.1:4000""#));
        assert!(s.contains(r#"password: "ab\"c""#));
    }

    #[test]
    fn downloads_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("oyn-dl-{}", random_hex(4)));
        assert_eq!(unique_path(&dir, "export.zip"), dir.join("export.zip"));
        fs::write(dir.join("export.zip"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "export.zip"), dir.join("export (1).zip"));
        fs::write(dir.join("export (1).zip"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "../export.zip"), dir.join("export (2).zip"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn verbatim_windows_paths() {
        assert_eq!(plain_path(PathBuf::from(r"\\?\C:\Program Files\x")), PathBuf::from(r"C:\Program Files\x"));
        assert_eq!(plain_path(PathBuf::from("/usr/lib/x")), PathBuf::from("/usr/lib/x"));
    }
}
