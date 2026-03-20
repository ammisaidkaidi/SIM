/**
 * src/flow/Table.js
 *
 * Main-thread reactive table.
 *
 * Each Table instance declares which BroadcastChannel "subscription IDs"
 * it is interested in (the id property).  When the SW broadcasts a
 * ROWS_CHANGED or ROWS_DELETED event whose id_list overlaps with
 * this.id, the Table updates its rows array in-place.
 *
 * Works with any reactive primitive:
 *   • Vue 3   — pass `makeReactive: Vue.reactive`
 *   • Plain   — rows is a plain Array (you can watch it with a Proxy)
 *
 * Usage:
 *   // Subscribe to ALL clients
 *   const clients = new Table(['clients'], 'clients')
 *
 *   // Subscribe to order lines for a specific order only
 *   const lines = new Table([`items_${orderId}`], 'orderLines')
 *
 *   // Subscribe to all payments for a client
 *   const payments = new Table([`payments_${clientId}`], 'sPayments')
 *
 *   // Hydrate with initial data (from Orchestrator.getAll)
 *   clients.hydrate(await orchestrator.getAll('clients'))
 *
 *   // Destroy when component unmounts
 *   onUnmounted(() => clients.destroy())
 */

import { listenFor, EVT } from './broadcast.js'

export class Table {
  /**
   * @param {string|string[]} id
   *   One or more subscription channel IDs.  Any event whose id_list
   *   overlaps with this.id triggers an update.
   *
   * @param {string} tableName
   *   The logical table name (must match LocalDB + FLOW_CONFIG keys).
   *
   * @param {object} [opts]
   * @param {function(any[]): any[]} [opts.makeReactive]
   *   Optional factory to wrap the rows array (e.g. Vue.reactive).
   * @param {boolean} [opts.includeDeleted=false]
   *   Keep soft-deleted rows in this.rows (default: filter them out).
   * @param {function(Object[]): void} [opts.onChange]
   *   Optional callback invoked after every mutation.
   */
  constructor(id, tableName, opts = {}) {
    /** @type {string[]} Subscription channel IDs */
    this.id        = Array.isArray(id) ? id : [id]
    this.tableName = tableName

    /**
     * The reactive row cache.
     * Write to it only through _applyUpserts / _applyDeletes to keep it correct.
     * @type {Object[]}
     */
    this.rows = opts.makeReactive ? opts.makeReactive([]) : []

    this._includeDeleted = opts.includeDeleted || false
    this._onChange       = opts.onChange        || null

    /** @type {Function[]} Unsubscribe callbacks */
    this._unsubs = []

    this._attach()
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Populate rows from an initial snapshot.
   * Typically called once on component mount with data from Orchestrator.getAll().
   *
   * @param {Object[]} rows
   */
  hydrate(rows) {
    const filtered = this._includeDeleted
      ? rows
      : rows.filter((r) => !r.deleted)

    this.rows.splice(0, this.rows.length, ...filtered)
    this._onChange?.(this.rows)
  }

  /**
   * Find a row by primary key.
   * @param {string} id
   * @returns {Object|undefined}
   */
  find(id) {
    return this.rows.find((r) => r.id === id)
  }

  /**
   * Find rows matching a predicate.
   * @param {function(Object): boolean} predicate
   * @returns {Object[]}
   */
  filter(predicate) {
    return this.rows.filter(predicate)
  }

  /**
   * Stop listening for broadcast events.
   * Always call this on component/module unmount to prevent memory leaks.
   */
  destroy() {
    this._unsubs.forEach((fn) => fn())
    this._unsubs = []
  }

  // ── Subscription ──────────────────────────────────────────────────────────

  _attach() {
    this._unsubs.push(
      listenFor(EVT.ROWS_CHANGED, (evt) => {
        if (!this._matches(evt.id_list)) return
        this._applyUpserts(evt.rows)
      }),

      listenFor(EVT.ROWS_DELETED, (evt) => {
        if (!this._matches(evt.id_list)) return
        this._applyDeletes(evt.ids)
      }),

      listenFor(EVT.SYNC_STATUS, (evt) => {
        if (evt.tableName !== this.tableName) return
        this._applySyncStatus(evt.rowIds, evt.status)
      }),
    )
  }

  // ── Matching ──────────────────────────────────────────────────────────────

  /**
   * Returns true if ANY element of eventIdList is present in this.id.
   * @param {string[]} eventIdList
   */
  _matches(eventIdList) {
    return eventIdList.some((eid) => this.id.includes(eid))
  }

  // ── Mutations ─────────────────────────────────────────────────────────────

  _applyUpserts(rows) {
    let mutated = false
    for (const row of rows) {
      if (!this._includeDeleted && row.deleted) {
        mutated = this._remove(row.id) || mutated
        continue
      }
      const i = this.rows.findIndex((r) => r.id === row.id)
      if (i > -1) { this.rows[i] = row; mutated = true }
      else        { this.rows.push(row); mutated = true }
    }
    if (mutated) this._onChange?.(this.rows)
  }

  _applyDeletes(ids) {
    let mutated = false
    for (const id of ids) {
      mutated = this._remove(id) || mutated
    }
    if (mutated) this._onChange?.(this.rows)
  }

  _applySyncStatus(rowIds, status) {
    const set = new Set(rowIds)
    let mutated = false
    for (let i = 0; i < this.rows.length; i++) {
      if (set.has(this.rows[i].id)) {
        this.rows[i] = { ...this.rows[i], syncStatus: status }
        mutated = true
      }
    }
    if (mutated) this._onChange?.(this.rows)
  }

  /** @returns {boolean} true if a row was removed */
  _remove(id) {
    const i = this.rows.findIndex((r) => r.id === id)
    if (i > -1) { this.rows.splice(i, 1); return true }
    return false
  }
}
