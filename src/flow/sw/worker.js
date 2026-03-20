/**
 * flow/sw/worker.js
 *
 * Service Worker entry point — plain browser ES module, no build step.
 *
 * File layout expected on the server
 * ────────────────────────────────────
 * Place this file (and the whole flow/ folder) at a path your web server
 * can serve statically.  The SW must be served from the same origin as
 * your app.  The simplest layout:
 *
 *   /                        ← web root
 *   ├── index.html
 *   └── flow/
 *       ├── config.js
 *       ├── broadcast.js
 *       ├── types.js
 *       └── sw/
 *           ├── worker.js    ← this file (served at /flow/sw/worker.js)
 *           ├── LocalDB.js
 *           ├── ServerDB.js
 *           └── EventEmitter.js
 *
 * Registration (in your app's main JS):
 *   navigator.serviceWorker.register('/flow/sw/worker.js', { type: 'module' })
 *
 * Browser support:
 *   Module-type Service Workers are supported in Chrome 91+, Edge 91+,
 *   Safari 16.4+, and Firefox 116+.
 *   For older browsers, bundle this file with any ES-module bundler that
 *   produces a single IIFE/UMD script, then register without { type: 'module' }.
 *
 * lastTimeUpdate
 * ──────────────
 * Held in LocalDB._lastUpdate (in-memory within the SW).
 * Seeded on every boot by the Orchestrator via SW_INIT (value read from
 * localStorage by the main thread).  Each time the watermark advances,
 * LocalDB broadcasts LAST_UPDATE so the main thread saves it to localStorage,
 * ensuring it survives SW restarts.
 */

import { FLOW_CONFIG } from '../config.js'
import { ServerDB } from './ServerDB.js'
import { LocalDB } from './LocalDB.js'
import { broadcast, listenFor, EVT } from '../broadcast.js'

// ── Singleton state ────────────────────────────────────────────────────────

/** @type {LocalDB|null} */
let localDB = null

/** @type {ServerDB|null} */
let serverDB = null



// ── Install / Activate ────────────────────────────────────────────────────

self.addEventListener('install', () => {
  debugger;
  return self.skipWaiting();
})

self.addEventListener('activate', (e) => {
  debugger;
  e.waitUntil(self.clients.claim().then(_boot))
})

// ── Boot ───────────────────────────────────────────────────────────────────

async function _boot() {
  localDB = new LocalDB(FLOW_CONFIG)
  await localDB.init()

  serverDB = new ServerDB(FLOW_CONFIG)

  // Wire server updates → local persistence
  serverDB.on('updates', async (payload) => {
    try {
      await localDB.applyServerUpdates(payload)
      serverDB.setLastUpdate(localDB.lastTimeUpdate)
    } catch (err) {
      console.error('[SW] applyServerUpdates failed:', err)
    }
  })

  // Relay connectivity state to all tabs
  serverDB.on('connection', (data) => broadcast(EVT.CONNECTION, data))
  serverDB.on('error', ({ error }) =>
    broadcast(EVT.CONNECTION, { online: false, hasServer: false, error })
  )

  // Signal readiness — Orchestrator will respond with SW_INIT
  broadcast(EVT.PONG, { ready: true });
  serverDB.startPolling();
  //localDB.startPolling();

}

listenFor(EVT.SW_INIT, async ({ lastTimeUpdate }) => {
  // Seed watermark so the first poll is a delta, not a full reload
  if (lastTimeUpdate && localDB) {
    localDB._lastUpdate = lastTimeUpdate
    serverDB?.setLastUpdate(lastTimeUpdate)
  }



  if (localDB && serverDB) {
    serverDB.startPolling()
    await localDB.flushQueue(serverDB)
  }
})

// ── Auth ──────────────────────────────────────────────────────────────────

listenFor(EVT.AUTH_SET, async ({ }) => {
  if (localDB && serverDB) {
    serverDB.startPolling()
    await localDB.flushQueue(serverDB)
  }
})

listenFor(EVT.AUTH_CLEAR, async () => {
  serverDB?.stopPolling()
})

// ── Ping ──────────────────────────────────────────────────────────────────

listenFor(EVT.PING, () => broadcast(EVT.PONG, { ready: !!localDB }))

// ── Queue flush ───────────────────────────────────────────────────────────

listenFor(EVT.CMD_FLUSH_QUEUE, async () => {
  if (localDB && serverDB) {
    await localDB.flushQueue(serverDB)
  }
})

// ── Read commands ─────────────────────────────────────────────────────────

listenFor(EVT.CMD_GET_ALL, async ({ tableName, reqId }) => {
  try { _reply(reqId, { rows: await localDB.getAll(tableName) }) }
  catch (e) { _reply(reqId, { error: e.message }) }
})

listenFor(EVT.CMD_GET, async ({ tableName, id, reqId }) => {
  try { _reply(reqId, { row: (await localDB.get(tableName, id)) ?? null }) }
  catch (e) { _reply(reqId, { error: e.message }) }
})

listenFor(EVT.CMD_GET_BY_INDEX, async ({ tableName, indexName, value, reqId }) => {
  try { _reply(reqId, { rows: await localDB.getByIndex(tableName, indexName, value) }) }
  catch (e) { _reply(reqId, { error: e.message }) }
})

// ── Write commands ────────────────────────────────────────────────────────

listenFor(EVT.CMD_CREATE, async ({ tableName, data, reqId }) => {
  if (!localDB) return _reply(reqId, { error: 'LocalDB not ready' })
  try {
    if (serverDB) {
      try {
        const serverRow = await serverDB.create(tableName, data)
        const row = await localDB.insert(tableName, { ...serverRow, syncStatus: 'synced' })
        return _reply(reqId, { row })
      } catch (serverErr) {
        console.warn('[SW] server create failed, queueing offline:', serverErr.message)
      }
    }
    const row = await localDB.insert(tableName, data)
    await localDB.enqueue('insert', tableName, row)
    _reply(reqId, { row })
  } catch (e) { _reply(reqId, { error: e.message }) }
})

listenFor(EVT.CMD_UPDATE, async ({ tableName, id, changes, reqId }) => {
  if (!localDB) return _reply(reqId, { error: 'LocalDB not ready' })
  try {
    if (serverDB) {
      try {
        const serverRow = await serverDB.update(tableName, id, changes)
        const row = await localDB.update(tableName, id, { ...serverRow, syncStatus: 'synced' })
        return _reply(reqId, { row })
      } catch (serverErr) {
        console.warn('[SW] server update failed, queueing offline:', serverErr.message)
      }
    }
    const row = await localDB.update(tableName, id, changes)
    await localDB.enqueue('update', tableName, row)
    _reply(reqId, { row })
  } catch (e) { _reply(reqId, { error: e.message }) }
})

listenFor(EVT.CMD_DELETE, async ({ tableName, id, reqId }) => {
  if (!localDB) return _reply(reqId, { error: 'LocalDB not ready' })
  try {
    if (serverDB) {
      try {
        await serverDB.delete(tableName, id)
        await localDB.delete(tableName, id)
        return _reply(reqId, { ok: true })
      } catch (serverErr) {
        console.warn('[SW] server delete failed, queueing offline:', serverErr.message)
      }
    }
    await localDB.delete(tableName, id)
    const existing = (await localDB.get(tableName, id)) ?? { id }
    await localDB.enqueue('delete', tableName, existing)
    _reply(reqId, { ok: true })
  } catch (e) { _reply(reqId, { error: e.message }) }
})

// ── Background Sync API (optional, Chrome/Edge only) ─────────────────────

self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'flow-queue-flush' && localDB && serverDB) {
    e.waitUntil(localDB.flushQueue(serverDB))
  }
})

// ── Helpers ────────────────────────────────────────────────────────────────

function _reply(reqId, payload) {
  broadcast(`${EVT.CMD_RESULT}:${reqId}`, payload)
}

