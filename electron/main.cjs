const { app, BrowserWindow, shell, ipcMain, dialog, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const { spawn } = require('child_process')

const dev = process.argv.includes('--dev')

// Never fail silently in the main process either
process.on('uncaughtException', err => {
  console.error(err)
  dialog.showErrorBox('Folio error', String((err && err.stack) || err))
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
ipcMain.handle('html:to-pdf', async (_event, html, page) => {
  if (typeof html !== 'string' || html.length > 150 * 1024 * 1024) throw new Error('Document too large to convert.')
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'pdf-station-'))
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } })
  try {
    const file = path.join(folder, 'doc.html')
    await fsp.writeFile(file, html, 'utf8')
    await win.loadFile(file)
    // page (optional, inches): { width, height, margin } from the document editor
    const num = (x, lo, hi) => typeof x === 'number' && x >= lo && x <= hi
    const opts = { pageSize: 'A4', printBackground: true }
    if (page && num(page.width, 1, 50) && num(page.height, 1, 50) && num(page.margin, 0, 5)) {
      const m = page.margin
      Object.assign(opts, { pageSize: { width: page.width, height: page.height }, margins: { top: m, bottom: m, left: m, right: m }, preferCSSPageSize: true })
    }
    const pdf = await win.webContents.printToPDF(opts)
    return new Uint8Array(pdf)
  } finally {
    win.destroy()
    await fsp.rm(folder, { recursive: true, force: true })
  }
})

// Files opened from Explorer ("Open with Folio", double-click): Windows passes their paths on the command line
const OPENABLE = ['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.txt', '.jpg', '.jpeg', '.png', '.webp']
let pendingFiles = []
const filesFrom = argv => argv.slice(app.isPackaged ? 1 : 2).filter(a => !a.startsWith('-') && OPENABLE.includes(path.extname(a).toLowerCase()))
async function readFiles(paths) {
  const out = []
  for (const p of paths) {
    try {
      const st = await fsp.stat(p)
      if (!st.isFile()) continue
      if (st.size > 500 * 1024 * 1024) { dialog.showErrorBox('File too large', `${path.basename(p)} is larger than 500 MB.`); continue }
      out.push({ name: path.basename(p), bytes: new Uint8Array(await fsp.readFile(p)) })
    } catch (e) { dialog.showErrorBox('Could not open file', `${p}\n\n${e.message}`) }
  }
  return out
}
ipcMain.handle('files:pending', async () => { const p = pendingFiles; pendingFiles = []; return readFiles(p) })

// The Windows buttons in the top bar follow the app theme (light / dark)
ipcMain.on('titlebar:color', (e, color) => {
  const w = BrowserWindow.fromWebContents(e.sender)
  if (w && typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) try { w.setTitleBarOverlay({ color, symbolColor: '#f4f4f5' }) } catch {}
})

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: 'Folio',
    // dist/ is what gets packaged; public/ is only there when running from source
    icon: path.join(__dirname, '..', dev ? 'public' : 'dist', 'folio-logo.png'),
    backgroundColor: '#f6f6f7',
    autoHideMenuBar: true,
    // The app's own dark top bar is the title bar; Windows draws its buttons on top of it
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#111113', symbolColor: '#f4f4f5', height: 56 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  // Closing with unsaved annotations or page changes: ask instead of losing them
  win.webContents.on('will-prevent-unload', e => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Close anyway', 'Keep working'], defaultId: 1, cancelId: 1,
      title: 'Unsaved changes', message: 'You have unsaved changes.', detail: 'If you close now, your annotations or page changes will be lost.'
    })
    if (choice === 0) e.preventDefault()
  })

  // The app never navigates away from itself (e.g. a file dropped outside the drop area)
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) }
  })
  // Right-click in text: spelling suggestions, cut / copy / paste
  win.webContents.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return
    const items = []
    if (p.misspelledWord) {
      p.dictionarySuggestions.slice(0, 5).forEach(s => items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) }))
      items.push({ label: 'Add to dictionary', click: () => win.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' })
    }
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' })
    else items.push({ role: 'copy' })
    Menu.buildFromTemplate(items).popup({ window: win })
  })

  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'))

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3 || url.startsWith('data:')) return
    errorPage(win, 'Folio could not start', `${desc} (${code})\n${url}`,
      dev ? 'The dev server is not reachable. Run "npm run dev" again, or use "npm run dev:web" to open it in your browser.'
          : 'The app files are missing. Run "npm run build" and start again.')
  })

  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return
    errorPage(win, 'Folio stopped unexpectedly', `Reason: ${details.reason} (exit code ${details.exitCode})`,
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
      errorPage(win, 'Folio could not start', `Missing file: ${file}`, 'Run "npm run build" first, then "npm start".')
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
// A separate --user-data-dir (e.g. a test profile) gets its own lock.
const udArg = process.argv.find(a => a.startsWith('--user-data-dir='))
if (udArg) app.setPath('userData', udArg.slice('--user-data-dir='.length))
// The app was called "PDF Station" before: keep using that data folder so the library is still there
else app.setPath('userData', path.join(app.getPath('appData'), 'PDF Station'))
const primary = dev || app.requestSingleInstanceLock()
if (!primary) app.quit()
Menu.setApplicationMenu(null) // no File/Edit/View menu bar: the app has its own
app.on('second-instance', async (_e, argv) => {
  const [w] = BrowserWindow.getAllWindows()
  if (!w) return
  if (w.isMinimized()) w.restore(); w.focus()
  const files = await readFiles(filesFrom(argv))
  if (files.length) w.webContents.send('files:open', files)
})

app.whenReady().then(() => {
  if (!primary) return
  pendingFiles = filesFrom(process.argv)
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