/**
 * src/flow/types.js
 *
 * Shared constants and JSDoc type definitions for the flow data layer.
 */

// ── SyncStatus ─────────────────────────────────────────────────────────────

/**
 * Client-side sync tracking column present on every row in LocalDB.
 * @typedef {'pending' | 'syncing' | 'synced' | 'error'} SyncStatus
 */

/** @type {Record<string, SyncStatus>} */
export const SYNC_STATUS = Object.freeze({
  /** Row was created/edited offline and is waiting to be sent to server. */
  PENDING:  'pending',
  /** Row is currently being sent to the server. */
  SYNCING:  'syncing',
  /** Row is confirmed synced with the server. */
  SYNCED:   'synced',
  /** The last sync attempt failed (see queue entry for error). */
  ERROR:    'error',
})

// ── Queue ──────────────────────────────────────────────────────────────────

/**
 * @typedef {'insert' | 'update' | 'delete'} QueueOperation
 */

/** @type {Record<string, QueueOperation>} */
export const QUEUE_OP = Object.freeze({
  INSERT: 'insert',
  UPDATE: 'update',
  DELETE: 'delete',
})

/**
 * @typedef {'pending' | 'processing' | 'failed'} QueueEntryStatus
 */

/** @type {Record<string, QueueEntryStatus>} */
export const QUEUE_ENTRY_STATUS = Object.freeze({
  PENDING:    'pending',
  PROCESSING: 'processing',
  FAILED:     'failed',
})

// ── JSDoc row shapes ───────────────────────────────────────────────────────

/**
 * Every row in LocalDB carries these system columns.
 * @typedef {Object} BaseRow
 * @property {string}     id          UUID — server-generated
 * @property {string}     updated_at  ISO 8601 — set by server trigger on INSERT/UPDATE
 * @property {boolean}    deleted     Soft-delete flag — set by server on DELETE
 * @property {SyncStatus} syncStatus  Client-only: tracks local sync state
 */

/**
 * @typedef {Object} QueueEntry
 * @property {string}           id
 * @property {QueueOperation}   operation
 * @property {string}           tableName
 * @property {string}           rowId          id of the row being operated on
 * @property {Object}           data           Row snapshot at time of queueing
 * @property {string}           created_at     ISO — determines processing order
 * @property {number}           retryCount
 * @property {QueueEntryStatus} status
 * @property {string|null}      error          Last error message if status=failed
 */

/**
 * Shape returned by GET /api/updates?since=ISO
 * @typedef {Object} ServerUpdatePayload
 * @property {{ [tableName: string]: { rows: BaseRow[] } }} tables
 */

// ── Broadcast event shapes ─────────────────────────────────────────────────

/**
 * @typedef {Object} BroadcastEvt
 * @property {string} type   One of EVT.*
 * @property {number} _ts    Unix ms — set automatically by broadcast()
 */

/**
 * @typedef {BroadcastEvt & {
 *   tableName: string,
 *   id_list:   string[],
 *   rows:      BaseRow[],
 *   operation: 'insert' | 'update'
 * }} RowsChangedEvt
 */

/**
 * @typedef {BroadcastEvt & {
 *   tableName: string,
 *   id_list:   string[],
 *   ids:       string[]
 * }} RowsDeletedEvt
 */

/**
 * @typedef {BroadcastEvt & {
 *   tableName: string,
 *   rowIds:    string[],
 *   status:    SyncStatus
 * }} SyncStatusEvt
 */

/**
 * @typedef {BroadcastEvt & {
 *   online:    boolean,
 *   hasServer: boolean,
 *   error?:    string
 * }} ConnectionEvt
 */

/**
 * @typedef {BroadcastEvt & {
 *   reqId:     string,
 *   rows?:     BaseRow[],
 *   row?:      BaseRow,
 *   error?:    string,
 *   ok?:       boolean
 * }} CmdResultEvt
 */
