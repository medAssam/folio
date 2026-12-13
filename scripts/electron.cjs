// Starts Electron reliably, or explains clearly why it can't.
// Usage: node scripts/electron.cjs [--dev]
const { spawn } = require('child_process')

let electronPath
try {
  electronPath = require('electron') // resolves to the electron.exe path
} catch {
  electronPath = null
}

if (!electronPath || typeof electronPath !== 'string') {
  console.error(`
  ------------------------------------------------------------
   Electron is not installed correctly (its binary is missing).
   The app still works in your browser:   npm run dev:web

   To repair Electron, see "Electron won't start" in README.md:
     1. Use Node 22 LTS  (node -v)
     2. npm run fix:electron
  ------------------------------------------------------------
`)
  process.exit(1)
}

// VS Code and some terminals set this; it makes electron.exe act like plain
// Node, so the window never opens and nothing is printed.
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electronPath, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: false })
child.on('error', err => {
  console.error('Could not start Electron:', err.message, '\nTry: npm run dev:web')
  process.exit(1)
})
child.on('exit', code => process.exit(code ?? 0))
