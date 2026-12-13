// Renders public/folio-logo.svg into the PNG icons the app, installer and Store need.
// Run: npx electron scripts/make-icons.cjs
// Also writes test-screenshots/icon-preview.png: real Windows sizes, enlarged 4x, on light and dark.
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
    }).concat([preview()]))
    function preview() {
      const sizes = [16, 24, 32, 48], Z = 4, c = document.createElement('canvas'), g = c.getContext('2d')
      c.width = 40 + sizes.reduce((a, s) => a + s * Z + 40, 0) + 296; c.height = 2 * (48 * Z + 60) + 20
      ;['#f3f3f3', '#1f1f1f'].forEach((bg, row) => {
        const y0 = row * (48 * Z + 60) + 10; g.fillStyle = bg; g.fillRect(0, y0, c.width, 48 * Z + 60)
        let x = 40
        for (const s of sizes) {
          const t = document.createElement('canvas'); t.width = t.height = s; t.getContext('2d').drawImage(img, 0, 0, s, s)
          g.imageSmoothingEnabled = false; g.drawImage(t, x, y0 + 30, s * Z, s * Z)
          g.fillStyle = row ? '#ccc' : '#333'; g.font = '14px sans-serif'; g.fillText(s + ' px', x, y0 + 22); x += s * Z + 40
        }
        g.imageSmoothingEnabled = true; g.drawImage(img, x, y0 + 30, 192, 192); g.fillText('large', x, y0 + 22)
      })
      return ['test-screenshots/icon-preview.png', c.toDataURL('image/png').split(',')[1]]
    }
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
