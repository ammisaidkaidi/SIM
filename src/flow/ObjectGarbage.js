/**
 * src/flow/ObjectGarbage.js
 *
 * Registry and factory for Row instances.
 *
 * This is the ONLY class allowed to call `new Row()`.
 * All Row meta-properties are accessed via the exported ROW symbol map.
 *
 * Responsibilities
 * ────────────────
 *  • Enforce uniqueness: at most one Row exists per (tableName, id) pair.
 *  • Create Row instances when data arrives (process()).
 *  • Update existing instances in-place via Row.cloneFrom() — component
 *    references stay valid across server pushes.
 *  • Dispose instances when the server reports a deletion.
 *  • Listen to ROWS_CHANGED / ROWS_DELETED / SYNC_STATUS BroadcastChannel
 *    events automatically after attach() is called.
 *
 * Symbol access
 * ─────────────
 * Row internals are stored under Symbol keys (see Row.js / ROW).
 * ObjectGarbage uses them directly:
 *   row[ROW.DATA]           — live data object
 *   row[ROW.TABLE_NAME]     — 'products'
 *   row[ROW.DISPOSED]       — boolean
 *   row[ROW.DISPOSABLE]     — boolean
 *   row[ROW.KEY]            — registry key 'products:uuid'
 *   row[ROW.ID]             — row id
 *
 * Usage
 * ─────
 *   const gc = new ObjectGarbage({ makeReactive: Vue.reactive }).attach()
 *
 *   gc.process('products', rows)       // feed initial load or BC update
 *   const row = gc.get('products', id) // unique Row instance
 *   gc.detach()                        // stop BC listeners on unmount
 */

import { listenFor, EVT } from './broadcast.js'
import { Row, ROW }       from './Row.js'

export class ObjectGarbage {
  /**
   * @param {object}  [opts]
   * @param {function(Object): Object} [opts.makeReactive]
   *   Wrap each new row's data object (e.g. Vue.reactive).
   * @param {function(Row): void} [opts.onCreate]
   * @param {function(Row): void} [opts.onUpdate]
   * @param {function(Row): void} [opts.onDispose]
   */
  constructor(opts = {}) {
    /**
     * Primary registry.  Key = `${tableName}:${id}`.
     * @type {Map<string, Row>}
     */
    this._registry = new Map()

    /**
     * Secondary index: tableName → Set<registryKey>.
     * Allows getTable() without scanning the full registry.
     * @type {Map<string, Set<string>>}
     */
    this._tableIndex = new Map()

    this._makeReactive = opts.makeReactive ?? ((x) => x)
    this._onCreate     = opts.onCreate     ?? null
    this._onUpdate     = opts.onUpdate     ?? null
    this._onDispose    = opts.onDispose    ?? null

    /** @type {Function[]} BC unsubscribe callbacks */
    this._unsubs = []
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Start listening for BroadcastChannel events from the Service Worker.
   * Call once after construction.
   * @returns {this}
   */
  attach() {
    this._unsubs.push(
      listenFor(EVT.ROWS_CHANGED, (evt) => {
        this.process(evt.tableName, evt.rows ?? [])
      }),
      listenFor(EVT.ROWS_DELETED, (evt) => {
        this.processDeleted(evt.tableName, evt.ids ?? [])
      }),
      listenFor(EVT.SYNC_STATUS, (evt) => {
        this._applySyncStatus(evt.tableName, evt.rowIds, evt.status)
      }),
    )
    return this
  }

  /**
   * Stop listening.  Call on module unload / component unmount.
   */
  detach() {
    this._unsubs.forEach((fn) => fn())
    this._unsubs = []
  }

  // ── Main API ──────────────────────────────────────────────────────────────

  /**
   * Process a batch of plain row objects from the Service Worker.
   *
   * Existing Row → cloneFrom(obj)           (same instance, data updated in-place)
   * New id       → new Row(…)               (registered, callbacks fired)
   *
   * Row meta-properties (tableName, disposed, …) live under Symbol keys and
   * are never touched by cloneFrom() which only writes to ROW.DATA.
   *
   * @param {string}   tableName
   * @param {Object[]} rows  Plain JSON objects (no Symbol keys).
   */
  process(tableName, rows) {
    for (const obj of rows) {
      if (!obj?.id) continue

      const key = `${tableName}:${obj.id}`

      if (this._registry.has(key)) {
        // Update existing instance — preserves all references held by components
        const row = this._registry.get(key)
        row.cloneFrom(obj)                   // writes only to row[ROW.DATA]
        this._onUpdate?.(row)
      } else {
        // Create a new, unique Row for this (tableName, id) pair
        const data = this._makeReactive({ ...obj })
        const row  = new Row(tableName, data, this)
        this._register(key, tableName, row)
        this._onCreate?.(row)
        if (this._onDispose) row.onDispose(this._onDispose)
      }
    }
  }

  /**
   * Handle server-reported deletions.
   *
   * If  row[ROW.DISPOSABLE] === true  (default):  dispose the Row.
   * If  row[ROW.DISPOSABLE] === false :  keep the instance alive as a
   *   stale snapshot and mark row[ROW.DATA].deleted = true.
   *
   * @param {string}   tableName
   * @param {string[]} ids
   */
  processDeleted(tableName, ids) {
    for (const id of ids) {
      const key = `${tableName}:${id}`
      const row = this._registry.get(key)
      if (!row) continue

      if (row[ROW.DISPOSABLE]) {
        row.dispose()                          // calls this._remove(key) internally
      } else {
        row[ROW.DATA].deleted = true           // mark stale without disposing
      }
    }
  }

  // ── Lookups ───────────────────────────────────────────────────────────────

  /**
   * Get the unique Row for a (tableName, id) pair.
   * @param {string} tableName
   * @param {string} id
   * @returns {Row|undefined}
   */
  get(tableName, id) {
    return this._registry.get(`${tableName}:${id}`)
  }

  /**
   * All live (non-disposed) Rows for a table.
   * @param {string} tableName
   * @returns {Row[]}
   */
  getTable(tableName) {
    const keys = this._tableIndex.get(tableName)
    if (!keys) return []
    const rows = []
    for (const key of keys) {
      const row = this._registry.get(key)
      // row[ROW.DISPOSED] is false for live rows
      if (row && !row[ROW.DISPOSED]) rows.push(row)
    }
    return rows
  }

  /**
   * Total number of live Row instances.
   * @returns {number}
   */
  get size() { return this._registry.size }

  // ── Promise-based getter ──────────────────────────────────────────────────

  /**
   * Get or wait for a Row.
   * Resolves immediately if already registered; otherwise waits for the next
   * ROWS_CHANGED event that brings the requested (tableName, id).
   *
   * @param {string} tableName
   * @param {string} id
   * @param {number} [timeout=5000]
   * @returns {Promise<Row>}
   */
  waitFor(tableName, id, timeout = 5_000) {
    const existing = this.get(tableName, id)
    if (existing) return Promise.resolve(existing)

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub()
        reject(new Error(`[ObjectGarbage] waitFor(${tableName}, ${id}) timed out`))
      }, timeout)

      const unsub = listenFor(EVT.ROWS_CHANGED, (evt) => {
        if (evt.tableName !== tableName) return
        const row = this.get(tableName, id)
        if (row) { clearTimeout(timer); unsub(); resolve(row) }
      })
    })
  }

  // ── Bulk dispose ──────────────────────────────────────────────────────────

  /**
   * Dispose every registered Row.  Call on user logout or full data reset.
   */
  disposeAll() {
    // Snapshot keys before iterating — dispose() mutates the registry
    for (const row of [...this._registry.values()]) {
      row.dispose()
    }
    this._tableIndex.clear()
  }

  // ── Called by Row.dispose() ───────────────────────────────────────────────

  /**
   * Remove a Row from the registry.
   * Called by Row.dispose() via row[ROW.REGISTRY]._remove(key).
   * Do not call directly.
   *
   * @param {string} key  `${tableName}:${id}`
   */
  _remove(key) {
    const row = this._registry.get(key)
    if (!row) return
    this._registry.delete(key)
    // row[ROW.TABLE_NAME] is safe to read even after dispose() is in progress
    // because ROW.DISPOSED is set first, then _remove() is called
    this._tableIndex.get(row[ROW.TABLE_NAME])?.delete(key)
  }

  // ── Private ───────────────────────────────────────────────────────────────

  _register(key, tableName, row) {
    this._registry.set(key, row)
    if (!this._tableIndex.has(tableName)) {
      this._tableIndex.set(tableName, new Set())
    }
    this._tableIndex.get(tableName).add(key)
  }

  /**
   * Update syncStatus in the data payload of affected rows.
   * Written to row[ROW.DATA].syncStatus — not a meta-Symbol — so Vue
   * reactivity picks it up normally.
   *
   * @param {string}   tableName
   * @param {string[]} rowIds
   * @param {string}   status
   */
  _applySyncStatus(tableName, rowIds, status) {
    for (const id of rowIds) {
      const row = this.get(tableName, id)
      if (row) row[ROW.DATA].syncStatus = status
    }
  }
}
