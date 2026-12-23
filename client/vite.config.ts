import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true,
      },
    },
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/')
          if (
            normalizedId.includes('/src/components/ui/ThemeToggle') ||
            normalizedId.includes('/src/components/BrandLogo') ||
            normalizedId.includes('/src/components/icons/HumanIcons')
          ) {
            return 'ui-core'
          }
          if (id.includes('node_modules')) {
            if (id.includes('@react-three/drei')) {
              return 'vendor-three-drei'
            }
            if (id.includes('@react-three')) {
              return 'vendor-three-react'
            }
            if (id.includes('three/examples') || id.includes('three\\examples') || id.includes('three-stdlib')) {
              return 'vendor-three-extras'
            }
            if (id.includes('/three/') || id.includes('\\three\\')) {
              return 'vendor-three-core'
            }
            if (id.includes('xlsx')) {
              return 'vendor-xlsx'
            }
            if (id.includes('recharts')) {
              return 'vendor-recharts'
            }
            if (id.includes('@supabase')) {
              return 'vendor-supabase'
            }
            if (id.includes('framer-motion') || id.includes('gsap')) {
              return 'vendor-motion'
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor-react'
            }
            if (id.includes('socket.io-client') || id.includes('engine.io-client')) {
              return 'vendor-socket'
            }
            if (id.includes('monaco-editor') || id.includes('@monaco-editor')) {
              return 'vendor-monaco'
            }
            return 'vendor-common'
          }
        },
      },
    },
  },
})

