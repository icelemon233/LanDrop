import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
await fs.mkdir(path.join(root, '.local'), { recursive: true });
const directory = await fs.mkdtemp(path.join(root, '.local/tray-smoke-'));
const flags = process.argv[2] ? ['--resources=' + path.resolve(process.argv[2])] : [];
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const test = spawn(
  require('electron'),
  [path.join(root, 'tests/desktop/tray-host.cjs'), '--profile=' + directory, ...flags],
  { cwd: root, env, windowsHide: true, stdio: 'inherit' },
);
const [status] = await once(test, 'exit');
const result = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'));
assert.equal(status, 0, JSON.stringify(result));
assert.equal(result.passed, true);
console.log('PASS repeated native tray menu, keyboard activation, Escape and teardown', directory);
