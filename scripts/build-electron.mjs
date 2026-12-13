import path from 'node:path';
import { createRequire } from 'node:module';
import { build, Platform, Arch } from 'electron-builder';
const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const [service, output, version, maintenance] = process.argv.slice(2);
if (!service || !output || !maintenance || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected service, maintenance, output directories and product version.');
await build({
  projectDir: root,
  targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
  config: {
    appId: 'Cinna.LanDrop', productName: 'LanDrop', copyright: 'Copyright © 2026 Cinna',
    electronVersion: '45.0.0', electronDist: path.dirname(electronExecutable),
    directories: { output }, asar: true,
    extraMetadata: { version },
    files: ['desktop/**/*', 'landrop/version.json', 'landrop/ui_theme.json', 'landrop/window_shell.json', 'tests/integration/service-scenario.cjs', 'package.json'],
    extraResources: [
      { from: service, to: 'service' },
      { from: maintenance, to: 'maintenance' },
      { from: 'resources/app.ico', to: 'app.ico' },
      { from: 'resources/licenses', to: 'licenses' },
      { from: 'THIRD_PARTY_NOTICES.txt', to: 'THIRD_PARTY_NOTICES.txt' },
    ],
    win: { target: 'dir', icon: 'resources/app.ico', requestedExecutionLevel: 'asInvoker', signExecutable: false },
  },
});
