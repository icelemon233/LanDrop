import { soundEnabled } from '../cinna/feedback.js';
import type { Snapshot } from '../models.js';
import type { Preferences } from './preferences.js';
import { escape as e, html } from './dom.js';
import { icon } from '../icons.js';

export function renderSettings(target: HTMLElement, state: Snapshot, preferences: Preferences): void {
  if (!target.dataset.ready) {
    const themeOptions=([['auto','跟随系统'],['light','浅色'],['dark','深色']] as const).map(([choice,title])=>
      `<button type="button" data-action="theme" data-choice="${choice}" aria-pressed="false">${icon(choice)}${title}</button>`).join('');
    html(target, `<section class="settings-section" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">外观</h2>
      <span class="field-label">主题</span>
      <fieldset class="cn-switch" aria-label="主题">${themeOptions}</fieldset>
      ${state.role==='admin'?'<div class="drop-feedback"><span>交互音效</span><button type="button" class="cn-audio" role="switch" aria-checked="'+String(soundEnabled())+'" aria-label="交互音效" data-action="toggle-sound"></button></div>':''}
    </section>
    <section class="settings-section" id="window-settings" hidden aria-labelledby="window-heading">
      <h2 id="window-heading">窗口与退出</h2>
      <span class="field-label">关闭窗口时</span>
      <fieldset class="cn-switch" id="close-behavior" aria-label="关闭窗口时">
        <button type="button" data-action="set-close" data-choice="tray">进入托盘</button>
        <button type="button" data-action="set-close" data-choice="exit">关闭时退出</button>
      </fieldset>
      <p class="field-help" id="close-help"></p>
      <p id="window-feedback" class="field-help" role="status"></p>
    </section>
    ${state.role==='admin'?`<section class="settings-section" aria-labelledby="computer-heading"><h2 id="computer-heading">电脑</h2><button class="text-button" id="reveal-computer" data-action="privacy" hidden>${icon('eye')}显示连接信息后编辑</button><form id="name-form"><label class="field-label" for="computer-display-name">电脑名称</label><div class="setting-input-row"><input id="computer-display-name" class="path-input" value="${e(state.computer)}" maxlength="64" required aria-describedby="name-feedback" /><button class="button secondary" type="submit">保存名称</button></div><p id="name-feedback" class="field-help" role="status"></p></form></section>`:''}
    <section class="settings-section settings-about"><h2>关于</h2>
      <p class="about-product">
        <img class="brand-day" src="/assets/favicon-32.png" width="32" height="32" alt=""/>
        <img class="brand-night" src="/assets/favicon-dark-32.png" width="32" height="32" alt=""/>
        LanDrop <span class="settings-version">v${e(state.version)}</span>
      </p>
      <p class="field-help">开发者 Cinna</p>
      <button class="button secondary" data-action="help">使用帮助</button>
    </section>`);
    target.dataset.ready = 'true';
  }
  const nameForm=target.querySelector<HTMLElement>('#name-form');
  const reveal=target.querySelector<HTMLElement>('#reveal-computer');
  if (nameForm && reveal) {
    nameForm.hidden=preferences.private;
    reveal.hidden=!preferences.private;
  }
  for (const button of target.querySelectorAll<HTMLButtonElement>('[data-action="theme"],[data-action="set-close"]')) {
    const current=button.dataset.action==='theme'?preferences.theme:state.desktop?.closeBehavior;
    button.setAttribute('aria-pressed', String(current===button.dataset.choice));
  }
  const windowSettings = target.querySelector<HTMLElement>('#window-settings');
  if (windowSettings) windowSettings.hidden = !state.desktop || state.role!=='admin';
  const help = target.querySelector<HTMLElement>('#close-help');
  if (help && state.desktop) {
    help.textContent = state.desktop.closeBehavior === 'exit'
      ? '关闭窗口将退出应用。最小化保留在任务栏。'
      : state.desktop.trayAvailable
        ? '最小化保留在任务栏。进入托盘后，连接和传输继续。'
        : '托盘暂不可用，关闭时将保留在任务栏。可以从应用中退出。';
  }
}
