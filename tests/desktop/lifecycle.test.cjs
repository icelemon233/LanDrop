const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const test = require('node:test');
const { ServiceClient } = require('../../desktop/service-client.cjs');

const root = path.resolve(__dirname, '../..');
const mainFile = path.join(root, 'desktop/main.cjs');
const mainRequire = createRequire(mainFile);
const source = fs.readFileSync(mainFile, 'utf8');
const startup = source.lastIndexOf('\nmain().catch(');
assert.ok(startup > 0, 'The main-process startup boundary must be explicit.');

function fixture(context, options = {}) {
  fs.mkdirSync(path.join(root, '.local'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, '.local/exit-regression-'));
  context.after(() => {
    const resolved = fs.realpathSync(directory);
    if (!resolved.startsWith(fs.realpathSync(path.join(root, '.local')) + path.sep)) throw new Error('Unexpected fixture path');
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const calls = { status: 0, stop: 0, quit: 0, window: 0, tray: 0, menu: 0, download: 0, timer: 0, show: 0, focus: 0, session: 0 };
  let queryFails = options.queryFails || false;
  let stopFails = options.stopFails || false;
  const exitCode = options.exitCode ?? 0;
  const worker = {
    base: 'http://127.0.0.1:41421',
    closed: Boolean(options.closed),
    ready: { pid: process.pid + 1000, port: 41421, version: '1.3.0' },
    exit: Promise.resolve(exitCode),
    async call() {
      calls.status++;
      if (options.closeDuringQuery) worker.closed = true;
      if (queryFails) throw new Error('synthetic status RPC failure');
      return { phase: 'running', busy: false, closeBehavior: 'exit' };
    },
    async stop() {
      calls.stop++;
      if (stopFails) throw new Error('synthetic shutdown RPC failure');
      worker.closed = true;
      return exitCode;
    },
    async adminSession() { calls.session++; throw new Error('A closed worker cannot issue a session'); },
  };
  const forbidden = () => { throw new Error('GUI and child-process startup are forbidden in this fixture'); };
  const electron = {
    app: { isPackaged: false, getPath: () => directory, quit: () => { calls.quit++; } },
    BrowserWindow: forbidden, Tray: forbidden,
    dialog: { showMessageBox: async () => ({ response: 0 }), showErrorBox: forbidden },
  };
  const sandbox = {
    console,
    __dirname: path.dirname(mainFile),
    process: { ...process, argv: ['electron.exe', root, '--headless', '--test-data', '--state-dir', directory], env: { LOCALAPPDATA: directory } },
    setTimeout, clearTimeout, setImmediate,
    setInterval: forbidden,
    clearInterval: () => { calls.timer++; },
    require: (name) => {
      if (name === 'electron') return electron;
      if (name === 'node:child_process') return { spawn: forbidden };
      if (name === './tray-menu.cjs') return { TrayMenu: forbidden };
      return mainRequire(name);
    },
    worker,
    ownedWindow: { isDestroyed: () => false, isVisible: () => true, isMinimized: () => true, isMaximized: () => false, restore() {}, show: () => { calls.show++; }, focus: () => { calls.focus++; }, destroy: () => { calls.window++; } },
    ownedTray: { destroy: () => { calls.tray++; } },
    ownedMenu: { dispose: () => { calls.menu++; if (options.cleanupFails) throw new Error('synthetic disposed-menu error'); } },
    ownedDownload: { cancel: () => { calls.download++; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(source.slice(0, startup), sandbox, { filename: mainFile });
  vm.runInContext('service=worker;window=ownedWindow;tray=ownedTray;trayMenu=ownedMenu;', sandbox);
  fs.writeFileSync(path.join(directory, 'electron-runtime.json'), JSON.stringify({ pid: process.pid }));
  fs.writeFileSync(path.join(directory, 'maintenance.json'), JSON.stringify({ pid: process.pid }));
  fs.writeFileSync(path.join(directory, 'runtime.json'), JSON.stringify({ schema: 2, pid: worker.ready.pid, port: worker.ready.port, appVersion: worker.ready.version }));
  return {
    directory, calls, worker,
    state: () => vm.runInContext('windowState()', sandbox),
    registerDownload(item, matches = true) {
      worker.base='http://127.0.0.1:41421';
      sandbox.ownedWindow.webContents={};
      sandbox.item=item;
      sandbox.client=matches?sandbox.ownedWindow.webContents:{};
      return vm.runInContext('registerDownload(item, item, client)',sandbox);
    },
    async openFiles() {
      const messages=[];
      worker.respond=(...args)=>messages.push(args);
      await vm.runInContext("desktopCall({action:'files',id:'fixture'})",sandbox);
      return messages;
    },
    get pendingDownloads(){return vm.runInContext('downloads.size',sandbox);},
    get busyDialog(){return vm.runInContext('dialogBusy',sandbox);},
    markHidden: () => vm.runInContext('ownedWindow.isVisible = () => false', sandbox),
    restoreMode: () => vm.runInContext("argv.push('--restore-window=tray');option('--restore-window', 'normal')",sandbox),
    requestExit: () => vm.runInContext('requestExit()', sandbox),
    activate: () => vm.runInContext('activate()', sandbox),
    maintenance(action) {
      const request = { schema: 1, product: 'LanDrop', pid: process.pid, nonce: 'e689a397-e10f-423a-a9c7-887cf8f22300', action, updatedAt: new Date().toISOString() };
      fs.writeFileSync(path.join(directory, 'maintenance-request.json'), JSON.stringify(request));
      return vm.runInContext('maintenanceTick()', sandbox);
    },
    setDraft() { vm.runInContext('rendererObservation = async () => ({healthy:false,busy:false,unsaved:true})', sandbox); },
    recover() { queryFails = false; stopFails = false; },
    addDownload() { vm.runInContext('downloads.add(ownedDownload)', sandbox); },
    get closing() { return vm.runInContext('closing', sandbox); },
  };
}

test('an already-ended owned worker permits idempotent host cleanup and ordinary exit', async (context) => {
  const value = fixture(context, { closed: true, exitCode: 17, cleanupFails: true });
  assert.equal(await value.requestExit(), true);
  assert.equal(await value.requestExit(), true);
  assert.equal(value.calls.status, 0);
  assert.equal(value.calls.stop, 0);
  assert.equal(value.calls.quit, 1);
  assert.equal(value.calls.window, 1);
  assert.equal(value.calls.tray, 1);
  assert.equal(value.calls.menu, 1);
  assert.equal(fs.existsSync(path.join(value.directory, 'electron-runtime.json')), false);
  assert.equal(fs.existsSync(path.join(value.directory, 'maintenance.json')), false);
  assert.equal(fs.existsSync(path.join(value.directory, 'runtime.json')), false);
  assert.match(fs.readFileSync(path.join(value.directory, 'electron-errors.log'), 'utf8'), /17/);
});

test('ended-service cleanup preserves another instance runtime record', async (context) => {
  const value = fixture(context, { closed: true });
  const other = { schema: 2, pid: value.worker.ready.pid + 1, port: 41422, appVersion: '1.3.0' };
  const file = path.join(value.directory, 'runtime.json');
  fs.writeFileSync(file, JSON.stringify(other));
  assert.equal(await value.requestExit(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), other);
});

test('concurrent exit requests share one owned-resource cleanup', async (context) => {
  const value = fixture(context, { closed: true });
  const first = value.requestExit();
  const second = value.requestExit();
  assert.equal(first, second);
  assert.equal(await first, true);
  assert.equal(value.calls.quit, 1);
  assert.equal(value.calls.window, 1);
  assert.equal(value.calls.tray, 1);
});

test('file maintenance can acknowledge and close an already-ended worker host', async (context) => {
  const value = fixture(context, { closed: true });
  await value.maintenance('inspect');
  const status = JSON.parse(fs.readFileSync(path.join(value.directory, 'maintenance.json'), 'utf8'));
  assert.equal(status.serviceExited, true);
  assert.equal(status.healthy, false);
  assert.equal(status.unsaved, false);
  await value.maintenance('exit');
  assert.equal(value.calls.quit, 1);
});

test('file maintenance retains an unapplied draft after worker death', async (context) => {
  const value = fixture(context, { closed: true });
  value.setDraft();
  await value.maintenance('exit');
  const status = JSON.parse(fs.readFileSync(path.join(value.directory, 'maintenance.json'), 'utf8'));
  assert.equal(status.unsaved, true);
  assert.equal(value.calls.quit, 0);
  assert.equal(value.calls.window, 0);
});

test('a live worker with a failed status RPC retains transfers across repeated exit attempts', async (context) => {
  const value = fixture(context, { queryFails: true });
  value.addDownload();
  assert.equal(await value.requestExit(), false);
  assert.equal(await value.requestExit(), false);
  assert.equal(value.calls.status, 2);
  assert.equal(value.calls.stop, 0);
  assert.equal(value.calls.download, 0);
  assert.equal(value.calls.window, 0);
  assert.equal(value.calls.quit, 0);
  assert.equal(value.calls.timer, 0);
  assert.equal(value.closing, false);
});

test('a failed ordinary exit can retry when a live status query recovers', async (context) => {
  const value = fixture(context, { queryFails: true });
  assert.equal(await value.requestExit(), false);
  value.recover();
  assert.equal(await value.requestExit(), true);
  assert.equal(value.calls.stop, 1);
  assert.equal(value.calls.quit, 1);
});

test('an owned worker ending during a rejected status request still allows cleanup', async (context) => {
  const value = fixture(context, { queryFails: true, closeDuringQuery: true, exitCode: 9 });
  assert.equal(await value.requestExit(), true);
  assert.equal(value.calls.status, 1);
  assert.equal(value.calls.stop, 0);
  assert.equal(value.calls.quit, 1);
});

test('shutdown RPC failure leaves the host retryable while the worker is running', async (context) => {
  const value = fixture(context, { stopFails: true });
  assert.equal(await value.requestExit(), false);
  assert.equal(value.closing, false);
  assert.equal(value.calls.quit, 0);
  assert.equal(value.calls.timer, 0);
  value.recover();
  assert.equal(await value.requestExit(), true);
  assert.equal(value.calls.stop, 2);
  assert.equal(value.calls.quit, 1);
});

test('restoring a window after worker death does not require a replacement session', async (context) => {
  const value = fixture(context, { closed: true });
  assert.equal(await value.activate(), true);
  assert.equal(value.calls.session, 0);
  assert.equal(value.calls.show, 1);
  assert.equal(value.calls.focus, 1);
});

test('service shutdown preserves the parent pipe after a live RPC failure and supports retry', async () => {
  const value = Object.create(ServiceClient.prototype);
  let failed = true;
  let ended = 0;
  value.closed = false;
  value.exit = Promise.resolve(0);
  value.child = { stdin: { end: () => { ended++; } } };
  value.call = async () => { if (failed) throw new Error('temporary RPC failure'); value.closed = true; };
  await assert.rejects(value.stop(), /temporary RPC failure/);
  assert.equal(ended, 0);
  failed = false;
  assert.equal(await value.stop(), 0);
  assert.equal(ended, 1);
  assert.equal(await value.stop(), 0);
  assert.equal(ended, 1);
});

test('a malformed live RPC response preserves the transfer process and parent pipe', () => {
  const value = Object.create(ServiceClient.prototype);
  const events = [];
  let ended = 0;
  value.ready = { pid: 123 };
  value.child = { stdin: { end: () => { ended++; } } };
  value.emit = (event) => events.push(event);
  value.receive('synthetic malformed response');
  assert.deepEqual(events, ['protocol-error']);
  assert.equal(ended, 0);
  value.ready = null;
  value.receive('synthetic malformed startup response');
  assert.deepEqual(events.slice(1), ['protocol-error', 'startup-error']);
  assert.equal(ended, 1);
});

test('inline restore switches and a minimized invisible window keep their Windows semantics', (context) => {
  const value = fixture(context);
  value.markHidden();
  assert.equal(value.state(),'minimized');
  assert.equal(value.restoreMode(),'tray');
});
test('a second ready packet cannot silently redirect an attached session',()=>{
  const value=Object.create(ServiceClient.prototype);
  const events=[];
  value.emit=(event)=>events.push(event);
  value.receive(JSON.stringify({type:'ready',pid:111,port:45601,version:'test'}));
  value.receive(JSON.stringify({type:'ready',pid:222,port:45602,version:'other'}));
  assert.deepEqual(events,['ready','protocol-error']);
  assert.equal(value.base,'http://127.0.0.1:45601');
  assert.equal(value.ready.pid,111);
});

test('save uses a single native prompt and guards cleanup while the choice is pending', async context=>{
  const {EventEmitter}=require('node:events');
  const fixtureApp=fixture(context);
  const item=new EventEmitter();
  let options=null,blocked=0;
  item.getURL=()=> 'http://127.0.0.1:41421/download/'+ 'a'.repeat(24);
  item.getFilename=()=>path.join('ignored','合成文件.txt');
  item.setSaveDialogOptions=(value)=>{options=value;};
  item.preventDefault=()=>{blocked++;};
  fixtureApp.registerDownload(item,false);
  assert.equal(blocked,1);
  assert.equal(options,null);
  fixtureApp.registerDownload(item);
  assert.equal(options.defaultPath,'合成文件.txt');
  assert.equal(fixtureApp.pendingDownloads,1);
  assert.equal(fixtureApp.busyDialog,true);
  assert.equal(await fixtureApp.requestExit(),false);
  item.emit('updated');
  assert.equal(fixtureApp.busyDialog,false);
  assert.equal(fixtureApp.pendingDownloads,1);
  item.emit('done',null,'completed');
  assert.equal(fixtureApp.pendingDownloads,0);
  const other=new EventEmitter();
  Object.assign(other,{getURL:item.getURL,getFilename:item.getFilename,setSaveDialogOptions:item.setSaveDialogOptions});
  fixtureApp.registerDownload(other);
  other.emit('done',null,'cancelled');
  assert.equal(fixtureApp.busyDialog,false);
  assert.equal(fixtureApp.pendingDownloads,0);
});
test('file picker failure never leaves the desktop stuck in dialog mode',async context=>{
  const app = fixture(context,{queryFails:true});
  const responses=await app.openFiles();
  assert.equal(responses.length,1);
  assert.equal(app.busyDialog,false);
  app.recover();
  assert.equal(await app.requestExit(),true);
});
