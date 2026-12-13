import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanupPlan } from './cinna-release-policy.mjs';
function release(id, version, targets = ['windows-x64-setup.exe'], verified = true) {
  const assets = targets.map((suffix, i) => ({
    id: id * 10 + i,
    name: `Fixture-${version}-${suffix}`,
    digest: 'sha256:abc',
  }));
  return {
    id,
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: `2026-10-${String(id).padStart(2, '0')}T00:00:00Z`,
    assets,
    body: verified
      ? `<!-- cinna-verified-release: ${JSON.stringify({ schema: 1, product: 'Fixture', version, assets: Object.fromEntries(assets.map((a) => [a.name, 'abc'])) })} -->`
      : '',
  };
}
test('keeps current and previous verified release for the requested target', () => {
  const plan = cleanupPlan(
    [release(3, '1.0.2'), release(2, '1.0.1'), release(1, '1.0.0')],
    3,
    'Fixture',
  );
  assert.deepEqual(plan.deleteReleases, [1]);
  assert.equal(plan.previous['windows/x64/stable'], 2);
});
test('other platforms and unknown assets are preserved when an old target is pruned', () => {
  const old = release(1, '1.0.0', ['windows-x64-setup.exe', 'android-arm64.apk']);
  old.assets.push({ id: 19, name: 'user-notes.txt' });
  const plan = cleanupPlan([release(3, '1.0.2'), release(2, '1.0.1'), old], 3, 'Fixture');
  assert.deepEqual(plan.deleteReleases, []);
  assert.deepEqual(plan.deleteAssets, [10]);
});
test('unmarked history cannot be silently treated as the verified fallback', () => {
  const plan = cleanupPlan(
    [
      release(3, '1.0.2'),
      release(2, '1.0.1', undefined, false),
      release(1, '1.0.0', undefined, false),
    ],
    3,
    'Fixture',
  );
  assert.deepEqual(plan.deleteReleases, []);
  assert.deepEqual(plan.deleteAssets, []);
  assert.equal(plan.warnings.length, 1);
});
