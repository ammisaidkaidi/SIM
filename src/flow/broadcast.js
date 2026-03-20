/**
 * src/flow/broadcast.js
 *
 * Thin wrapper around the Web BroadcastChannel API.
 *
 * Every context that imports this module shares ONE channel instance
 * (lazily created).  The same module works in the Service Worker,
 * main thread, and any shared worker.
 *
 * Direction legend:
 *   SW → main  :  ROWS_CHANGED, ROWS_DELETED, SYNC_STATUS, CONNECTION, PONG, CMD_RESULT, LAST_UPDATE
 *   main → SW  :  AUTH_SET, AUTH_CLEAR, CMD_*, PING, SW_INIT
 *   SW-internal:  LocalDB listens to ServerDB via EventEmitter, not BroadcastChannel
 *
 * lastTimeUpdate lifecycle:
 *   1. Main thread reads it from localStorage on boot.
 *   2. Sends it to SW via SW_INIT so the first poll is a delta, not a full load.
 *   3. SW advances the watermark as server rows arrive.
 *   4. SW broadcasts LAST_UPDATE → main thread writes the new value to localStorage.
 *   This keeps the watermark alive across SW restarts without IDB round-trips.
 */

// ── Event type constants ───────────────────────────────────────────────────

export const EVT = Object.freeze({

  // ── SW → main (data events) ──────────────────────────────────────────────

  /** A batch of rows was inserted or updated in LocalDB. */
  ROWS_CHANGED:     'rows:changed',

  /**
   * A set of rows was soft-deleted.
   * Payload: { tableName, id_list, ids: string[] }
   */
  ROWS_DELETED:     'rows:deleted',

  /**
   * syncStatus changed for specific row IDs.
   * Payload: { tableName, rowIds, status }
   */
  SYNC_STATUS:      'sync:status',

  /**
   * Connectivity changed.
   * Payload: { online: boolean, hasServer: boolean, error?: string }
   */
  CONNECTION:       'connection',

  // ── SW → main (command responses) ────────────────────────────────────────

  /**
   * Response to a CMD_* request from the main thread.
   * Type is actually  'cmd:result:{reqId}'  so responses are unique.
   */
  CMD_RESULT:       'cmd:result',

  /** SW is alive and ready. Payload: { ready: true } */
  PONG:             'pong',

  /**
   * SW advanced the lastTimeUpdate watermark.
   * Payload: { iso: string }
   */
  LAST_UPDATE:      'last:update',

  // ── main → SW (commands) ─────────────────────────────────────────────────

  /**
   * Seeds the SW with persisted state from localStorage.
   * Payload: { lastTimeUpdate: string|null, jwt: string|null }
   */
  SW_INIT:          'sw:init',

  /** Authenticate.  Payload: { jwt: string } */
  AUTH_SET:         'auth:set',

  /** Clear authentication. */
  AUTH_CLEAR:       'auth:clear',

  /** Insert a row.  Payload: { tableName, data, reqId } */
  CMD_CREATE:       'cmd:create',

  /** Update a row.  Payload: { tableName, id, changes, reqId } */
  CMD_UPDATE:       'cmd:update',

  /** Soft-delete a row.  Payload: { tableName, id, reqId } */
  CMD_DELETE:       'cmd:delete',

  /** Get all rows from a table.  Payload: { tableName, reqId } */
  CMD_GET_ALL:      'cmd:get_all',

  /** Get a single row.  Payload: { tableName, id, reqId } */
  CMD_GET:          'cmd:get',

  /** Get rows matching an index value. Payload: { tableName, indexName, value, reqId } */
  CMD_GET_BY_INDEX: 'cmd:get_by_index',

  /** Trigger queue flush.  Payload: {} */
  CMD_FLUSH_QUEUE:  'cmd:flush_queue',

  /** Are you alive? */
  PING:             'ping',
})

// ── Channel singleton ──────────────────────────────────────────────────────

const CHANNEL_NAME = 'flow-db'

/** @type {BroadcastChannel|null} */
let _ch = null

function ch() {
  if (!_ch) _ch = new BroadcastChannel(CHANNEL_NAME)
  return _ch
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Broadcast an event to every context sharing this channel.
 * @param {string} type     One of EVT.*
 * @param {Object} [payload]
 */
export function broadcast(type, payload = {}) {
  ch().postMessage({ type, ...payload, _ts: Date.now() })
}

/**
 * Listen for ALL events.
 * @param {function(Object): void} handler  Receives the full message data object.
 * @returns {function} Unsubscribe function.
 */
export function listen(handler) {
  const c  = ch()
  const fn = (e) => handler(e.data)
  c.addEventListener('message', fn)
  return () => c.removeEventListener('message', fn)
}

/**
 * Listen for a single event type.
 * @param {string}               type
 * @param {function(Object): void} handler
 * @returns {function} Unsubscribe.
 */
export function listenFor(type, handler) {
  const c  = ch()
  const fn = (e) => { if (e.data?.type === type) handler(e.data) }
  c.addEventListener('message', fn)
  return () => c.removeEventListener('message', fn)
}

/**
 * Listen for any of several event types.
 * @param {string[]}             types
 * @param {function(Object): void} handler
 * @returns {function} Unsubscribe.
 */
export function listenForAny(types, handler) {
  const set = new Set(types)
  const c   = ch()
  const fn  = (e) => { if (set.has(e.data?.type)) handler(e.data) }
  c.addEventListener('message', fn)
  return () => c.removeEventListener('message', fn)
}

/**
 * One-shot listener: fires once then unsubscribes automatically.
 * @param {string}               type
 * @param {function(Object): void} handler
 */
export function once(type, handler) {
  let unsub
  unsub = listenFor(type, (data) => {
    unsub?.()
    handler(data)
  })
}

/**
 * Send a command to the SW and await the response.
 * Generates a unique reqId, broadcasts the command, and resolves when
 * the SW broadcasts back a 'cmd:result:{reqId}' event.
 *
 * @param {string} type         EVT.CMD_* constant
 * @param {Object} payload      Command parameters (excluding reqId)
 * @param {number} [timeout=8000]
 * @returns {Promise<Object>}   The CmdResultEvt payload
 */
export function sendCommand(type, payload = {}, timeout = 8_000) {
  const reqId = _uuid()
  return new Promise((resolve, reject) => {
    const timer  = setTimeout(() => {
      unsub()
      reject(new Error(`[flow] command ${type} timed out (reqId=${reqId})`))
    }, timeout)

    const unsub = listenFor(`${EVT.CMD_RESULT}:${reqId}`, (data) => {
      clearTimeout(timer)
      if (data.error) reject(new Error(data.error))
      else            resolve(data)
    })

    broadcast(type, { ...payload, reqId })
  })
}

// ── Helpers ────────────────────────────────────────────────────────────────

function _uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}
