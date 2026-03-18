import { Table } from './Table.js'
import { TABLE_NAMES } from '../schema.js'

/**
 * Memory — the reactive working layer consumed by the UI.
 *
 * Memory owns one Table instance per table name.
 * Vue components read from Table.rows — reactive arrays that update
 * automatically when the underlying store changes.
 *
 * Data flow:
 *   ServerStore.init()  →  LocalStore hydrates  →  Memory.init() loads rows
 *   ServerStore.onSourceEvent  →  Memory._onDelta()  →  Table._applyDelta()
 *   Table.save() / Table.delete()  →  ServerStore  →  Memory (on success)
 */
export class Memory {
  /**
   * @param {import('./Store.js').Store} serverStore
   */
  constructor(serverStore) {
    /** @type {import('./Store.js').Store} */
    this.serverStore = serverStore

    /** @type {Map<string, Table>} */
    this.tables = new Map()

    // Create one Table instance for every table in the schema
    for (const name of TABLE_NAMES) {
      this.tables.set(name, new Table(name, serverStore))
    }

    // Wire up live-sync: when the store emits a change, apply it
    serverStore.onSourceEvent((event, payload) => {
      this._onDelta(event, payload)
    })
  }

  /**
   * Return a Table by name (shorthand used throughout the codebase).
   * @param {string} name
   * @returns {Table}
   */
  table(name) {
    const t = this.tables.get(name)
    if (!t) throw new Error(`Memory: unknown table "${name}"`)
    return t
  }

  /**
   * Initialise all tables from the store.
   *
   * Sequence:
   *  1. ServerStore.init()  →  pulls delta from API server into LocalStore
   *  2. For every table: getAll() from LocalStore → hydrate Table.rows
   *
   * Must be awaited before mounting the Vue app.
   */
  async init() {
    // Step 1 — let the server store sync with the backend (and into LocalStore)
    await this.serverStore.init()

    // Step 2 — load every table from the LocalStore (or ServerStore if offline-only)
    const source = this.serverStore.LocalStore ?? this.serverStore
    await Promise.all(
      TABLE_NAMES.map(async name => {
        const rows = await source.getAll(name)
        this.table(name)._hydrate(rows)
      })
    )
  }

  /**
   * Apply a server-push delta to the relevant Table.
   * Called automatically via onSourceEvent.
   * @private
   */
  _onDelta(event, { tableName, deletes, updates }) {
    const t = this.tables.get(tableName)
    if (!t) return
    if (event === 'delete') t._applyDelta({ deletes, updates: [] })
    if (event === 'update') t._applyDelta({ deletes: [], updates })
  }
}
