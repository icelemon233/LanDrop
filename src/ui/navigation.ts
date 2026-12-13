export type ViewName = 'home' | 'shared' | 'received' | 'activity' | 'settings' | 'devices';

export function resolveView(value: string | null | undefined, admin: boolean): ViewName {
  if (value === 'shared' || value === 'settings') return value;
  if (!admin) return 'shared';
  return value === 'activity' || value === 'received' || value === 'devices' ? value : 'home';
}

export function homeTarget(view: ViewName): string {
  if (view === 'settings') return '.drop-settings';
  if (view === 'devices') return '#device-list';
  if (view === 'home') return '#welcome';
  return `#transfer-home button[data-view="${view}"]`;
}
