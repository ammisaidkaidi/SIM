/**
 * src/flow/sw/EventEmitter.js
 *
 * Minimal synchronous event emitter for intra-SW communication.
 * ServerDB emits 'updates'; LocalDB subscribes to it.
 * Neither BroadcastChannel nor postMessage is needed for this wiring.
 */

export class EventEmitter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this._h = new Map()
  }

  /**
   * @param {string}   event
   * @param {Function} handler
   * @returns {this}
   */
  on(event, handler) {
    if (!this._h.has(event)) this._h.set(event, new Set())
    this._h.get(event).add(handler)
    return this
  }

  /**
   * @param {string}   event
   * @param {Function} handler
   * @returns {this}
   */
  off(event, handler) {
    this._h.get(event)?.delete(handler)
    return this
  }

  /**
   * Register a handler that fires exactly once then removes itself.
   * @param {string}   event
   * @param {Function} handler
   * @returns {this}
   */
  once(event, handler) {
    const w = (...args) => { this.off(event, w); handler(...args) }
    return this.on(event, w)
  }

  /**
   * Synchronously invoke all handlers registered for `event`.
   * Errors are caught and logged; they do not stop remaining handlers.
   * @param {string} event
   * @param {...any}  args
   */
  emit(event, ...args) {
    const handlers = this._h.get(event)
    if (!handlers) return
    for (const fn of handlers) {
      try { fn(...args) }
      catch (e) { console.error(`[EventEmitter:${event}]`, e) }
    }
  }

  /** Remove all handlers for an event, or all handlers if no event given. */
  removeAllListeners(event) {
    if (event) this._h.delete(event)
    else       this._h.clear()
  }
}
