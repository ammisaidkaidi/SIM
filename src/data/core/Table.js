import { reactive } from 'vue'

/**
 * Reactive in-memory cache for a single database table.
 *
 * Rules:
 *  - newRow() allocates a shape but does NOT persist.
 *  - save(row) writes to the server first; updates local cache on success.
 *  - delete(id) removes from server first; removes from cache on success.
 *
 * @template T
 */
export class Table {
  /**
   * @param {string} name - table name matching SCHEMA
   * @param {import('./Store.js').Store} store - the source store (ServerStore in production)
   */
  constructor(name, store) {
    this.name  = name
    this._store = store

    /**
     * The reactive row cache. Vue components read directly from this array.
     * It is the ONLY mutable state in the entire data layer visible to the UI.
     * @type {T[]}
     */
    this.rows = reactive([])
  }

  // ── Seed the cache from an already-fetched array (called by Memory.init) ───
  _hydrate(rows) {
    this.rows.splice(0, this.rows.length, ...rows)
  }

  // ── Apply a server-push delta event ─────────────────────────────────────────
  _applyDelta({ deletes = [], updates = [] }) {
    for (const { id } of deletes) {
      const i = this.rows.findIndex(r => r.id === id)
      if (i > -1) this.rows.splice(i, 1)
    }
    for (const row of updates) {
      const i = this.rows.findIndex(r => r.id === row.id)
      if (i > -1) this.rows[i] = row
      else        this.rows.push(row)
    }
  }

  // ── Public API ───────────────────────────────────────────────────────────────

  /**
   * Allocate a new empty row object — does NOT insert into DB.
   * @returns {Promise<T>}
   */
  async newRow() {
    return this._store.newRow(this.name)
  }

  /**
   * Persist a row (create or update).
   * Writes to the store first; updates the local cache only on success.
   * @param {T} row
   * @returns {Promise<T>} the saved row as returned by the store
   */
  async save(row) {
    const saved = await this._store.saveRow(this.name, row)
    const i = this.rows.findIndex(r => r.id === saved.id)
    if (i > -1) this.rows[i] = saved
    else        this.rows.push(saved)
    return saved
  }

  /**
   * Delete a row by id.
   * Removes from store first; removes from cache only on success.
   * @param {any} id
   */
  async delete(id) {
    await this._store.deleteRow(this.name, id)
    const i = this.rows.findIndex(r => r.id === id)
    if (i > -1) this.rows.splice(i, 1)
  }

  /**
   * Find a row by id (synchronous, reads from cache).
   * @param {any} id
   * @returns {T|undefined}
   */
  find(id) {
    return this.rows.find(r => r.id === id)
  }
}
