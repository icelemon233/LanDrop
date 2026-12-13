import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServiceClient } = require('../desktop/service-client.cjs');
const root = path.resolve(import.meta.dirname, '..');
const [resourcesPath, dataDirectory, phaseText] = process.argv.slice(2);
const phase = Number(phaseText);
if (!path.isAbsolute(resourcesPath || '') || !path.isAbsolute(dataDirectory || '') || ![0, 1, 2].includes(phase)) throw new Error('Invalid isolated rollback phase.');
const service = new ServiceClient({ root, dataDirectory, packaged: true, resourcesPath, testData: true, loopback: true, port: 0 });
service.on('desktop-call', (message) => service.respond(message.id, true));
try {
  await service.start();
  await service.call('host-state', { ready: true, trayAvailable: false, dialogBusy: false });
  const response = await service.fetch('/api/state');
  const before = await response.json();
  assert.equal(response.status, 200);
  const post = async (route, body) => {
    const response = await service.fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const fixture = path.join(dataDirectory, 'synthetic.txt');
  if (phase === 0) {
    await post('/api/admin/computer-name', { name: '旧版合成资料' });
    await post('/api/admin/add-files', { paths: [fixture] });
  } else if (phase === 1) {
    assert.equal(before.computer, '旧版合成资料');
    assert.equal(before.files.length, 1);
    await post('/api/admin/computer-name', { name: '新版合成资料' });
    await post('/api/admin/window-close-behavior', { behavior: 'exit' });
    await post('/api/admin/window-theme', { mode: 'dark' });
  } else {
    assert.equal(before.computer, '新版合成资料');
    assert.equal(before.files.length, 1);
    assert.equal(await fs.readFile(fixture, 'utf8'), 'Cinna synthetic rollback fixture');
    const settings = JSON.parse(await fs.readFile(path.join(dataDirectory, 'settings.json'), 'utf8'));
    assert.equal(settings.preferences.windowCloseBehavior, 'exit');
    assert.equal(settings.preferences.windowTheme, 'dark');
    await post('/api/admin/computer-name', { name: '回退后合成资料' });
  }
  assert.equal(await service.stop(), 0);
  console.log(JSON.stringify({ version: service.ready.version, passed: true, transport: 'private packaged worker', phase }));
} finally { if (!service.closed) await service.stop(); }
