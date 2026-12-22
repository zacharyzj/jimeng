import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  optimizeDeps: { entries: ['index.html'], include: ['webm-muxer', 'mammoth', 'pdfjs-dist'] },
  plugins: [
    {
      name: 'pdf-character-maps',
      apply: 'build',
      async writeBundle({ dir }) {
        // PDF.js must fetch the original CMap filenames, including on offline installs.
        if (dir) await cp('node_modules/pdfjs-dist/cmaps', join(dir, 'cmaps'), { recursive: true })
      },
    },
  ],
})
