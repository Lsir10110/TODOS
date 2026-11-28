/* 生成图标资源：assets/icon.png（256）、assets/icon.ico（多尺寸）、assets/tray-16/32.png
 * 用法（从 app 目录）：node_modules/electron/dist/electron.exe scripts/make-icons.js
 * ICO 编码：256px 用 PNG 压缩，其余尺寸用 32bpp BMP(DIB)，兼容 GDI+/资源管理器。
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.join(__dirname, '..', 'assets');

const SVG_FULL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<defs>
<linearGradient id="b" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#8AA0FF"/><stop offset=".55" stop-color="#5B7CFA"/><stop offset="1" stop-color="#4359E0"/>
</linearGradient>
<linearGradient id="p" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#EBF0FF"/>
</linearGradient>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#3ED3A0"/><stop offset="1" stop-color="#1FA97B"/>
</linearGradient>
</defs>
<rect x="6" y="6" width="244" height="244" rx="60" fill="url(#b)"/>
<rect x="6" y="6" width="244" height="244" rx="60" fill="none" stroke="#ffffff" stroke-opacity=".45" stroke-width="4"/>
<path d="M6 66C6 33 33 6 66 6h124c33 0 60 27 60 60v18c-30-26-74-42-125-42S36 58 6 84z" fill="#ffffff" opacity=".18"/>
<rect x="56" y="44" width="144" height="168" rx="26" fill="url(#p)"/>
<rect x="56" y="44" width="144" height="168" rx="26" fill="none" stroke="#ffffff" stroke-opacity=".9" stroke-width="3"/>
<rect x="80" y="82" width="96" height="11" rx="5.5" fill="#C3CFF3"/>
<rect x="80" y="110" width="72" height="11" rx="5.5" fill="#D5DEF7"/>
<rect x="80" y="138" width="84" height="11" rx="5.5" fill="#D5DEF7"/>
<circle cx="186" cy="188" r="36" fill="url(#g)" stroke="#ffffff" stroke-width="6"/>
<path d="M169 188l12 12 23-25" fill="none" stroke="#ffffff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const SVG_SMALL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<defs>
<linearGradient id="b" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#8AA0FF"/><stop offset=".55" stop-color="#5B7CFA"/><stop offset="1" stop-color="#4359E0"/>
</linearGradient>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#3ED3A0"/><stop offset="1" stop-color="#1FA97B"/>
</linearGradient>
</defs>
<rect x="1.5" y="1.5" width="61" height="61" rx="15" fill="url(#b)"/>
<rect x="12" y="9" width="40" height="45" rx="8" fill="#F4F7FF"/>
<circle cx="48" cy="48" r="12" fill="url(#g)" stroke="#ffffff" stroke-width="2.4"/>
<path d="M42.5 48l3.9 3.9 7.1-8" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const SVG_TRAY = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<rect x="6.5" y="3.5" width="18" height="22" rx="4" fill="none" stroke="#5B7CFA" stroke-width="2.6"/>
<path d="M11 10.5h9M11 15.5h5.5" stroke="#5B7CFA" stroke-width="2.4" stroke-linecap="round"/>
<circle cx="23" cy="23" r="6.8" fill="#5B7CFA"/>
<path d="M20.2 23l2 2 3.8-4.2" fill="none" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const FULL_SIZES = [256, 128, 64, 48];
const SMALL_SIZES = [32, 24, 16];

function buildDib(size, rgba) {
  // rgba: Uint8ClampedArray/Array, top-down RGBA
  const header = Buffer.alloc(40);
  const maskRow = Math.ceil(size / 32) * 4;
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  header.writeInt32LE(0, 24);
  header.writeInt32LE(0, 28);
  header.writeUInt32LE(0, 32);
  header.writeUInt32LE(0, 36);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const src = (size - 1 - y) * size * 4; // BMP 自下而上
    const dst = y * size * 4;
    for (let x = 0; x < size; x++) {
      pixels[dst + x * 4] = rgba[src + x * 4 + 2]; // B
      pixels[dst + x * 4 + 1] = rgba[src + x * 4 + 1]; // G
      pixels[dst + x * 4 + 2] = rgba[src + x * 4]; // R
      pixels[dst + x * 4 + 3] = rgba[src + x * 4 + 3]; // A
    }
  }
  const mask = Buffer.alloc(maskRow * size, 0);
  return Buffer.concat([header, pixels, mask]);
}

function buildIco(entries) {
  const n = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(n, 4);
  const dir = Buffer.alloc(16 * n);
  let offset = 6 + 16 * n;
  entries.forEach((e, i) => {
    const o = i * 16;
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o);
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(e.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 320, height: 320, show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<body style="margin:0;background:transparent"></body>');

  const render = (svg, sizes) =>
    win.webContents.executeJavaScript(`(async () => {
      const svg = ${JSON.stringify(svg)};
      const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src; });
      const out = [];
      for (const s of ${JSON.stringify(sizes)}) {
        const c = document.createElement('canvas');
        c.width = c.height = s;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, s, s);
        out.push({ size: s, png: c.toDataURL('image/png'), raw: Array.from(g.getImageData(0, 0, s, s).data) });
      }
      return out;
    })()`);

  const full = await render(SVG_FULL, FULL_SIZES);
  const small = await render(SVG_SMALL, SMALL_SIZES);
  const tray32 = await render(SVG_TRAY, [32]);
  const tray16 = await render(SVG_TRAY, [16]);

  const toBuf = (dataURL) => Buffer.from(dataURL.split(',')[1], 'base64');
  fs.writeFileSync(path.join(OUT, 'icon.png'), toBuf(full.find((x) => x.size === 256).png));

  const entries = [...full, ...small].map((x) => ({
    size: x.size,
    data: x.size === 256 ? toBuf(x.png) : buildDib(x.size, x.raw)
  }));
  fs.writeFileSync(path.join(OUT, 'icon.ico'), buildIco(entries));
  fs.writeFileSync(path.join(OUT, 'tray-32.png'), toBuf(tray32[0].png));
  fs.writeFileSync(path.join(OUT, 'tray-16.png'), toBuf(tray16[0].png));

  console.log('ICONS_OK', fs.statSync(path.join(OUT, 'icon.ico')).size + 'B ico,',
    fs.statSync(path.join(OUT, 'icon.png')).size + 'B png,',
    'tray', fs.statSync(path.join(OUT, 'tray-32.png')).size + 'B');
  app.quit();
});
