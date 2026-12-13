const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pdfStation', {
  convertOfficeToPdf: (name, bytes) => {
    return ipcRenderer.invoke('office:convert-to-pdf', {
      name,
      bytes
    })
  }
})