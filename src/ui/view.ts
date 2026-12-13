import type { Snapshot } from '../models.js';
import type { Connection } from '../session.js';
import { icon } from '../icons.js';
import { escape as e, element, html, size, date } from './dom.js';
import { renderFiles } from '../features/files.js';
import type { Preferences } from './preferences.js';
import { renderSettings } from './settings.js';
import { transferHome,updateHome } from './home.js';

import type { ViewName } from './navigation.js';
export class View {
  view: ViewName = 'home'; query = ''; filter = 'all';
  pairing = false;
  private role = '';
  private pair = '';
  constructor(private preferences: Preferences, private root = element('#app')) {}
  render(connection: Connection): void {
    const state = connection.snapshot;
    if (!state) {
      this.pairing=false; this.role = '';
      const desktop = document.body.dataset.client === 'desktop' || new URLSearchParams(location.hash.slice(1)).has('admin');
      const heading = connection.phase === 'starting' ? '正在连接电脑' : connection.phase === 'stopped' ? '正在退出 LanDrop' : desktop ? '重新打开电脑端' : '连接电脑';
      html(this.root, `<main class="locked-screen"><img class="brand-day" src="/assets/cinna-icon.png" alt="LanDrop图标" width="88" height="88" /><img class="brand-night" src="/assets/cinna-icon-dark.png" alt="LanDrop图标" width="88" height="88" /><h1>${heading}</h1><p>${e(connection.phase === 'stopped' ? '可以关闭此页面。下次双击程序继续使用。' : connection.phase === 'starting' ? '正在读取文件和连接状态…' : connection.error)}</p>${connection.phase !== 'starting' && connection.phase !== 'stopped' ? `<div class="locked-steps">${desktop ? `<span>${icon('computer')}关闭报错页面，重新双击新版 LanDrop 程序。</span>` : `<span>${icon('wifi')}手机和电脑连接同一个 Wi-Fi。</span><span>${icon('phone')}扫描电脑上的二维码，用浏览器打开。</span>`}</div><button class="button primary" data-action="retry">重试连接</button><button class="text-button" data-action="help">使用帮助</button>` : ''}</main>`);
      return;
    }
    if (this.role !== state.role) { this.role = state.role; this.shell(state); }
    const admin = state.role === 'admin';
    if (!admin && this.view !== 'settings') this.view = 'shared';
    const settings = this.view === 'settings';
    const home=admin&&this.view==='home';
    if(admin)updateHome(state,home,connection.phase!=='connected');
    const devices = admin && this.view === 'devices';
    const pairing = admin && !home && !settings && !devices && this.pairing;
    element('#page-actions').hidden = admin || settings;
    if (admin) element('.drop-settings').hidden = settings;
    const toggle=element('#pair-toggle');
    toggle.hidden = !admin || settings || home || devices;
    toggle.setAttribute('aria-expanded',String(pairing));
    html(toggle,pairing ? icon('back')+'返回列表' : icon('phone')+'连接手机');
    element('#content-grid').classList.toggle('pairing-layout',pairing || devices);
    element('#content-grid').classList.toggle('devices-layout',devices);
    element('.primary-column').hidden = devices;
    element('#file-content').hidden = settings || devices;
    element('#settings-page').hidden = !settings;
    element('#connection-panel').hidden = !admin || settings || home;
    element('#content-grid').classList.toggle('settings-layout', settings);
    element('#phone-back').hidden = admin || !settings;
    element('.phone-settings').hidden = admin || settings;
    if (settings) renderSettings(element('#settings-page'), state, this.preferences);
    const titles = { home:'首页',shared: admin ? '发送文件' : '电脑文件', received: '收到的文件', activity: '传输记录', settings: '设置', devices: '管理设备' };
    element('#page-title').textContent = pairing ? '连接手机' : titles[this.view];
    element('#mobile-page-title').textContent = titles[this.view];

    element('#page-note').textContent = admin || settings ? '' : `来自${this.preferences.private ? '电脑' : ' ' + state.computer}`;
    element('#page-note').hidden = !element('#page-note').textContent;
    if(admin){
      element('#computer-name').textContent = this.preferences.private ? '此电脑' : state.computer;
      element('#computer-name').title=this.preferences.private?'':state.computer;
    }
    element('#page-note').title=admin||this.preferences.private?'':state.computer;

    element('#add-button').hidden = this.view !== 'shared';
    element<HTMLButtonElement>('#add-button').disabled = admin && Boolean(state.settingsStatus?.protected);
    element('#drop-zone').hidden = !admin || this.view !== 'shared';
    element('#folders-section').hidden = !admin || this.view !== 'shared';
    element('#list-tools').hidden = this.view === 'activity';
    element('#received-path').hidden = this.view !== 'received';
    document.querySelectorAll<HTMLElement>('[data-action="view"]').forEach(button => { button.classList.toggle('active', button.dataset.view === this.view); button.setAttribute('aria-current', button.dataset.view === this.view ? 'page' : 'false'); });
    document.querySelectorAll<HTMLElement>('[data-action="filter"]').forEach(button => { const selected = button.dataset.filter === this.filter; button.classList.toggle('active', selected); button.setAttribute('aria-pressed', String(selected)); });
    const banner = connection.phase === 'reconnecting' ? connection.error : state.warning || (admin && !state.addresses?.length ? '没有检测到局域网地址。请连接 Wi-Fi 后重新打开程序。' : '');
    const warning = element('#network-banner'); warning.hidden = !banner;
    html(warning, `${e(banner)}${state.settingsStatus?.protected ? ' <button class="text-button" data-action="recover-settings">备份并恢复设置</button>' : ''}`);
    const test = element('#test-banner'); test.hidden = !state.testMode || settings; test.textContent = '测试模式：使用合成文件，APK 仅供传输验证。';
    const offline = connection.phase !== 'connected';
    const online = (state.devices ?? []).filter(device => Date.now()/1000 - device.seen < 18).length;
    html(element('#connection-status'), `<i class="${offline ? 'offline' : ''}"></i>${offline ? '连接中断' : admin ? (online ? `${online} 台设备在线` : '等待手机连接') : '已连接电脑'}`);
    element('#privacy-button').setAttribute('aria-pressed', String(this.preferences.private));
    element('#privacy-button').setAttribute('aria-label', this.preferences.private ? '显示连接信息' : '隐藏连接信息');
    html(element('#privacy-button'), icon(this.preferences.private ? 'eye-off' : 'eye'));
    if (admin) element('#transfer-summary').textContent = state.activeTransfers ? `${state.activeTransfers} 个传输任务正在处理` : '';
    if (settings) return;
    if (home || devices) { this.renderComputer(state, offline); return; }
    if (this.view === 'activity') {
      const history = state.history ?? [];
      html(element('#list-title'), `本次运行 · ${history.length} 条记录`);
      html(element('#files'), history.length ? `<ul class="history-list">${history.map(item => `<li class="history-row"><span class="file-type">${icon(item.direction === 'sent' ? 'send' : 'inbox')}</span><div class="file-name"><strong>${e(item.name)}</strong><span>${item.direction === 'sent' ? '已发送到' : '接收自'} ${this.preferences.private?'手机':e(item.device)} · ${size(item.size)}</span></div><time>${date(item.time)}</time>${icon('check')}</li>`).join('')}</ul>` : `<div class="empty-state"><img class="brand-day" src="/assets/cinna-icon.png" alt="" width="86" height="86" /><img class="brand-night" src="/assets/cinna-icon-dark.png" alt="" width="86" height="86" /><h3>还没有传输记录</h3><p>手机发送或下载文件后，会显示在这里。</p></div>`);
    } else {
      const data = this.view === 'received' ? state.received ?? [] : state.files;
      const count=renderFiles(element('#files'), data, { admin, received: this.view === 'received', query: this.query, filter: this.filter });
      const filtered=Boolean(this.query.trim()) || this.filter!=='all';
      element('#list-tools').hidden=!data.length && !filtered;
      const label = admin ? '共享文件' : '可下载文件';
      const amount = filtered ? `${count} / ${data.length}` : data.length;
      const title = this.view === 'received' ? `${amount} 个文件` : `${label} <span class="count">${amount}</span>`;
      html(element('#list-title'),title);
    }
    if (admin) this.renderComputer(state, offline);
  }
  private shell(state: Snapshot): void {

    const admin = state.role === 'admin'; this.pair = '';
    html(this.root, `<div class="app-shell cn-suite ${admin?'role-admin':'role-phone'}">
    <div class="workspace"><header class="topbar">
    <div class="toolbar-leading">
    ${admin?'<button type="button" class="cn-back" id="home-back" data-action="view" data-view="home">'+icon('back')+'返回首页</button>':''}
    <h1 class="toolbar-title" id="page-title">发送文件</h1></div><button class="icon-button" id="phone-back" data-action="view" data-view="shared" aria-label="返回文件" hidden>${icon('back')}</button><span class="mobile-brand"><img class="brand-day" src="/assets/cinna-icon.png" alt="" width="32" height="32" /><img class="brand-night" src="/assets/cinna-icon-dark.png" alt="" width="32" height="32" />LanDrop</span><div class="top-actions"><span class="connection-status" id="connection-status"></span><button class="button secondary" id="pair-toggle" data-action="toggle-pair" aria-controls="connection-panel" hidden></button><button class="icon-button" id="privacy-button" data-action="privacy" aria-label="隐藏连接信息">${icon('eye')}</button>${admin?'<button type="button" class="cn-plain" data-action="help">'+icon('help')+'帮助</button><button type="button" class="cn-plain drop-settings" data-action="view" data-view="settings">'+icon('settings')+'设置</button><button type="button" title="立即退出" aria-label="立即退出" class="icon-button" data-action="shutdown">'+icon('power')+'</button>':''}<button class="icon-button phone-settings" data-action="view" data-view="settings" aria-label="设置">${icon('settings')}</button></div></header><div class="network-banner" id="network-banner" role="status" hidden></div><div class="test-banner" id="test-banner" hidden></div>${admin?transferHome():''}<div class="content-grid" id="content-grid"><main class="primary-column"><h1 class="mobile-page-title" id="mobile-page-title">发送文件</h1><div class="page-heading" id="page-actions"><p id="page-note" hidden></p><button class="button primary" data-action="add-files" id="add-button">${icon(admin ? 'plus' : 'upload')}${admin ? '添加文件' : '发送文件到电脑'}</button></div><div id="settings-page" class="settings-page" hidden></div><div id="file-content"><section class="drop-zone" id="drop-zone" aria-label="拖入要共享的文件"><span class="drop-icon">${icon('upload')}</span><div><strong>拖入文件</strong><p>复制到待发送目录，单个文件上限 8&nbsp;GB。</p></div></section><section class="file-section" aria-labelledby="list-title"><div class="section-heading"><h2 id="list-title">共享文件</h2><button class="text-button" data-action="refresh">${icon('refresh')}刷新</button></div><div class="list-tools" id="list-tools"><div class="tabs" aria-label="文件类型"><button data-action="filter" data-filter="all" class="tab">全部</button><button data-action="filter" data-filter="apk" class="tab">安装包</button></div><label class="search">${icon('search')}<input id="search-input" type="search" placeholder="搜索文件" aria-label="搜索文件" autocomplete="off" /></label></div><div id="files" class="files"></div></section><section id="folders-section" class="folders-section"><div class="section-heading"><h2>安装包文件夹</h2><button class="text-button" data-action="add-folder">${icon('plus')}添加文件夹</button></div><div id="folders"></div><p class="footnote">自动共享 APK、AAB、APKS 和 XAPK，包含子文件夹。</p></section><div id="received-path" class="received-path" hidden></div></div></main><aside class="connection-panel" id="connection-panel"><div class="pair-card"><div class="section-heading"><h2>扫码连接手机</h2>${icon('phone')}</div><div id="pair-content"></div></div><section class="devices-card"><h2>已连接设备 <span class="count" id="device-count">0</span></h2><div id="devices"></div></section><button class="text-button connection-help" data-action="help">连接帮助 ${icon('arrow')}</button></aside></div><footer class="workspace-footer"><span>${icon('wifi')}局域网传输</span><span>传输时请保持电脑端运行。</span><span id="transfer-summary"></span></footer></div></div>`);
    if (admin) element('#drop-zone').append(element('#add-button'));
    element<HTMLInputElement>('#search-input').value = this.query;

  }
  private renderComputer(state: Snapshot, offline: boolean): void {
    const hidden = this.preferences.private;
    const pairKey = `${offline}|${hidden}|${state.pairUrl}|${state.address}|${state.addresses?.join(',')}`;
    if (pairKey !== this.pair) {
      this.pair = pairKey;
      const addresses=state.addresses??[];
      const empty='<div class="qr-frame"><p>请连接局域网后重试。</p></div>';
      const addressView=addresses.length===1
        ? `<span class="only-address">${e(addresses[0])}:${state.port}</span>`
        : `<select id="address-select" aria-label="选择局域网地址">${addresses.map(ip=>`<option value="${e(ip)}" ${ip===state.address?'selected':''}>${e(ip)}:${state.port}</option>`).join('')}</select>`;
      const publicView=`<button type="button" class="qr-frame" data-action="zoom-qr" title="放大二维码" aria-label="放大连接二维码" aria-haspopup="dialog"><img src="/api/qr?v=${Date.now()}" width="230" height="230" alt="用手机扫描此二维码连接电脑" /></button>
      <p class="pair-help">连上同一局域网，用手机扫码打开。</p>
      <div class="address-row"><span class="address-caption">地址</span>${addressView}<button class="icon-button" data-action="copy-link" title="复制连接链接" aria-label="复制手机连接链接">${icon('copy')}</button></div>`;
      const privateView=`<div class="private-pair"><img class="brand-day" src="/assets/cinna-icon.png" alt="" width="96" height="96" /><img class="brand-night" src="/assets/cinna-icon-dark.png" alt="" width="96" height="96" /><p>连接信息已隐藏</p><button class="button secondary" data-action="privacy">显示二维码</button></div>`;
      html(element('#pair-content'),hidden?privateView:offline?'<div class="qr-frame"><p>等待连接恢复</p></div>':addresses.length&&state.pairUrl?publicView:empty);
    }
    const reset = element('#pair-content').parentElement?.querySelector('[data-action="reset-pairs"]');
    if (!reset) element('#pair-content').insertAdjacentHTML('afterend', '<button class="text-button reset-link" data-action="reset-pairs">'+icon('refresh')+'重置连接</button>');
    html(element('#folders'), (state.folders ?? []).length ? (state.folders ?? []).map(folder => `<div class="folder-row"><span class="folder-icon">${icon('folder')}</span><div><strong>${e(folder.name)}</strong><p>${hidden ? '共享路径已隐藏' : e(folder.path)}</p>${folder.error ? `<p class="error-text">${e(folder.error)}</p>` : `<small>${folder.status === 'checking' ? '正在检查安装包…' : folder.count + ' 个安装包 · 自动检查'}</small>`}</div><button class="icon-button" data-action="remove-folder" data-id="${e(folder.id)}" aria-label="移除共享文件夹 ${e(folder.name)}">${icon('close')}</button></div>`).join('') : '');
    html(element('#received-path'), `<div><span>保存位置</span><p>${hidden ? '接收目录路径已隐藏' : e(state.inboxPath)}</p></div><button class="button secondary" data-action="open-inbox">${icon('folder')}打开文件夹</button>`);
    element('#device-count').textContent = String(state.devices?.length ?? 0);
    html(element('#devices'), state.devices?.length ? state.devices.map(device => `<div class="device-row">${icon('phone')}<div><strong>${hidden?'手机':e(device.name)}</strong><small>${Date.now()/1000-device.seen < 18 ? '在线' : '暂时离线'}${hidden ? '' : ' · '+e(device.peer)}</small></div><button class="icon-button" data-action="revoke" data-id="${e(device.id)}" aria-label="断开 ${hidden?'手机':e(device.name)}">${icon('close')}</button></div>`).join('') : '<p class="empty-devices">还没有手机连接。</p>');
  }
}
