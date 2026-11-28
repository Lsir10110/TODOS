const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.disableHardwareAcceleration(); // 多次运行后 GPU/Viz 可能失效，截图脚本固定走软件渲染

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1260,
    height: 700,
    show: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    backgroundColor: '#eef2fa',
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  await win.loadFile(path.join(__dirname, 'poster.html'));
  await new Promise((r) => setTimeout(r, 900));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, 'preview.png'), img.toPNG());
  console.log('POSTER_OK');
  app.quit();
});
