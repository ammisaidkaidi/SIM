/**
 * src/flow/Row.js
 *
 * Reactive data wrapper for a single database row.
 *
 * Symbol-keyed internals
 * ──────────────────────
 * Every meta-property of a Row instance is stored under a unique Symbol:
 *
 *   this[ROW.TABLE_NAME]        string  — which table this row belongs to
 *   this[ROW.DATA]              Object  — the live data payload (may be reactive)
 *   this[ROW.DISPOSABLE]        boolean — auto-dispose on server delete
 *   this[ROW.DISPOSED]          boolean — true once dispose() has been called
 *   this[ROW.REGISTRY]          ObjectGarbage — owning registry
 *   this[ROW.DISPOSE_HANDLERS]  Function[] — onDispose callbacks
 *
 * And two computed-property getters:
 *   get [ROW.ID]()   → this[ROW.DATA].id
 *   get [ROW.KEY]()  → `${tableName}:${id}` — registry lookup key
 *
 * Why Symbols?
 *   • Symbol keys are never enumerable — they are invisible to
 *     `Object.keys()`, `for…in`, `JSON.stringify()`, and spread `{ ...row }`.
 *   • `cloneFrom()` uses `Object.assign(this[ROW.DATA], obj)` which touches
 *     only the DATA object — the Row's own meta properties are unreachable
 *     from plain object spreads.
 *   • No accidental collision between server column names and Row internals,
 *     even if a column were named e.g. "data" or "disposed".
 *
 * Public API (regular string-keyed methods — the intended interface):
 *   row.cloneFrom(obj)       Update data in-place from a plain object.
 *   row.toJSON()             Plain snapshot of data (for queue / serialization).
 *   row.onDispose(fn)        Register a dispose callback.
 *   row.dispose()            Manually dispose (idempotent).
 *
 * Accessing meta from outside Row (e.g. ObjectGarbage):
 *   import { ROW } from './Row.js'
 *   row[ROW.DATA]            ← the data object
 *   row[ROW.TABLE_NAME]      ← 'products'
 *   row[ROW.DISPOSED]        ← boolean
 *   row[ROW.DISPOSABLE]      ← boolean
 *   row[ROW.KEY]             ← 'products:uuid'
 *   row[ROW.ID]              ← 'uuid'
 */

// ── Symbol registry ────────────────────────────────────────────────────────
//
// Export the symbols so ObjectGarbage (and advanced callers) can read Row
// internals without resorting to string-keyed workarounds.
// Each symbol includes a human-readable description for DevTools inspection.

export const ROW = Object.freeze({
  /** string — table name, e.g. 'products' */
  TABLE_NAME:       Symbol('Row.tableName'),

  /** Object — live data payload (may be a reactive proxy) */
  DATA:             Symbol('Row.data'),

  /** boolean — auto-dispose when server marks row deleted */
  DISPOSABLE:       Symbol('Row.disposable'),

  /** boolean — true once dispose() has been called */
  DISPOSED:         Symbol('Row.disposed'),

  /** ObjectGarbage — owning registry; used by dispose() to de-register */
  REGISTRY:         Symbol('Row.registry'),

  /** Function[] — callbacks registered via onDispose() */
  DISPOSE_HANDLERS: Symbol('Row.disposeHandlers'),

  // Computed-property getter keys (used in `get [ROW.ID]()` syntax)

  /** Getter → this[ROW.DATA].id */
  ID:  Symbol('Row.id'),

  /** Getter → `${tableName}:${id}` — registry lookup key */
  KEY: Symbol('Row.key'),
})

// ── Row class ──────────────────────────────────────────────────────────────

export class Row {
  /**
   * Do not call directly.  Use ObjectGarbage.process() to create Rows.
   *
   * @param {string}        tableName
   * @param {Object}        rawData     Plain or reactive data object.
   * @param {import('./ObjectGarbage.js').ObjectGarbage} registry
   */
  constructor(tableName, rawData, registry) {
    // All meta stored under Symbol keys — invisible to spread / JSON
    this[ROW.TABLE_NAME]       = tableName
    this[ROW.DATA]             = rawData
    this[ROW.DISPOSABLE]       = true
    this[ROW.DISPOSED]         = false
    this[ROW.REGISTRY]         = registry
    this[ROW.DISPOSE_HANDLERS] = []
  }

  // ── Computed-property getters (Symbol-keyed) ──────────────────────────────

  /**
   * The row's primary key, read from the data payload.
   * Access via:  row[ROW.ID]
   * @returns {string}
   */
  get [ROW.ID]() {
    return this[ROW.DATA].id
  }

  /**
   * The registry lookup key: `"${tableName}:${id}"`.
   * Access via:  row[ROW.KEY]
   * @returns {string}
   */
  get [ROW.KEY]() {
    return `${this[ROW.TABLE_NAME]}:${this[ROW.DATA].id}`
  }

  // ── Public API (string-keyed — the intended external interface) ───────────

  /**
   * Update the data payload in-place from a plain object.
   *
   * Uses `Object.assign(this[ROW.DATA], obj)` — the same data object
   * reference is mutated, so any reactive proxy wrapping it stays live.
   * Symbol-keyed Row meta properties are never touched.
   *
   * @param {Object} obj  Partial or full server row.
   * @returns {this}
   */
  cloneFrom(obj) {
    if (this[ROW.DISPOSED]) {
      console.warn(`[Row] cloneFrom called on a disposed row (${this[ROW.KEY]})`)
      return this
    }
    Object.assign(this[ROW.DATA], obj)
    return this
  }

  /**
   * Return a plain (non-reactive) snapshot of the data payload.
   * Symbol-keyed properties are excluded automatically.
   * Useful for queue entries and serialization.
   *
   * @returns {Object}
   */
  toJSON() {
    return { ...this[ROW.DATA] }
  }

  /**
   * Register a callback invoked when this Row is disposed.
   *
   * @param {function(Row): void} handler
   * @returns {this}
   */
  onDispose(handler) {
    this[ROW.DISPOSE_HANDLERS].push(handler)
    return this
  }

  /**
   * Dispose this Row.
   * Removes it from the ObjectGarbage registry, fires all onDispose
   * callbacks, then marks it as stale.  Idempotent.
   */
  dispose() {
    if (this[ROW.DISPOSED]) return
    this[ROW.DISPOSED] = true
    this[ROW.REGISTRY]._remove(this[ROW.KEY])
    for (const fn of this[ROW.DISPOSE_HANDLERS]) {
      try { fn(this) } catch (e) { console.error('[Row.onDispose]', e) }
    }
    this[ROW.DISPOSE_HANDLERS] = []
  }
}
