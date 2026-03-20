import { createApp } from 'vue'
import { createPinia } from 'pinia'
import router from './router/index.js'
import './assets/styles.css'

// ── Phase 1: mount loader immediately so the screen is never blank ────────────
import AppLoader from './components/AppLoader.vue'
const loaderApp = createApp(AppLoader, { message: 'Opening local database…' })
loaderApp.mount('#app')

// ── Phase 2: build store chain + open IndexedDB (+ optional Supabase sync) ───
import { initApi } from './data/api.js'
navigator.serviceWorker.register('/src/flow/sw/worker.js', { type: 'module' })
async function bootstrap() {
  try {
    await initApi()
  } catch (err) {
    console.error('[StockOS] initApi() failed — starting with empty state.', err)
  }

  loaderApp.unmount()

  const { default: App } = await import('./App.vue')
  const app = createApp(App)
    .use(createPinia())
    .use(router)

  // ── Global error handler ────────────────────────────────────────────────────
  app.config.errorHandler = (err, _instance, info) => {
    console.error('[StockOS] Vue error —', info, err)
    // Import notify lazily to avoid circular dep at module level
    import('./composables/useNotify.js').then(({ useNotify }) => {
      const { notify } = useNotify()
      notify.error(`Unexpected error: ${err?.message || err}`, 8000)
    }).catch(() => { })
  }

  app.config.warnHandler = (msg) => {
    if (import.meta.env.DEV) console.warn('[StockOS]', msg)
  }

  app.mount('#app')
}

bootstrap()
