import { UPDATE_DATE_KEY } from '../schema.js'

/**
 * Abstract base class for all store implementations.
 * ServerStore, IndexedDBStore, and SQLiteStore all extend this class.
 *
 * Data flow:
 *   API Server → ServerStore → LocalStore (IndexedDB/SQLite) → Memory → Vue
 */
export class Store {
  constructor() {
    /** @type {Date} Timestamp of the last event received from the data source */
    this._eventDate = new Date(0)

    /** @type {((event:'delete'|'update', e:object)=>void)[]} */
    this._listeners = []
  }

  // ── updateDate (persisted in localStorage) ──────────────────────────────────

  /** @returns {Date} Last known server sync point, read from localStorage */
  get updateDate() {
    const v = localStorage.getItem(UPDATE_DATE_KEY)
    return v ? new Date(v) : new Date(0)
  }

  /** @param {Date} value */
  set updateDate(value) {
    localStorage.setItem(UPDATE_DATE_KEY, value.toISOString())
  }

  // ── eventDate (in-memory, reset each session) ────────────────────────────────

  get eventDate() { return this._eventDate }

  // ── onSourceEvent ────────────────────────────────────────────────────────────

  /**
   * Subscribe to data change events raised when the underlying source changes.
   * @param {(event:'delete'|'update', e:{eventTime:Date, deletes:{id:any}[], updates:any[]}) => void} callback
   */
  onSourceEvent(callback) {
    this._listeners.push(callback)
  }

  /** Internal — fire all listeners */
  _emit(event, payload) {
    this._eventDate = payload.eventTime
    for (const fn of this._listeners) fn(event, payload)
  }

  // ── Abstract methods (must be overridden) ────────────────────────────────────

  /**
   * Return a new unique ID for a row in the given table.
   * In ServerStore: calls the API. In local stores: generates a UUID.
   * @param {string} tableName
   * @returns {Promise<string>}
   */
  async getNewId(tableName) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.getNewId() not implemented`)
  }

  /**
   * Allocate a new empty row object shape — does NOT persist it.
   * @param {string} tableName
   * @returns {Promise<object>}
   */
  async newRow(tableName) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.newRow() not implemented`)
  }

  /**
   * Authenticate a user. The callback is invoked if additional
   * information is required (MFA, password challenge, etc.).
   * @param {any} user
   * @param {() => Promise<any>} callback
   * @returns {Promise<boolean>}
   */
  async auth(user, callback) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.auth() not implemented`)
  }

  /**
   * Initialise: pull updates from the upstream source into this store.
   * For ServerStore: fetches delta from API since updateDate.
   * For IndexedDBStore: reads all rows from IndexedDB into memory.
   * @returns {Promise<void>}
   */
  async init() {
    throw new Error(`${this.constructor.name}.init() not implemented`)
  }

  /**
   * Persist a single row to this store.
   * @param {string} tableName
   * @param {object} row
   * @returns {Promise<object>} the saved row
   */
  async saveRow(tableName, row) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.saveRow() not implemented`)
  }

  /**
   * Delete a row by id from this store.
   * @param {string} tableName
   * @param {any} id
   * @returns {Promise<void>}
   */
  async deleteRow(tableName, id) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.deleteRow() not implemented`)
  }

  /**
   * Query all rows from a table.
   * @param {string} tableName
   * @returns {Promise<object[]>}
   */
  async getAll(tableName) {  // eslint-disable-line no-unused-vars
    throw new Error(`${this.constructor.name}.getAll() not implemented`)
  }

  /** @type {Store|null} The nested local cache store. null for leaf stores. */
  get LocalStore() { return null }
}
