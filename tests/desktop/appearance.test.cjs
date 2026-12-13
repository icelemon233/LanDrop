'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { bindAppearance } = require('../../desktop/cinna-icon-theme.cjs');

const light = resolve(__dirname, '../../resources/app.ico');
const dark = resolve(__dirname, '../../desktop/app-dark.ico');

test('tray keeps a native multi-size ICO through theme changes, DPI changes and close', () => {
  const screen = new EventEmitter();
  const theme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, setIcon() {} });
  const sent = [];
  const tray = { isDestroyed: () => false, setImage: (img) => sent.push(img.file) };
  const nativeImage = {
    createFromPath(file) {
      const bytes = readFileSync(file);
      assert.equal(bytes.readUInt32LE(0), 65536);
      const sizes = Array.from({ length: bytes.readUInt16LE(4) }, (_, index) => bytes[6 + index * 16] || 256);
      for (const pixels of [16, 20, 24, 32, 40, 48, 256]) assert.ok(sizes.includes(pixels));
      return { file, isEmpty: () => false };
    },
  };
  bindAppearance(win, () => tray, theme, nativeImage, light, screen);
  theme.shouldUseDarkColors = true;
  theme.emit('updated');
  screen.emit('display-metrics-changed', {}, {}, ['workArea']);
  screen.emit('display-metrics-changed', {}, {}, ['scaleFactor']);
  assert.deepEqual(sent, [light, dark, dark]);
  win.emit('closed');
  assert.equal(screen.listenerCount('display-metrics-changed'), 0);
  assert.equal(theme.listenerCount('updated'), 0);
});
