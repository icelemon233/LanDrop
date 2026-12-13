// Shared by the three Cinna Windows projects. Keep mirrored copies identical.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const sha256 = async (file) => digest(await fs.readFile(file));
export const readJson = async (file) =>
  JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const exists = async (file) => !!(await fs.stat(file).catch(() => null));
const slash = (file) => file.replaceAll('\\', '/');
const keyFor = (record) => `${record.platform}/${record.architecture}/${record.channel}`;

export function versionParts(value) {
  if (!/^\d+\.\d+\.\d+$/.test(value)) throw new Error(`Invalid release version: ${value}`);
  return value.split('.').map(Number);
}
export function compareVersions(a, b) {
  const left = versionParts(a),
    right = versionParts(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  return 0;
}

export function within(root, candidate, allowRoot = false) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    (allowRoot || relative !== '') &&
    !path.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`)
  );
}
export async function safePath(root, relative, allowRoot = false) {
  const base = path.resolve(root),
    target = path.resolve(base, relative);
  if (!within(base, target, allowRoot))
    throw new Error(`Path escapes its managed directory: ${relative}`);
  let cursor = target;
  while (within(base, cursor, true)) {
    const item = await fs.lstat(cursor).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (item?.isSymbolicLink()) throw new Error(`Managed path traverses a link: ${cursor}`);
    if (cursor === base) break;
    cursor = path.dirname(cursor);
  }
  return target;
}
export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    flag: 'wx',
  });
  await fs.rename(temporary, file);
}

async function copyVerified(source, destination, expected) {
  if (expected && (await sha256(source)) !== expected) throw new Error(`Source changed: ${source}`);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  if (await exists(destination)) {
    if ((await sha256(destination)) === (expected ?? (await sha256(source)))) return;
    throw new Error(`Refusing to replace a different file: ${destination}`);
  }
  await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
  if ((await sha256(destination)) !== (expected ?? (await sha256(source))))
    throw new Error(`Copy verification failed: ${destination}`);
}

export class DeliveryStore {
  constructor(root, product) {
    this.root = path.resolve(root);
    this.product = product;
    this.internal = path.join(this.root, '.packaging');
    this.delivery = path.join(this.root, 'installers');
  }
  static async open(root) {
    const product = await readJson(path.join(root, 'scripts/cinna-product.json'));
    if (product.schema !== 1 || !/^[A-Z][A-Za-z0-9]+$/.test(product.name))
      throw new Error('Invalid product configuration.');
    return new DeliveryStore(root, product);
  }
  async initialize() {
    await safePath(this.root, '.packaging');
    await safePath(this.root, 'installers');
    await fs.mkdir(this.internal, { recursive: true });
    await fs.mkdir(this.delivery, { recursive: true });
  }
  async state() {
    const file = path.join(this.internal, 'state.json');
    const state = (await exists(file))
      ? await readJson(file)
      : { schema: 1, product: this.product.name, targets: {} };
    if (state.schema !== 1 || state.product !== this.product.name)
      throw new Error('Unrecognized delivery state; preserving it.');
    return state;
  }
  async locked(action) {
    await this.initialize();
    const file = path.join(this.internal, 'delivery.lock');
    const handle = await fs.open(file, 'wx').catch((error) => {
      if (error.code === 'EEXIST')
        throw new Error('Another delivery owns the project lock. Do not remove a live lock.');
      throw error;
    });
    try {
      await handle.writeFile(
        JSON.stringify({
          pid: process.pid,
          createdAt: new Date().toISOString(),
        }),
      );
      return await action();
    } finally {
      await handle.close();
      await fs.unlink(file);
    }
  }
  async context(file) {
    const location = await safePath(
      path.join(this.internal, 'staging'),
      path.relative(path.join(this.internal, 'staging'), path.resolve(file)),
    );
    const context = await readJson(location);
    if (
      context.schema !== 1 ||
      context.product !== this.product.name ||
      path.resolve(context.root) !== this.root
    )
      throw new Error('Candidate belongs to another project.');
    const stage = path.dirname(location);
    if (path.basename(stage) !== context.id)
      throw new Error('Candidate identity and directory differ.');
    for (const name of ['installer', 'sourceArchive', 'sourceManifest', 'buildRecord'])
      await safePath(stage, path.relative(stage, context[name]));
    return context;
  }
  git(...args) {
    return execFileSync('git', args, {
      cwd: this.root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  }
  async captureSource(stage, ref) {
    const archive = path.join(stage, 'source.zip');
    const files = {};
    let source;
    if (ref) {
      if (!/^[a-f0-9]{40}$/.test(ref))
        throw new Error('Historical sources require an exact object ID.');
      const type = this.git('cat-file', '-t', ref);
      if (!['commit', 'tree'].includes(type))
        throw new Error('Source object must be a commit or tree.');
      const entries = this.git('ls-tree', '-r', '--full-tree', ref).split('\n');
      for (const entry of entries) {
        const name = entry.split('\t')[1] ?? '';
        if (
          entry.startsWith('120000 ') ||
          /\.(?:pfx|p12|pem|key)$/i.test(name) ||
          (/(^|\/)\.env(?:\.|$)/.test(name) && !name.endsWith('.env.example'))
        )
          throw new Error(`Historical snapshot contains signing/private/link material: ${name}`);
      }
      execFileSync('git', ['archive', '--format=zip', `--output=${archive}`, ref], {
        cwd: this.root,
        windowsHide: true,
      });
      source = {
        kind: type,
        ref,
        tree: this.git('rev-parse', `${ref}^{tree}`),
      };
      for (const name of this.product.dataContractFiles)
        files[name] = digest(
          execFileSync('git', ['show', `${ref}:${name}`], {
            cwd: this.root,
            windowsHide: true,
          }),
        );
    } else {
      const names = this.git(
        '-c',
        'core.quotepath=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
      )
        .split(/\r?\n/)
        .filter(Boolean);
      for (const name of [...new Set(names)].sort()) {
        if (/^(?:installers|\.packaging)\//.test(slash(name))) continue;
        if (
          /(^|\/)(?:\.env(?:\..*)?|runtime\.json|settings\.json)$/.test(slash(name)) &&
          !name.endsWith('.env.example')
        )
          throw new Error(`Private state cannot enter a source snapshot: ${name}`);
        if (/\.(?:pfx|p12|pem|key)$/i.test(name))
          throw new Error(`Signing material cannot enter a source snapshot: ${name}`);
        const file = await safePath(this.root, name);
        if (!(await exists(file))) continue;
        files[slash(name)] = await sha256(file);
      }
      source = {
        kind: 'working-tree',
        head: this.git('rev-parse', 'HEAD'),
        dirty: this.git('status', '--porcelain') !== '',
        files,
      };
      await writeJson(path.join(stage, 'snapshot-input.json'), {
        root: this.root,
        files,
      });
      execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-File',
          path.join(this.root, 'scripts/cinna-source.ps1'),
          '-InputManifest',
          path.join(stage, 'snapshot-input.json'),
          '-OutputFile',
          archive,
        ],
        {
          cwd: this.root,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      for (const [name, hash] of Object.entries(files))
        if ((await sha256(await safePath(this.root, name))) !== hash)
          throw new Error(`Source changed during snapshot: ${name}`);
    }
    const contract = {};
    for (const name of this.product.dataContractFiles) {
      if (!files[name]) throw new Error(`Data-contract source is missing: ${name}`);
      contract[name] = files[name];
    }
    source.archiveSha256 = await sha256(archive);
    source.version = ref
      ? JSON.parse(this.git('show', `${ref}:${this.product.versionFile}`)).version
      : (await readJson(await safePath(this.root, this.product.versionFile))).version;
    source.dataContract = contract;
    source.dataContractDigest = digest(JSON.stringify(contract));
    await writeJson(path.join(stage, 'source.json'), source);
    return source;
  }
  async prepare({ sourceRef, version, payload } = {}) {
    await this.initialize();
    const currentVersion =
      version ?? (await readJson(await safePath(this.root, this.product.versionFile))).version;
    versionParts(currentVersion);
    const id = `${currentVersion}-${randomUUID()}`;
    const stage = await safePath(this.internal, `staging/${id}`);
    await fs.mkdir(stage, { recursive: true });
    const captured = await this.captureSource(stage, sourceRef);
    if (captured.version !== currentVersion)
      throw new Error('The source snapshot version differs from the requested payload version.');
    const context = {
      schema: 1,
      id,
      product: this.product.name,
      root: this.root,
      version: currentVersion,
      platform: 'windows',
      architecture: 'x64',
      channel: 'stable',
      installer: path.join(stage, `${this.product.name}-${currentVersion}-windows-x64-setup.exe`),
      sourceArchive: path.join(stage, 'source.zip'),
      sourceManifest: path.join(stage, 'source.json'),
      buildRecord: path.join(stage, 'installer.build.json'),
      payload: await safePath(
        this.root,
        payload ?? this.product.payload.replaceAll('{version}', currentVersion),
      ),
      createdAt: new Date().toISOString(),
    };
    await writeJson(path.join(stage, 'context.json'), context);
    return { ...context, contextFile: path.join(stage, 'context.json') };
  }
  async verify(contextFile) {
    const c = await this.context(contextFile),
      source = await readJson(c.sourceManifest),
      build = await readJson(c.buildRecord);
    if (
      build.product !== c.product ||
      build.version !== c.version ||
      source.version !== c.version ||
      build.qaRoot
    )
      throw new Error(
        'Only the intended production installer and matching source can be delivered.',
      );
    if (
      (await sha256(c.installer)) !== build.sha256 ||
      (await sha256(c.sourceArchive)) !== source.archiveSha256
    )
      throw new Error('Installer or source archive changed.');
    for (const file of build.files) {
      const payloadFile = await safePath(c.payload, file.path);
      if ((await sha256(payloadFile)) !== file.sha256)
        throw new Error(`Payload changed: ${file.path}`);
    }
    const published = (await this.state()).targets[keyFor(c)]?.current;
    let sealedSource = false;
    if (published?.version === c.version) {
      const receipt = await this.checkBundle(published.bundle);
      for (const [file, name] of [
        [c.installer, 'installer.exe'],
        [c.buildRecord, 'installer.build.json'],
        [c.sourceManifest, 'source.json'],
        [c.sourceArchive, 'source.zip'],
      ]) {
        if ((await sha256(file)) !== receipt.files[name])
          throw new Error('Delivered package artifacts are immutable.');
      }
      sealedSource = true;
    }
    if (source.kind === 'working-tree' && !sealedSource) {
      const now = [];
      for (const name of [
        ...new Set(
          this.git(
            '-c',
            'core.quotepath=false',
            'ls-files',
            '--cached',
            '--others',
            '--exclude-standard',
          )
            .split(/\r?\n/)
            .filter(Boolean),
        ),
      ].sort()) {
        if (/^(?:installers|\.packaging)\//.test(slash(name))) continue;
        if (await exists(await safePath(this.root, name))) now.push(slash(name));
      }
      if (JSON.stringify(now.sort()) !== JSON.stringify(Object.keys(source.files).sort()))
        throw new Error('Build input inventory changed; rebuild before delivery.');
      for (const [name, hash] of Object.entries(source.files))
        if ((await sha256(await safePath(this.root, name))) !== hash)
          throw new Error(`Rebuild after source changes: ${name}`);
    }
    const result = {
      schema: 1,
      product: c.product,
      version: c.version,
      installerSha256: build.sha256,
      sourceSha256: source.archiveSha256,
      payloadFiles: build.files.length,
      verifiedAt: new Date().toISOString(),
    };
    await writeJson(path.join(path.dirname(contextFile), 'payload-verification.json'), result);
    return result;
  }
  async checkBundle(directory) {
    const dir = await safePath(
      this.internal,
      path.relative(this.internal, path.resolve(directory)),
    );
    const receipt = await readJson(path.join(dir, 'receipt.json'));
    if (receipt.schema !== 1 || receipt.product !== this.product.name)
      throw new Error('Rollback bundle belongs to another product.');
    for (const [name, hash] of Object.entries(receipt.files))
      if ((await sha256(await safePath(dir, name))) !== hash)
        throw new Error(`Incomplete rollback bundle: ${name}`);
    for (const name of Object.values(receipt.latestEvidence ?? {}))
      if (typeof name !== 'string' || !receipt.files[name])
        throw new Error('A validation record points outside its verified bundle.');
    if (
      !receipt.files['source.zip'] ||
      !receipt.files['source.json'] ||
      !receipt.files['installer.build.json'] ||
      !receipt.files['installer.exe']
    )
      throw new Error('Rollback source and installer are required.');
    const build = await readJson(path.join(dir, 'installer.build.json'));
    if (
      build.product !== receipt.product ||
      build.version !== receipt.version ||
      build.sha256 !== receipt.files['installer.exe']
    )
      throw new Error('Rollback identity does not match its installer.');
    const source = await readJson(path.join(dir, 'source.json'));
    if (source.version !== receipt.version || source.archiveSha256 !== receipt.files['source.zip'])
      throw new Error('Rollback sources do not match the versioned archive.');
    return { ...receipt, directory: dir };
  }
  async bundle(contextFile, parent = 'baselines', provenance = {}) {
    const c = await this.context(contextFile);
    const verification = await this.verify(contextFile);
    const folder = await safePath(this.internal, `${parent}/${c.id}`);
    await fs.mkdir(folder, { recursive: true });
    const previous = (await exists(path.join(folder, 'receipt.json')))
      ? await this.checkBundle(folder)
      : null;
    const files = { ...previous?.files };
    const latestEvidence = { ...previous?.latestEvidence };
    const inputs = [
      [c.installer, 'installer.exe'],
      [c.buildRecord, 'installer.build.json'],
      [c.sourceManifest, 'source.json'],
      [c.sourceArchive, 'source.zip'],
    ];
    for (const [input, name] of inputs) {
      files[name] = await sha256(input);
      await copyVerified(input, path.join(folder, name), files[name]);
    }
    for (const name of [
      'validation.json',
      'payload-verification.json',
      'installed-validation.json',
      'rollback-proof.json',
      'install.log',
    ]) {
      const file = path.join(path.dirname(contextFile), name);
      if (!(await exists(file))) continue;
      const hash = await sha256(file);
      const original = await safePath(folder, name);
      let storedName = name;
      if (await exists(original)) {
        const originalHash = await sha256(original);
        files[name] = originalHash;
        if (originalHash !== hash) storedName = `evidence/${hash}/${name}`;
      }
      const destination = await safePath(folder, storedName);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await copyVerified(file, destination, hash);
      files[storedName] = hash;
      latestEvidence[name] = storedName;
    }
    const receipt = {
      schema: 1,
      product: c.product,
      version: c.version,
      platform: c.platform,
      architecture: c.architecture,
      channel: c.channel,
      files,
      latestEvidence,
      verification,
      provenance,
    };
    await writeJson(path.join(folder, 'receipt.json'), receipt);
    return { ...receipt, directory: folder };
  }
  async promote(contextFile, resultFile) {
    return this.locked(() => this.promoteLocked(contextFile, resultFile));
  }
  async promoteLocked(contextFile, resultFile) {
    const c = await this.context(contextFile),
      verification = await this.verify(contextFile);
    const result = await readJson(resultFile);
    if (
      !['installed', 'not-installed', 'package-only'].includes(result.status) ||
      result.installerSha256 !== verification.installerSha256
    )
      throw new Error(
        'Delivery requires successful validation and an accurate installation result.',
      );
    const validation = await readJson(path.join(path.dirname(contextFile), 'validation.json'));
    if (
      validation.passed !== true ||
      validation.installerSha256 !== verification.installerSha256 ||
      validation.version !== c.version
    )
      throw new Error('The final packaged application has not passed validation.');
    const state = await this.state(),
      key = keyFor(c),
      before = state.targets[key];
    if (
      before?.current?.version === c.version &&
      before.current.sha256 !== verification.installerSha256
    )
      throw new Error('A delivered version is immutable; increment the version.');
    let rollback = null;
    if (result.rollbackBundle) rollback = await this.checkBundle(result.rollbackBundle);
    else if (result.status === 'installed')
      throw new Error('A verified installed baseline is required before completing an upgrade.');
    else if (result.status === 'not-installed' && before?.current) {
      const old = await this.checkBundle(before.current.bundle);
      rollback = old;
    } else if (result.status === 'package-only' && before?.rollback)
      rollback = await this.checkBundle(before.rollback.bundle);
    if (rollback && path.dirname(rollback.directory) !== path.join(this.internal, 'rollback')) {
      const folder = await safePath(this.internal, `rollback/${rollback.version}-${randomUUID()}`);
      await fs.mkdir(folder, { recursive: true });
      for (const [name, hash] of Object.entries(rollback.files))
        await copyVerified(
          await safePath(rollback.directory, name),
          await safePath(folder, name),
          hash,
        );
      await writeJson(path.join(folder, 'receipt.json'), {
        ...rollback,
        directory: undefined,
      });
      rollback = await this.checkBundle(folder);
    }
    const current = await this.bundle(contextFile, 'records', {
      installation: result.status,
    });
    const destination = await safePath(this.delivery, path.basename(c.installer));
    if (await exists(destination)) {
      if ((await sha256(destination)) !== verification.installerSha256)
        throw new Error('A different file already occupies the delivery name.');
    } else {
      const temporary = await safePath(path.dirname(contextFile), `delivery-${randomUUID()}.tmp`);
      await copyVerified(c.installer, temporary, verification.installerSha256);
      try {
        await fs.link(temporary, destination);
      } finally {
        await fs.unlink(temporary);
      }
    }
    const entry = {
      version: c.version,
      installer: destination,
      sha256: verification.installerSha256,
      bundle: current.directory,
      payload: c.payload,
    };
    state.targets[key] = {
      current: entry,
      rollback: rollback && {
        version: rollback.version,
        bundle: rollback.directory,
      },
      installed: result.status === 'installed',
      updatedAt: new Date().toISOString(),
    };
    await writeJson(path.join(this.internal, 'state.json'), state);
    if (rollback) result.rollbackBundle = rollback.directory;
    await writeJson(path.join(current.directory, 'installation-result.json'), result);
    const keepBundles = new Set(
      Object.values(state.targets)
        .flatMap((t) => [t.current?.bundle, t.rollback?.bundle])
        .filter(Boolean)
        .map((p) => path.resolve(p)),
    );
    const keepInstallers = new Set(
      Object.values(state.targets)
        .map((t) => t.current?.installer)
        .filter(Boolean)
        .map((p) => path.resolve(p)),
    );
    const warnings = [];
    let canCleanPayloads = true;
    const keepPayloads = new Set(
      Object.values(state.targets)
        .map((t) => t.current?.payload)
        .filter(Boolean)
        .map((p) => path.resolve(p)),
    );
    for (const bundle of keepBundles) {
      const validation = path.join(bundle, 'validation.json');
      if (await exists(validation)) {
        const payload = (await readJson(validation)).actualPayload;
        if (payload) keepPayloads.add(path.resolve(payload));
      }
    }
    // A candidate may still need its payload even when another version was delivered.
    const stages = path.join(this.internal, 'staging');
    for (const entry of await fs.readdir(stages, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(stages, entry.name, 'context.json');
      if (!(await exists(file))) continue;
      try {
        const pending = await this.context(file);
        keepPayloads.add(path.resolve(pending.payload));
      } catch (error) {
        canCleanPayloads = false;
        warnings.push(`Payload cleanup deferred for an unrecognized candidate: ${error.message}`);
      }
    }
    // Only files previously registered by this tool or a reviewed legacy inventory are eligible.
    if (before?.current?.installer && !keepInstallers.has(path.resolve(before.current.installer))) {
      try {
        await this.removeOwnedFile(before.current.installer, before.current.sha256);
      } catch (error) {
        warnings.push(error.message);
      }
    }
    if (result.status === 'package-only')
      return {
        installer: destination,
        version: c.version,
        installation: result.status,
        rollbackVersion: rollback?.version ?? null,
        cleanup: 'deferred until installed validation',
        warnings,
      };
    for (const parent of ['records', 'baselines', 'rollback']) {
      const dir = await safePath(this.internal, parent);
      if (!(await exists(dir))) continue;
      for (const child of await fs.readdir(dir, { withFileTypes: true })) {
        if (!child.isDirectory()) continue;
        const target = await safePath(dir, child.name);
        if (!keepBundles.has(target) && (await exists(path.join(target, 'receipt.json')))) {
          try {
            await this.checkBundle(target);
            if (canCleanPayloads) await this.cleanRetiredPayload(target, keepPayloads);
            await fs.rm(target, { recursive: true });
          } catch (error) {
            warnings.push(error.message);
          }
        }
      }
    }
    warnings.push(...(await this.cleanLegacy(keepInstallers, key)));
    for (const entry of await fs.readdir(this.delivery, {
      withFileTypes: true,
    })) {
      if (!keepInstallers.has(path.resolve(this.delivery, entry.name)))
        warnings.push(`Untracked delivery entry preserved: ${entry.name}`);
    }
    const stage = await safePath(
      path.join(this.internal, 'staging'),
      path.relative(path.join(this.internal, 'staging'), path.dirname(contextFile)),
    );
    try {
      await fs.rm(stage, { recursive: true });
    } catch (error) {
      warnings.push(`Temporary build remains: ${error.message}`);
    }
    return {
      installer: destination,
      version: c.version,
      installation: result.status,
      rollbackVersion: rollback?.version ?? null,
      warnings,
    };
  }
  async cleanRetiredPayload(bundle, keepPayloads) {
    const validation = path.join(bundle, 'validation.json');
    if (!(await exists(validation))) return;
    const payload = (await readJson(validation)).actualPayload;
    const payloadRoot = path.join(this.internal, 'payload');
    if (!payload || !within(payloadRoot, payload) || keepPayloads.has(path.resolve(payload)))
      return;
    const target = await safePath(payloadRoot, path.relative(payloadRoot, payload));
    if (!(await exists(target))) return;
    const build = await readJson(path.join(bundle, 'installer.build.json'));
    const owned = new Map(build.files.map((file) => [slash(file.path), file.sha256]));
    const files = [];
    const visit = async (directory) => {
      for (const entry of await fs.readdir(directory, {
        withFileTypes: true,
      })) {
        const file = await safePath(
          target,
          path.relative(target, path.join(directory, entry.name)),
        );
        if (entry.isDirectory()) await visit(file);
        else if (entry.isFile()) files.push(file);
        else throw new Error(`Unrecognized retired payload entry preserved: ${file}`);
      }
    };
    await visit(target);
    for (const file of files) {
      if (owned.get(slash(path.relative(target, file))) !== (await sha256(file)))
        throw new Error(`Changed or unowned retired payload preserved: ${file}`);
    }
    if (process.platform === 'win32') {
      const output = execFileSync(
        'pwsh',
        [
          '-NoProfile',
          '-Command',
          "$ErrorActionPreference='Stop'; ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | Select-Object -ExpandProperty ExecutablePath) -Compress",
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      if (JSON.parse(output).some((file) => within(target, file)))
        throw new Error(`Running retired payload preserved: ${target}`);
    }
    await fs.rm(target, { recursive: true });
  }
  async removeOwnedFile(file, expected) {
    const target = await safePath(this.root, path.relative(this.root, path.resolve(file)));
    if (!(await exists(target))) return;
    if ((await sha256(target)) !== expected)
      throw new Error(`Preserved a file changed since it was inventoried: ${target}`);
    await fs.unlink(target);
  }
  async cleanLegacy(keepInstallers, targetKey) {
    const manifest = path.join(this.internal, 'legacy-inventory.json');
    if (!(await exists(manifest))) return [];
    const inventory = await readJson(manifest);
    if (inventory.schema !== 1 || inventory.product !== this.product.name)
      throw new Error('Invalid legacy inventory.');
    const warnings = [];
    for (const item of inventory.files) {
      if (item.target !== targetKey) continue;
      if (
        ![
          'installer',
          'portable',
          'source',
          'build-record',
          'checksum',
          'old-build-output',
        ].includes(item.kind)
      )
        throw new Error('Unknown legacy artifact role.');
      const target = await safePath(this.root, item.path);
      if (
        !this.product.legacyDeliveryRoots.some((relative) =>
          within(path.join(this.root, relative), target),
        )
      )
        throw new Error('Legacy cleanup is outside the recorded output directories.');
      if (!keepInstallers.has(target)) {
        try {
          await this.removeOwnedFile(target, item.sha256);
        } catch (error) {
          warnings.push(error.message);
        }
      }
    }
    return warnings;
  }
}

function argumentsOf(values) {
  const result = {};
  for (let i = 0; i < values.length; i += 2) {
    if (!values[i]?.startsWith('--') || !values[i + 1])
      throw new Error('Expected --name value arguments.');
    result[values[i].slice(2)] = values[i + 1];
  }
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const command = process.argv[2],
      options = argumentsOf(process.argv.slice(3));
    const store = await DeliveryStore.open(
      options.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
    );
    let result;
    if (command === 'prepare')
      result = await store.prepare({
        sourceRef: options['source-ref'],
        version: options.version,
        payload: options.payload,
      });
    else if (command === 'verify') result = await store.verify(options.context);
    else if (command === 'bundle')
      result = await store.bundle(
        options.context,
        'baselines',
        options.provenance ? await readJson(options.provenance) : {},
      );
    else if (command === 'promote') result = await store.promote(options.context, options.result);
    else if (command === 'check-bundle') result = await store.checkBundle(options.directory);
    else throw new Error(`Unknown delivery command: ${command}`);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  }
}
