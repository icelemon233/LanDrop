const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function plainTree(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('旧界面资料包含链接，已保留原件。');
    if (entry.isDirectory()) files.push(...plainTree(child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function migrateLegacyLocalStorage(dataDirectory, profile) {
  const destination = path.join(profile, 'Partitions', 'landrop-desktop', 'Local Storage', 'leveldb');
  if (fs.existsSync(destination)) return { imported: false, reason: 'existing-electron-storage' };
  const candidates = [
    path.join(dataDirectory, 'window-profile', 'EBWebView', 'Default', 'Local Storage', 'leveldb'),
    path.join(dataDirectory, 'window-profile', 'Default', 'Local Storage', 'leveldb'),
  ];
  const source = candidates.find((candidate) => fs.existsSync(candidate));
  if (!source) return { imported: false, reason: 'no-legacy-storage' };
  const base = fs.realpathSync(dataDirectory);
  const resolved = fs.realpathSync(source);
  if (!resolved.startsWith(base + path.sep)) throw new Error('旧界面资料路径无效，已保留原件。');
  const files = plainTree(source);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = path.join(path.dirname(destination), '.landrop-import-' + randomUUID());
  try {
    fs.cpSync(source, staging, { recursive: true, force: false, errorOnExist: true });
    fs.renameSync(staging, destination);
  } finally {
    if (fs.existsSync(staging)) {
      const stagedPath = fs.realpathSync(staging);
      if (!stagedPath.startsWith(fs.realpathSync(profile) + path.sep) || !path.basename(staging).startsWith('.landrop-import-')) throw new Error('界面资料暂存路径无效，已保留原件。');
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  const result = { imported: true, source: path.relative(dataDirectory, source), files: files.length };
  fs.writeFileSync(path.join(profile, 'ui-storage-import.json'), JSON.stringify(result), { mode: 0o600 });
  return result;
}

module.exports = { migrateLegacyLocalStorage };
