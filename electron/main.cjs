const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const { spawn } = require('child_process')

const dev = process.argv.includes('--dev')

// Never fail silently in the main process either
process.on('uncaughtException', err => {
  console.error(err)
  dialog.showErrorBox('PDF Station error', String((err && err.stack) || err))
})

function errorPage(win, title, detail, hint) {
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
    <body style="font:14px/1.6 system-ui,sans-serif;padding:48px;background:#f7f7f8;color:#222">
      <h2 style="margin:0 0 12px">${esc(title)}</h2>
      <pre style="white-space:pre-wrap;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px">${esc(detail)}</pre>
      <p>${esc(hint)}</p>
      <button onclick="history.back()" style="padding:8px 16px">Try again</button>
    </body>`))
}

function findLibreOffice() {
  if (process.platform === 'win32') {
    const roots = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)']
    ].filter(Boolean)

    for (const root of roots) {
      for (const executable of ['soffice.com', 'soffice.exe']) {
        const file = path.join(root, 'LibreOffice', 'program', executable)
        if (fs.existsSync(file)) return file
      }
    }

    return 'soffice'
  }

  if (process.platform === 'darwin') {
    return '/Applications/LibreOffice.app/Contents/MacOS/soffice'
  }

  return 'soffice'
}

function convertFile(command, input, output, profile) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [
      '--headless',
      '--nologo',
      '--nodefault',
      '--nolockcheck',
      `-env:UserInstallation=${profile}`,
      '--convert-to',
      'pdf',
      '--outdir',
      output,
      input
    ], { windowsHide: true })

    let errorOutput = ''

    child.stderr.on('data', data => {
      errorOutput += data.toString()
    })

    child.on('error', reject)

    child.on('close', code => {
      if (code === 0) resolve()
      else reject(new Error(errorOutput || `Conversion failed (${code})`))
    })
  })
}

ipcMain.handle('office:convert-to-pdf', async (_event, payload) => {
  const name = path.basename(payload.name || 'document')
  const extension = path.extname(name).toLowerCase()

  if (!['.doc', '.docx', '.ppt', '.pptx'].includes(extension)) {
    throw new Error('Unsupported Office file format.')
  }

  if (!payload.bytes || payload.bytes.byteLength > 100 * 1024 * 1024) {
    throw new Error('Invalid file or file exceeds 100 MB.')
  }

  const folder = await fsp.mkdtemp(
    path.join(os.tmpdir(), 'pdf-station-')
  )

  try {
    const input = path.join(folder, name)
    const output = path.join(
      folder,
      `${path.parse(name).name}.pdf`
    )

    const profile = `file://${path.join(folder, 'lo-profile').replace(/\\/g, '/')}`

    await fsp.writeFile(input, Buffer.from(payload.bytes))

    await convertFile(findLibreOffice(), input, folder, profile)

    if (!fs.existsSync(output)) {
      throw new Error('LibreOffice did not produce a PDF.')
    }

    const pdf = await fsp.readFile(output)

    return {
      name: path.basename(output),
      bytes: new Uint8Array(pdf)
    }
  } finally {
    await fsp.rm(folder, { recursive: true, force: true })
  }
})

// HTML (from a Word/Excel/text preview) -> real PDF, using Chromium's print engine.
ipcMain.handle('html:to-pdf', async (_event, html) => {
  if (typeof html !== 'string' || html.length > 150 * 1024 * 1024) throw new Error('Document too large to convert.')
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'pdf-station-'))
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } })
  try {
    const file = path.join(folder, 'doc.html')
    await fsp.writeFile(file, html, 'utf8')
    await win.loadFile(file)
    const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true })
    return new Uint8Array(pdf)
  } finally {
    win.destroy()
    await fsp.rm(folder, { recursive: true, force: true })
  }
})

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: 'PDF Station',
    // dist/ is what gets packaged; public/ is only there when running from source
    icon: path.join(__dirname, '..', dev ? 'public' : 'dist', 'pdf-station-logo.png'),
    backgroundColor: '#0b1020',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3 || url.startsWith('data:')) return
    errorPage(win, 'PDF Station could not start', `${desc} (${code})\n${url}`,
      dev ? 'The dev server is not reachable. Run "npm run dev" again, or use "npm run dev:web" to open it in your browser.'
          : 'The app files are missing. Run "npm run build" and start again.')
  })

  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return
    errorPage(win, 'PDF Station stopped unexpectedly', `Reason: ${details.reason} (exit code ${details.exitCode})`,
      'This can happen with very large files. Click "Try again" to reload.')
  })

  win.webContents.on('preload-error', (_e, file, err) => {
    console.error('Preload failed:', file, err)
  })

  if (dev) {
    win.loadURL('http://127.0.0.1:5173')
  } else {
    const file = path.join(__dirname, '..', 'dist', 'index.html')
    if (!fs.existsSync(file)) {
      errorPage(win, 'PDF Station could not start', `Missing file: ${file}`, 'Run "npm run build" first, then "npm start".')
    } else {
      win.loadFile(file)
    }
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

// Only one window: a second launch would fail to open the library (storage is locked),
// so focus the existing window instead. (Not in dev, so `npm run dev` always opens.)
const primary = dev || app.requestSingleInstanceLock()
if (!primary) app.quit()
app.on('second-instance', () => {
  const [w] = BrowserWindow.getAllWindows()
  if (w) { if (w.isMinimized()) w.restore(); w.focus() }
})

app.whenReady().then(() => {
  if (!primary) return
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})