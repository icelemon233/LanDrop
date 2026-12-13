import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DeliveryStore, digest, writeJson, safePath, compareVersions } from './cinna-delivery.mjs';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cinna-delivery-'));
  const store = new DeliveryStore(root, {
    schema: 1,
    name: 'Fixture',
    versionFile: 'version.json',
    dataContractFiles: [],
    legacyDeliveryRoots: ['legacy'],
  });
  await store.initialize();
  return {
    root,
    store,
    close: async () => {
      assert.ok(path.basename(root).startsWith('cinna-delivery-'));
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
// Fake bytes model integrity and promotion; these fixtures never run an installer.
async function candidate(f, version) {
  const id = `${version}-${randomUUID()}`,
    stage = path.join(f.root, '.packaging/staging', id),
    payload = path.join(f.root, '.packaging/payload', id);
  await fs.mkdir(payload, { recursive: true });
  await fs.mkdir(stage, { recursive: true });
  await fs.writeFile(path.join(payload, 'program.bin'), `program ${version}`);
  const c = {
    schema: 1,
    id,
    root: f.root,
    product: 'Fixture',
    version,
    platform: 'windows',
    architecture: 'x64',
    channel: 'stable',
    payload,
    installer: path.join(stage, `Fixture-${version}-windows-x64-setup.exe`),
    sourceArchive: path.join(stage, 'source.zip'),
    sourceManifest: path.join(stage, 'source.json'),
    buildRecord: path.join(stage, 'installer.build.json'),
  };
  await fs.writeFile(c.installer, `installer ${version}`);
  await fs.writeFile(c.sourceArchive, `source ${version}`);
  await writeJson(c.sourceManifest, {
    kind: 'snapshot',
    version,
    archiveSha256: digest(`source ${version}`),
  });
  await writeJson(c.buildRecord, {
    product: 'Fixture',
    version,
    qaRoot: null,
    sha256: digest(`installer ${version}`),
    files: [{ path: 'program.bin', sha256: digest(`program ${version}`) }],
  });
  await writeJson(path.join(stage, 'validation.json'), {
    passed: true,
    version,
    actualPayload: payload,
    installerSha256: digest(`installer ${version}`),
  });
  const context = path.join(stage, 'context.json');
  await writeJson(context, c);
  const result = path.join(stage, 'result.json');
  await writeJson(result, {
    status: 'not-installed',
    installerSha256: digest(`installer ${version}`),
  });
  return { c, context, result };
}

test('keeps latest delivery and one prior verified bundle, not old visible installers', async () => {
  const f = await fixture();
  try {
    for (const v of ['1.0.0', '1.0.1', '1.0.2']) {
      const c = await candidate(f, v);
      await f.store.promote(c.context, c.result);
    }
    const state = (await f.store.state()).targets['windows/x64/stable'];
    assert.equal(state.current.version, '1.0.2');
    assert.equal(state.rollback.version, '1.0.1');
    assert.deepEqual(await fs.readdir(path.join(f.root, 'installers')), [
      'Fixture-1.0.2-windows-x64-setup.exe',
    ]);
    assert.equal((await fs.readdir(path.join(f.root, '.packaging/rollback'))).length, 1);
    await f.store.checkBundle(state.rollback.bundle);
    assert.equal((await fs.readdir(path.join(f.root, '.packaging/payload'))).length, 2);
  } finally {
    await f.close();
  }
});
test('a skipped installed baseline wins over an intermediate package-only version', async () => {
  const f = await fixture();
  try {
    let c = await candidate(f, '1.0.0');
    await f.store.promote(c.context, c.result);
    c = await candidate(f, '1.0.1');
    await f.store.promote(c.context, c.result);
    const baseline = (await f.store.state()).targets['windows/x64/stable'].rollback.bundle;
    c = await candidate(f, '1.0.2');
    await writeJson(c.result, {
      status: 'installed',
      installerSha256: digest('installer 1.0.2'),
      rollbackBundle: baseline,
    });
    await f.store.promote(c.context, c.result);
    assert.equal((await f.store.state()).targets['windows/x64/stable'].rollback.version, '1.0.0');
  } finally {
    await f.close();
  }
});
test('changed payload/source and unvalidated candidates cannot be delivered', async () => {
  const f = await fixture();
  try {
    const c = await candidate(f, '1.0.0');
    await fs.writeFile(path.join(c.c.payload, 'program.bin'), 'changed');
    await assert.rejects(() => f.store.promote(c.context, c.result), /Payload changed/);
    assert.deepEqual(await fs.readdir(f.store.delivery), []);
    assert.equal((await f.store.state()).targets['windows/x64/stable'], undefined);
  } finally {
    await f.close();
  }
});
test('corrupt rollback resources stop promotion and preserve the existing delivery', async () => {
  const f = await fixture();
  try {
    const a = await candidate(f, '1.0.0');
    await f.store.promote(a.context, a.result);
    const previous = (await f.store.state()).targets['windows/x64/stable'].current;
    await fs.writeFile(path.join(previous.bundle, 'source.zip'), 'damaged');
    const b = await candidate(f, '1.0.1');
    await assert.rejects(() => f.store.promote(b.context, b.result), /Incomplete rollback/);
    assert.equal((await f.store.state()).targets['windows/x64/stable'].current.version, '1.0.0');
    assert.ok(await fs.stat(previous.installer));
  } finally {
    await f.close();
  }
});
test('legacy cleanup is target scoped and preserves modified or unowned files', async () => {
  const f = await fixture();
  try {
    await fs.mkdir(path.join(f.root, 'legacy'));
    await fs.writeFile(path.join(f.root, 'legacy/old.exe'), 'old');
    await fs.writeFile(path.join(f.root, 'legacy/other.apk'), 'android');
    await fs.writeFile(path.join(f.root, 'legacy/user.txt'), 'user');
    await writeJson(path.join(f.root, '.packaging/legacy-inventory.json'), {
      schema: 1,
      product: 'Fixture',
      files: [
        {
          path: 'legacy/old.exe',
          kind: 'installer',
          target: 'windows/x64/stable',
          sha256: digest('old'),
        },
        {
          path: 'legacy/other.apk',
          kind: 'installer',
          target: 'android/arm64/stable',
          sha256: digest('android'),
        },
      ],
    });
    await fs.writeFile(path.join(f.root, 'legacy/old.exe'), 'user changed');
    const c = await candidate(f, '1.0.0');
    const result = await f.store.promote(c.context, c.result);
    assert.equal(result.warnings.length, 1);
    assert.equal(await fs.readFile(path.join(f.root, 'legacy/user.txt'), 'utf8'), 'user');
    assert.equal(await fs.readFile(path.join(f.root, 'legacy/other.apk'), 'utf8'), 'android');
  } finally {
    await f.close();
  }
});
test('traversal and junctions cannot escape managed paths', async () => {
  const f = await fixture();
  try {
    await assert.rejects(() => safePath(f.root, '../outside'), /escapes/);
    const link = path.join(f.root, 'linked');
    await fs.symlink(os.tmpdir(), link, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(() => safePath(f.root, 'linked/anything'), /traverses a link/);
    await fs.unlink(link);
  } finally {
    await f.close();
  }
});
test('a lock prevents concurrent state transitions and a failed operation releases it', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      () =>
        f.store.locked(async () => {
          await assert.rejects(() => f.store.locked(async () => {}), /Another delivery/);
          throw Error('fixture failure');
        }),
      /fixture failure/,
    );
    await f.store.locked(async () => {});
  } finally {
    await f.close();
  }
});
test('only package requests do not imply installation or prune recovery records', async () => {
  const f = await fixture();
  try {
    const first = await candidate(f, '1.0.0');
    await f.store.promote(first.context, first.result);
    const old = (await f.store.state()).targets['windows/x64/stable'].current.bundle;
    const next = await candidate(f, '1.0.1');
    await writeJson(next.result, {
      status: 'package-only',
      installerSha256: digest('installer 1.0.1'),
    });
    const result = await f.store.promote(next.context, next.result);
    assert.equal(result.installation, 'package-only');
    assert.equal(result.cleanup, 'deferred until installed validation');
    await f.store.checkBundle(old);
  } finally {
    await f.close();
  }
});

test('a package-only delivery can complete installation after fresh validation', async () => {
  const f = await fixture();
  try {
    const previous = await candidate(f, '1.0.0');
    await f.store.promote(previous.context, previous.result);
    const baseline = (await f.store.state()).targets['windows/x64/stable'].current.bundle;
    const next = await candidate(f, '1.0.1');
    await writeJson(next.result, {
      status: 'package-only',
      installerSha256: digest('installer 1.0.1'),
    });
    await f.store.promote(next.context, next.result);
    const bundle = (await f.store.state()).targets['windows/x64/stable'].current.bundle;
    const firstValidation = await fs.readFile(path.join(bundle, 'validation.json'), 'utf8');
    await writeJson(path.join(path.dirname(next.context), 'validation.json'), {
      passed: true,
      version: '1.0.1',
      actualPayload: next.c.payload,
      installerSha256: digest('installer 1.0.1'),
      validatedAt: 'a later validation',
    });
    await writeJson(next.result, {
      status: 'installed',
      installerSha256: digest('installer 1.0.1'),
      rollbackBundle: baseline,
    });
    await f.store.promote(next.context, next.result);
    const state = (await f.store.state()).targets['windows/x64/stable'];
    assert.equal(state.installed, true);
    assert.equal(state.rollback.version, '1.0.0');
    const receipt = await f.store.checkBundle(state.current.bundle);
    assert.equal(receipt.files['installer.exe'], digest('installer 1.0.1'));
    assert.equal(await fs.readFile(path.join(bundle, 'validation.json'), 'utf8'), firstValidation);
    const latest = JSON.parse(
      await fs.readFile(path.join(bundle, receipt.latestEvidence['validation.json']), 'utf8'),
    );
    assert.equal(latest.validatedAt, 'a later validation');
  } finally {
    await f.close();
  }
});

test('resuming delivery still rejects a changed source archive for the same candidate', async () => {
  const f = await fixture();
  try {
    const next = await candidate(f, '1.0.1');
    await writeJson(next.result, {
      status: 'package-only',
      installerSha256: digest('installer 1.0.1'),
    });
    await f.store.promote(next.context, next.result);
    await fs.writeFile(next.c.sourceArchive, 'changed source');
    await writeJson(next.c.sourceManifest, {
      kind: 'snapshot',
      version: '1.0.1',
      archiveSha256: digest('changed source'),
    });
    await assert.rejects(() => f.store.promote(next.context, next.result), /immutable/);
    assert.equal((await f.store.state()).targets['windows/x64/stable'].installed, false);
  } finally {
    await f.close();
  }
});

test('published snapshots survive local edits while fresh candidates require current inputs', async () => {
  const f = await fixture();
  try {
    f.store.git = () => 'code.txt\n';
    await fs.writeFile(path.join(f.root, 'code.txt'), 'original inputs');
    const published = await candidate(f, '1.0.1');
    await writeJson(published.c.sourceManifest, {
      kind: 'working-tree',
      version: '1.0.1',
      archiveSha256: digest('source 1.0.1'),
      files: { 'code.txt': digest('original inputs') },
    });
    await writeJson(published.result, {
      status: 'package-only',
      installerSha256: digest('installer 1.0.1'),
    });
    await f.store.promote(published.context, published.result);
    await fs.writeFile(path.join(f.root, 'code.txt'), 'later local edits');
    await f.store.verify(published.context);

    const fresh = await candidate(f, '1.0.2');
    await writeJson(fresh.c.sourceManifest, {
      kind: 'working-tree',
      version: '1.0.2',
      archiveSha256: digest('source 1.0.2'),
      files: { 'code.txt': digest('original inputs') },
    });
    await assert.rejects(() => f.store.verify(fresh.context), /Rebuild after source changes/);
  } finally {
    await f.close();
  }
});
test('semantic versions are compared numerically', () => {
  assert.equal(compareVersions('1.2.6', '1.2.5'), 1);
  assert.equal(compareVersions('1.0.2', '1.2.5'), -1);
  assert.throws(() => compareVersions('1.0.1-custom', '1.0.1'));
});

test('retired payload cleanup preserves changed files and another pending candidate', async () => {
  const f = await fixture();
  try {
    const first = await candidate(f, '1.0.0');
    await f.store.promote(first.context, first.result);
    const original = (await f.store.state()).targets['windows/x64/stable'].current.bundle;
    await fs.writeFile(path.join(first.c.payload, 'user.txt'), 'preserve');
    await assert.rejects(() => f.store.cleanRetiredPayload(original, new Set()), /unowned/);
    assert.ok(await fs.stat(path.join(first.c.payload, 'program.bin')));
    await fs.unlink(path.join(first.c.payload, 'user.txt'));
    await fs.writeFile(path.join(first.c.payload, 'program.bin'), 'modified');
    await assert.rejects(() => f.store.cleanRetiredPayload(original, new Set()), /Changed/);
    await fs.writeFile(path.join(first.c.payload, 'program.bin'), 'program 1.0.0');
    const pending = await candidate(f, '1.0.9');
    await writeJson(pending.context, {
      ...pending.c,
      payload: first.c.payload,
    });
    for (const version of ['1.0.1', '1.0.2']) {
      const c = await candidate(f, version);
      await f.store.promote(c.context, c.result);
    }
    assert.ok(await fs.stat(path.join(first.c.payload, 'program.bin')));
    assert.ok(await fs.stat(pending.context));
  } finally {
    await f.close();
  }
});
