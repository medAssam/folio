// Opens the installer that `npm run dist` just built, so the installed desktop app
// gets the latest code. Usage: npm run install:desktop
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const dir = path.join(__dirname, '..', 'release')
const setups = fs.existsSync(dir)
  ? fs.readdirSync(dir).filter(f => /Setup .*\.exe$/.test(f)).map(f => path.join(dir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  : []

if (!setups.length) {
  console.error('No installer found in release/. Run "npm run dist" first.')
  process.exit(1)
}

console.log('Opening', path.basename(setups[0]), '- close Folio (or PDF Station) if it is open, then follow the installer.')
spawn(setups[0], [], { detached: true, stdio: 'ignore' }).unref()
