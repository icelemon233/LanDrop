import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { ServiceClient } = require('../../desktop/service-client.cjs');
const { runServiceScenario } = require('./service-scenario.cjs');
const root = path.resolve(import.meta.dirname, '../..');

test('Electron-owned service authenticates, transfers and exits with isolated data', { timeout: 120000 }, async () => {
  const dataDirectory = path.join(root, '.local', 'electron-service-' + randomUUID());
  await fs.mkdir(dataDirectory, { recursive: true });
  const packaged = Boolean(process.env.LANDROP_PACKAGED_RESOURCES);
  const service = new ServiceClient({ root, dataDirectory, packaged, resourcesPath: process.env.LANDROP_PACKAGED_RESOURCES, testData: true, loopback: true, port: 0 });
  service.on('desktop-call', (message) => service.respond(message.id, true));
  try {
    await service.start();
    assert.equal((await runServiceScenario(service, dataDirectory)).passed, true);
    assert.equal(await service.stop(), 0);
    await assert.rejects(fs.stat(path.join(dataDirectory, 'runtime.json')), { code: 'ENOENT' });
  } finally { if (!service.closed) await service.stop(); }
});

test('closing the private parent pipe stops the worker without a forced kill', { timeout: 60000 }, async () => {
  const dataDirectory = path.join(root, '.local', 'electron-orphan-' + randomUUID());
  await fs.mkdir(dataDirectory, { recursive: true });
  const service = new ServiceClient({ root, dataDirectory, testData: true, loopback: true, port: 0 });
  try {
    await service.start();
    service.child.stdin.end();
    assert.equal(await service.exit, 0);
  } finally { if (!service.closed) await service.stop(); }
});
