/**
 * src/flow/sw/ServerDB.js
 *
 * Communicates exclusively with the server API.
 *
 * Protocol: every call is
 *   POST  <API_BASE>/api
 *   Body  { action: "<tableName>.<method>", data: { ...params } }
 *
 * The polling action is "system.getUpdates" with data: { since: ISO }.
 * The server returns rows whose updated_at > since across all tables.
 *
 * Runs inside the Service Worker.
 */

import { EventEmitter } from './EventEmitter.js'

export class ServerDB extends EventEmitter {
  /**
   * @param {import('../config.js').FLOW_CONFIG} config
   
   */
  constructor(config) {
    super()
    this._cfg = config
    this._timer = null
    this._running = false
    /** ISO last acknowledged by LocalDB after a successful delta apply */
    this._lastUpdate = null

    /** Queue to ensure _post requests are executed sequentially */
    this._postQueue = Promise.resolve()
  }

  // ── Polling ───────────────────────────────────────────────────────────────

  startPolling() {
    if (this._running) return
    this._running = true
    this._tick()
    this._timer = setInterval(() => this._tick(), this._cfg.POLL_INTERVAL)
  }

  stopPolling() {
    this._running = false
    clearInterval(this._timer)
    this._timer = null
  }

  /** @param {string|null} iso */
  setLastUpdate(iso) {
    this._lastUpdate = iso
  }

  // ── Poll tick ─────────────────────────────────────────────────────────────

  async _tick() {


    try {
      const since = this._lastUpdate || new Date(0).toISOString()
      const result = await this.getUpdates(since)
      this.emit('updates', result)
      this.emit('connection', { online: true, hasServer: true })
    } catch (err) {
      this.emit('error', { error: err.message })
      this.emit('connection', {
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        hasServer: false,
        error: err.message,
      })
    }
  }

  // ── Server API — all POST ─────────────────────────────────────────────────

  /** first time update where since is null or undefined or 0 */
  // interface result {
  //   '#updated_at': string;
  //   tables: {
  //     [tableName: string]: any[];
  //   };
  // }
  // create Jsdoc for this function and result
  /**
   * @typedef {Object} result
   * @property {string} updated_at
   * @property {Object.<string, any[]>} tables
   */
  /**
   * @returns {Promise<result>}
   */
  async firstTimeUpdate() {
    try {

      const result = await this._post('system', 'getAll', {});
      this.emit('initialization', result);
      return result;
    } catch (error) {
      this.emit('error', { error: error.message })
      this.emit('connection', {
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        hasServer: false,
        error: error.message,
      });
    }
  }
  /** action: "system.getUpdates"  data: { since } */
  async getUpdates(since) {
    return await this._post('system', 'getUpdates', { since })
  }

  /** action: "{tableName}.getAll"  data: {} */
  async getAll(tableName) {
    return await this._post(tableName, 'getAll', {})
  }

  /** action: "{tableName}.get"  data: { id } */
  async get(tableName, id) {
    return await this._post(tableName, 'get', { id })
  }

  /** action: "{tableName}.create"  data: { ...rowData } */
  async create(tableName, data) {
    return await this._post(tableName, 'create', data)
  }

  /**
   * action: "{tableName}.update"  data: { id, ...changes }
   * Server merges changes and bumps updated_at via trigger.
   */
  async update(tableName, id, changes) {
    return await this._post(tableName, 'update', { id, ...changes })
  }

  /** action: "{tableName}.delete"  data: { id } — server soft-deletes */
  async delete(tableName, id) {
    return await this._post(tableName, 'delete', { id })
  }

  // ── Single POST endpoint ──────────────────────────────────────────────────

  // make this _post thread safe  
  _post(tableName, method, data) {
    const task = async () => {
      const action = `${tableName}.${method}`

      const res = await fetch(`${this._cfg.API_BASE}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ action, params: data }),
      })

      if (!res.ok) {
        let body = ''
        try { body = await res.text() } catch { }
        throw new Error(`[ServerDB] ${action} → HTTP ${res.status}: ${body}`)
      }

      return res.json()
    }

    const queuedTask = this._postQueue.then(() => task())
    this._postQueue = queuedTask.catch((e) => { debugger; });
    return queuedTask
  }
}
