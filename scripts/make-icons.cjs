// Renders public/folio-logo.svg into the PNG icons the app, installer and Store need.
// Run: npx electron scripts/make-icons.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const JOBS = [ // [file, width, height, padding as a fraction of the shorter side]
  ['public/folio-logo.png', 512, 512, 0],
  ['build/appx/StoreLogo.png', 50, 50, 0],
  ['build/appx/Square44x44Logo.png', 44, 44, 0],
  ['build/appx/Square150x150Logo.png', 150, 150, 0.12],
  ['build/appx/Wide310x150Logo.png', 310, 150, 0.12],
  ['build/appx/LargeTile.png', 310, 310, 0.12],
  ['build/appx/SmallTile.png', 71, 71, 0.08]
]

function render(svg, jobs) { // runs in the page
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(jobs.map(([file, w, h, pad]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h
      const s = Math.min(w, h) * (1 - 2 * pad), g = c.getContext('2d')
      g.imageSmoothingQuality = 'high'
      g.drawImage(img, (w - s) / 2, (h - s) / 2, s, s)
      return [file, c.toDataURL('image/png').split(',')[1]]
    }))
    img.onerror = reject
    img.src = 'data:image/svg+xml;base64,' + btoa(svg)
  })
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(root, 'public/folio-logo.svg'), 'utf8')
  const w = new BrowserWindow({ show: false })
  await w.loadURL('data:text/html,<!doctype html><title>icons</title>')
  const out = await w.webContents.executeJavaScript(`(${render})(${JSON.stringify(svg)}, ${JSON.stringify(JOBS)})`)
  for (const [file, b64] of out) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), Buffer.from(b64, 'base64'))
    console.log('wrote', file)
  }
  app.quit()
})
