function isDesktopUrl(value, base) {
  try {
    const url = new URL(value);
    return url.origin === base && url.pathname === '/desktop' && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

function isDownloadUrl(value, base) {
  try {
    const url = new URL(value);
    return url.origin === base && /^\/download\/[a-f0-9]{24}$/.test(url.pathname)
      && ['', '?received=1'].includes(url.search) && !url.hash && !url.username && !url.password;
  } catch { return false; }
}

function rendererState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (['healthy', 'busy', 'unsaved'].some((key) => typeof value[key] !== 'boolean')) return null;
  return { healthy: value.healthy, busy: value.busy, unsaved: value.unsaved };
}

module.exports = { isDesktopUrl, isDownloadUrl, rendererState };
