const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

async function json(response, expected = 200) {
  const value = await response.json();
  assert.equal(response.status, expected, value.error || 'Unexpected HTTP result');
  return value;
}

async function until(predicate) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for the isolated transfer state.');
}

async function runServiceScenario(service, directory) {
  const checks = [];
  await service.call('host-state', { ready: true, trayAvailable: false, dialogBusy: false });
  await service.adminSession();
  let state = await json(await service.fetch('/api/state'));
  assert.equal(state.role, 'admin');
  assert.equal(state.testMode, true);
  checks.push('private Electron handshake establishes the local administrator session');

  const unauthorized = await fetch(service.base + '/api/state', { headers: { Cookie: `landrop=${service.cookie}` } });
  await json(unauthorized, 403);
  await json(await fetch(service.base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LanDrop': '1' }, body: JSON.stringify({ role: 'admin', token: 'untrusted-network-token' }) }), 403);
  await assert.rejects(service.call('shell', { command: 'anything' }));
  await service.call('status');
  checks.push('HTTP administrator cookies require the host proof and private commands are allowlisted');

  const bytes = Buffer.from('LanDrop 合成文件\n'.repeat(4096), 'utf8');
  const fixture = path.join(directory, '合成 安装包.apk');
  await fs.writeFile(fixture, bytes);
  await service.call('share', { paths: [fixture] });
  state = await json(await service.fetch('/api/state'));
  const shared = state.files.find((file) => file.name === path.basename(fixture));
  assert.ok(shared);
  const pair = new URLSearchParams(new URL(state.pairUrl).hash.slice(1)).get('pair');
  const paired = await fetch(service.base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LanDrop': '1' }, body: JSON.stringify({ role: 'phone', token: pair }) });
  await json(paired);
  const phoneCookie = paired.headers.get('set-cookie').split(';')[0];
  const phone = (route, options = {}) => fetch(service.base + route, { ...options, headers: { Cookie: phoneCookie, 'X-LanDrop': '1', ...options.headers }, signal: AbortSignal.timeout(20000) });
  const snapshot = await json(await phone('/api/state'));
  assert.equal(snapshot.role, 'phone');
  await json(await phone('/api/admin/add-files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [fixture] }) }), 403);
  const download = await phone('/download/' + shared.id, { headers: { Range: 'bytes=5-25' } });
  assert.equal(download.status, 206);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes.subarray(5, 26));
  assert.deepEqual(await fs.readFile(fixture), bytes);
  checks.push('phone pairing, bounded range downloads and original-file preservation');

  const uploadBytes = Buffer.from('来自手机的合成数据\n'.repeat(1024));
  const id = randomBytes(16).toString('hex');
  await json(await phone('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name: '手机 文件.txt', size: uploadBytes.length }) }), 201);
  const saved = await json(await phone('/api/upload?id=' + id, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: uploadBytes }), 201);
  assert.equal(saved.phase, 'completed');
  assert.deepEqual(await fs.readFile(path.join(directory, '收到的文件', saved.savedName)), uploadBytes);
  checks.push('streamed phone uploads commit verified files to the unchanged inbox');

  const cancelledId = randomBytes(16).toString('hex');
  const size = 2 * 1024 * 1024;
  await json(await phone('/api/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: cancelledId, name: '取消中的文件.bin', size }) }), 201);
  const partial = http.request(service.base + '/api/upload?id=' + cancelledId, { method: 'POST', headers: { Cookie: phoneCookie, 'X-LanDrop': '1', 'Content-Type': 'application/octet-stream', 'Content-Length': size } });
  partial.on('error', () => {});
  partial.on('response', (response) => response.resume());
  partial.write(Buffer.alloc(8192, 42));
  await until(async () => (await json(await phone('/api/uploads/' + cancelledId))).phase === 'receiving');
  await json(await phone('/api/uploads/' + cancelledId + '/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  partial.destroy();
  await until(async () => (await fs.readdir(path.join(directory, '.partial-transfers'))).length === 0);
  await assert.rejects(fs.stat(path.join(directory, '收到的文件', '取消中的文件.bin')), { code: 'ENOENT' });
  checks.push('in-flight cancellation closes the socket and removes only its owned partial');

  await json(await service.fetch('/api/admin/computer-name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'LanDrop 合成验证' }) }));
  await json(await service.fetch('/api/admin/window-close-behavior', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ behavior: 'exit' }) }));
  const settings = JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8'));
  assert.equal(settings.version, 1);
  assert.equal(settings.preferences.windowCloseBehavior, 'exit');
  assert.equal(settings.files[0].path, fixture);
  await json(await service.fetch('/api/admin/reset-pairs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  await json(await phone('/api/state'), 401);
  checks.push('legacy settings schema and explicit phone-session revocation');
  return { passed: true, checks, transferSha256: createHash('sha256').update(uploadBytes).digest('hex'), settingsSchema: settings.version };
}

module.exports = { runServiceScenario };
