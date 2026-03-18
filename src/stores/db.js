/**
 * stores/db.js — Pinia adapter over the Memory data layer.
 *
 * This store does NOT hold its own state.
 * All reactive arrays come directly from Memory.table(name).rows.
 * When Memory updates (init, server push, Table.save/delete),
 * Pinia state updates automatically — no extra wiring needed.
 *
 * Vue components use this store exactly as before:
 *   const db = useDbStore()
 *   db.products   // ← same reactive array as memory.table('products').rows
 *   db.saveProduct(data)
 */

import { defineStore } from 'pinia'
import { computed }    from 'vue'
import { getMemory }   from '@/data/api.js'
import { uuid, now, skuSeq } from '@/utils/helpers.js'

// T() calls getMemory() at call-time — always returns the live Memory instance
// even after initApi() replaced it post-import.
const T = name => getMemory().table(name)

export const useDbStore = defineStore('db', () => {

  // ── Reactive table references (the state) ────────────────────────────────────
  const products      = T('products').rows
  const categories    = T('categories').rows
  const suppliers     = T('suppliers').rows
  const clients       = T('clients').rows
  const endCustomers  = T('endCustomers').rows
  const movements     = T('movements').rows
  const purchaseOrders = T('purchaseOrders').rows
  const salesOrders   = T('salesOrders').rows
  const pPayments     = T('pPayments').rows
  const sPayments     = T('sPayments').rows

  // ── Getters ──────────────────────────────────────────────────────────────────
  const getProduct        = id   => products.find(p => p.id === id)
  const getSupplier       = id   => suppliers.find(s => s.id === id)
  const getClient         = id   => clients.find(c => c.id === id)
  const getEndCustomer    = id   => endCustomers.find(c => c.id === id)
  const getCategoryById   = id   => categories.find(c => c.id === id)
  const getCategoryByName = name => categories.find(c => c.name === name)

  const lowStockItems = computed(() => products.filter(p => p.stock <= p.low_stock))
  const pendingPOs    = computed(() => purchaseOrders.filter(p => ['draft','sent','confirmed'].includes(p.status)).length)
  const activeSOs     = computed(() => salesOrders.filter(o => ['confirmed','processing','shipped'].includes(o.status)).length)
  const totalStockValue = computed(() => products.reduce((a,p) => a + p.stock * p.buy_price, 0))
  const totalSellValue  = computed(() => products.reduce((a,p) => a + p.stock * p.sell_price, 0))
  const totalRevenue    = computed(() => salesOrders.filter(o => ['shipped','delivered'].includes(o.status)).reduce((a,o) => a + (o.total||0), 0))

  const soPaymentTotal = soId => sPayments.filter(p => p.order_id === soId).reduce((a,p) => a + (p.amount||0), 0)
  const poPaymentTotal = poId => pPayments.filter(p => p.order_id === poId).reduce((a,p) => a + (p.amount||0), 0)

  // ── Products ──────────────────────────────────────────────────────────────────
  async function saveProduct(data, editId = null) {
    if (!data.sku) data.sku = skuSeq(data.category || 'PRD')
    const n = now()
    if (editId) {
      const existing = getProduct(editId)
      return T('products').save({ ...existing, ...data, updated_at: n })
    } else {
      const rec = { id: uuid(), ...data, stock: data.initial_stock || 0, created_at: n, updated_at: n }
      const saved = await T('products').save(rec)
      if (saved.stock > 0) {
        await recordMovement({ product_id: saved.id, type: 'in', qty: saved.stock, before: 0, after: saved.stock, reason: 'Initial stock', ref: '' })
      }
      return saved
    }
  }
  async function deleteProduct(id) { await T('products').delete(id) }

  // ── Categories ────────────────────────────────────────────────────────────────
  async function saveCategory(data, editId = null) {
    if (editId) {
      const existing = getCategoryById(editId)
      return T('categories').save({ ...existing, ...data })
    }
    if (categories.find(c => c.name === data.name)) return
    return T('categories').save({ id: uuid(), name: data.name, abr: data.abr || data.name.substring(0,4).toUpperCase(), ref: data.ref || '' })
  }
  async function deleteCategory(id) {
    const cat = getCategoryById(id); if (!cat) return
    await T('categories').delete(id)
    for (const p of products.filter(p => p.category === cat.name)) {
      await T('products').save({ ...p, category: '' })
    }
  }

  // ── Suppliers ─────────────────────────────────────────────────────────────────
  async function saveSupplier(data, editId = null) {
    if (editId) { const ex = getSupplier(editId); return T('suppliers').save({ ...ex, ...data, updated_at: now() }) }
    return T('suppliers').save({ id: uuid(), ...data, created_at: now() })
  }
  async function deleteSupplier(id) {
    if (purchaseOrders.some(p => p.supplier_id === id)) throw new Error('Supplier has existing purchase orders and cannot be deleted.')
    await T('suppliers').delete(id)
  }

  // ── Clients ───────────────────────────────────────────────────────────────────
  async function saveClient(data, editId = null) {
    if (editId) { const ex = getClient(editId); return T('clients').save({ ...ex, ...data, updated_at: now() }) }
    return T('clients').save({ id: uuid(), ...data, created_at: now() })
  }
  async function deleteClient(id) {
    if (salesOrders.some(o => o.client_id === id)) throw new Error('Client has existing sales orders and cannot be deleted.')
    await T('clients').delete(id)
  }

  // ── End Customers ─────────────────────────────────────────────────────────────
  async function saveEndCustomer(data, editId = null) {
    if (editId) { const ex = getEndCustomer(editId); return T('endCustomers').save({ ...ex, ...data, updated_at: now() }) }
    return T('endCustomers').save({ id: uuid(), ...data, created_at: now() })
  }
  async function deleteEndCustomer(id) {
    if (salesOrders.some(o => o.end_customer_id === id)) throw new Error('End customer is linked to existing orders.')
    await T('endCustomers').delete(id)
  }

  // ── Movements ─────────────────────────────────────────────────────────────────
  async function recordMovement({ product_id, type, qty, before, after, reason, ref }) {
    return T('movements').save({ id: uuid(), product_id, type, qty, before, after, reason, ref, created_at: now() })
  }
  async function adjustStock({ product_id, type, qty, reason, ref }) {
    const p = getProduct(product_id); if (!p) return
    const before = p.stock
    const after  = type === 'in' ? before + qty : type === 'out' ? Math.max(0, before - qty) : qty
    await T('products').save({ ...p, stock: after, updated_at: now() })
    await recordMovement({ product_id, type, qty, before, after, reason, ref })
  }

  // ── Purchase Orders ───────────────────────────────────────────────────────────
  async function upsertPO(data) {
    return T('purchaseOrders').save({ ...data, updated_at: now() })
  }
  async function receivePO(id) {
    const po = purchaseOrders.find(p => p.id === id); if (!po) return
    for (const line of (po.lines || [])) {
      if (!line.product_id || !line.qty) continue
      const p = getProduct(line.product_id); if (!p) continue
      const before = p.stock
      await T('products').save({ ...p, stock: before + line.qty, buy_price: line.price || p.buy_price, updated_at: now() })
      await recordMovement({ product_id: p.id, type: 'in', qty: line.qty, before, after: before + line.qty, reason: 'Purchase', ref: po.po_number })
    }
    await T('purchaseOrders').save({ ...po, status: 'received', received_at: now() })
  }
  async function deletePO(id) {
    const po = purchaseOrders.find(p => p.id === id); if (!po) return
    if ((po.lines || []).length > 0) throw new Error('Remove all lines before deleting this purchase order.')
    if (pPayments.some(p => p.order_id === id)) throw new Error('Confirm deletion of all payments first.')
    await T('purchaseOrders').delete(id)
  }

  // ── Sales Orders ──────────────────────────────────────────────────────────────
  async function upsertSO(data) {
    return T('salesOrders').save({ ...data, updated_at: now() })
  }
  async function fulfillSO(id) {
    const so = salesOrders.find(o => o.id === id); if (!so) return
    for (const line of (so.lines || [])) {
      if (!line.product_id || !line.qty) continue
      const p = getProduct(line.product_id); if (!p) continue
      const before = p.stock; const after = Math.max(0, before - line.qty)
      await T('products').save({ ...p, stock: after, updated_at: now() })
      await recordMovement({ product_id: p.id, type: 'out', qty: line.qty, before, after, reason: 'Sale', ref: so.so_number })
    }
    await T('salesOrders').save({ ...so, status: 'shipped', shipped_at: now() })
  }
  async function deliverSO(id) {
    const so = salesOrders.find(o => o.id === id); if (!so) return
    await T('salesOrders').save({ ...so, status: 'delivered', delivered_at: now() })
  }
  async function deleteSO(id) {
    const so = salesOrders.find(o => o.id === id); if (!so) return
    if ((so.lines || []).length > 0) throw new Error('Remove all lines before deleting this sales order.')
    if (sPayments.some(p => p.order_id === id)) throw new Error('Confirm deletion of all payments first.')
    await T('salesOrders').delete(id)
  }

  // ── Payments ──────────────────────────────────────────────────────────────────
  async function saveSPayment(data, editId = null) {
    if (editId) { const ex = sPayments.find(p => p.id === editId); return T('sPayments').save({ ...ex, ...data }) }
    return T('sPayments').save({ id: uuid(), date_created: now(), ...data })
  }
  async function deleteSPayment(id) { await T('sPayments').delete(id) }

  async function savePPayment(data, editId = null) {
    if (editId) { const ex = pPayments.find(p => p.id === editId); return T('pPayments').save({ ...ex, ...data }) }
    return T('pPayments').save({ id: uuid(), date_created: now(), ...data })
  }
  async function deletePPayment(id) { await T('pPayments').delete(id) }

  // ── Export ────────────────────────────────────────────────────────────────────
  function exportJSON() {
    const mem   = getMemory()
    const state = {}
    for (const name of ['products','categories','suppliers','clients','endCustomers','movements','purchaseOrders','salesOrders','sPayments','pPayments']) {
      state[name] = mem.table(name).rows
    }
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'stockos.json'; a.click()
  }
  function exportCSV(tableName) {
    const rows = getMemory().table(tableName).rows
    if (!rows.length) return
    const h   = Object.keys(rows[0])
    const csv = [h.join(','), ...rows.map(r => h.map(k => `"${String(r[k]??'').replace(/"/g,'""')}"`).join(','))].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${tableName}.csv`; a.click()
  }

  // ── Seed (clears IndexedDB + refills) ─────────────────────────────────────────
  async function seed() {
    const { getLocalStore } = await import('@/data/api.js')
    await getLocalStore().clearAll()
    const mem = getMemory()
    for (const name of ['products','categories','suppliers','clients','endCustomers','movements','purchaseOrders','salesOrders','sPayments','pPayments']) {
      mem.table(name)._hydrate([])
    }
    await _seedData()
  }

  // ── Seed data ─────────────────────────────────────────────────────────────────
  async function _seedData() {
    const n = now()
    const CATS = [
      { name:'Electronics',    abr:'ELEC', ref:'CAT-001' },
      { name:'Office Supplies', abr:'OFFC', ref:'CAT-002' },
      { name:'Peripherals',     abr:'PRPH', ref:'CAT-003' },
      { name:'Networking',      abr:'NET',  ref:'CAT-004' },
      { name:'Storage',         abr:'STOR', ref:'CAT-005' },
    ]
    for (const c of CATS) await saveCategory(c)

    const s0 = { id: uuid(), name:'TechDist Algérie', contact:'Karim Hadj',     phone:'+213-21-234567', email:'contact@techdist.dz', address:'Alger', notes:'', created_at: n }
    const s1 = { id: uuid(), name:'Office Pro SARL',  contact:'Amira Benali',   phone:'+213-31-345678', email:'amira@officepro.dz',  address:'Oran',  notes:'', created_at: n }
    const s2 = { id: uuid(), name:'NetSolutions DZ',  contact:'Riad Boukhalfa', phone:'+213-41-456789', email:'riad@netsol.dz',      address:'Constantine', notes:'', created_at: n }
    for (const s of [s0,s1,s2]) await saveSupplier(s)

    const c0 = { id:uuid(), full_name:'Entreprise Sarl Meziane', phone:'+213-550-111222', email:'youcef@meziane.dz', city:'Alger',       tax_id:'NIF-12345', address:'Rue Didouche', notes:'Long-term', is_active:true, created_at:n }
    const c1 = { id:uuid(), full_name:'Nadia Touati & Associés', phone:'+213-661-333444', email:'nadia@touati.dz',   city:'Oran',        tax_id:'NIF-67890', address:'Bd Millénium',notes:'',          is_active:true, created_at:n }
    const c2 = { id:uuid(), full_name:'Riad Systems EURL',       phone:'+213-770-555666', email:'riad@riadsys.dz',   city:'Constantine', tax_id:'',          address:'Zone Ind.',   notes:'',          is_active:true, created_at:n }
    for (const c of [c0,c1,c2]) await saveClient(c)

    const e0 = { id:uuid(), full_name:'Direction EPSP Alger', phone:'+213-21-999000', email:'epsp@epsp.dz', city:'Alger', is_active:true, created_at:n }
    await saveEndCustomer(e0)

    const prods = [
      { name:'Laptop HP ProBook 450', sku:'ELC-0001', category:'Electronics',    unit:'pcs', supplier_id:s0.id, buy_price:85000, sell_price:98000, low_stock:3,  initial_stock:12, location:'A-01-1', description:'15.6" laptop',    active:true },
      { name:'Dell Monitor 24"',      sku:'ELC-0002', category:'Electronics',    unit:'pcs', supplier_id:s0.id, buy_price:42000, sell_price:52000, low_stock:4,  initial_stock:8,  location:'A-01-2', description:'Full HD IPS',     active:true },
      { name:'Wireless Keyboard',     sku:'PER-0001', category:'Peripherals',    unit:'pcs', supplier_id:s0.id, buy_price:3500,  sell_price:4500,  low_stock:10, initial_stock:3,  location:'B-02-1', description:'Logitech MK270', active:true },
      { name:'Cat6 Ethernet Cable',   sku:'NET-0001', category:'Networking',     unit:'pcs', supplier_id:s2.id, buy_price:800,   sell_price:1200,  low_stock:20, initial_stock:45, location:'C-03-1', description:'Shielded',        active:true },
      { name:'SSD 1TB Samsung 870',   sku:'STO-0001', category:'Storage',        unit:'pcs', supplier_id:s0.id, buy_price:22000, sell_price:28000, low_stock:5,  initial_stock:14, location:'A-02-1', description:'SATA III',        active:true },
    ]
    const savedProds = []
    for (const p of prods) {
      const sp = await saveProduct({ id: uuid(), ...p })
      if (sp) savedProds.push(sp)
    }
    // sales order uses first saved product (Laptop)
    const laptop = savedProds[0]
    if (!laptop) return
    const so = { id:uuid(), so_number:'SO-0001', client_id:c0.id, end_customer_id:e0.id, status:'confirmed', delivery_date:n.split('T')[0], notes:'Seed order', lines:[{ _id:uuid(), product_id:laptop.id, qty:1, unit_price:laptop.sell_price, line_total:laptop.sell_price, confirmed:true }], subtotal:laptop.sell_price, tax_pct:19, tax_amount:Math.round(laptop.sell_price*0.19), total:Math.round(laptop.sell_price*1.19), created_at:n }
    await upsertSO(so)
  }

  // ── Return everything the Pinia store exposes ─────────────────────────────────
  return {
    // State (reactive arrays from Memory)
    products, categories, suppliers, clients, endCustomers,
    movements, purchaseOrders, salesOrders, pPayments, sPayments,
    // Getters
    getProduct, getSupplier, getClient, getEndCustomer, getCategoryById, getCategoryByName,
    lowStockItems, pendingPOs, activeSOs, totalStockValue, totalSellValue, totalRevenue,
    soPaymentTotal, poPaymentTotal,
    // Actions
    saveProduct, deleteProduct,
    saveCategory, deleteCategory,
    saveSupplier, deleteSupplier,
    saveClient, deleteClient,
    saveEndCustomer, deleteEndCustomer,
    recordMovement, adjustStock,
    upsertPO, receivePO, deletePO,
    upsertSO, fulfillSO, deliverSO, deleteSO,
    saveSPayment, deleteSPayment,
    savePPayment, deletePPayment,
    exportJSON, exportCSV,
    seed,
  }
})
