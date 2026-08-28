// The bar preview page (see main.tsx). Its own vite config so it never
// touches the electron-vite build: a plain React dev server rooted here,
// on a fixed port the screenshot commands can rely on.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  define: { __OBELISK_VERSION__: JSON.stringify('preview') },
  server: { port: 5177, strictPort: true }
})
