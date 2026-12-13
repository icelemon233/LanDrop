const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { migrateLegacyLocalStorage } = require('../../desktop/profile-migration.cjs');

test('legacy UI storage is copied once and existing Electron storage is preserved', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-profile-fixture-'));
  context.after(() => {
    const resolved = fs.realpathSync(root);
    if (!resolved.startsWith(fs.realpathSync(os.tmpdir()) + path.sep) || !path.basename(resolved).startsWith('landrop-profile-fixture-')) throw new Error('Unexpected fixture path');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const source = path.join(root, 'window-profile/EBWebView/Default/Local Storage/leveldb');
  const profile = path.join(root, 'electron-profile');
  const original = Buffer.from('synthetic UI preference database');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, '000001.ldb'), original);
  assert.equal(migrateLegacyLocalStorage(root, profile).imported, true);
  const target = path.join(profile, 'Partitions/landrop-desktop/Local Storage/leveldb/000001.ldb');
  assert.deepEqual(fs.readFileSync(target), original);
  fs.writeFileSync(target, 'new Electron preference');
  assert.equal(migrateLegacyLocalStorage(root, profile).imported, false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new Electron preference');
  assert.deepEqual(fs.readFileSync(path.join(source, '000001.ldb')), original);
});
