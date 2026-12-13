import { feedback, setSound, soundEnabled } from './cinna/feedback.js';
import { ApiError, checkDownload, request } from './api.js';
import { SessionController } from './session.js';
import { UploadQueue } from './features/uploads.js';
import { Preferences } from './ui/preferences.js';
import { Dialogs } from './ui/dialog.js';
import { View } from './ui/view.js';
import { homeTarget, resolveView, type ViewName } from './ui/navigation.js';
import { element, escape as e, copy } from './ui/dom.js';
import { icon } from './icons.js';
import { trackInputModality } from './ui/focus.js';
import { Selects } from './ui/select.js';

const disposeFocus = trackInputModality();
if (document.body.dataset.desktopHost === 'electron') {
  const titlebar = document.createElement('header');
  titlebar.className = 'desktop-titlebar';
  titlebar.innerHTML = '<img class="brand-day" src="/assets/favicon-32.png" srcset="/assets/favicon-32.png 1x, /assets/cinna-icon.png 2x" alt="" /><img class="brand-night" src="/assets/favicon-dark-32.png" srcset="/assets/favicon-dark-32.png 1x, /assets/cinna-icon-dark.png 2x" alt="" /><span>LanDrop</span>';
  document.body.prepend(titlebar);
}

const credentials = new URLSearchParams(location.hash.slice(1));
const desktopClient = document.body.dataset.client === 'desktop' || credentials.has('admin');
const busy = new Set<string>();
let toastTimer = 0,
  pollTimer = 0,
  paused = false,
  nativeTheme = '',
  folderDraft = '',
  preferenceWrites = 0;
const preferences = new Preferences(() => render());
const view = new View(preferences);
const dialogs = new Dialogs();
let zoomSource: HTMLElement | undefined;

function expandPairCode(button: HTMLElement): void {
  if (preferences.private || session.connection.phase !== 'connected' ||
      session.connection.snapshot?.role !== 'admin' || !button.isConnected) return;
  const source = button.querySelector<HTMLImageElement>('img');
  if (!source) return;
  feedback('card');
  zoomSource=button;
  dialogs.open('扫码连接', '<button type="button" class="pair-zoom" aria-label="收起二维码" title="收起二维码" data-action="close-dialog"></button>');
  const large=element('.pair-zoom');
  large.append(source.cloneNode(false));
  const dialog=element<HTMLDialogElement>('#dialog');
  dialog.addEventListener('close', () => {
    large.remove();
    if(zoomSource===button)zoomSource=undefined;
  }, {once:true});
}
const selects = new Selects((select, value) => {
  void changeSelect(select, value).catch(report);
});
const session = new SessionController(() => render(), undefined, desktopClient);
const transferPanel=element('#transfers');
const newQueue = () => new UploadQueue(transferPanel, () => session.invalidate(), toast);
let uploads = newQueue();
let revoked = false;
function maintenanceState(): { healthy: boolean; busy: boolean; unsaved: boolean } {
  const snapshot = session.connection.snapshot;
  const name = document.querySelector<HTMLInputElement>('#settings-page #computer-display-name');
  return {
    healthy: session.connection.phase === 'connected' && snapshot?.role === 'admin',
    busy:
      busy.size > 0 ||
      preferenceWrites > 0 ||
      uploads.tasks.some((task) => !['done', 'failed', 'cancelled'].includes(task.phase)),
    unsaved: Boolean(
      document.querySelector('dialog[open] form') || (name && name.value !== snapshot?.computer),
    ),
  };
}
Object.defineProperty(window, '__cinnaMaintenanceState', { value: maintenanceState });
function reportDesktopState(): void {
  window.lanDropDesktop?.reportState(maintenanceState());
}

function toast(message: string, error = false): void {
  clearTimeout(toastTimer);
  const node = element('#toast');
  node.innerHTML = `${icon(error ? 'help' : 'check')}<span>${e(message)}</span>`;
  node.className = `toast visible ${error ? 'error' : ''}`;
  toastTimer = window.setTimeout(() => {
    node.className = 'toast';
  }, 6000);
}
const report = (error: unknown): void =>
  toast(error instanceof Error ? error.message : '操作失败，请重试。', true);
function render(): void {
  document.body.dataset.connectionPhase = session.connection.phase;
  document.body.dataset.role = session.connection.snapshot?.role ?? '';
  const state=session.connection.snapshot;
  if (!state && session.connection.phase==='unauthorized' && !revoked) {
    revoked=true;
    uploads.revoke();
    clearTimeout(toastTimer);
    element('#toast').replaceChildren();
    element('#toast').className='toast';
    if(element<HTMLDialogElement>('#dialog').open) dialogs.close();
  }
  view.render(session.connection);
  if (zoomSource && (!zoomSource.isConnected || preferences.private ||
      state?.role !== 'admin' || session.connection.phase!=='connected')) {
    const zoom=document.querySelector('#dialog .pair-zoom');
    if(zoom) {
      zoom.remove();
      dialogs.close();
    }
    zoomSource=undefined;
  }
  if (state) {
    if(revoked){ uploads=newQueue(); revoked=false; }
    const anchor=element('#drop-zone');
    if(view.view==='home' && state.role==='admin'){
      const slot=element('#home-transfers');
      if(transferPanel.parentElement!==slot)slot.append(transferPanel);
    }else if (anchor.nextElementSibling !== transferPanel) anchor.after(transferPanel);
  }
  transferPanel.hidden=!state || view.view==='settings' || view.view==='devices';
  selects.refresh();
  if (
    state?.desktop &&
    session.connection.phase === 'connected' &&
    nativeTheme !== `${preferences.theme}|${preferences.resolved}`
  ) {
    nativeTheme = `${preferences.theme}|${preferences.resolved}`;
    void request('/api/admin/window-theme', { mode: preferences.theme }).catch(() => {
      nativeTheme = '';
    });
  }
  if (busy.has('native-picker'))
    document
      .querySelectorAll<HTMLButtonElement>('[data-action="add-files"],[data-action="pick-folder"]')
      .forEach((button) => {
        button.disabled = true;
      });
  document.title = `LanDrop${session.connection.snapshot?.role === 'admin' ? ' · 电脑端' : session.connection.snapshot ? ' · 手机端' : ''}`;
  reportDesktopState();
}
async function run(key: string, operation: () => Promise<void>): Promise<void> {
  if (busy.has(key)) {
    toast('这项操作正在处理，请稍候。');
    return;
  }
  busy.add(key);
  render();
  try {
    await operation();
  } finally {
    busy.delete(key);
    render();
  }
}
function connected(): void {
  if (session.connection.phase !== 'connected')
    throw new ApiError('连接尚未恢复，请检查电脑程序和 Wi-Fi。', 0);
}
let homeOrigin: ViewName = 'home';
function route(): void {
  const previous=view.view;
  view.pairing=false;
  const value = new URLSearchParams(location.search).get('view');
  const admin = session.connection.snapshot?.role === 'admin';
  view.view = resolveView(value, admin);
  // Record every departure, including Enter on a card that already has focus.
  if (admin && previous === 'home' && view.view !== 'home') homeOrigin = view.view;
  view.query = '';
  view.filter = 'all';
  const search = document.querySelector<HTMLInputElement>('#search-input');
  if (search) search.value = '';
  render();
  const grid=document.querySelector<HTMLElement>('#content-grid');
  if (!grid) return;
  grid.scrollTop=0;
  if (admin && view.view === 'home' && previous !== 'home') {
    const target = document.querySelector<HTMLElement>(homeTarget(homeOrigin));
    (target ?? element('#welcome')).focus({ preventScroll: true });
  }
  if (session.connection.snapshot?.role==='phone') {
    window.scrollTo(0,0);
    if(previous==='settings' && view.view==='shared') document.querySelector<HTMLElement>('.phone-settings')?.focus({preventScroll:true});
  }
}
function chooseView(next: string | undefined): void {
  if (
    next !== resolveView(next, session.connection.snapshot?.role === 'admin')
  )
    return;
  const returnFromSettings=session.connection.snapshot?.role==='phone' && view.view==='settings' && next==='shared';
  const url = new URL(location.href);
  if (next === 'home'|| (next==='shared'&&session.connection.snapshot?.role==='phone')) url.searchParams.delete('view');
  else url.searchParams.set('view', next!);
  if (location.pathname + location.search !== url.pathname + url.search)
    history.pushState(null, '', url.pathname + url.search);

  route();
  if (returnFromSettings || next === 'home') return;
  const heading = element(
    session.connection.snapshot?.role === 'phone' ? '#mobile-page-title' : '#page-title',
  );
  heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
}
function schedulePoll(): void {
  clearTimeout(pollTimer);
  if (!paused && ['connected', 'reconnecting'].includes(session.connection.phase))
    pollTimer = window.setTimeout(
      () => {
        void session.refresh().finally(schedulePoll);
      },
      document.hidden ? 8000 : 3000,
    );
}
async function start(): Promise<void> {
  await session.connect(async (signal) => {
    const values = new URLSearchParams(location.hash.slice(1));
    const admin = values.get('admin'),
      pair = values.get('pair');
    try {
      if (admin || pair)
        await request('/api/session', { role: admin ? 'admin' : 'phone', token: admin ?? pair }, { signal });
    } finally {
      if (admin || pair) history.replaceState(null, '', location.pathname + location.search);
    }
  });
  route();
  schedulePoll();
}
function help(): void {
  dialogs.open(
    '使用帮助',
    `<div class="help-content"><h3>电脑发送到手机</h3><p>添加文件，或选择项目的安装包输出文件夹。手机扫描二维码，在浏览器中打开链接后下载。APK 下载后可在文件管理器中打开安装；AAB 不能直接安装。</p><h3>手机发送到电脑</h3><p>选择「发送文件到电脑」。看到「已保存到电脑」后，在电脑的「收到的文件」中查看。单个上传文件最大 8&nbsp;GB，同名文件会自动另存。</p><h3>扫码打不开</h3><ol><li>手机和电脑连接同一个 Wi-Fi；电脑用网线连接同一台路由器也可以。</li><li>在系统浏览器中打开链接。微信中可通过菜单选择「在浏览器打开」。</li><li>检查 Windows 防火墙是否允许 LanDrop 通过你信任的专用网络。</li><li>检查 VPN、访客 Wi-Fi 和路由器的设备隔离。有多个网卡时可切换二维码下面的地址。</li></ol><h3>保存与退出</h3><p>最小化后保留在任务栏。关闭窗口默认进入托盘，连接和传输继续，可在设置中改为「关闭时退出」。托盘菜单可以重新打开或退出；托盘不可用时会保留在任务栏。选择「立即退出」会停止连接。关闭手机网页不会退出电脑端。移除共享不会删除原文件；拖入的文件会复制到电脑的待发送目录。</p><p class="help-note">传输使用局域网 HTTP，适合信任的家庭或开发网络。二维码包含临时连接凭据，需要撤销访问时选择「重置连接」。</p></div><div class="dialog-actions"><button class="button primary" data-action="close-dialog">关闭帮助</button></div>`,
  );
}
function folderDialog(): void {
  const generation = dialogs.open(
    '添加安装包文件夹',
    `<p class="dialog-copy">选择项目的输出目录，例如 app/build/outputs/apk。新的安装包写入完成后会自动显示。</p><button class="button primary full-width" data-action="pick-folder">${icon('folder')}浏览电脑文件夹</button><div class="dialog-or">或输入完整路径</div><form id="folder-form"><label class="field-label" for="folder-path">文件夹路径</label><input class="path-input" id="folder-path" value="${e(folderDraft)}" placeholder="例如 D:/Projects/MyApp/app/build/outputs/apk" required autocomplete="off" /><div class="dialog-actions"><button type="button" class="button secondary" data-action="close-dialog">取消</button><button class="button primary" type="submit">添加文件夹</button></div></form>`,
  );
  const input = element<HTMLInputElement>('#folder-path');
  element('#folder-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const path = input.value;
    dialogs.pending(generation, true);
    void run('folder-write', async () => {
      try {
        await request('/api/admin/add-folder', { path });
        await session.invalidate();
        folderDraft = '';
        dialogs.close(generation);
        toast('共享文件夹已添加。');
      } catch (error) {
        dialogs.error(generation, error);
      } finally {
        dialogs.pending(generation, false);
      }
    });
  });
}
async function action(button: HTMLElement): Promise<void> {
  const name = button.dataset.action,
    identifier = button.dataset.id ?? '';
  if (name === 'zoom-qr') return expandPairCode(button);
  if (name === 'close-dialog') {
    dialogs.close();
    return;
  }
  if (name === 'confirm-dialog') return dialogs.accept();
  if (name === 'help') return help();
  if (name === 'toggle-pair') {
    view.pairing=!view.pairing;
    render();
    element('#content-grid').scrollTop=0;
    element('#pair-toggle').focus({preventScroll:true});
    return;
  }
  if (name === 'toggle-sound') {
    setSound(!soundEnabled());
    button.setAttribute('aria-checked',String(soundEnabled()));
    return;
  }
  if (name === 'theme') {
    preferences.setTheme(button.dataset.choice??'auto');
    return;
  }
  if (name==='set-close') {
    const value=button.dataset.choice;
    if((value!=='exit'&&value!=='tray')||preferenceWrites||session.connection.snapshot?.role!=='admin'||!session.connection.snapshot.desktop) return;
    if(value===session.connection.snapshot.desktop.closeBehavior)return;
    const controls=element<HTMLFieldSetElement>('#close-behavior');
    const feedback=element('#window-feedback');
    preferenceWrites++;controls.disabled=true;reportDesktopState();
    feedback.textContent='正在保存…';feedback.classList.remove('error-text');
    try {
      connected();
      await request('/api/admin/window-close-behavior',{behavior:value});
      await session.invalidate();
      feedback.textContent='关闭方式已保存。';
    } catch(error) {
      feedback.textContent=error instanceof Error?error.message:'保存失败，请重试。';
      feedback.classList.add('error-text');
    } finally {
      preferenceWrites--;controls.disabled=false;reportDesktopState();
      if(button.isConnected)button.focus({preventScroll:true});
    }
    return;
  }
  if (name === 'privacy') {
    preferences.togglePrivacy();
    if (button.id === 'reveal-computer') {
      document.querySelector<HTMLInputElement>('#computer-display-name')?.focus();
    } else if (!button.isConnected) {
      element('#privacy-button').focus({preventScroll:true});
    }
    return;
  }
  if (name === 'retry') {
    await session.refresh();
    schedulePoll();
    return;
  }
  if (name === 'check-upload') return uploads.check(identifier);
  if (name === 'cancel-upload') return uploads.cancel(identifier);
  if (name === 'cancel-all') return uploads.cancelAll();
  if (name === 'clear-transfers') {
    uploads.clear();
    return;
  }
  if (name === 'toggle-transfers') {
    uploads.toggle();
    return;
  }
  if (name === 'retry-upload') {
    connected();
    uploads.retry(identifier);
    return;
  }
  if (name === 'view') {
    chooseView(button.dataset.view);
    return;
  }
  if (name === 'filter' || name==='clear-filter') {
    uploads.collapseForInput();
    if(name==='clear-filter') {
      view.query='';
      const search=element<HTMLInputElement>('#search-input');
      search.value='';
      search.focus();
    }
    view.filter = button.dataset.filter ?? 'all';
    render();
    return;
  }
  connected();
  const state = session.connection.snapshot!;
  if (name === 'add-files') {
    if (state.role !== 'admin') {
      element<HTMLInputElement>('#file-input').click();
      return;
    }
    return run('native-picker', async () => {
      try {
        await request('/api/admin/pick-files', {}, { timeout: 610000 });
        await session.invalidate();
      } catch (error) {
        if (error instanceof ApiError && error.code === 'desktop-unavailable')
          element<HTMLInputElement>('#file-input').click();
        else throw error;
      }
    });
  }
  if (name === 'add-folder') return folderDialog();
  if (name === 'pick-folder') {
    const generation = dialogs.current();
    return run('native-picker', async () => {
      try {
        await request('/api/admin/pick-folder', {}, { timeout: 610000 });
        await session.invalidate();
        dialogs.close(generation);
      } catch (error) {
        dialogs.error(generation, error);
      }
    });
  }
  if (name === 'refresh')
    return run('refresh', async () => {
      if (state.role === 'admin') await request('/api/admin/refresh', {});
      await session.invalidate();
    });
  if (name === 'copy-link') {
    await copy(state.pairUrl!);
    toast('手机连接链接已复制。');
    return;
  }
  if (name === 'open-inbox') {
    await request('/api/admin/open-inbox', {});
    return;
  }
  if (name === 'download') {
    const path = button.getAttribute('href');
    if (!path || !/^\/download\/[a-f0-9]{24}(\?received=1)?$/.test(path)) return;
    const epoch = session.epoch;
    return run(`download-${path}`, async () => {
      await checkDownload(path);
      if (epoch !== session.epoch || session.connection.phase !== 'connected') return;
      const link = document.createElement('a');
      link.href = path;
      link.download = '';
      document.body.append(link);
      link.click();
      link.remove();
    });
  }
  if (name === 'remove-file')
    return run(`remove-${identifier}`, async () => {
      await request('/api/admin/remove-file', { id: identifier });
      await session.invalidate();
      toast('已取消共享，原文件保留。');
    });
  if (name === 'remove-folder') {
    dialogs.confirm(
      '移除共享文件夹',
      '手机将看不到来自这个文件夹的安装包。电脑上的原文件会保留。',
      '移除共享',
      async () => {
        await request('/api/admin/remove-folder', { id: identifier });
        await session.invalidate();
      },
    );
    return;
  }
  if (name === 'reset-pairs') {
    dialogs.confirm(
      '重置手机连接',
      '已连接的手机会断开，旧二维码和链接会失效。手机需要重新扫码。',
      '重置连接',
      async () => {
        await request('/api/admin/reset-pairs', {});
        await session.invalidate();
      },
    );
    return;
  }
  if (name === 'revoke') {
    dialogs.confirm('断开设备', '该设备需要重新扫码才能继续上传和下载。', '断开设备', async () => {
      await request('/api/admin/revoke-device', { id: identifier });
      await session.invalidate();
    });
    return;
  }
  if (name === 'recover-settings') {
    dialogs.confirm(
      '备份并恢复共享设置',
      '程序会保留原始设置的备份，然后新建空的共享列表。收到的文件和电脑上的原文件会保留。',
      '备份并恢复',
      async () => {
        await request('/api/admin/recover-settings', {});
        await session.invalidate();
        toast('原设置已备份，可以重新添加共享文件。');
      },
    );
    return;
  }
  if (name === 'shutdown') {
    dialogs.confirm(
      '退出 LanDrop',
      `${state.activeTransfers ? `当前有 ${state.activeTransfers} 个传输任务。` : ''}退出会中断未完成的传输，已保存的文件和共享目录会保留。`,
      '退出应用',
      async () => {
        await request('/api/admin/shutdown', {});
        uploads.dispose();
        clearTimeout(pollTimer);
        paused = true;
        session.stop();
      },
    );
  }
}

document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLElement>('[data-action]');
  if (!button || button.hasAttribute('disabled')) return;
  event.preventDefault();
  void action(button).catch(report).finally(render);
});
document.addEventListener('input', (event) => {
  const input = event.target as HTMLInputElement;
  if (input.id === 'search-input') {
    view.query = input.value;
    render();
  }
  if (input.id === 'folder-path') folderDraft = input.value;
  if (input.id === 'computer-display-name') element('#name-feedback').textContent = '';
  reportDesktopState();
});
document.addEventListener('focusin', (event) => {
  if ((event.target as HTMLElement).id === 'search-input' && session.connection.snapshot?.role === 'phone')
    uploads.collapseForInput();
});
function adaptTransfers(): void {
  if (session.connection.snapshot?.role === 'phone' && (window.visualViewport?.height ?? innerHeight) < 540)
    uploads.collapseForInput();
}
window.addEventListener('resize', adaptTransfers);
matchMedia('(max-width:980px)').addEventListener('change',()=>{
  if (view.pairing) { view.pairing=false; render(); }
});
window.visualViewport?.addEventListener('resize', adaptTransfers);
document.addEventListener('submit', (event) => {
  if ((event.target as HTMLElement).id !== 'name-form') return;
  event.preventDefault();
  const input = element<HTMLInputElement>('#computer-display-name'),
    feedback = element('#name-feedback');
  const name = input.value;
  const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  void run('save-name', async () => {
    const controls = element('#name-form').querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input,button',
    );
    controls.forEach((control) => {
      control.disabled = true;
    });
    feedback.textContent = '正在保存…';
    feedback.classList.remove('error-text');
    try {
      await request('/api/admin/computer-name', { name });
      input.value = name.trim();
      await session.invalidate();
      const current = session.connection;
      if (current.phase === 'connected' && current.snapshot?.role === 'admin')
        input.value = current.snapshot.computer;
      feedback.textContent = '电脑名称已保存。';
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : '保存失败，请重试。';
      feedback.classList.add('error-text');
    } finally {
      controls.forEach((control) => {
        control.disabled = false;
      });
      if (document.activeElement === document.body && returnTo?.isConnected)
        returnTo.focus({ preventScroll: true });
    }
  });
});
async function changeSelect(input: HTMLSelectElement, value: string): Promise<void> {
  if (input.id === 'address-select')
    await run('address', async () => {
      await request('/api/admin/address', { address: value });
      await session.invalidate();
    });
}
document.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  if (input instanceof HTMLSelectElement) {
    void changeSelect(input, input.value).catch(report);
    return;
  }
  if (input.id === 'file-input') {
    try {
      connected();
      uploads.add(Array.from(input.files ?? []));
    } catch (error) {
      report(error);
    }
    input.value = '';
  }
});
let dragDepth = 0;
document.addEventListener('dragenter', (event) => {
  if (event.dataTransfer?.types.includes('Files')) {
    event.preventDefault();
    dragDepth++;
    document.querySelector('#drop-zone')?.classList.add('drag-over');document.querySelector('#transfer-home')?.classList.add('drag-over');
  }
});
document.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) document.querySelector('#drop-zone')?.classList.remove('drag-over');if(!dragDepth)document.querySelector('#transfer-home')?.classList.remove('drag-over');
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.querySelector('#drop-zone')?.classList.remove('drag-over');if(!dragDepth)document.querySelector('#transfer-home')?.classList.remove('drag-over');
  try {
    connected();
    if (view.view !== 'shared' && view.view !== 'home') {
      toast('请切换到发送文件页面后再拖入文件。', true);
      return;
    }
    const items = Array.from(event.dataTransfer?.items ?? []);
    const directory = items.some((item) => item.webkitGetAsEntry?.()?.isDirectory);
    if (directory) toast('文件夹请通过「添加安装包文件夹」选择。', true);
    const files = items.length
      ? items
          .filter((item) => item.kind === 'file' && !item.webkitGetAsEntry?.()?.isDirectory)
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null)
      : Array.from(event.dataTransfer?.files ?? []);
    uploads.add(files);
  } catch (error) {
    report(error);
  }
});
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('popstate', route);
document.addEventListener('keydown', event=>{
  if (event.key!=='Escape'||event.defaultPrevented||document.querySelector('dialog[open],.select-trigger[aria-expanded="true"]')) return;
  if(view.pairing) {
    event.preventDefault();
    view.pairing=false;render();
    element('#content-grid').scrollTop=0;
    element('#pair-toggle').focus({preventScroll:true});
  } else if (session.connection.snapshot?.role==='admin'&&view.view!=='home'&&!(event.target instanceof Element && event.target.closest('input,textarea,[contenteditable]'))) {
    event.preventDefault();chooseView('home');
  } else if (session.connection.snapshot?.role==='phone' && view.view==='settings') {
    event.preventDefault();
    chooseView('shared');
  }
});
window.addEventListener('hashchange', () => {
  const values = new URLSearchParams(location.hash.slice(1));
  if (values.has('admin') || values.has('pair')) location.reload();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !paused) void session.refresh().finally(schedulePoll);
});
window.addEventListener('pagehide', () => {
  paused = true;
  clearTimeout(pollTimer);
  uploads.dispose();
  session.stop();
  preferences.dispose();

  selects.dispose();
  disposeFocus();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
void start().catch(report);
