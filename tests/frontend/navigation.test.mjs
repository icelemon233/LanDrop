import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveView, homeTarget } from '../../landrop/web/assets/ui/navigation.js';

test('admin routes have dedicated destinations and safe return controls', () => {
  assert.equal(resolveView(null, true), 'home');
  assert.equal(resolveView('devices', true), 'devices');
  assert.equal(homeTarget('devices'), '#device-list');
  assert.equal(homeTarget('settings'), '.drop-settings');
  for (const view of ['activity', 'received', 'shared']) {
    assert.equal(resolveView(view, true), view);
    assert.equal(homeTarget(view), `#transfer-home button[data-view="${view}"]`);
  }
});

test('a phone never opens an administrator route through a view parameter', () => {
  for (const value of ['devices', 'activity', 'received', 'home', 'shared', null, 'unknown']) {
    assert.equal(resolveView(value, false), 'shared');
  }
  assert.equal(resolveView('settings', false), 'settings');
});
