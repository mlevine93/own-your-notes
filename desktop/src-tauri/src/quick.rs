// The Quick note widget: a small always-on-top window for jotting a note into "Inbox", with
// favorites and recent pages one click away. Opened with Ctrl+Alt+N (Cmd+Option+N on a Mac) from
// anywhere, or from the tray icon (Windows notification area, macOS menu bar, Linux panel).
//
// The window shows the notes server's own /quick page, so it works the same in both modes and
// needs no app commands (remote pages get none: see capabilities/default.json). It talks back to
// the app by navigating: /quick/open/<id> opens that page in the main window, /quick/hide hides
// the widget. on_navigation catches both before they load.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::{AppState, MAIN};

pub const QUICK: &str = "quick";
const W: f64 = 380.0;
const H: f64 = 520.0;

#[cfg(target_os = "macos")]
pub const SHORTCUT_LABEL: &str = "Cmd+Option+N";
#[cfg(not(target_os = "macos"))]
pub const SHORTCUT_LABEL: &str = "Ctrl+Alt+N";

pub fn shortcut() -> Shortcut {
    #[cfg(target_os = "macos")]
    let mods = Modifiers::SUPER | Modifiers::ALT;
    #[cfg(not(target_os = "macos"))]
    let mods = Modifiers::CONTROL | Modifiers::ALT;
    Shortcut::new(Some(mods), Code::KeyN)
}

/// What a navigation in the Quick note window should do.
#[derive(Debug, PartialEq)]
pub enum QuickNav {
    /// Let it load (the notes server's own pages).
    Allow,
    /// Open this page in the main window.
    Open(String),
    /// Hide the Quick note window.
    Hide,
    /// Somewhere else: open it in the system browser.
    Outside,
}

pub fn quick_nav(url: &Url, origin: Option<&str>) -> QuickNav {
    let same = origin.is_some_and(|o| url.origin().ascii_serialization() == o);
    if !same {
        return QuickNav::Outside;
    }
    let path = url.path();
    if path == "/quick/hide" {
        return QuickNav::Hide;
    }
    if let Some(id) = path.strip_prefix("/quick/open/") {
        // Page ids are UUIDs; anything else isn't a page, so don't build a URL from it.
        if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return QuickNav::Open(id.to_string());
        }
        return QuickNav::Allow;
    }
    QuickNav::Allow
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn open_in_main(app: &AppHandle, origin: &str, id: &str) {
    if let Some(w) = app.get_webview_window(MAIN) {
        if let Ok(url) = Url::parse(&format!("{origin}/p/{id}")) {
            let _ = w.navigate(url);
        }
    }
    show_main(app);
}

/// Shows the Quick note window (making it if needed), or hides it if it's already in front.
pub fn toggle(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(QUICK) {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
            let _ = w.hide();
            return;
        }
    }
    show(app);
}

pub fn show(app: &AppHandle) {
    let state = app.state::<AppState>();
    let origin = state.allowed_origin.lock().unwrap().clone();
    // Notes aren't open yet (first-run chooser, starting, or an error): show the main window instead.
    let Some(origin) = origin else {
        show_main(app);
        return;
    };
    if let Some(w) = app.get_webview_window(QUICK) {
        // Still on the server it was made for? Then just bring it back.
        let current = w.url().ok().map(|u| u.origin().ascii_serialization());
        if current.as_deref() == Some(origin.as_str()) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            let _ = w.eval("window.dispatchEvent(new Event('oyn:quick-shown'))");
            return;
        }
        // Where notes live was changed since: start over on the new server.
        let _ = w.destroy();
    }
    if let Err(e) = build(app, &origin) {
        eprintln!("Couldn't open the Quick note window: {e}");
        show_main(app);
    }
}

fn build(app: &AppHandle, origin: &str) -> tauri::Result<()> {
    let url = Url::parse(&format!("{origin}/quick?app=desktop")).map_err(|e| tauri::Error::Anyhow(e.into()))?;
    let (local_origin, password) = {
        let state = app.state::<AppState>();
        let local = state.local.lock().unwrap();
        (format!("http://127.0.0.1:{}", local.port), local.password.clone())
    };
    let nav_app = app.clone();
    let nav_origin = origin.to_string();
    let mut builder = WebviewWindowBuilder::new(app, QUICK, WebviewUrl::External(url));
    // First time: bottom-right of the screen, by the tray. After that the window-state plugin
    // puts it back wherever it was moved to.
    if let Ok(Some(m)) = app.primary_monitor() {
        let scale = m.scale_factor();
        let area = m.work_area();
        let pos = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        builder = builder.position((pos.x + size.width - W - 16.0).max(pos.x), (pos.y + size.height - H - 16.0).max(pos.y));
    }
    let win = builder
        .title("Quick note")
        .inner_size(W, H)
        .min_inner_size(300.0, 320.0)
        .always_on_top(true)
        .skip_taskbar(true)
        .initialization_script(crate::autologin_script(&local_origin, &password))
        .on_navigation(move |url| match quick_nav(url, Some(&nav_origin)) {
            QuickNav::Allow => true,
            QuickNav::Open(id) => {
                // Not from inside this callback: it runs while the webview is mid-navigation.
                let app = nav_app.clone();
                let origin = nav_origin.clone();
                std::thread::spawn(move || {
                    if let Some(q) = app.get_webview_window(QUICK) {
                        let _ = q.hide();
                    }
                    open_in_main(&app, &origin, &id);
                });
                false
            }
            QuickNav::Hide => {
                let app = nav_app.clone();
                std::thread::spawn(move || {
                    if let Some(q) = app.get_webview_window(QUICK) {
                        let _ = q.hide();
                    }
                });
                false
            }
            QuickNav::Outside => {
                if matches!(url.scheme(), "http" | "https" | "mailto") {
                    let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
                }
                false
            }
        })
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()?;
    // The main window's File/Edit/View menu isn't needed in a widget (Windows and Linux put it in every window).
    #[cfg(not(target_os = "macos"))]
    let _ = win.remove_menu();
    #[cfg(target_os = "macos")]
    let _ = win;
    Ok(())
}

/// The tray icon: click for Quick note; right-click for the menu.
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let quick = MenuItem::with_id(app, "tray_quick", format!("Quick Note ({SHORTCUT_LABEL})"), true, None::<&str>)?;
    let open = MenuItem::with_id(app, "tray_open", "Open Own Your Notes", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray_quit", "Quit Own Your Notes", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&quick, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tray = TrayIconBuilder::with_id("oyn")
        .tooltip("Own Your Notes")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "tray_quick" => show(app),
            "tray_open" => show_main(app),
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Ctrl+Alt+N from anywhere. If another app already took it, the tray icon still works.
pub fn register_shortcut(app: &AppHandle) {
    if let Err(e) = app.global_shortcut().register(shortcut()) {
        eprintln!("Couldn't use {SHORTCUT_LABEL} for Quick note (another app may use it): {e}");
    }
}

pub fn on_shortcut(app: &AppHandle, sc: &Shortcut, state: ShortcutState) {
    if state == ShortcutState::Pressed && *sc == shortcut() {
        toggle(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const O: &str = "http://127.0.0.1:4000";

    fn nav(u: &str) -> QuickNav {
        quick_nav(&Url::parse(u).unwrap(), Some(O))
    }

    #[test]
    fn widget_navigation() {
        assert_eq!(nav("http://127.0.0.1:4000/quick?app=desktop"), QuickNav::Allow);
        assert_eq!(nav("http://127.0.0.1:4000/quick/hide"), QuickNav::Hide);
        assert_eq!(nav("http://127.0.0.1:4000/quick/open/3f2a-9c_1"), QuickNav::Open("3f2a-9c_1".into()));
        // Not a page id: just load it (the web app sends it on), never build a URL from it.
        assert_eq!(nav("http://127.0.0.1:4000/quick/open/..%2Fapi"), QuickNav::Allow);
        assert_eq!(nav("http://127.0.0.1:4000/quick/open/"), QuickNav::Allow);
        // Another server, another port, or no notes open: outside.
        assert_eq!(nav("http://127.0.0.1:4001/quick/hide"), QuickNav::Outside);
        assert_eq!(nav("https://example.com/quick/open/abc"), QuickNav::Outside);
        assert_eq!(quick_nav(&Url::parse("http://127.0.0.1:4000/quick").unwrap(), None), QuickNav::Outside);
    }

    #[test]
    fn shortcut_is_ctrl_alt_n() {
        let s = shortcut();
        assert_eq!(s.key, Code::KeyN);
        #[cfg(not(target_os = "macos"))]
        assert!(s.mods.contains(Modifiers::CONTROL | Modifiers::ALT));
    }
}
