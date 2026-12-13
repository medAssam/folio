const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pdfStation', {
  setTitleBarColor: color => ipcRenderer.send('titlebar:color', color),
  htmlToPdf: (html, page) => ipcRenderer.invoke('html:to-pdf', html, page),
  convertOfficeToPdf: (name, bytes) => {
    return ipcRenderer.invoke('office:convert-to-pdf', {
      name,
      bytes
    })
  }
})