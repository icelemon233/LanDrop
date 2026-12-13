import {prepareIcons} from './cinna-icons.mjs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { productInputs } from './cinna-build-inputs.mjs';
const root=path.resolve(import.meta.dirname,'..');
const require=createRequire(import.meta.url);
const version = JSON.parse(await fs.readFile(path.join(root, 'landrop/version.json'), 'utf8')).version;
const packageFile = path.join(root, 'package.json');
const metadata = JSON.parse(await fs.readFile(packageFile, 'utf8'));
if (metadata.version !== version) {
  metadata.version = version;
  await fs.writeFile(packageFile, JSON.stringify(metadata, null, 2) + '\n');
}
prepareIcons();
const before=await productInputs(root,'frontend');
for(const script of [path.join(root,'scripts/clean.mjs'),require.resolve('typescript/bin/tsc'),path.join(root,'scripts/build.mjs')]) {
  const result=spawnSync(process.execPath,[script],{cwd:root,stdio:'inherit',windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)process.exit(result.status??1);
}
if((await productInputs(root,'frontend')).digest!==before.digest)throw new Error('Frontend inputs changed while building.');
await fs.mkdir(path.join(root,'.packaging'),{recursive:true});
await fs.writeFile(path.join(root,'.packaging/frontend-build.json'),JSON.stringify(before,null,2)+'\n');
