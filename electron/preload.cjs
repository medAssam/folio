const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pdfStation', {
  htmlToPdf: html => ipcRenderer.invoke('html:to-pdf', html),
  convertOfficeToPdf: (name, bytes) => {
    return ipcRenderer.invoke('office:convert-to-pdf', {
      name,
      bytes
    })
  }
})