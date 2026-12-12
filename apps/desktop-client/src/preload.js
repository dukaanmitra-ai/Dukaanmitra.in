const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dukaanDesktop', {
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  updateConfig: (patch) => ipcRenderer.invoke('desktop:update-config', patch),
  notifyApproval: (payload) => ipcRenderer.invoke('desktop:notify-approval', payload),
  onFocusApproval: (callback) => {
    ipcRenderer.on('desktop:focus-approval', (_event, data) => callback(data));
  },
});
