// 3BodyFlix for Windows: the site's own files, served from inside the app,
// so it opens even where the website is blocked. Addons and streams still come from the internet.
const { app, BrowserWindow, protocol, net, shell, session } = require('electron');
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

  // Live TV: many channel servers do not allow websites, and some are http://. Inside the app their playlists and
  // video segments are read the way VLC reads them; only media responses are opened up, nothing else.
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (d, cb) => {
    const h = d.responseHeaders || {}, keys = Object.keys(h);
    const type = String((h[keys.find((k) => k.toLowerCase() === 'content-type')] || [''])[0]);
    const media = /\.(m3u8?|ts|m4s|aac)(\?|$)/i.test(d.url) || /mpegurl|mp2t/i.test(type);
    if (media && !keys.some((k) => k.toLowerCase() === 'access-control-allow-origin')) h['Access-Control-Allow-Origin'] = ['*'];
    cb({ responseHeaders: h });
  });

  const win = new BrowserWindow({
    width: 1366, height: 820, minWidth: 900, minHeight: 600, backgroundColor: '#0a0a10', title: '3BodyFlix',
    icon: path.join(SITE, 'icon-512.png'), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, allowRunningInsecureContent: true }, // http:// TV channels
  });
  // Spotify's sign-in page opens inside the app; its return address (the website) is brought back into the app
  const SITE_URL = 'https://xt11x.github.io/3bodyflix/';
  const spotify = (url) => /^https:\/\/([a-z0-9-]+\.)*(spotify|tidal)\.com\//i.test(url); // Spotify and Tidal sign-in pages
  const outside = (url) => !url.startsWith('app://') && !spotify(url);
  const home = (e, url) => { if (!url.startsWith(SITE_URL)) return false; e.preventDefault(); win.loadURL('app://3bodyflix/' + url.slice(SITE_URL.length)); return true; };
  // VLC / player links and outside pages open in Windows, not inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-redirect', (e, url) => { home(e, url); });
  win.webContents.on('will-navigate', (e, url) => { if (home(e, url)) return; if (outside(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.loadURL('app://3bodyflix/');
});
app.on('window-all-closed', () => app.quit());
