import { Store } from '../core/Store.js'
import { SCHEMA, DB_NAME, DB_VERSION } from '../schema.js'
import { uuid, now } from '@/utils/helpers.js'

/**
 * IndexedDBStore — persists all data in the browser's IndexedDB.
 *
 * Used as the LocalStore inside ServerStore on web/Electron targets.
 * Can also be used as a standalone store when there is no backend.
 *
 * LocalStore is null — this is the bottom of the persistence chain.
 */
export class IndexedDBStore extends Store {
  constructor() {
    super()
    /** @type {IDBDatabase|null} */
    this._db = null
  }

  get LocalStore() { return null }

  // ── Open / upgrade the database ─────────────────────────────────────────────

  async _open() {
    if (this._db) return this._db
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION)

      req.onupgradeneeded = e => {
        const db = e.target.result
        for (const schema of SCHEMA) {
          if (!db.objectStoreNames.contains(schema.name)) {
            const store = db.createObjectStore(schema.name, { keyPath: schema.keyPath })
            for (const idx of (schema.indexes || [])) {
              store.createIndex(idx.name, idx.keyPath, { unique: !!idx.unique })
            }
          }
        }
      }
      req.onsuccess = e => { this._db = e.target.result; resolve(this._db) }
      req.onerror   = e => reject(e.target.error)
    })
  }

  // ── Low-level IDB helpers ────────────────────────────────────────────────────

  async _tx(storeName, mode, fn) {
    const db = await this._open()
    return new Promise((resolve, reject) => {
      const tx    = db.transaction(storeName, mode)
      const store = tx.objectStore(storeName)
      const req   = fn(store)
      if (req) {
        req.onsuccess = e => resolve(e.target.result)
        req.onerror   = e => reject(e.target.error)
      } else {
        tx.oncomplete = () => resolve()
        tx.onerror    = e  => reject(e.target.error)
      }
    })
  }

  // ── Store interface implementation ───────────────────────────────────────────

  async getNewId(_tableName) {
    return uuid()
  }

  async newRow(tableName) {
    const id = await this.getNewId(tableName)
    return { id, created_at: now() }
  }

  async auth(_user, _callback) {
    // No auth required for IndexedDB-only mode
    return true
  }

  /**
   * init() for IndexedDB just opens the database.
   * Hydration of Memory is done by Memory.init() calling getAll().
   */
  async init() {
    await this._open()
  }

  async getAll(tableName) {
    return new Promise(async (resolve, reject) => {
      const db = await this._open()
      const tx  = db.transaction(tableName, 'readonly')
      const req = tx.objectStore(tableName).getAll()
      req.onsuccess = e => resolve(e.target.result || [])
      req.onerror   = e => reject(e.target.error)
    })
  }

  async saveRow(tableName, row) {
    const n = now()
    const saved = {
      ...row,
      updated_at: n,
      created_at: row.created_at || n,
      id:         row.id || uuid(),
    }
    await this._tx(tableName, 'readwrite', store => store.put(saved))
    return saved
  }

  async deleteRow(tableName, id) {
    await this._tx(tableName, 'readwrite', store => store.delete(id))
  }

  /**
   * Bulk-apply a delta received from the server.
   * Used by ServerStore after an API sync.
   * @param {string} tableName
   * @param {{ deletes:{id:any}[], updates:object[] }} delta
   */
  async applyDelta(tableName, { deletes = [], updates = [] }) {
    const db = await this._open()
    return new Promise((resolve, reject) => {
      const tx    = db.transaction(tableName, 'readwrite')
      const store = tx.objectStore(tableName)
      for (const { id } of deletes) store.delete(id)
      for (const row of updates)    store.put(row)
      tx.oncomplete = resolve
      tx.onerror    = e => reject(e.target.error)
    })
  }

  /**
   * Clear all data from all tables (used for reset / re-seed).
   */
  async clearAll() {
    const db = await this._open()
    for (const schema of SCHEMA) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(schema.name, 'readwrite')
        tx.objectStore(schema.name).clear()
        tx.oncomplete = resolve
        tx.onerror    = e => reject(e.target.error)
      })
    }
  }
}
