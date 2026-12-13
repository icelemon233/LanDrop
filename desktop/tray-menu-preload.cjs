const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cinnaTray', {
  state: () => ipcRenderer.invoke('landrop:tray-state'),
  layout: (value) => ipcRenderer.send('landrop:tray', 'layout', value),
  dismiss: (reason) => ipcRenderer.send('landrop:tray', 'dismiss', reason),
  command: (id) => ipcRenderer.send('landrop:tray', 'command', id),
  onRender: (callback) => ipcRenderer.on('landrop:tray-render', (_event, value) => callback(value)),
  onFocus: (callback) => ipcRenderer.on('landrop:tray-focus', () => callback()),
});
