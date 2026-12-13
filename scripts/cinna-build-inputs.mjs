import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export async function inputManifest(root, inputs, excluded = []) {
  const files = {};
  const visit = async (relative) => {
    const file = path.resolve(root, relative),
      local = path.relative(path.resolve(root), file);
    const normalized = local.replaceAll('\\', '/');
    if (excluded.some((item) => normalized === item || normalized.startsWith(`${item}/`))) return;
    if (!local || local === '..' || local.startsWith(`..${path.sep}`) || path.isAbsolute(local))
      throw new Error('Invalid build input path.');
    const info = await fs.lstat(file);
    if (info.isSymbolicLink())
      throw new Error(`Build inputs must not traverse a link: ${relative}`);
    if (info.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) await visit(path.join(relative, child));
    } else if (info.isFile())
      files[local.replaceAll('\\', '/')] = createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex');
  };
  for (const input of [...inputs].sort()) await visit(input);
  const sorted = Object.fromEntries(
    Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return {
    files: sorted,
    digest: createHash('sha256').update(JSON.stringify(sorted)).digest('hex'),
  };
}
export async function productInputs(root, area) {
  const product = JSON.parse(
    await fs.readFile(path.join(root, 'scripts/cinna-product.json'), 'utf8'),
  );
  const inputs = product[`${area}Inputs`];
  if (!Array.isArray(inputs) || !inputs.length)
    throw new Error(`No ${area} inputs are configured.`);
  return inputManifest(root, inputs, product.buildExcludes ?? []);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, root, area, recordFile] = process.argv.slice(2);
  const actual = await productInputs(root, area);
  if (command === 'read') {
    process.stdout.write(JSON.stringify(actual) + '\n');
  } else if (command === 'stamp') {
    await fs.mkdir(path.dirname(recordFile), { recursive: true });
    await fs.writeFile(recordFile, JSON.stringify(actual, null, 2) + '\n');
  } else if (command === 'check') {
    const saved = JSON.parse((await fs.readFile(recordFile, 'utf8')).replace(/^\uFEFF/, ''));
    const expected = saved.inputs ?? saved;
    if (expected.digest !== actual.digest)
      throw new Error(`${area} build is stale; rebuild before packaging.`);
    for (const [relative, hash] of Object.entries(saved.outputs ?? {})) {
      const file = path.resolve(root, relative),
        local = path.relative(path.resolve(root), file);
      if (!local || local.startsWith('..') || path.isAbsolute(local))
        throw new Error('Output record escaped the project.');
      if (
        createHash('sha256')
          .update(await fs.readFile(file))
          .digest('hex') !== hash
      )
        throw new Error(`${area} output changed after its verified build.`);
    }
  } else throw new Error('Use stamp/check with root, input area and record file.');
}
