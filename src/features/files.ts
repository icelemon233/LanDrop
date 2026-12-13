import type { SharedFile } from '../models.js';
import { escape as e, html, size, date } from '../ui/dom.js';
import { icon } from '../icons.js';

export const installers = new Set(['.apk','.aab','.apks','.xapk']);
export function filterFiles(files: SharedFile[], query: string, filter: string): SharedFile[] {
  const term = query.trim().toLocaleLowerCase();
  return files.filter(file => (filter !== 'apk' || installers.has(file.extension.toLowerCase())) && file.name.toLocaleLowerCase().includes(term));
}

export function renderFiles(target: HTMLElement, files: SharedFile[], options: { admin: boolean; received: boolean; query: string; filter: string }): number {
  const filtered = filterFiles(files, options.query, options.filter);
  if (!filtered.length) {
    const searching = Boolean(options.query.trim()) || options.filter === 'apk';
    html(target, `<div class="empty-state"><img class="brand-day" src="/assets/cinna-icon.png" alt="" width="86" height="86" /><img class="brand-night" src="/assets/cinna-icon-dark.png" alt="" width="86" height="86" /><h3>${searching ? '没有找到匹配的文件' : options.received ? '还没有收到文件' : options.admin ? '还没有添加文件' : '电脑还没有共享文件'}</h3><p>${searching ? '更换关键词或清除筛选后重试。' : options.received ? '在手机页面选择「发送文件到电脑」。' : options.admin ? '拖入文件或选择「添加文件」。' : '在电脑端添加文件后，这里会自动更新。'}</p>${searching ? '<button class="text-button" data-action="clear-filter">清除筛选</button>' : ''}</div>`); return 0;
  }
  const newest = files.find(file => installers.has(file.extension.toLowerCase()))?.id;
  html(target, `<div class="file-table-heading"><span>文件名称</span><span>大小</span><span>更新于</span><span class="sr-only">操作</span></div><ul class="file-list">${filtered.map(file => `<li class="file-row"><span class="file-type ${installers.has(file.extension.toLowerCase()) ? 'type-apk' : ''}">${icon(installers.has(file.extension.toLowerCase()) ? 'apk' : 'file')}</span><div class="file-name"><strong>${e(file.name)}</strong><span>${e(file.source)}${file.id === newest && !options.received ? '<b class="latest-label">最新安装包</b>' : ''}</span></div><span class="file-size">${size(file.size)}</span><time class="file-date">${date(file.modified)}</time><div class="file-actions"><a class="icon-button download-button" href="/download/${file.id}${options.received ? '?received=1' : ''}" data-action="download" download aria-label="下载 ${e(file.name)}" title="下载文件">${icon('download')}</a>${options.admin && !options.received ? `<button class="icon-button remove-button" data-action="remove-file" data-id="${file.id}" aria-label="取消共享 ${e(file.name)}" title="取消共享，保留原文件">${icon('close')}</button>` : ''}</div></li>`).join('')}</ul>`);
  return filtered.length;
}
