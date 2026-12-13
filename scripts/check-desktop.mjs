import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
for (const directory of ['desktop', 'tests/desktop', 'tests/integration']) {
  for (const entry of fs.readdirSync(path.join(root, directory))) {
    if (!/\.(cjs|mjs|js)$/.test(entry)) continue;
    const result = spawnSync(process.execPath, ['--check', path.join(root, directory, entry)], { stdio: 'inherit', windowsHide: true });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
