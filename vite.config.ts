import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The one declaration of the @/ alias is `paths` in tsconfig.json: the server's build reads it there too.
  resolve: { tsconfigPaths: true },
  // One chunk on purpose: after a deployment an older chunk no longer exists, so nothing is loaded lazily.
  build: { chunkSizeWarningLimit: 1000 },
  test: { environment: 'node' },
})
