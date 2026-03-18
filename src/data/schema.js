/**
 * Central schema registry.
 * Every table used in StockOS is declared here once.
 * IndexedDB, Memory, and the Pinia adapter all read from this list.
 *
 * @typedef {{ name: string, keyPath: string, indexes?: { name:string, keyPath:string, unique?:boolean }[] }} TableSchema
 * @type {TableSchema[]}
 */
export const SCHEMA = [
  { name: 'products',        keyPath: 'id', indexes: [{ name:'sku', keyPath:'sku', unique:true }] },
  { name: 'categories',      keyPath: 'id', indexes: [{ name:'name', keyPath:'name', unique:true }] },
  { name: 'suppliers',       keyPath: 'id' },
  { name: 'clients',         keyPath: 'id', indexes: [{ name:'email', keyPath:'email' }] },
  { name: 'endCustomers',    keyPath: 'id' },
  { name: 'movements',       keyPath: 'id', indexes: [{ name:'product_id', keyPath:'product_id' }] },
  { name: 'purchaseOrders',  keyPath: 'id' },
  { name: 'salesOrders',     keyPath: 'id' },
  { name: 'pPayments',       keyPath: 'id', indexes: [{ name:'order_id', keyPath:'order_id' }] },
  { name: 'sPayments',       keyPath: 'id', indexes: [{ name:'order_id', keyPath:'order_id' }] },
]

/** @type {string[]} Ordered list of all table names */
export const TABLE_NAMES = SCHEMA.map(s => s.name)

/** @type {string} IndexedDB database name */
export const DB_NAME = 'stockos'

/** @type {number} IndexedDB schema version */
export const DB_VERSION = 1

/** localStorage key for the last sync timestamp */
export const UPDATE_DATE_KEY = 'stockos-updateDate'
