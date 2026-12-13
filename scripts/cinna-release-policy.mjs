import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function classifyAsset(name, product, channel) {
  const base = name.replace(/\.(?:build\.json|sha256)$/, '');
  const p = escape(product);
  let match = new RegExp(
    `^${p}-(?:v)?(\\d+\\.\\d+\\.\\d+)-(windows|android|macos|ios|linux)-(.+?)\\.(exe|zip|apk|aab|msix|msixbundle|dmg|pkg|ipa|AppImage|deb|rpm)$`,
    'i',
  ).exec(base);
  if (match) {
    const arch = match[3].replace(/-(?:setup|portable|release|debug)$/i, '');
    return {
      version: match[1],
      target: `${match[2].toLowerCase()}/${arch}/${channel}`,
      auxiliary: base !== name,
    };
  }
  match = new RegExp(`^${p}-Setup-(\\d+\\.\\d+\\.\\d+)\\.exe$`, 'i').exec(base);
  if (match)
    return { version: match[1], target: `windows/x64/${channel}`, auxiliary: base !== name };
  match = new RegExp(`^${p}-(?:v)?(\\d+\\.\\d+\\.\\d+)-(?:Source|源码)\\.zip$`, 'i').exec(base);
  if (match) return { version: match[1], target: null, auxiliary: true };
  return null;
}
export function verifiedTargets(release, product) {
  const marker = /<!-- cinna-verified-release: (.*?) -->/.exec(release.body ?? '');
  if (!marker) return [];
  try {
    const record = JSON.parse(marker[1]);
    if (
      record.schema !== 1 ||
      record.product !== product ||
      record.version !== release.tag_name.replace(/^v/, '')
    )
      return [];
    const targets = [];
    for (const [name, hash] of Object.entries(record.assets)) {
      const asset = release.assets.find((a) => a.name === name),
        info = classifyAsset(name, product, release.prerelease ? 'preview' : 'stable');
      if (!asset || asset.digest !== `sha256:${hash}` || !info || info.version !== record.version)
        return [];
      if (info.target) targets.push(info.target);
    }
    return [...new Set(targets)];
  } catch {
    return [];
  }
}
export function cleanupPlan(releases, currentId, product) {
  const current = releases.find((r) => String(r.id) === String(currentId));
  if (!current || current.draft) throw new Error('The verified release must already be published.');
  const targets = verifiedTargets(current, product);
  if (!targets.length) throw new Error('The current release has no verified target marker.');
  const previous = {};
  for (const target of targets) {
    const candidates = releases
      .filter(
        (r) => !r.draft && r.id !== current.id && verifiedTargets(r, product).includes(target),
      )
      .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
    previous[target] = candidates[0]?.id ?? null;
  }
  const deleteReleases = [],
    deleteAssets = [],
    preserved = [];
  for (const release of releases) {
    if (release.id === current.id || release.draft) continue;
    const classified = release.assets.map((asset) => ({
      asset,
      info: classifyAsset(asset.name, product, release.prerelease ? 'preview' : 'stable'),
    }));
    const obsolete = classified.filter(
      ({ info }) =>
        info?.target &&
        targets.includes(info.target) &&
        previous[info.target] !== null &&
        previous[info.target] !== release.id &&
        info.version === release.tag_name.replace(/^v/, ''),
    );
    if (!obsolete.length) continue;
    const ids = new Set(obsolete.map(({ asset }) => asset.id));
    const remaining = classified.filter(({ asset }) => !ids.has(asset.id));
    if (
      remaining.every(
        ({ info }) => info?.auxiliary && info.version === release.tag_name.replace(/^v/, ''),
      )
    )
      deleteReleases.push(release.id);
    else {
      deleteAssets.push(...obsolete.map(({ asset }) => asset.id));
      preserved.push({ id: release.id, reason: 'Other targets or unrecognized assets remain.' });
    }
  }
  return {
    deleteReleases,
    deleteAssets,
    previous,
    preserved,
    warnings: targets
      .filter((t) => previous[t] === null)
      .map(
        (t) =>
          `No earlier release has a verified marker for ${t}; historical releases were preserved.`,
      ),
  };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, current, product] = process.argv.slice(2);
  const releases = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  process.stdout.write(JSON.stringify(cleanupPlan(releases, current, product)) + '\n');
}
