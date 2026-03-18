/**
 * data/api.js — Singleton entry point for the entire data layer.
 *
 * Chain selected automatically based on env vars:
 *   VITE_SUPABASE_URL set → SupabaseStore → IndexedDBStore → Memory
 *   VITE_API_URL set      → ServerStore   → IndexedDBStore → Memory
 *   Neither              → IndexedDBStore directly         → Memory
 *
 * IMPORTANT: `memory` is accessed via the `getMemory()` helper inside db.js
 * to avoid ES module binding caching issues. Views never import memory directly.
 */

import { IndexedDBStore } from './stores/IndexedDBStore.js'
import { Memory }         from './core/Memory.js'

const USE_SUPABASE = !!import.meta.env?.VITE_SUPABASE_URL
const USE_API      = !!import.meta.env?.VITE_API_URL

// ── Internal mutable state ───────────────────────────────────────────────────
let _localStore  = new IndexedDBStore()
let _serverStore = _localStore          // placeholder until initApi()
let _memory      = new Memory(_localStore)

// ── Public exports (live getters) ────────────────────────────────────────────
export function getMemory()      { return _memory }
export function getServerStore() { return _serverStore }
export function getLocalStore()  { return _localStore }

// Legacy named exports — used by composables that imported before initApi()
export { _localStore as localStore, _serverStore as serverStore, _memory as memory }

async function buildStoreChain() {
  const localStore = new IndexedDBStore()
  if (USE_SUPABASE) {
    const { SupabaseStore } = await import('./stores/SupabaseStore.js')
    return { store: new SupabaseStore(localStore), localStore }
  }
  if (USE_API) {
    const { ServerStore } = await import('./stores/ServerStore.js')
    return {
      store: new ServerStore(localStore, {
        apiUrl: import.meta.env.VITE_API_URL,
        wsUrl:  import.meta.env.VITE_WS_URL ?? '',
      }),
      localStore,
    }
  }
  return { store: localStore, localStore }
}

/**
 * initApi() — called ONCE in main.js before app.mount().
 * Replaces the placeholder stores with the real chain, then calls Memory.init().
 */
export async function initApi() {
  const { store, localStore } = await buildStoreChain()
  _localStore  = localStore
  _serverStore = store
  _memory      = new Memory(store)
  await _memory.init()
  return _memory
}

/** Full API object */
export const api = {
  get store()  { return _serverStore },
  get memory() { return _memory },
}
