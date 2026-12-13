const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { setTimeout: pause } = require('node:timers/promises');
const { app, Tray, nativeImage } = require('electron');

const option = (name) =>
  process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const directory = option('profile');
if (!directory || !path.isAbsolute(directory) || !/[\\/]\.local[\\/]tray-smoke-[a-z0-9_-]+$/i.test(directory))
  throw Error('Requires an isolated temporary tray profile.');
app.setPath('userData', directory);
const resources = option('resources');
if (resources && !path.isAbsolute(resources)) throw Error('Expected absolute resources directory.');
const codeRoot = resources ? path.join(resources, 'app.asar') : path.resolve(__dirname, '../..');
const { TrayMenu } = require(path.join(codeRoot, 'desktop/tray-menu.cjs'));
const report = { passed: false, commands: [], errors: [], escapes: 0 };
const until = async (check) => {
  const stop = Date.now() + 6000;
  while (Date.now() < stop) {
    if (check()) return;
    await pause(60);
  }
  throw Error('The isolated tray menu did not reach its expected state.');
};
app.whenReady().then(async () => {
  let tray, menu;
  try {
    const icon = nativeImage.createFromPath(
      resources ? path.join(resources, 'app.ico') : path.join(codeRoot, 'resources', 'app.ico'),
    );
    assert.ok(!icon.isEmpty());
    tray = new Tray(icon);
    tray.setToolTip('LanDrop · QA');
    menu = new TrayMenu({
      items: [
        { id: 'show', label: '打开 LanDrop', icon: 'app-window', click: () => report.commands.push('show') },
        { id: 'settings', label: '设置', icon: 'settings', click: () => report.commands.push('settings') },
        {},
        { id: 'exit', label: '退出应用', icon: 'power', click: () => report.commands.push('exit') },
      ],
      reportError: (e) => report.errors.push(e.message),
      restoreFocus: () => {
        report.escapes++;
      },
    });
    await menu.ready;
    tray.on(
      'right-click',
      (_event, where) => void menu.popup(where).catch((e) => report.errors.push(e.message)),
    );
    const press = async (keyCode) => {
      for (const type of ['keyDown', 'keyUp']) menu.window.webContents.sendInputEvent({ type, keyCode });
      await pause(110);
    };
    for (const [i, keys] of [
      ['first', ['Escape']],
      ['second', ['Home', 'Down', 'Return']],
      ['third', ['End', 'Return']],
    ]) {
      await pause(500);
      tray.emit('right-click', {}, { x: 640, y: 650, width: 24, height: 24 });
      await until(() => menu.window.isVisible() && menu.window.isFocused());
      const bounds = menu.window.getBounds();
      assert.ok(bounds.width > 100 && bounds.height >= 100, i + ' popup too small');
      for (const key of keys) await press(key);
      await until(() => !menu.window.isVisible() && !menu.pending);
    }
    assert.equal(report.escapes, 1);
    assert.deepEqual(report.commands, ['settings', 'exit']);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.errors.push(error.message);
  } finally {
    menu?.dispose();
    tray?.destroy();
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(report));
    app.exit(report.passed ? 0 : 1);
  }
});
