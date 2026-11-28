const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const W = Number(process.env.REF_W || 1360);
const HTML = process.env.REF_HTML || path.join(__dirname, '..', 'designs', 'ref-frontend.html');
const OUT = process.env.REF_OUT || path.join(__dirname, 'ref-frontend.png');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: 900,
    show: false,
    frame: false,
    backgroundColor: '#eef2fb',
    webPreferences: { offscreen: false }
  });
  await win.loadFile(HTML);
  await new Promise((r) => setTimeout(r, 900));
  const h = await win.webContents.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)');
  win.setContentSize(W, Math.min(1800, Math.ceil(h)));
  await new Promise((r) => setTimeout(r, 500));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(OUT, img.toPNG());
  console.log('REF_SHOT', OUT, img.getSize().width + 'x' + img.getSize().height);
  app.quit();
});
