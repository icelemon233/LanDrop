const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lanDropDesktop', Object.freeze({
  context: () => ipcRenderer.invoke('landrop:context'),
  reportState: (value) => ipcRenderer.send('landrop:renderer-state', value),
}));
