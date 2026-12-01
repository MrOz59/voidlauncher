const { execSync } = require('child_process')
const fs = require('fs')
const path = require('path')

// Recreate the output so a previous compilation layout can never leave a
// stale preload.js behind. Electron loads this file before the renderer and a
// stale copy produces an API mismatch that hot reload cannot repair.
const distDir = path.join(__dirname, 'dist-preload')
fs.rmSync(distDir, { recursive: true, force: true })
fs.mkdirSync(distDir, { recursive: true })

// Compile preload scripts
console.log('Compiling preload scripts...')
execSync('npx tsc src/main/preload.ts src/main/storeWebviewPreload.ts --outDir dist-preload --module commonjs --target es2020 --esModuleInterop --skipLibCheck', {
  stdio: 'inherit'
})

console.log('Preload scripts compiled successfully!')
