/**
 * Public API of the data layer.
 * Import from '@/data' — never import directly from core/ or stores/.
 *
 * @example
 * import { getMemory, initApi } from '@/data'
 * import { IndexedDBStore, SupabaseStore } from '@/data'
 */

// ── Live getter functions (always return the current instance) ────────────────
export { getMemory, getServerStore, getLocalStore, initApi, api } from './api.js'

// ── Legacy named bindings (snapshot at import time — prefer getters above) ───
export { memory, serverStore, localStore } from './api.js'

// ── Core classes ─────────────────────────────────────────────────────────────
export { Store }          from './core/Store.js'
export { Table }          from './core/Table.js'
export { Memory }         from './core/Memory.js'

// ── Store implementations ─────────────────────────────────────────────────────
export { IndexedDBStore } from './stores/IndexedDBStore.js'
export { ServerStore }    from './stores/ServerStore.js'
export { SQLiteStore }    from './stores/SQLiteStore.js'
export { SupabaseStore }  from './stores/SupabaseStore.js'

// ── Schema ────────────────────────────────────────────────────────────────────
export {
  SCHEMA, TABLE_NAMES, DB_NAME, DB_VERSION, UPDATE_DATE_KEY,
} from './schema.js'
