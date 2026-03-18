import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [vue()],

  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },

  optimizeDeps: {
    include: ['@supabase/supabase-js', 'xlsx'],
  },

  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        manualChunks: {
          supabase: ['@supabase/supabase-js'],
          xlsx:     ['xlsx'],
          vendor:   ['vue', 'vue-router', 'pinia'],
        },
      },
    },
  },
})
