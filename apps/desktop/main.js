// 3BodyFlix for Windows: the site's own files, served from inside the app,
// so it opens even where the website is blocked. Addons and streams still come from the internet.
const { app, BrowserWindow, protocol, net, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const SITE = path.join(__dirname, 'site');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    if (u.pathname.startsWith('/api/')) { // the account server only answers 3BodyFlix's websites, so the app asks it from here
      const headers = { 'content-type': 'application/json' }, auth = req.headers.get('authorization');
      if (auth) headers.authorization = auth;
      return net.fetch('https://3bodyflix.netlify.app' + u.pathname, { method: req.method, headers, body: /^(GET|HEAD)$/.test(req.method) ? undefined : await req.text() });
    }
    const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^[\\/]+/, '');
    let file = path.join(SITE, rel);
    // app pages (/movies, /music, /show/...) are all the one page; nothing outside the site folder is served
    if (!file.startsWith(SITE + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(SITE, 'index.html');
    return net.fetch(pathToFileURL(file).toString());
  });

  const win = new BrowserWindow({
    width: 1366, height: 820, minWidth: 900, minHeight: 600, backgroundColor: '#0a0a10', title: '3BodyFlix',
    icon: path.join(SITE, 'icon-512.png'), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const outside = (url) => !url.startsWith('app://');
  // VLC / player links and outside pages open in Windows, not inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (outside(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.loadURL('app://3bodyflix/');
});
app.on('window-all-closed', () => app.quit());
