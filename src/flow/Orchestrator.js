/**
 * flow/Orchestrator.js
 *
 * Main-thread facade for all data operations.
 * Plain browser ES module — no build step required.
 *
 * lastTimeUpdate  (localStorage)
 * ────────────────────────────────
 * The polling watermark lives in localStorage on the main thread.
 * On SW boot, Orchestrator sends SW_INIT with the stored value so
 * the SW fetches only rows changed since the last session.
 * Each time the SW advances the watermark it broadcasts LAST_UPDATE;
 * Orchestrator saves it to localStorage so it survives SW restarts.
 *
 * ObjectGarbage integration
 * ─────────────────────────
 * Pass an ObjectGarbage instance to the constructor (or call
 * setObjectGarbage() later).  Orchestrator feeds every initial table
 * load through gc.process() automatically.
 *
 * Usage
 * ─────
 *   import { Orchestrator, ObjectGarbage } from './flow/index.js'
 *
 *   const gc   = new ObjectGarbage({ makeReactive: ... }).attach()
 *   const orch = new Orchestrator({ gc })
 *   await orch.init()
 *
 *   orch.setJwt(token)
 *   const rows = await orch.getAll('products')
 *   const prod = await orch.create('products', data)
 */

import { broadcast, listenFor, sendCommand, once, EVT } from './broadcast.js'
import { Table } from './Table.js'

const LS_LAST_UPDATE = 'flow:lastTimeUpdate'

/**
 * Path to the Service Worker script, relative to the web root.
 * Adjust if you place worker.js at a different URL.
 */
const SW_URL = '/flow/sw/worker.js'

export class Orchestrator {

  /**
   * @param {object} [opts]
   * @param {import('./ObjectGarbage.js').ObjectGarbage} [opts.gc]
   *   Optional ObjectGarbage instance.  When set, every read result is
   *   automatically fed through gc.process().
   * @param {string} [opts.swUrl]
   *   Override the default Service Worker URL.
   */
  constructor(opts = {}) {
    this._jwt             = null
    this._online          = navigator.onLine
    this._serverReachable = false
    this._swReady         = false
    this._gc              = opts.gc    ?? null
    this._swUrl           = opts.swUrl ?? SW_URL

    this._watchNetwork()
    this._watchLastUpdate()
    this._watchSW()
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Register the Service Worker, wait for PONG, then send SW_INIT with the
   * persisted watermark and current JWT (if any).
   *
   * Await this once during app start-up before issuing any data calls.
   */
  async init() {
    if (!('serviceWorker' in navigator)) {
      console.warn('[Orchestrator] Service Workers not supported in this browser.')
      return
    }

    await navigator.serviceWorker.register(this._swUrl, { type: 'module' })

    // Wait up to 5 s for the SW to signal PONG
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5_000)
      once(EVT.PONG, () => { clearTimeout(timer); resolve() })
      broadcast(EVT.PING)
    })

    this._swReady = true

    // Seed the SW with the persisted watermark and any existing JWT
    broadcast(EVT.SW_INIT, {
      lastTimeUpdate: this.lastTimeUpdate,
      jwt:            this._jwt,
    })
  }

  // ── lastTimeUpdate ────────────────────────────────────────────────────────

  /** @returns {string|null} ISO watermark string from localStorage, or null. */
  get lastTimeUpdate() {
    try { return localStorage.getItem(LS_LAST_UPDATE) } catch { return null }
  }

  /** @param {string|null} iso */
  _saveLastTimeUpdate(iso) {
    try {
      if (iso) localStorage.setItem(LS_LAST_UPDATE, iso)
      else     localStorage.removeItem(LS_LAST_UPDATE)
    } catch {}
  }

  // ── ObjectGarbage ─────────────────────────────────────────────────────────

  /**
   * Attach an ObjectGarbage instance after construction.
   * @param {import('./ObjectGarbage.js').ObjectGarbage} gc
   * @returns {this}
   */
  setObjectGarbage(gc) {
    this._gc = gc
    return this
  }

  // ── Auth ──────────────────────────────────────────────────────────────────

  /**
   * Set the JWT.  Broadcasts it to the SW which starts polling and flushes
   * any queued offline operations.
   * @param {string} jwt
   */
  setJwt(jwt) {
    this._jwt = jwt
    broadcast(EVT.AUTH_SET, { jwt })
  }

  /** Clear the JWT and stop server polling. */
  clearJwt() {
    this._jwt = null
    broadcast(EVT.AUTH_CLEAR)
  }

  get isAuthenticated() { return !!this._jwt }
  get isOnline()        { return this._online }
  get hasServer()       { return this._online && this._serverReachable }

  // ── Read ──────────────────────────────────────────────────────────────────

  /**
   * Get all non-deleted rows from a table (via Service Worker → IndexedDB).
   * Also feeds rows through gc.process() when ObjectGarbage is attached.
   *
   * @param {string} tableName
   * @returns {Promise<Object[]>}
   */
  async getAll(tableName) {
    const { rows } = await sendCommand(EVT.CMD_GET_ALL, { tableName })
    const result   = rows ?? []
    this._gc?.process(tableName, result)
    return result
  }

  /**
   * @param {string} tableName
   * @param {string} id
   * @returns {Promise<Object|null>}
   */
  async get(tableName, id) {
    const { row } = await sendCommand(EVT.CMD_GET, { tableName, id })
    if (row) this._gc?.process(tableName, [row])
    return row ?? null
  }

  /**
   * @param {string} tableName
   * @param {string} indexName
   * @param {any}    value
   * @returns {Promise<Object[]>}
   */
  async getByIndex(tableName, indexName, value) {
    const { rows } = await sendCommand(EVT.CMD_GET_BY_INDEX, { tableName, indexName, value })
    const result   = rows ?? []
    this._gc?.process(tableName, result)
    return result
  }

  // ── Write ─────────────────────────────────────────────────────────────────

  /**
   * Create a row.  SW tries the server first; falls back to local + queue when
   * offline or unauthenticated.
   *
   * @param {string} tableName
   * @param {Object} data  Should include a client-generated UUID `id`.
   * @returns {Promise<Object>}
   */
  async create(tableName, data) {
    const result = await sendCommand(EVT.CMD_CREATE, { tableName, data })
    if (result.row) this._gc?.process(tableName, [result.row])
    return result.row
  }

  /**
   * @param {string} tableName
   * @param {string} id
   * @param {Object} changes  Partial row.
   * @returns {Promise<Object>}
   */
  async update(tableName, id, changes) {
    const result = await sendCommand(EVT.CMD_UPDATE, { tableName, id, changes })
    if (result.row) this._gc?.process(tableName, [result.row])
    return result.row
  }

  /**
   * Soft-delete a row.
   * @param {string} tableName
   * @param {string} id
   * @returns {Promise<void>}
   */
  async delete(tableName, id) {
    await sendCommand(EVT.CMD_DELETE, { tableName, id })
  }

  // ── Domain helpers ────────────────────────────────────────────────────────

  async createProduct(data)              { return this.create('products',       data) }
  async updateProduct(id, changes)       { return this.update('products',       id, changes) }
  async deleteProduct(id)                { return this.delete('products',       id) }

  async createClient(data)               { return this.create('clients',        data) }
  async updateClient(id, changes)        { return this.update('clients',        id, changes) }
  async deleteClient(id)                 { return this.delete('clients',        id) }

  async createSalesOrder(data)           { return this.create('salesOrders',    data) }
  async updateSalesOrder(id, changes)    { return this.update('salesOrders',    id, changes) }
  async deleteSalesOrder(id)             { return this.delete('salesOrders',    id) }

  async createOrderLine(data)            { return this.create('orderLines',     data) }
  async updateOrderLine(id, changes)     { return this.update('orderLines',     id, changes) }
  async deleteOrderLine(id)              { return this.delete('orderLines',     id) }

  async createPurchaseOrder(data)        { return this.create('purchaseOrders', data) }
  async updatePurchaseOrder(id, changes) { return this.update('purchaseOrders', id, changes) }
  async deletePurchaseOrder(id)          { return this.delete('purchaseOrders', id) }

  async createSPayment(data)             { return this.create('sPayments',      data) }
  async createPPayment(data)             { return this.create('pPayments',      data) }
  async deleteSPayment(id)               { return this.delete('sPayments',      id) }
  async deletePPayment(id)               { return this.delete('pPayments',      id) }

  // ── Table factory ─────────────────────────────────────────────────────────

  /**
   * Create a reactive Table subscribed to one or more channel IDs, then
   * hydrate it with all current rows from the local cache.
   *
   * @param {string|string[]} subscriptionId  Channel IDs to subscribe to.
   * @param {string}          tableName
   * @param {object}          [opts]  Passed to the Table constructor.
   * @returns {Promise<Table>}
   */
  async makeTable(subscriptionId, tableName, opts = {}) {
    const table = new Table(subscriptionId, tableName, opts)
    table.hydrate(await this.getAll(tableName))
    return table
  }

  /**
   * Create a Table for rows matching a specific index value.
   *
   * Example:
   *   const lines = await orch.makeIndexedTable(
   *     `items_${orderId}`, 'orderLines', 'order_id', orderId
   *   )
   *
   * @param {string} subscriptionId  e.g. 'items_abc'
   * @param {string} tableName
   * @param {string} indexName
   * @param {any}    value
   * @param {object} [opts]
   * @returns {Promise<Table>}
   */
  async makeIndexedTable(subscriptionId, tableName, indexName, value, opts = {}) {
    const table = new Table([subscriptionId], tableName, opts)
    table.hydrate(await this.getByIndex(tableName, indexName, value))
    return table
  }

  // ── Queue ─────────────────────────────────────────────────────────────────

  /** Trigger an immediate queue flush (also happens automatically on reconnect). */
  flushQueue() {
    broadcast(EVT.CMD_FLUSH_QUEUE)
  }

  /**
   * Read the pending offline queue (for debug / UI display).
   * @returns {Promise<Object[]>}
   */
  async getPendingQueue() {
    const { rows } = await sendCommand(EVT.CMD_GET_ALL, { tableName: '_queue' })
    return rows ?? []
  }

  // ── Private ───────────────────────────────────────────────────────────────

  _watchLastUpdate() {
    listenFor(EVT.LAST_UPDATE, ({ iso }) => this._saveLastTimeUpdate(iso))
  }

  _watchNetwork() {
    window.addEventListener('online', () => {
      this._online = true
      setTimeout(() => this.flushQueue(), 1_500)
    })
    window.addEventListener('offline', () => {
      this._online = false
    })
    listenFor(EVT.CONNECTION, ({ online, hasServer }) => {
      this._online          = online
      this._serverReachable = !!hasServer
    })
  }

  _watchSW() {
    listenFor(EVT.PONG, () => { this._swReady = true })
  }
}
