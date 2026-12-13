'use strict';

const path = require('node:path');

// On Windows Electron requests an HICON at SM_CXSMICON. Only a path-backed
// ICO lets it LoadImage at that size. A PNG image with scale representations
// uses AsBitmap() instead, which stretches the 16 px frame at high DPI.
function loadIcon(nativeImage, filename) {
  const icon = nativeImage.createFromPath(filename);
  if (icon.isEmpty()) throw new Error('Missing application icon');
  return icon;
}

function bindAppearance(win, getTray, theme, nativeImage, filename, screen = require('electron').screen) {
  const light = loadIcon(nativeImage, filename);
  const dark = loadIcon(nativeImage, path.join(__dirname, 'app-dark.ico'));
  const apply = () => {
    if (win.isDestroyed()) return;
    const current = theme.shouldUseDarkColors ? dark : light;
    const tray = getTray();
    win.setIcon(current);
    if (tray && !tray.isDestroyed()) tray.setImage(current);
  };
  const onMetrics = (_event, _display, changed) => {
    if (changed.includes('scaleFactor')) apply();
  };
  apply();
  theme.on('updated', apply);
  screen.on('display-metrics-changed', onMetrics);
  win.once('closed', () => {
    theme.removeListener('updated', apply);
    screen.removeListener('display-metrics-changed', onMetrics);
  });
}

module.exports = { bindAppearance };
