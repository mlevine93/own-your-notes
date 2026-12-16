// The app's own pages: first-run chooser, "starting" screen and error screen.
// Talks to the Rust side (src-tauri/src/lib.rs) through Tauri's IPC.
const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of ['starting', 'chooser', 'error']) $(s).hidden = s !== id;
};
let lastAction = null;

function showError(title, message, err) {
  $('error-title').textContent = title;
  $('error-message').textContent = message;
  const dir = err && err.data_dir;
  $('error-safe').hidden = !dir;
  $('error-path').textContent = dir || '';
  $('error-open-folder').hidden = !dir;
  $('error-log').textContent = (err && err.log_tail) || '';
  $('error-log-box').hidden = !(err && err.log_tail);
  show('error');
}

async function startLocal() {
  lastAction = startLocal;
  $('starting-text').textContent = 'Opening your notes…';
  show('starting');
  try {
    const url = await invoke('start_local');
    location.replace(url);
  } catch (err) {
    showError('Your notes couldn’t be opened', err.message || String(err), err);
  }
}

async function connectRemote(address, fromForm) {
  lastAction = () => connectRemote(address, false);
  $('remote-error').hidden = true;
  if (!fromForm) {
    $('starting-text').textContent = `Connecting to ${address}…`;
    show('starting');
  }
  $('use-remote').disabled = true;
  try {
    const url = await invoke('connect_remote', { url: address });
    location.replace(url);
  } catch (err) {
    const msg = String(err);
    if (fromForm) {
      $('remote-error').textContent = msg;
      $('remote-error').hidden = false;
    } else {
      showError('Your server couldn’t be reached', msg + ' Check your connection, or change where notes live.', null);
    }
  } finally {
    $('use-remote').disabled = false;
  }
}

async function showChooser(info) {
  $('local-path').textContent = info.data_dir;
  $('remote-url').value = info.remote_url || '';
  $('current-local').hidden = info.mode !== 'local';
  $('current-remote').hidden = info.mode !== 'remote';
  show('chooser');
}

$('use-local').addEventListener('click', () => startLocal());
$('card-remote').addEventListener('submit', (e) => {
  e.preventDefault();
  connectRemote($('remote-url').value, true);
});
$('retry').addEventListener('click', () => (lastAction || boot)());
$('error-open-folder').addEventListener('click', () => invoke('open_data_folder').catch((e) => alert(String(e))));
$('error-choose').addEventListener('click', async () => showChooser(await invoke('setup_info')));

async function boot() {
  const params = new URLSearchParams(location.search);
  const info = await invoke('setup_info');
  if (params.has('crashed')) {
    lastAction = startLocal;
    const err = await invoke('last_error');
    return showError('The notes server stopped', (err && err.message) || 'The notes server stopped.', err || { data_dir: info.data_dir });
  }
  if (params.has('choose') || !info.mode) return showChooser(info);
  if (info.mode === 'remote' && info.remote_url) return connectRemote(info.remote_url, false);
  return startLocal();
}
boot();
