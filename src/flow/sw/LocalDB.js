/**
 * src/flow/sw/LocalDB.js
 *
 * Persists all application data in IndexedDB.
 *
 * lastTimeUpdate
 * ──────────────
 * Stored in localStorage (main thread) — NOT in IndexedDB here.
 * On SW boot the Orchestrator sends SW_INIT with the value read from
 * localStorage.  Each time the watermark advances the SW broadcasts
 * LAST_UPDATE so the main thread can persist it to localStorage.
 * This survives SW restarts without any extra IDB round-trip.
 *
 * id_list
 * ───────
 * Every mutation calls getIdList() from FLOW_CONFIG.ID_LIST_MAP to
 * compute the subscription channel IDs, then tags the BroadcastChannel
 * event with them.  Table instances whose `id` array overlaps with
 * the event's id_list react; others ignore it.
 *
 * Runs inside the Service Worker.
 */

import { EventEmitter }    from './EventEmitter.js'
import { SYNC_STATUS, QUEUE_OP, QUEUE_ENTRY_STATUS } from '../types.js'
import { broadcast, EVT }  from '../broadcast.js'

export class LocalDB extends EventEmitter {
  /** @param {import('../config.js').FLOW_CONFIG} config */
  constructor(config) {
    super()
    this._cfg        = config
    /** @type {IDBDatabase|null} */
    this._db         = null
    /** ISO — seeded by Orchestrator via SW_INIT, updated via applyServerUpdates */
    this._lastUpdate = null
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Open (or upgrade) IndexedDB, then hard-delete all soft-deleted rows.
   * Must be awaited before any other method.
   */
  async init() {
    this._db = await this._open()
    await this._cleanDeleted()
  }

  // ── lastTimeUpdate (in-memory, persisted by main thread via localStorage) ─

  /** @returns {string|null} Current watermark ISO string. */
  get lastTimeUpdate() { return this._lastUpdate }

  /**
   * Set the watermark.  Also broadcasts LAST_UPDATE so the main thread
   * can save it to localStorage immediately.
   *
   * @param {string} iso
   */
  setLastTimeUpdate(iso) {
    this._lastUpdate = iso
    broadcast(EVT.LAST_UPDATE, { iso })
  }

  // ── id_list helper ────────────────────────────────────────────────────────

  /**
   * Returns the subscription channel IDs for a given row.
   *
   * @param {string} tableName
   * @param {Object} row
   * @returns {string[]}
   *
   * Examples (from config.js):
   *   getIdList('orderLines', { order_id:'abc' })
   *       → ['order_lines', 'items_abc']
   *   getIdList('sPayments', { client_id:'x', order_id:'y' })
   *       → ['payments', 'payments_x', 'payments_y']
   */
  getIdList(tableName, row) {
    const fn = this._cfg.ID_LIST_MAP?.[tableName]
    if (!fn) return [tableName]
    return fn(row)
  }

  // ── Server delta application ───────────────────────────────────────────────

  /**
   * Apply a batch of server rows.
   * Called whenever ServerDB emits 'updates'.
   *
   * For each row:
   *   deleted = true  → hard-delete from IDB + broadcast ROWS_DELETED
   *   otherwise       → upsert, set syncStatus = synced + broadcast ROWS_CHANGED
   *
   * Advances lastTimeUpdate to the highest updated_at seen and broadcasts
   * LAST_UPDATE so the main thread can persist it to localStorage.
   *
   * @param {import('../types.js').ServerUpdatePayload} payload
   */
  async applyServerUpdates(payload) {
    const { tables } = payload
    if (!tables) return

    let highWater = this._lastUpdate

    for (const [tableName, tableData] of Object.entries(tables)) {
      const rows = tableData?.rows ?? tableData ?? []
      if (!rows.length) continue

      const upserted = []
      const deleted  = []

      for (const serverRow of rows) {
        const localRow = { ...serverRow, syncStatus: SYNC_STATUS.SYNCED }

        if (serverRow.deleted) {
          await this._idbDelete(tableName, serverRow.id)
          deleted.push(serverRow.id)
        } else {
          await this._idbPut(tableName, localRow)
          upserted.push(localRow)
        }

        if (serverRow.updated_at > (highWater ?? '')) {
          highWater = serverRow.updated_at
        }
      }

      if (upserted.length) {
        const id_list = this._mergeIdLists(tableName, upserted)
        broadcast(EVT.ROWS_CHANGED, { tableName, id_list, rows: upserted, operation: 'update' })
        this.emit('changed', { tableName, id_list, rows: upserted })
      }

      if (deleted.length) {
        broadcast(EVT.ROWS_DELETED, { tableName, id_list: [tableName], ids: deleted })
        this.emit('deleted', { tableName, ids: deleted })
      }
    }

    if (highWater && highWater !== this._lastUpdate) {
      this.setLastTimeUpdate(highWater)
    }
  }

  // ── Canonical CRUD ────────────────────────────────────────────────────────

  /**
   * Insert a new row.
   * Sets updated_at = now(), deleted = false, syncStatus = pending.
   * Broadcasts ROWS_CHANGED with the row's id_list.
   *
   * @param {string} tableName
   * @param {Object} data  Must include `id` (UUID).
   * @returns {Promise<Object>}
   */
  async insert(tableName, data) {
    const row = {
      ...data,
      updated_at: this._now(),
      deleted:    false,
      syncStatus: SYNC_STATUS.PENDING,
    }
    await this._idbPut(tableName, row)
    this._emitChanged(tableName, [row], 'insert')
    return row
  }

  /**
   * Update an existing row.
   * Merges changes, bumps updated_at = now(), sets syncStatus = pending.
   *
   * @param {string} tableName
   * @param {string} id
   * @param {Object} changes
   * @returns {Promise<Object>}
   */
  async update(tableName, id, changes) {
    const existing = await this.get(tableName, id)
    if (!existing) throw new Error(`[LocalDB] update: ${tableName}/${id} not found`)

    const row = {
      ...existing,
      ...changes,
      id,
      updated_at: this._now(),
      syncStatus: SYNC_STATUS.PENDING,
    }
    await this._idbPut(tableName, row)
    this._emitChanged(tableName, [row], 'update')
    return row
  }

  /**
   * Soft-delete a row (sets deleted = true).
   * id_list is computed BEFORE the deletion so FK channels are still available.
   *
   * @param {string} tableName
   * @param {string} id
   */
  async delete(tableName, id) {
    const existing = await this.get(tableName, id)
    if (!existing) return

    const id_list = this.getIdList(tableName, existing)
    const row = {
      ...existing,
      deleted:    true,
      updated_at: this._now(),
      syncStatus: SYNC_STATUS.PENDING,
    }
    await this._idbPut(tableName, row)
    broadcast(EVT.ROWS_DELETED, { tableName, id_list, ids: [id] })
    this.emit('deleted', { tableName, ids: [id], id_list })
  }

  /**
   * Update syncStatus for a list of row IDs.
   * @param {string}   tableName
   * @param {string[]} ids
   * @param {import('../types.js').SyncStatus} status
   */
  async setSyncStatus(tableName, ids, status) {
    for (const id of ids) {
      const row = await this.get(tableName, id)
      if (row) await this._idbPut(tableName, { ...row, syncStatus: status })
    }
    broadcast(EVT.SYNC_STATUS, { tableName, rowIds: ids, status })
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  async get(tableName, id) {
    return this._req(tableName, 'readonly', (s) => s.get(id))
  }

  /** Non-deleted rows only. */
  async getAll(tableName) {
    const rows = await this._req(tableName, 'readonly', (s) => s.getAll())
    return (rows ?? []).filter((r) => !r.deleted)
  }

  /** All rows including soft-deleted (internal use). */
  async getAllRaw(tableName) {
    return this._req(tableName, 'readonly', (s) => s.getAll()) ?? []
  }

  /**
   * @param {string} tableName
   * @param {string} indexName
   * @param {any}    value
   * @returns {Promise<Object[]>} Non-deleted rows.
   */
  async getByIndex(tableName, indexName, value) {
    return new Promise((resolve, reject) => {
      const tx  = this._db.transaction(tableName, 'readonly')
      const idx = tx.objectStore(tableName).index(indexName)
      const req = idx.getAll(IDBKeyRange.only(value))
      req.onsuccess = () => resolve((req.result ?? []).filter((r) => !r.deleted))
      req.onerror   = () => reject(req.error)
    })
  }

  // ── Queue ─────────────────────────────────────────────────────────────────

  /**
   * Enqueue an offline operation.
   * Entries are processed in created_at order by flushQueue().
   *
   * @param {import('../types.js').QueueOperation} operation
   * @param {string} tableName
   * @param {Object} row  Full row snapshot.
   * @returns {Promise<import('../types.js').QueueEntry>}
   */
  async enqueue(operation, tableName, row) {
    const entry = {
      id:         this._uuid(),
      operation,
      tableName,
      rowId:      row.id,
      data:       { ...row },
      created_at: this._now(),
      retryCount: 0,
      status:     QUEUE_ENTRY_STATUS.PENDING,
      error:      null,
    }
    await this._idbPut('_queue', entry)
    return entry
  }

  async getPendingQueue() {
    const all = await this._req('_queue', 'readonly', (s) => s.getAll()) ?? []
    return all
      .filter((e) =>
        e.status === QUEUE_ENTRY_STATUS.PENDING ||
        e.status === QUEUE_ENTRY_STATUS.FAILED
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
  }

  async markQueueProcessing(entryId) {
    await this._patchQueueEntry(entryId, { status: QUEUE_ENTRY_STATUS.PROCESSING })
  }

  async markQueueDone(entryId) {
    await this._req('_queue', 'readwrite', (s) => s.delete(entryId))
  }

  async markQueueFailed(entryId, errorMsg) {
    const entry = await this.get('_queue', entryId)
    if (!entry) return
    await this._idbPut('_queue', {
      ...entry,
      status:     QUEUE_ENTRY_STATUS.FAILED,
      retryCount: entry.retryCount + 1,
      error:      errorMsg,
    })
  }

  /**
   * Process all pending queue entries against the server in created_at order.
   * Updates syncStatus and removes entries on success.
   *
   * @param {import('./ServerDB.js').ServerDB} serverDB
   */
  async flushQueue(serverDB) {
    const entries = await this.getPendingQueue()
    if (!entries.length) return

    for (const entry of entries) {
      await this.markQueueProcessing(entry.id)
      await this.setSyncStatus(entry.tableName, [entry.rowId], SYNC_STATUS.SYNCING)

      try {
        let serverRow = null

        switch (entry.operation) {
          case QUEUE_OP.INSERT:
            serverRow = await serverDB.create(entry.tableName, entry.data)
            break
          case QUEUE_OP.UPDATE:
            serverRow = await serverDB.update(entry.tableName, entry.rowId, entry.data)
            break
          case QUEUE_OP.DELETE:
            await serverDB.delete(entry.tableName, entry.rowId)
            break
        }

        if (serverRow) {
          const reconciled = { ...serverRow, syncStatus: SYNC_STATUS.SYNCED }
          await this._idbPut(entry.tableName, reconciled)
          this._emitChanged(entry.tableName, [reconciled], 'update')
        } else {
          await this.setSyncStatus(entry.tableName, [entry.rowId], SYNC_STATUS.SYNCED)
        }

        await this.markQueueDone(entry.id)
      } catch (err) {
        console.warn(
          `[LocalDB] queue flush failed: ${entry.operation} ${entry.tableName}/${entry.rowId}:`,
          err.message,
        )
        await this.markQueueFailed(entry.id, err.message)
        await this.setSyncStatus(entry.tableName, [entry.rowId], SYNC_STATUS.ERROR)
      }
    }
  }

  // ── IDB open / upgrade ────────────────────────────────────────────────────

  async _open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this._cfg.DB_NAME, this._cfg.DB_VERSION)

      req.onupgradeneeded = (e) => {
        const db = e.target.result
        for (const schema of this._cfg.TABLES) {
          if (db.objectStoreNames.contains(schema.name)) continue
          const store = db.createObjectStore(schema.name, { keyPath: schema.keyPath })
          for (const idx of (schema.indexes ?? [])) {
            store.createIndex(idx.name, idx.keyPath, { unique: !!idx.unique })
          }
        }
      }

      req.onsuccess = (e) => resolve(e.target.result)
      req.onerror   = (e) => reject(e.target.error)
    })
  }

  /** Hard-delete all rows where deleted = true (runs once on init). */
  async _cleanDeleted() {
    const dataTables = this._cfg.TABLES
      .map((t) => t.name)
      .filter((n) => !n.startsWith('_'))

    for (const name of dataTables) {
      const rows = await this.getAllRaw(name)
      for (const row of rows) {
        if (row.deleted) await this._idbDelete(name, row.id)
      }
    }
  }

  // ── IDB helpers ───────────────────────────────────────────────────────────

  _req(storeName, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx    = this._db.transaction(storeName, mode)
      const store = tx.objectStore(storeName)
      const req   = fn(store)
      req.onsuccess = () => resolve(req.result)
      req.onerror   = () => reject(req.error)
    })
  }

  _idbPut(storeName, row) {
    return this._req(storeName, 'readwrite', (s) => s.put(row))
  }

  _idbDelete(storeName, id) {
    return this._req(storeName, 'readwrite', (s) => s.delete(id))
  }

  async _patchQueueEntry(entryId, changes) {
    const entry = await this.get('_queue', entryId)
    if (!entry) return
    await this._idbPut('_queue', { ...entry, ...changes })
  }

  // ── Broadcast helpers ─────────────────────────────────────────────────────

  _mergeIdLists(tableName, rows) {
    const set = new Set()
    for (const row of rows) {
      for (const id of this.getIdList(tableName, row)) set.add(id)
    }
    return [...set]
  }

  _emitChanged(tableName, rows, operation) {
    const id_list = this._mergeIdLists(tableName, rows)
    broadcast(EVT.ROWS_CHANGED, { tableName, id_list, rows, operation })
    this.emit('changed', { tableName, id_list, rows, operation })
  }

  // ── Utilities ─────────────────────────────────────────────────────────────

  _now() { return new Date().toISOString() }

  _uuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
    })
  }
}
