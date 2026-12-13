import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const local = path.join(root, '.venv/Scripts/python.exe');
const python = process.env.LANDROP_PYTHON || (fs.existsSync(local) ? local : 'python');
const result = spawnSync(python, [path.join(root, 'scripts/build_installer.py'), '--package-only'], { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
if (result.error) throw result.error;
process.exit(result.status || 0);
