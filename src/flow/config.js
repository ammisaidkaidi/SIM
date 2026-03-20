/**
 * src/flow/config.js
 *
 * Central configuration for the flow data layer.
 *
 * Plain browser project — no build tool.
 * Edit this file directly to match your server and schema.
 *
 * How to import:
 *   <script type="module">
 *     import { FLOW_CONFIG } from './flow/config.js'
 *   </script>
 *
 * The Service Worker loads this file too (same ES-module import).
 * Make sure the path from sw/worker.js → config.js stays '../config.js'.
 */

export const FLOW_CONFIG = {

  // ── API ────────────────────────────────────────────────────────────────────

  /**
   * Base URL of your server API.
   * Leave as '' for same-origin requests (recommended).
   * Set to a full URL only when the API lives on a different origin.
   *
   * Examples:
   *   API_BASE: ''                           → POST /api  (same origin)
   *   API_BASE: 'https://api.example.com'   → POST https://api.example.com/api
   */
  API_BASE: 'https://bgiescpveobbvuhymbrq.supabase.co/functions/v1/Stock',

  /** How often the Service Worker polls the server for updates (milliseconds). */
  POLL_INTERVAL: 30_000,

  // ── IndexedDB ──────────────────────────────────────────────────────────────

  /** Name of the IndexedDB database created in the browser. */
  DB_NAME: 'flowdb',

  /**
   * Increment this when you add or modify a table / index in TABLES below.
   * The browser will run the onupgradeneeded handler automatically.
   */
  DB_VERSION: 1,

  // ── BroadcastChannel ──────────────────────────────────────────────────────

  /** Channel name shared between the Service Worker and all tabs. */
  BROADCAST_CHANNEL: 'flow-db',

  // ── ID_LIST_MAP ────────────────────────────────────────────────────────────
  /**
   * Maps each table name to a function(row) → string[].
   *
   * These strings are "subscription channel IDs".  A Table instance whose
   * `id` array overlaps with a row's id_list will receive the broadcast event.
   *
   * Naming convention (adjust freely to match your domain):
   *   getIdList('orderLines', { order_id: 'abc' }) → ['order_lines', 'items_abc']
   *   getIdList('clients',    { id: 'x' })         → ['clients']
   *   getIdList('sPayments',  { client_id: 'x', order_id: 'y' })
   *       → ['payments', 'payments_x', 'payments_y']
   */
  ID_LIST_MAP: {

    clients: (_row) => ['clients'],

    endCustomers: (_row) => ['end_customers'],

    suppliers: (_row) => ['suppliers'],

    categories: (_row) => ['categories'],

    products: (_row) => ['products'],

    movements: (row) => [
      'movements',
      row.product_id ? `movements_${row.product_id}` : null,
    ].filter(Boolean),

    purchaseOrders: (row) => [
      'purchase_orders',
      row.supplier_id ? `purchase_orders_${row.supplier_id}` : null,
    ].filter(Boolean),

    salesOrders: (row) => [
      'sales_orders',
      row.client_id ? `sales_orders_${row.client_id}` : null,
      row.customer_id ? `sales_orders_${row.customer_id}` : null,
    ].filter(Boolean),

    orderLines: (row) => [
      'order_lines',
      row.order_id ? `items_${row.order_id}` : null,
    ].filter(Boolean),

    sPayments: (row) => [
      'payments',
      row.client_id ? `payments_${row.client_id}` : null,
      row.order_id ? `payments_${row.order_id}` : null,
    ].filter(Boolean),

    pPayments: (row) => [
      'payments',
      row.supplier_id ? `payments_${row.supplier_id}` : null,
      row.order_id ? `payments_${row.order_id}` : null,
    ].filter(Boolean),

  },

  // ── TABLE SCHEMAS ──────────────────────────────────────────────────────────
  /**
   * IndexedDB object store definitions.
   * Internal tables (_queue) are prefixed with underscore.
   *
   * Every data table implicitly carries these runtime columns:
   *   id          UUID string   — primary key
   *   updated_at  ISO string    — set by server trigger on every write
   *   deleted     boolean       — soft-delete flag
   *   syncStatus  string        — 'pending' | 'syncing' | 'synced' | 'error'
   */
  TABLES: [
    {
      name: 'clients',
      keyPath: 'id',
      indexes: [
        { name: 'updated_at', keyPath: 'updated_at' },
        { name: 'deleted', keyPath: 'deleted' },
      ],
    },
    {
      name: 'endCustomers',
      keyPath: 'id',
      indexes: [
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'suppliers',
      keyPath: 'id',
      indexes: [
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'categories',
      keyPath: 'id',
      indexes: [
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'products',
      keyPath: 'id',
      indexes: [
        { name: 'sku', keyPath: 'sku', unique: true },
        { name: 'supplier_id', keyPath: 'supplier_id' },
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'movements',
      keyPath: 'id',
      indexes: [
        { name: 'product_id', keyPath: 'product_id' },
        { name: 'created_at', keyPath: 'created_at' },
      ],
    },
    {
      name: 'purchaseOrders',
      keyPath: 'id',
      indexes: [
        { name: 'supplier_id', keyPath: 'supplier_id' },
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'salesOrders',
      keyPath: 'id',
      indexes: [
        { name: 'client_id', keyPath: 'client_id' },
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'orderLines',
      keyPath: 'id',
      indexes: [
        { name: 'order_id', keyPath: 'order_id' },
        { name: 'updated_at', keyPath: 'updated_at' },
      ],
    },
    {
      name: 'sPayments',
      keyPath: 'id',
      indexes: [
        { name: 'client_id', keyPath: 'client_id' },
        { name: 'order_id', keyPath: 'order_id' },
      ],
    },
    {
      name: 'pPayments',
      keyPath: 'id',
      indexes: [
        { name: 'supplier_id', keyPath: 'supplier_id' },
        { name: 'order_id', keyPath: 'order_id' },
      ],
    },

    // ── Internal ──────────────────────────────────────────────────────────
    {
      name: '_queue',
      keyPath: 'id',
      indexes: [
        { name: 'status', keyPath: 'status' },
        { name: 'created_at', keyPath: 'created_at' },
        { name: 'tableName', keyPath: 'tableName' },
      ],
    },
  ],
}
