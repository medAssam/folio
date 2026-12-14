const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pdfStation', {
  // files opened from Explorer: the ones Folio was started with, then any opened while it runs
  onOpenFiles: cb => {
    ipcRenderer.on('files:open', (_e, files) => cb(files))
    ipcRenderer.invoke('files:pending').then(files => files.length && cb(files))
  },
  setTitleBarColor: color => ipcRenderer.send('titlebar:color', color),
  htmlToPdf: (html, page) => ipcRenderer.invoke('html:to-pdf', html, page),
  convertOfficeToPdf: (name, bytes) => {
    return ipcRenderer.invoke('office:convert-to-pdf', {
      name,
      bytes
    })
  }
})