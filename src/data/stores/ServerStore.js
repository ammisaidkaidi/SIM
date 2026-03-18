import { Store } from '../core/Store.js'
import { IndexedDBStore } from './IndexedDBStore.js'
import { uuid, now } from '@/utils/helpers.js'

/**
 * ServerStore — talks to the remote API over HTTP and WebSocket.
 *
 * Architecture position:
 *   API Server  ──HTTP/WS──►  ServerStore  ──►  IndexedDBStore (LocalStore)
 *                                            └──►  Memory (via onSourceEvent)
 *
 * When there is no API server configured (VITE_API_URL is empty),
 * ServerStore operates in offline mode: it delegates everything to
 * IndexedDBStore directly and never opens a WebSocket.
 */
export class ServerStore extends Store {
  /**
   * @param {IndexedDBStore} localStore
   * @param {{ apiUrl?: string, wsUrl?: string }} opts
   */
  constructor(localStore, opts = {}) {
    super()
    this._local  = localStore
    this._apiUrl = opts.apiUrl || import.meta.env?.VITE_API_URL || ''
    this._wsUrl  = opts.wsUrl  || import.meta.env?.VITE_WS_URL  || ''

    /** @type {WebSocket|null} */
    this._ws = null

    /** @type {boolean} */
    this._online = !!this._apiUrl
  }

  get LocalStore() { return this._local }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  async _fetch(path, opts = {}) {
    if (!this._online) throw new Error('No API server configured (offline mode)')
    const res = await fetch(`${this._apiUrl}${path}`, {
      headers: { 'Content-Type': 'application/json', ...opts.headers },
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    })
    if (!res.ok) throw new Error(`API ${opts.method || 'GET'} ${path} → ${res.status}`)
    return res.json()
  }

  // ── WebSocket live-sync ──────────────────────────────────────────────────────

  _connectWS() {
    if (!this._wsUrl || this._ws) return
    try {
      this._ws = new WebSocket(this._wsUrl)
      this._ws.onmessage = e => {
        try {
          const msg = JSON.parse(e.data)
          // Expected message shape: { event, tableName, deletes, updates, eventTime }
          this.updateDate = new Date(msg.eventTime)
          this._local.applyDelta(msg.tableName, msg)
          this._emit(msg.event, { ...msg, eventTime: new Date(msg.eventTime) })
        } catch { /* ignore malformed messages */ }
      }
      this._ws.onclose = () => {
        this._ws = null
        // Reconnect after 3 s
        setTimeout(() => this._connectWS(), 3000)
      }
    } catch { /* WS unavailable — stay offline */ }
  }

  // ── Store interface ───────────────────────────────────────────────────────────

  async getNewId(tableName) {
    if (!this._online) return uuid()
    try {
      const { id } = await this._fetch(`/api/new-id/${tableName}`)
      return id
    } catch {
      return uuid() // fallback to local UUID on network error
    }
  }

  async newRow(tableName) {
    const id = await this.getNewId(tableName)
    return { id, created_at: now() }
  }

  async auth(user, callback) {
    if (!this._online) return true
    try {
      const res = await this._fetch('/api/auth', { method: 'POST', body: user })
      if (res.challenge && callback) {
        const extra = await callback()
        const res2  = await this._fetch('/api/auth/verify', { method: 'POST', body: { ...user, ...extra } })
        return !!res2.ok
      }
      return !!res.ok
    } catch { return false }
  }

  /**
   * Pull delta updates from the server into LocalStore.
   * Falls back to LocalStore-only init when offline.
   */
  async init() {
    // Always ensure LocalStore (IndexedDB) is open
    await this._local.init()

    if (!this._online) {
      // Offline mode — nothing to pull from the server
      return
    }

    try {
      const since = this.updateDate.toISOString()
      // API returns: { tables: { [tableName]: { deletes, updates, eventTime } } }
      const delta  = await this._fetch(`/api/sync?since=${encodeURIComponent(since)}`)

      for (const [tableName, change] of Object.entries(delta.tables || {})) {
        await this._local.applyDelta(tableName, change)
        this.updateDate = new Date(change.eventTime)
      }
    } catch (err) {
      console.warn('ServerStore.init(): could not reach API, serving from local cache.', err.message)
    }

    // Open WebSocket for live updates
    this._connectWS()
  }

  async getAll(tableName) {
    // Always served from LocalStore — never from network on read
    return this._local.getAll(tableName)
  }

  async saveRow(tableName, row) {
    if (this._online) {
      try {
        // Optimistic write to LocalStore first; let server confirm
        const saved  = await this._local.saveRow(tableName, row)
        // Fire-and-forget to the API; if it fails we still have the local copy
        this._fetch(`/api/${tableName}`, {
          method: row.id && this._local.rows ? 'PUT' : 'POST',
          body:   saved,
        }).catch(err => console.warn('ServerStore.saveRow sync failed:', err.message))
        return saved
      } catch (err) {
        console.warn('ServerStore.saveRow local failed:', err.message)
        throw err
      }
    }
    // Offline — delegate entirely to LocalStore
    return this._local.saveRow(tableName, row)
  }

  async deleteRow(tableName, id) {
    await this._local.deleteRow(tableName, id)
    if (this._online) {
      this._fetch(`/api/${tableName}/${id}`, { method: 'DELETE' })
        .catch(err => console.warn('ServerStore.deleteRow sync failed:', err.message))
    }
  }
}
