const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const W = Number(process.env.ICON_W || 1240);
const H = Number(process.env.ICON_H || 760);
const HTML = process.env.ICON_HTML || path.join(__dirname, '..', 'designs', 'icon-concepts.html');
const OUT = process.env.ICON_OUT || path.join(__dirname, 'icon-concepts.png');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: H,
    show: false,
    frame: false,
    backgroundColor: '#f3f6fc',
    webPreferences: { offscreen: false }
  });
  await win.loadFile(HTML);
  await new Promise((r) => setTimeout(r, 900));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(OUT, img.toPNG());
  console.log('ICON_SHOT', OUT, img.getSize().width + 'x' + img.getSize().height);
  app.quit();
});
