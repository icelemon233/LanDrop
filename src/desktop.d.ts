interface Window {
  lanDropDesktop?: {
    context(): Promise<{ product: string; version: string; platform: 'electron' }>;
    reportState(value: { healthy: boolean; busy: boolean; unsaved: boolean }): void;
  };
}
