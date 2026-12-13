import { icon } from '../icons.js';
import type { Snapshot } from '../models.js';
import { element } from './dom.js';

function route(key: string, name: string, unit: string, image: string, tone: string) {
  return `<button type="button" class="cn-link" data-tone="${tone}" data-action="view" data-view="${key}">
   <span class="cn-link-label"><span class="cn-symbol">${icon(image)}</span>${name}${icon('arrow','cn-go')}</span>
   <span class="cn-link-content"><span class="cn-reading"><span id="${key}-total">—</span><small>${unit}</small></span></span>
  </button>`;
}

export function transferHome() {
  return `<section id="transfer-home" class="cn-hub" aria-label="传输首页" hidden>
    <div class="cn-focus">
      <div class="cn-summary">
        <div class="machine">${icon('computer')}<span id="computer-name"></span></div>
        <h1 id="welcome" tabindex="-1">发送到手机</h1>
        <div id="home-status" class="home-status"></div>
        <div class="drop-actions">
          <button class="cn-plain send-start" data-action="add-files">${icon('plus')}添加文件</button>
          <button class="cn-plain add-folder" data-action="add-folder">${icon('folder')}添加安装包目录</button>
        </div>
        <div class="drop-extras">
          <button type="button" class="cn-plain" data-action="open-inbox">${icon('inbox')}接收目录</button>
          <button type="button" class="cn-plain" data-action="view" data-view="devices" id="device-list">${icon('phone')}管理设备</button>
        </div>
        <div id="home-transfers"></div>
      </div>
      <div class="cn-illustration" id="home-pair"></div>
    </div>
    <nav class="cn-links" aria-label="文件与记录">
      ${route('shared','共享文件','个','send','mint')}
      ${route('received','收到的文件','个','inbox','accent')}
      ${route('activity','传输记录','条','history','violet')}
    </nav>
  </section>`;
}

export function updateHome(state: Snapshot, home: boolean, offline: boolean) {
  const shell=element('#transfer-home');
  shell.hidden=!home;
  element('.workspace').classList.toggle('on-home',home);
  element('#home-back').hidden=home;
  element('#content-grid').hidden=home;
  const pair=element('.pair-card');
  const target=element(home?'#home-pair':'#connection-panel');
  if(pair.parentElement!==target)target.prepend(pair);
  if(!home)return;
  element('#shared-total').textContent=state.files.length.toLocaleString('zh-CN');
  element('#received-total').textContent=(state.received?.length??0).toLocaleString('zh-CN');
  element('#activity-total').textContent=(state.history?.length??0).toLocaleString('zh-CN');
  const live=(state.devices??[]).filter(d=>Date.now()/1000-d.seen<18).length;
  target.dataset.connection=offline?'offline':(state.activeTransfers??0)>0?'sending':live?'paired':'waiting';
  element('#welcome').textContent=offline?'连接已中断':live?'已连接 '+live+' 台设备':'发送到手机';
  element('#home-status').textContent=offline?'连接恢复后可继续传输':'将文件拖入窗口，或直接添加文件。';
  for(const b of shell.querySelectorAll<HTMLButtonElement>('[data-action="add-files"], [data-action="add-folder"]')){
    b.disabled=offline||Boolean(state.settingsStatus?.protected);
  }
}
