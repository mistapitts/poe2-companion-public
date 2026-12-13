const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pobGuideApi', {
  setInteractive: (allowClick) => ipcRenderer.send('pob-guide:hover-passthrough', Boolean(allowClick)),
  nextStep: () => ipcRenderer.send('pob-guide:next-step'),
  prevStep: () => ipcRenderer.send('pob-guide:prev-step'),
  jumpStep: (idx) => ipcRenderer.send('pob-guide:jump-step', Number(idx)),
  importNow: () => ipcRenderer.send('pob-guide:import-now'),
  closeGuide: () => ipcRenderer.send('pob-guide:close'),
  onState: (cb) => ipcRenderer.on('pob-guide:state', (_e, data) => cb(data)),
});
