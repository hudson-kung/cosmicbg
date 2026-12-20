const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onSaved: (cb) => ipcRenderer.on('cosmicbg:saved', (_e, filePath) => cb(filePath)),
});
