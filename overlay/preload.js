const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('poe2Overlay', {
  setInteractive: (interactive) => ipcRenderer.send('overlay:set-interactive', Boolean(interactive)),
  setHoverPassthrough: (allowClick) => ipcRenderer.send('overlay:hover-passthrough', Boolean(allowClick)),
  getAppVersion: () => ipcRenderer.invoke('overlay:get-app-version'),
  getLocalApiUrl: () => ipcRenderer.invoke('overlay:get-local-api-url'),
  openExternal: (url) => ipcRenderer.invoke('overlay:open-external', url),
  openFolder: (dirPath) => ipcRenderer.invoke('overlay:open-folder', dirPath),
  copyClipboard: (text) => ipcRenderer.invoke('overlay:copy-clipboard', text),
  getClientConfig: () => ipcRenderer.invoke('overlay:get-client-config'),
  saveClientConfig: (patch) => ipcRenderer.invoke('overlay:save-client-config', patch),
  sendChatCommand: (cmd) => ipcRenderer.invoke('overlay:chat-command', cmd),
  captureNow: (mode) => ipcRenderer.invoke('overlay:capture-now', mode),

  onOpenAsk: (cb) => ipcRenderer.on('overlay:open-ask', (_e, data) => cb(data)),
  onOpenPriceCheck: (cb) => ipcRenderer.on('overlay:open-price-check', (_e, data) => cb(data)),
  onOpenDrawer: (cb) => ipcRenderer.on('overlay:open-drawer', (_e, data) => cb(data)),
  onOpenTutorial: (cb) => ipcRenderer.on('overlay:open-tutorial', () => cb()),
  onToggleConnectedZones: (cb) => ipcRenderer.on('overlay:toggle-connected-zones', () => cb()),
  onToggleHudEdit: (cb) => ipcRenderer.on('overlay:toggle-hud-edit', () => cb()),
  onZoneChanged: (cb) => ipcRenderer.on('overlay:zone-changed', (_e, data) => cb(data)),
  onPanelState: (cb) => ipcRenderer.on('overlay:panel-state', (_e, data) => cb(data)),
  onCharacterUpdated: (cb) => ipcRenderer.on('overlay:character-updated', (_e, data) => cb(data)),
  onWhisper: (cb) => ipcRenderer.on('overlay:whisper', (_e, data) => cb(data)),
});
