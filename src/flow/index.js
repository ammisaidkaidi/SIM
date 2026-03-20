/**
 * flow/index.js
 *
 * Public barrel export for the flow data layer.
 * Plain browser ES module — no build step required.
 *
 * Usage in an HTML page:
 *   <script type="module">
 *     import { Orchestrator, Table, ObjectGarbage, Row, ROW, EVT } from './flow/index.js'
 *   </script>
 *
 * The Service Worker imports directly from sub-modules (it is a separate
 * module scope and cannot share this barrel):
 *   import { LocalDB }  from './LocalDB.js'    // relative inside sw/
 *   import { ServerDB } from './ServerDB.js'
 */

// ── Main-thread classes ────────────────────────────────────────────────────

export { Orchestrator }  from './Orchestrator.js'
export { Table }         from './Table.js'
export { ObjectGarbage } from './ObjectGarbage.js'
export { Row, ROW }      from './Row.js'

// ── BroadcastChannel helpers ──────────────────────────────────────────────

export {
  EVT,
  broadcast,
  listen,
  listenFor,
  listenForAny,
  once,
  sendCommand,
} from './broadcast.js'

// ── Constants ─────────────────────────────────────────────────────────────

export {
  SYNC_STATUS,
  QUEUE_OP,
  QUEUE_ENTRY_STATUS,
} from './types.js'

// ── Config ────────────────────────────────────────────────────────────────

export { FLOW_CONFIG } from './config.js'

// ── Low-level classes (advanced use / testing) ────────────────────────────

export { LocalDB }      from './sw/LocalDB.js'
export { ServerDB }     from './sw/ServerDB.js'
export { EventEmitter } from './sw/EventEmitter.js'
