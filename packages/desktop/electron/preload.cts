import { contextBridge, ipcRenderer } from 'electron';

const api = {
  platform: process.platform,
  getOverviewStats: (enabledAgents?: unknown) => ipcRenderer.invoke('atlas:getOverviewStats', enabledAgents),
  detectAgents: () => ipcRenderer.invoke('atlas:detectAgents'),
  syncAll: (options?: unknown) => ipcRenderer.invoke('atlas:syncAll', options),
  onSyncProgress: (callback: (event: unknown) => void) => {
    const listener = (_evt: Electron.IpcRendererEvent, data: unknown) => callback(data);
    ipcRenderer.on('atlas:syncProgress', listener);
    return () => ipcRenderer.removeListener('atlas:syncProgress', listener);
  },
  onMenuCommand: (callback: (command: string) => void) => {
    const listener = (_evt: Electron.IpcRendererEvent, command: string) => callback(command);
    ipcRenderer.on('atlas:menuCommand', listener);
    return () => ipcRenderer.removeListener('atlas:menuCommand', listener);
  },

  getSettings: () => ipcRenderer.invoke('atlas:getSettings'),
  updateSettings: (patch: unknown) => ipcRenderer.invoke('atlas:updateSettings', patch),
  getCacheStats: () => ipcRenderer.invoke('atlas:getCacheStats'),
  clearThumbCache: () => ipcRenderer.invoke('atlas:clearThumbCache'),
  openAtlasDataDir: () => ipcRenderer.invoke('atlas:openAtlasDataDir'),

  getTree: (options: unknown) => ipcRenderer.invoke('atlas:getTree', options),
  loadTreeOverflow: (req: unknown) => ipcRenderer.invoke('atlas:loadTreeOverflow', req),
  queryBranchArtifacts: (options: unknown) => ipcRenderer.invoke('atlas:queryBranchArtifacts', options),
  getArtifacts: (options?: unknown) => ipcRenderer.invoke('atlas:getArtifacts', options),
  getProvenance: (artifactId: string) => ipcRenderer.invoke('atlas:getProvenance', artifactId),
  listDeliveryBatches: (options: unknown) => ipcRenderer.invoke('atlas:listDeliveryBatches', options),
  openOriginalChat: (sessionId: string) => ipcRenderer.invoke('atlas:openOriginalChat', sessionId),
  copyOriginalChatLink: (sessionId: string) => ipcRenderer.invoke('atlas:copyOriginalChatLink', sessionId),
  updateArtifactMeta: (artifactId: string, patch: unknown) =>
    ipcRenderer.invoke('atlas:updateArtifactMeta', artifactId, patch),
  searchArtifacts: (query: string, limitOrOptions?: unknown) =>
    ipcRenderer.invoke('atlas:searchArtifacts', query, limitOrOptions),

  readTextPreview: (artifactId: string) => ipcRenderer.invoke('atlas:readTextPreview', artifactId),
  revealInFinder: (artifactId: string) => ipcRenderer.invoke('atlas:revealInFinder', artifactId),
  openFileExternally: (artifactId: string) => ipcRenderer.invoke('atlas:openFileExternally', artifactId),
  quickLookFile: (artifactId: string) => ipcRenderer.invoke('atlas:quickLookFile', artifactId),
  findRelocateCandidates: (artifactId: string) => ipcRenderer.invoke('atlas:findRelocateCandidates', artifactId),
  applyRelocatePath: (artifactId: string, newPath: string) =>
    ipcRenderer.invoke('atlas:applyRelocatePath', artifactId, newPath),

  listCollections: () => ipcRenderer.invoke('atlas:listCollections'),
  createCollection: (input: unknown) => ipcRenderer.invoke('atlas:createCollection', input),
  deleteCollection: (id: string) => ipcRenderer.invoke('atlas:deleteCollection', id),
  listCollectionNodes: (collectionId: string) => ipcRenderer.invoke('atlas:listCollectionNodes', collectionId),
  createCollectionNode: (input: unknown) => ipcRenderer.invoke('atlas:createCollectionNode', input),
  deleteCollectionNode: (nodeId: string) => ipcRenderer.invoke('atlas:deleteCollectionNode', nodeId),
  addCollectionItem: (input: unknown) => ipcRenderer.invoke('atlas:addCollectionItem', input),
  removeCollectionItem: (itemId: string) => ipcRenderer.invoke('atlas:removeCollectionItem', itemId),
  chooseExportDirectory: () => ipcRenderer.invoke('atlas:chooseExportDirectory'),
  exportCollection: (req: unknown) => ipcRenderer.invoke('atlas:exportCollection', req),
};

contextBridge.exposeInMainWorld('atlasApi', api);
