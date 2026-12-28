const { contextBridge, ipcRenderer } = require('electron');

/** Asks the main process. What the app says about an error comes without Electron's "Error invoking remote method ...". */
async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (err) {
    throw new Error(String(err?.message || err).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
  }
}

contextBridge.exposeInMainWorld('poe2Overlay', {
  setInteractive: (interactive, dismissToGame = false) => ipcRenderer.send('overlay:set-interactive', Boolean(interactive), dismissToGame),
  dismissBackdrop: (point) => ipcRenderer.invoke('overlay:backdrop-click', point),
  setHoverPassthrough: (allowClick) => ipcRenderer.send('overlay:hover-passthrough', Boolean(allowClick)),
  notifyRendererReady: () => ipcRenderer.send('overlay:renderer-ready'),
  getAppVersion: () => invoke('overlay:get-app-version'),
  getLegalStatus: () => invoke('overlay:get-legal-status'),
  getLegalDocument: (kind) => invoke('overlay:get-legal-document', kind),
  showLegalWelcome: () => invoke('overlay:show-legal-welcome'),
  acceptLegalTerms: (confirmed) => invoke('overlay:accept-legal-terms', confirmed === true),
  declineLegalTerms: () => invoke('overlay:decline-legal-terms'),
  acknowledgeLegalNotice: (kind) => invoke('overlay:acknowledge-legal-notice', kind),
  allowScreenCapture: () => invoke('overlay:allow-screen-capture'),
  getLocalApiUrl: () => invoke('overlay:get-local-api-url'),
  getLocalApiToken: () => invoke('overlay:get-local-api-token'),
  openExternal: (url) => invoke('overlay:open-external', url),
  installPublicUpdate: (version) => invoke('overlay:install-public-update', version),
  revertPublicRelease: () => invoke('overlay:revert-public-release'),
  openTradeUrl: (url) => invoke('overlay:open-trade-url', url),
  getTradeBrowsers: () => invoke('overlay:get-trade-browsers'),
  openFolder: (dirPath) => invoke('overlay:open-folder', dirPath),
  pickFolder: (title) => invoke('overlay:pick-folder', title),
  copyClipboard: (text) => invoke('overlay:copy-clipboard', text),
  getClientConfig: () => invoke('overlay:get-client-config'),
  saveClientConfig: (patch) => invoke('overlay:save-client-config', patch),
  sendChatCommand: (cmd) => invoke('overlay:chat-command', cmd),
  captureNow: (mode) => invoke('overlay:capture-now', mode),
  readClipboard: () => invoke('overlay:read-clipboard'),
  readClipboardImage: () => invoke('overlay:read-clipboard-image'),

  pobGetStatus: (charName) => invoke('pob:status', charName),
  pobPickCustomDir: () => invoke('pob:pick-custom-dir'),
  pobEngineCancel: () => invoke('pob:engine-cancel'),
  pobSmartAction: (charName) => invoke('pob:smart-action', charName),
  pobStopGuide: () => invoke('pob:stop-guide'),
  pobLoadBuild: (charName) => invoke('pob:load-build', charName),
  pobSaveBuild: (build) => invoke('pob:save-build', build),
  pobAnalyzeBuild: (payload) => invoke('pob:analyze-build', payload),
  pobParseCode: (payload) => invoke('pob:parse-code', payload),
  pobLoadMemory: (charName) => invoke('pob:load-memory', charName),
  pobSaveMemory: (charName, patch) => invoke('pob:save-memory', { characterName: charName, patch }),
  pobEngineStatus: () => invoke('pob:engine-status'),
  pobEngineLoad: (payload) => invoke('pob:engine-load', payload),
  pobEngineLabReport: (payload) => invoke('pob:engine-lab-report', payload),
  pobEngineSimulateItem: (payload) => invoke('pob:engine-simulate-item', payload),
  pobEngineSimulateBundle: (payload) => invoke('pob:engine-simulate-bundle', payload),
  pobEngineSimulateWhatIf: (payload) => invoke('pob:engine-simulate-whatif', payload),
  pobEngineQuery: (payload) => invoke('pob:engine-query', payload),
  pobEngineSynergy: (payload) => invoke('pob:engine-synergy', payload),
  pobListBuildPlannerFiles: () => invoke('pob:list-build-planner-files'),
  pobOpenBuildPlannerDir: () => invoke('pob:open-build-planner-dir'),
  pobExportBuildPlanner: (payload) => invoke('pob:export-build-planner', payload),

  onOpenAsk: (cb) => ipcRenderer.on('overlay:open-ask', (_e, data) => cb(data)),
  onForceCloseModal: (cb) => ipcRenderer.on('overlay:force-close-modal', (_e, why) => cb(why)),
  onPobImported: (cb) => ipcRenderer.on('overlay:pob-imported', (_e, data) => cb(data)),
  onPobInstallProgress: (cb) => ipcRenderer.on('overlay:pob-install-progress', (_e, data) => cb(data)),
  onOpenPriceCheck: (cb) => ipcRenderer.on('overlay:open-price-check', (_e, data) => cb(data)),
  onPauseConfirmed: (cb) => ipcRenderer.on('overlay:pause-confirmed', (_e, data) => cb(data)),
  onOpenDrawer: (cb) => ipcRenderer.on('overlay:open-drawer', (_e, data) => cb(data)),
  onOpenTutorial: (cb) => ipcRenderer.on('overlay:open-tutorial', () => cb()),
  onToggleConnectedZones: (cb) => ipcRenderer.on('overlay:toggle-connected-zones', () => cb()),
  onToggleZoneMinimize: (cb) => ipcRenderer.on('overlay:toggle-zone-minimize', () => cb()),
  onToggleHudEdit: (cb) => ipcRenderer.on('overlay:toggle-hud-edit', () => cb()),
  onZoneChanged: (cb) => ipcRenderer.on('overlay:zone-changed', (_e, data) => cb(data)),
  captureScreenSnip: () => invoke('overlay:capture-screen-snip'),
  scanRitualOcr: () => invoke('overlay:scan-ritual-ocr'),
  logAction: (source, action, detail) => ipcRenderer.send('overlay:log-action', { source, action, detail }),
  getDiagnosticLog: (rendererState) => invoke('overlay:get-diagnostic-log', rendererState || {}),
  scanVerisiumLog: (opts) => invoke('verisium:scan-log', opts || {}),
  scanVerisiumTomeOcr: () => invoke('verisium:scan-tome-ocr'),
  mergeVerisiumProgress: (payload) => invoke('verisium:merge', payload || {}),
  toggleVerisiumEntry: (payload) => invoke('verisium:toggle', payload || {}),
  guideClickOffset: () => invoke('guide:click-offset'),
  claimGuideEdits: (request) => invoke('guide:claim-edits', request),
  patchCharProgress: (charKey, patch) => invoke('char-progress:patch', { charKey, patch }),
  getVerisiumDialogueStatus: () => invoke('verisium:dialogue-status'),
  dismissVerisiumDialogueNotice: () => invoke('verisium:dismiss-dialogue-notice'),
  onVerisiumEvent: (cb) => ipcRenderer.on('overlay:verisium-event', (_e, data) => cb(data)),
  onQuestProgress: (cb) => ipcRenderer.on('overlay:quest-progress', (_e, data) => cb(data)),
  onPanelState: (cb) => ipcRenderer.on('overlay:panel-state', (_e, data) => cb(data)),
  onCharacterUpdated: (cb) => ipcRenderer.on('overlay:character-updated', (_e, data) => cb(data)),
  onWhisper: (cb) => ipcRenderer.on('overlay:whisper', (_e, data) => cb(data)),
  onHotkeyErrors: (cb) => ipcRenderer.on('overlay:hotkey-errors', (_e, list) => cb(list)),
  onClientConfigUpdated: (cb) => ipcRenderer.on('overlay:client-config-updated', (_e, cfg) => cb(cfg)),
  onToast: (cb) => ipcRenderer.on('overlay:toast', (_e, data) => cb(data)),
});


contextBridge.exposeInMainWorld('poe2Craft', {
  catalogV2: query => invoke('craft:catalog-v2', query),
  pasteV2: rawText => invoke('craft:paste-v2', { rawText }),
  ratesV2: ({ league, manualAction } = {}) => invoke('craft:rates-v2', { league, manualAction:manualAction===true }),
  goldV2: items => invoke('craft:gold-v2', { items }),
  levelsV2: rows => invoke('craft:levels-v2', { rows }),
  modifiersLinkV2: itemClass => invoke('craft:modifiers-link-v2', { itemClass, manualAction:true }),
  openCraftOfExile: rawText => invoke('craft:openCraftOfExile', { rawText, manualAction:true }),
  planV2: state => invoke('craft:plan-v2', state),
  stepV2: input => invoke('craft:step-v2', input),
  variantV2: input => invoke('craft:variant-v2', input),
  cancelV2: () => invoke('craft:cancel-v2'),
  weightsGet: () => invoke('craft:weights-get'),
  weightsSet: input => invoke('craft:weights-set', input),
  onHotkeyCapture: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener=(_event, payload)=>callback(payload);
    ipcRenderer.on('overlay:open-craft-capture',listener);
    return ()=>ipcRenderer.removeListener('overlay:open-craft-capture',listener);
  },
  onProgressV2: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener=(_event, result)=>callback(result);
    ipcRenderer.on('craft:progress-v2',listener);
    return ()=>ipcRenderer.removeListener('craft:progress-v2',listener);
  },
});

// Typed Trade Adviser routes; no general IPC, credentials or game input.
contextBridge.exposeInMainWorld('poe2TradeAdviser', {
  getDigest: input => invoke('trade-adviser:getDigest', input),
  adviseTrade: input => invoke('trade-adviser:adviseTrade', {...input,manualAction:true}),
  adviseLootBatch: input => invoke('trade-adviser:adviseLootBatch', {...input,manualAction:true}),
  getOpportunities: input => invoke('trade-adviser:getOpportunities', input),
  parseQuery: input => invoke('trade-adviser:parseQuery', input),
  explainDeterministic: callId => invoke('trade-adviser:explainDeterministic', {callId}),
  listGoldFees: () => invoke('trade-adviser:listGoldFees'),
  setGoldFee: (item,feePerUnit) => invoke('trade-adviser:setGoldFee', {item,feePerUnit,manualAction:true}),
  listHoldings: () => invoke('trade-adviser:listHoldings'),
  saveHolding: input => invoke('trade-adviser:saveHolding', {...input,manualAction:true}),
  removeHolding: id => invoke('trade-adviser:removeHolding', {id,manualAction:true}),
  evaluateHoldings: input => invoke('trade-adviser:evaluateHoldings', input),
  logOrder: input => invoke('trade-adviser:logOrder', {...input,manualAction:true}),
  updateOrderStatus: input => invoke('trade-adviser:updateOrderStatus', {...input,manualAction:true}),
  listOrders: () => invoke('trade-adviser:listOrders'),
  getStats: () => invoke('trade-adviser:getStats'),
  exportFillLog: format => invoke('trade-adviser:exportFillLog', {format,manualAction:true}),
  getPrefs: () => invoke('trade-adviser:getPrefs'),
  savePrefs: input => invoke('trade-adviser:savePrefs', {...input,manualAction:true}),
});
