const assert = require('node:assert/strict');
const test = require('node:test');
const { isDesktopUrl, isDownloadUrl, rendererState } = require('../../desktop/security.cjs');

test('desktop navigation stays at the authenticated instance', () => {
  const base = 'http://127.0.0.1:41421';
  assert.ok(isDesktopUrl(base + '/desktop?view=settings', base));
  for (const url of ['file:///C:/Windows', 'https://example.com', base + '/', base + '/api/state', base + '/desktop#secret', 'http://127.0.0.1:41422/desktop', 'http://127.0.0.1:41421@evil.test/desktop']) assert.equal(isDesktopUrl(url, base), false, url);
});

test('downloads use only bounded shared-file identities', () => {
  const base = 'http://127.0.0.1:41421';
  assert.ok(isDownloadUrl(base + '/download/' + 'a'.repeat(24) + '?received=1', base));
  for (const route of ['/download/../../Windows', '/download/' + 'a'.repeat(24) + '?path=C:/Windows', '/api/state']) assert.equal(isDownloadUrl(base + route, base), false);
});

test('renderer status accepts just the lifecycle booleans', () => {
  assert.deepEqual(rendererState({ healthy: true, busy: false, unsaved: true, path: 'ignored' }), { healthy: true, busy: false, unsaved: true });
  for (const value of [null, [], { healthy: 'yes', busy: false, unsaved: false }, { healthy: true }]) assert.equal(rendererState(value), null);
});
