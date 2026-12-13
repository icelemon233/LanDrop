const { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, session, shell, Tray } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ServiceClient, workerCommand } = require('./service-client.cjs');
const { isDesktopUrl, isDownloadUrl, rendererState } = require('./security.cjs');
const { TrayMenu } = require('./tray-menu.cjs');
const { migrateLegacyLocalStorage } = require('./profile-migration.cjs');
const { version } = require('../landrop/version.json');
const colors = require('../landrop/ui_theme.json');
const contract = require('../landrop/window_shell.json');

const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(app.isPackaged ? 1 : 2);
function option(name, fallback) {
  const inline = argv.find((value) => value.startsWith(name + '='));
  if (inline !== undefined) return inline.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index < 0 ? fallback : argv[index + 1];
}
const testData = argv.includes('--test-data');
const dailyDataDirectory = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'LanDrop');
const dataDirectory = path.resolve(option('--state-dir', dailyDataDirectory));
const headless = argv.includes('--headless') || option('--self-test') !== undefined;
const checkRunning = argv.includes('--check-running');
const prepareUpgrade = argv.includes('--prepare-upgrade') || argv.includes('--request-exit');
const loopback = argv.includes('--qa-loopback');
const profile = path.join(dataDirectory, 'electron-profile');
const runtimeFile = path.join(dataDirectory, 'electron-runtime.json');
const maintenanceFile = path.join(dataDirectory, 'maintenance.json');
const port = Number(option('--port', '41421'));
let service;
let window;
let tray;
let trayMenu;
let closing = false;
let exitRequest = null;
let dialogBusy = false;
let lastRenderer = { healthy: false, busy: true, unsaved: false };
let status = null;
let timer;
let maintenanceBusy = false;
let acceptedNonce = '';
let themeMode = 'auto';
let maintenancePending = false;
let rendererGone = false;
let observationBusy = false;
const downloads = new Set();
const iconPath = app.isPackaged ? path.join(process.resourcesPath, 'app.ico') : path.join(root, 'resources', 'app.ico');
function sharedPaths() {
  const values = [];
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (['--state-dir', '--port', '--restore-window', '--self-test'].includes(value)) { index++; continue; }
    if (value === '--share') { if (argv[index + 1]) values.push(path.resolve(argv[++index])); continue; }
    if (!value.startsWith('--')) values.push(path.resolve(value));
  }
  return values.slice(0, 100);
}

function readJson(file, fallback = null) {
  try {
    if (fs.statSync(file).size > 65536) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return fallback; }
}

function writeJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  try { fs.renameSync(temporary, file); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function reportError(error) {
  const message = error instanceof Error ? error.message : String(error);
  fs.appendFileSync(path.join(dataDirectory, 'electron-errors.log'), `${new Date().toISOString()} ${message}\n`);
  if (!headless && !closing) dialog.showErrorBox('LanDrop', message);
}

function trusted(event) {
  return window && !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame && isDesktopUrl(event.senderFrame.url, service.base);
}

function windowState() {
  if (!window || window.isDestroyed()) return 'headless';
  if (window.isMinimized()) return 'minimized';
  if (!window.isVisible()) return 'tray';
  return window.isMaximized() ? 'maximized' : 'normal';
}

function theme(mode) {
  themeMode = mode;
  const source = mode === 'auto' ? 'system' : mode;
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
  if (!window || window.isDestroyed()) return;
  const palette = colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
  window.setBackgroundColor(palette.canvas);
  window.setTitleBarOverlay({ color: palette.canvas, symbolColor: palette.ink, height: contract.titlebar.height });
}

async function hostState() {
  if (!service || service.closed) return;
  await service.call('host-state', { ready: headless || Boolean(window && !window.isDestroyed()), trayAvailable: Boolean(tray), dialogBusy });
}

async function qaConnection() {
  if (!argv.includes('--qa-connection')) return;
  const response = await service.fetch('/api/state');
  const state = await response.json();
  const phone = new URL(state.pairUrl);
  if (!response.ok || state.role !== 'admin' || phone.origin !== service.base || phone.pathname !== '/' || !phone.hash.startsWith('#pair=')) throw new Error('隔离手机会话准备失败。');
  writeJson(path.join(dataDirectory, 'qa-connection.json'), { schema: 1, product: 'LanDrop', version, pid: process.pid, phoneUrl: state.pairUrl });
}

async function activate() {
  if (!window || window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (service.closed) return true;
  try {
    const cookie = await service.adminSession();
    await window.webContents.session.cookies.set({ url: service.base, name: 'landrop', value: cookie, httpOnly: true, sameSite: 'strict', path: '/' });
  } catch (error) {
    if (service.closed) return true;
    throw error;
  }
  if (rendererGone) { await window.loadURL(service.base + '/desktop'); rendererGone = false; }
  await window.webContents.executeJavaScript("document.dispatchEvent(new Event('visibilitychange'))");
  return true;
}

async function writeQaObservation() {
  if (!testData || observationBusy || !window || window.isDestroyed()) return;
  observationBusy = true;
  try {
    const page = await window.webContents.executeJavaScript(`({phase:document.body.dataset.connectionPhase,role:document.body.dataset.role,theme:document.documentElement.dataset.theme,host:document.body.dataset.desktopHost,overflow:document.documentElement.scrollWidth>innerWidth,width:innerWidth,height:innerHeight,titlebarHeight:document.querySelector('.desktop-titlebar')?.getBoundingClientRect().height})`);
    writeJson(path.join(dataDirectory, 'desktop-observation.json'), { ...page, version, native: { framework: 'Electron', electron: process.versions.electron, trayAvailable: Boolean(tray), trayType: trayMenu ? 'Electron.CinnaTrayMenu' : null, bounds: window.getBounds(), zoomFactor: window.webContents.getZoomFactor(), windowState: windowState() } });
  } finally { observationBusy = false; }
}

async function rendererObservation() {
  if (headless) return { healthy: true, busy: false, unsaved: false };
  if (!window || window.isDestroyed() || !isDesktopUrl(window.webContents.getURL(), service.base)) return { healthy: false, busy: true, unsaved: true };
  try {
    const value = await window.webContents.executeJavaScript("typeof window.__cinnaMaintenanceState === 'function' ? window.__cinnaMaintenanceState() : null");
    return rendererState(value) || { healthy: false, busy: true, unsaved: true };
  } catch { return { healthy: false, busy: true, unsaved: true }; }
}

async function observation() {
  let serviceExited = service.closed;
  if (!serviceExited) {
    try { status = await service.call('status'); }
    catch (error) {
      if (!service.closed) throw error;
      serviceExited = true;
    }
  }
  lastRenderer = await rendererObservation();
  return {
    busy: (!serviceExited && status.busy) || dialogBusy || downloads.size > 0 || lastRenderer.busy,
    unsaved: lastRenderer.unsaved,
    healthy: !serviceExited && status.phase === 'running' && lastRenderer.healthy,
    serviceExited,
    windowState: windowState(),
  };
}

function requestExit(options) {
  if (!exitRequest) exitRequest = performExit(options).finally(() => { exitRequest = null; });
  return exitRequest;
}

async function performExit({ maintenance = false, confirmed = false } = {}) {
  if (closing) return true;
  if (dialogBusy) return false;
  try {
    const current = !confirmed || maintenance ? await observation() : { busy: false, unsaved: false, healthy: true };
    if (maintenance && (current.busy || current.unsaved || !current.healthy && !current.serviceExited)) return false;
    if (!confirmed && (current.busy || current.unsaved)) {
      const result = await dialog.showMessageBox(window, {
        type: 'question', title: '退出 LanDrop', buttons: ['继续使用', '退出应用'], defaultId: 0, cancelId: 0,
        message: current.unsaved ? '还有未应用的输入。' : '当前有正在进行的任务。',
        detail: '退出会停止未完成的传输。已经保存的文件和共享设置会保留。',
      });
      if (result.response !== 1) return false;
    }
    closing = true;
    let code;
    try { code = service.closed ? await service.exit : await service.stop(); }
    catch (error) {
      if (!service.closed) throw error;
      code = await service.exit;
    }
    if (!service.closed) throw new Error('文件传输后台的退出尚未确认，请稍后重试。');
    if (code !== 0) {
      try { reportError(new Error(`文件传输后台已经结束，退出码 ${code ?? '未知'}。`)); }
      catch { /* A read-only diagnostics directory does not keep an ended service alive. */ }
    }
  } catch (error) {
    closing = false;
    reportError(error);
    return false;
  }
  clearInterval(timer);
  const cleanup = [
    ...Array.from(downloads, (download) => () => download.cancel()),
    () => trayMenu?.dispose(),
    () => tray?.destroy(),
    () => { if (window && !window.isDestroyed()) window.destroy(); },
    () => {
      const file = path.join(dataDirectory, 'runtime.json');
      const runtime = readJson(file);
      if (service.ready && runtime?.schema === 2 && runtime.pid === service.ready.pid && runtime.port === service.ready.port && runtime.appVersion === service.ready.version) fs.unlinkSync(file);
    },
    ...[runtimeFile, maintenanceFile, path.join(dataDirectory, 'qa-connection.json')].map((file) => () => {
      if (readJson(file)?.pid === process.pid) fs.unlinkSync(file);
    }),
  ];
  for (const operation of cleanup) {
    try { operation(); }
    catch (error) {
      try { reportError(error); }
      catch { /* Electron also releases owned UI resources during application exit. */ }
    }
  }
  app.quit();
  return true;
}

async function desktopCall(message) {
  let result;
  try {
    if (message.action === 'files' || message.action === 'folder') {
      if (dialogBusy) throw new Error('请先完成当前的文件选择。');
      dialogBusy = true;
      try {
        await hostState();
        const selected = await dialog.showOpenDialog(window, {
          title: message.action === 'files' ? '添加共享文件' : '添加安装包文件夹',
          properties: message.action === 'files' ? ['openFile', 'multiSelections', 'dontAddToRecent'] : ['openDirectory', 'dontAddToRecent'],
        });
        result = message.action === 'files' ? selected.filePaths : selected.filePaths[0] || '';
      } finally { dialogBusy = false; await hostState(); }
    } else if (message.action === 'open-inbox') {
      const error = await shell.openPath(path.join(dataDirectory, '收到的文件'));
      if (error) throw new Error(error);
      result = true;
    } else if (message.action === 'activate') result = await activate();
    else if (message.action === 'theme') {
      const mode = message.params?.mode;
      if (!['auto', 'light', 'dark'].includes(mode)) throw new Error('主题设置无效。');
      theme(mode);
      result = true;
    } else if (message.action === 'shutdown') {
      service.respond(message.id, true);
      // The authenticated UI has already confirmed this action before its HTTP request.
      setImmediate(() => { void requestExit({ confirmed: true }); });
      return;
    }
    service.respond(message.id, result);
  } catch (error) { if (!service.closed) service.respond(message.id, null, error); }
}

async function createTray() {
  try {
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) throw new Error('托盘图标资源缺失。');
    tray = new Tray(image);
    tray.setToolTip('LanDrop');
    trayMenu = new TrayMenu({
      items: [
        { id: 'show', label: '打开 LanDrop', icon: 'app-window', click: activate },
        { id: 'settings', label: '设置', icon: 'settings', click: async () => { await activate(); await window.webContents.executeJavaScript("document.querySelector('[data-action=\"view\"][data-view=\"settings\"]')?.click()"); } },
        {},
        { id: 'exit', label: '退出应用', icon: 'power', click: () => requestExit() },
      ],
      restoreFocus: () => { if (window?.isVisible()) window.focus(); },
      reportError,
    });
    await trayMenu.ready;
    tray.on('click', () => { void activate().catch(reportError); });
    tray.on('double-click', () => { void activate().catch(reportError); });
    tray.on('right-click', (_event, bounds) => { void trayMenu.popup(bounds).catch(reportError); });
  } catch (error) {
    trayMenu?.dispose();
    tray?.destroy();
    trayMenu = null;
    tray = null;
    reportError(error);
  }
}

function registerDownload(event, download, contents) {
  if (!window || window.isDestroyed() || contents !== window.webContents ||
      !isDownloadUrl(download.getURL(), service.base) || dialogBusy || closing) {
    event.preventDefault();
    return;
  }
  // Electron takes the dialog options synchronously in will-download. A separate
  // async picker can otherwise race the native Save As prompt.
  try {
    download.setSaveDialogOptions({
      title: '保存文件',
      defaultPath: path.basename(download.getFilename()),
      properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
    });
  } catch (error) {
    event.preventDefault();
    reportError(error);
    return;
  }
  downloads.add(download);
  dialogBusy = true;
  let picking = true;
  const selected = () => {
    if (!picking) return;
    picking = false;
    dialogBusy = false;
    void hostState().catch(reportError);
  };
  download.once('updated', selected);
  download.once('done', (_event, state) => {
    downloads.delete(download);
    selected();
    if (state === 'interrupted' && !closing) reportError(new Error('下载中断，文件未完整保存。'));
  });
  void hostState().catch(reportError);
}

async function createWindow() {
  try { migrateLegacyLocalStorage(dataDirectory, profile); }
  catch (error) { fs.appendFileSync(path.join(dataDirectory, 'electron-errors.log'), `${new Date().toISOString()} UI preference import ${error.message}\n`); }
  const palette = colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
  const browserSession = session.fromPartition('persist:landrop-desktop');
  window = new BrowserWindow({
    title: testData ? 'LanDrop · UI QA' : 'LanDrop', width: 1180, height: 780, minWidth: 800, minHeight: 600,
    show: false, backgroundColor: palette.canvas, icon: iconPath,
    titleBarStyle: 'hidden', titleBarOverlay: { color: palette.canvas, symbolColor: palette.ink, height: contract.titlebar.height },
    webPreferences: { session: browserSession, preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false },
  });
  window.setMenu(null);
  window.webContents.on('page-title-updated', (event) => { event.preventDefault(); window.setTitle(testData ? 'LanDrop · UI QA' : 'LanDrop'); });
  browserSession.webRequest.onBeforeSendHeaders({ urls: [service.base + '/*'] }, (details, callback) => {
    const headers = { ...details.requestHeaders };
    delete headers['X-LanDrop-Desktop'];
    if (window && !window.isDestroyed() && details.webContentsId === window.webContents.id) headers['X-LanDrop-Desktop'] = service.secret;
    callback({ requestHeaders: headers });
  });
  browserSession.setPermissionRequestHandler((contents, permission, callback) => callback(contents === window.webContents && permission === 'clipboard-sanitized-write' && isDesktopUrl(contents.getURL(), service.base)));
  browserSession.setPermissionCheckHandler((contents, permission) => contents === window.webContents && permission === 'clipboard-sanitized-write' && isDesktopUrl(contents.getURL(), service.base));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!isDesktopUrl(url, service.base)) event.preventDefault(); });
  window.webContents.on('will-redirect', (event, url) => { if (!isDesktopUrl(url, service.base)) event.preventDefault(); });
  browserSession.on('will-download', registerDownload);
  window.on('close', (event) => {
    if (closing) return;
    event.preventDefault();
    if (dialogBusy) return;
    if (service.closed) { void requestExit().catch(reportError); return; }
    void service.call('status').then(async (current) => {
      status = current;
      if (current.closeBehavior === 'tray') {
        if (tray) {
          window.hide();
          if (!current.trayNoticeSeen && !testData) {
            tray.displayBalloon({ title: 'LanDrop 已进入托盘', content: '连接和传输继续进行。点击托盘图标重新打开窗口。' });
            await service.call('notice-seen');
          }
        } else window.minimize();
      } else await requestExit();
    }).catch((error) => {
      if (service.closed) void requestExit().catch(reportError);
      else reportError(error);
    });
  });
  window.webContents.on('did-fail-load', (_event, code, description) => { if (code !== -3) reportError(new Error(`桌面页面加载失败 ${description}`)); });
  window.webContents.on('render-process-gone', () => { rendererGone = true; lastRenderer = { healthy: false, busy: true, unsaved: true }; reportError(new Error('界面进程已停止，文件传输后台保留运行。请重新打开窗口。')); });
  const cookie = await service.adminSession();
  await browserSession.cookies.set({ url: service.base, name: 'landrop', value: cookie, httpOnly: true, sameSite: 'strict', path: '/' });
  const qa = testData ? readJson(path.join(dataDirectory, 'qa-window.json'), {}) : {};
  const targetView = ['shared', 'received', 'activity', 'settings'].includes(qa.view) ? `?view=${qa.view}` : '';
  // Register the real tray and window before the renderer requests its initial snapshot.
  await hostState();
  await window.loadURL(service.base + '/desktop' + targetView);
  theme(status.theme);
  const restore = option('--restore-window', 'normal');
  if (!(testData && (qa.hidden || argv.includes('--qa-hidden') || argv.includes('--ui-qa-hidden'))) && (restore !== 'tray' || !tray || tray.isDestroyed())) {
    if (restore === 'maximized') window.maximize();
    window.show();
    if (restore === 'minimized') window.minimize();
  }
}

async function maintenanceTick() {
  if (maintenanceBusy || closing || !service?.ready) return;
  maintenanceBusy = true;
  try {
    const request = readJson(path.join(dataDirectory, 'maintenance-request.json'));
    const valid = request?.schema === 1 && request.product === 'LanDrop' && request.pid === process.pid
      && /^[a-f0-9-]{36}$/i.test(request.nonce || '') && ['inspect', 'exit'].includes(request.action)
      && Math.abs(Date.now() - Date.parse(request.updatedAt)) <= 30000;
    if (!valid) { if (maintenancePending) { acceptedNonce = ''; maintenancePending = false; if (!service.closed) await service.call('maintenance', { pending: false }); } return; }
    let current = await observation();
    if (request.action === 'exit' && current.healthy && !current.busy && !current.unsaved && !service.closed) {
      await service.call('maintenance', { pending: true });
      maintenancePending = true;
      current = await observation();
    }
    if (maintenancePending && (request.action !== 'exit' || !current.healthy || current.busy || current.unsaved)) {
      if (!service.closed) await service.call('maintenance', { pending: false });
      maintenancePending = false;
    }
    writeJson(maintenanceFile, { ...current, schema: 1, product: 'LanDrop', version, pid: process.pid, executable: process.execPath, updatedAt: new Date().toISOString(), requestNonce: request.nonce });
    if (request.action === 'exit' && (current.healthy || current.serviceExited) && !current.busy && !current.unsaved && acceptedNonce !== request.nonce) {
      acceptedNonce = request.nonce;
      await requestExit({ maintenance: true, confirmed: true });
    }
  } catch (error) { fs.appendFileSync(path.join(dataDirectory, 'electron-errors.log'), `${new Date().toISOString()} maintenance ${error.message}\n`); }
  finally { maintenanceBusy = false; }
}

async function controlLegacy() {
  const command = workerCommand(root, app.isPackaged);
  return new Promise((resolve, reject) => {
    const child = spawn(command.executable, [...command.args, '--state-dir', dataDirectory, prepareUpgrade ? '--prepare-upgrade' : '--check-running'], { cwd: app.isPackaged ? process.resourcesPath : root, windowsHide: true, stdio: 'ignore', env: { ...process.env, PYTHONUTF8: '1' } });
    child.once('error', reject);
    child.once('close', resolve);
  });
}

async function startService(approveUpgrade = argv.includes('--approve-upgrade')) {
  service = new ServiceClient({ root, dataDirectory, packaged: app.isPackaged, port, testData, loopback, approveUpgrade });
  service.on('desktop-call', (message) => { void desktopCall(message).catch(reportError); });
  service.on('protocol-error', reportError);
  service.on('closed', () => { if (!closing && service.ready) reportError(new Error('文件传输后台已停止，请重新打开 LanDrop。')); });
  try { await service.start(); }
  catch (error) {
    if (error.code !== 'legacy-running' || headless) throw error;
    const result = await dialog.showMessageBox({ type: 'question', title: '更新 LanDrop', buttons: ['继续使用现有版本', '正常退出并打开新版'], defaultId: 0, cancelId: 0, message: '已有 LanDrop 实例正在运行。', detail: '继续后会正常退出旧版。已经保存的文件和共享设置会保留。' });
    if (result.response !== 1) return false;
    await service.exit;
    return startService(true);
  }
  status = await service.call('status');
  theme(status.theme);
  writeJson(runtimeFile, { schema: 1, product: 'LanDrop', version, pid: process.pid, workerPid: service.child.pid, executable: process.execPath, stateDirectory: dataDirectory });
  return true;
}

async function main() {
  if (argv.includes('--version')) { console.log(version); app.exit(0); return; }
  if (!Number.isInteger(port) || port < 0 || port > 65535 || loopback && !testData || headless && !testData && !checkRunning && !prepareUpgrade) throw new Error('启动参数无效。无窗口验证需要独立的 --test-data 和 --state-dir。');
  if (testData) {
    const selected = option('--state-dir');
    if (!selected || !path.isAbsolute(selected)) throw new Error('测试模式需要独立的绝对 --state-dir。');
    const overlaps = (base, candidate) => {
      const relative = path.relative(base, candidate);
      return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
    };
    if (overlaps(dataDirectory, dailyDataDirectory) || overlaps(dailyDataDirectory, dataDirectory))
      throw new Error('测试模式需要与日常资料分开的目录。');
    for (let cursor = dataDirectory; cursor !== path.dirname(cursor); cursor = path.dirname(cursor))
      if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw new Error('测试模式不能使用链接目录。');
  }
  if (argv.includes('--qa-connection') && !(headless && testData && loopback)) throw new Error('手机会话验证需要无窗口、隔离资料和回环监听。');
  fs.mkdirSync(dataDirectory, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setAppUserModelId(testData ? 'Cinna.LanDrop.QA' : 'Cinna.LanDrop');
  if (!app.requestSingleInstanceLock({ intent: checkRunning ? 'check' : prepareUpgrade ? 'exit' : 'activate', shares: sharedPaths() })) {
    if (prepareUpgrade) {
      const previous = readJson(runtimeFile);
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline && readJson(runtimeFile)?.pid === previous?.pid) await new Promise((resolve) => setTimeout(resolve, 100));
      app.exit(readJson(runtimeFile)?.pid === previous?.pid ? 10 : 0);
    } else app.exit(checkRunning ? 10 : 0);
    return;
  }
  const queued = [];
  let initialized = false;
  let nextActivation = Promise.resolve();
  const dispatch = (data) => {
    if (data?.intent === 'check') return;
    if (!initialized) { queued.push(data); return; }
    nextActivation = nextActivation.then(async () => {
      if (closing) return;
      if (data?.intent === 'exit') { await requestExit({ maintenance: true, confirmed: true }); return; }
      if (Array.isArray(data?.shares) && data.shares.length) await service.call('share', { paths: data.shares });
      await activate();
    }).catch(reportError);
  };
  app.on('second-instance', (_event, _args, _directory, data) => dispatch(data));
  await app.whenReady();
  if (checkRunning || prepareUpgrade) { app.exit(await controlLegacy()); return; }
  if (!await startService()) { app.quit(); return; }
  if (sharedPaths().length) await service.call('share', { paths: sharedPaths() });
  ipcMain.handle('landrop:context', (event) => { if (!trusted(event)) throw new Error('不允许此页面访问桌面上下文。'); return { product: 'LanDrop', version, platform: 'electron' }; });
  ipcMain.on('landrop:renderer-state', (event, value) => { if (trusted(event)) { const validated = rendererState(value); if (validated) { lastRenderer = validated; if (validated.healthy) void writeQaObservation().catch(reportError); } } });
  nativeTheme.on('updated', () => { if (window) theme(themeMode); });
  if (!headless) { await createTray(); await createWindow(); }
  else await hostState();
  await qaConnection();
  initialized = true;
  for (const data of queued.splice(0)) dispatch(data);
  timer = setInterval(() => { void maintenanceTick(); }, 400);
  app.on('before-quit', (event) => { if (!closing) { event.preventDefault(); void requestExit().catch(reportError); } });
  app.on('activate', () => { void activate().catch(reportError); });
  app.on('window-all-closed', () => { /* The explicit lifecycle owns worker shutdown. */ });
  if (option('--self-test') !== undefined) {
    const report = option('--self-test');
    if (!report) throw new Error('验证需要报告文件路径。');
    const { runServiceScenario } = require('../tests/integration/service-scenario.cjs');
    const result = await runServiceScenario(service, dataDirectory);
    const workerExitCode = await service.stop();
    if (workerExitCode !== 0) throw new Error('验证后台未正常结束。');
    writeJson(path.resolve(report), { ...result, version, electron: process.versions.electron, packaged: app.isPackaged, endedServiceExit: true, workerExitCode });
    await requestExit();
  }
}

main().catch(async (error) => {
  try { reportError(error); if (service && !service.closed) await service.stop(); }
  finally { app.exit(1); }
});
