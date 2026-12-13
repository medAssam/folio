import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    // don't watch build output: the installer build locks files in release/
    watch: { ignored: ['**/release/**', '**/dist/**', '**/web-dist/**'] }
  }
})
