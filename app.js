'use strict';
/* MS Goods — Salesman PWA (v8) — Bills & Invoices */
const $ = id => document.getElementById(id);
const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => localDateStr(new Date());
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return localDateStr(d); };
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return localDateStr(d); };
const money = n => `Rs. ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const makeId = p => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();
const safeFilePart = s => cleanName(s).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'Salesman';

const freshState = () => ({
  version: 5,
  settings: {
    salesmanName: 'Salesman', defaultRate: 350, creditDays: 6,
    deviceName: 'Salesman Phone', productName: 'Wah Wah Nimko (Rs. 20 MRP)'
  },
  shops: [], sales: [], payments: [], expenses: [], orders: [],
  sessions: [], activeSession: null, lastClosedSessionId: null
});

let state = freshState();
let db, receivedManually = false, toastTimer;
let currentDetailSaleId = null, currentDetailOrderId = null;
let currentDetailPaymentId = null, currentDetailExpenseId = null, currentDetailShopId = null;
let editingOrderId = null;
let salesmanDirHandle = null;

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg, err = false) {
  const el = $('toast'); if (!el) return;
  el.textContent = msg; el.style.background = err ? '#913c3c' : '#142b3b';
  el.classList.add('show'); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------- Persistence ---------- */
function openDb() {
  return new Promise((res, rej) => {
    if (!('indexedDB' in window)) return res(null);
    const r = indexedDB.open('ms-goods-salesman', 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('state')) d.createObjectStore('state'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function migrateState(saved) {
  const base = freshState();
  if (!saved || typeof saved !== 'object') return base;
  const m = { ...base, ...saved };
  m.settings = { ...base.settings, ...(saved.settings || {}) };
  ['shops', 'sales', 'payments', 'expenses', 'orders', 'sessions'].forEach(k => { if (!Array.isArray(m[k])) m[k] = []; });
  m.orders = m.orders.map(o => ({
    id: o.id || makeId('order'), shopId: o.shopId || null, shopName: o.shopName || 'Unknown',
    dueDate: o.dueDate || today(), quantity: Number(o.quantity || 1),
    unitPrice: Number(o.unitPrice || m.settings.defaultRate || 0),
    totalAmount: Number(o.totalAmount || (Number(o.quantity || 1) * Number(o.unitPrice || m.settings.defaultRate || 0))),
    note: o.note || '', status: o.status || 'pending',
    latitude: o.latitude ?? null, longitude: o.longitude ?? null, accuracy: o.accuracy ?? null,
    createdAt: o.createdAt || new Date().toISOString(), sessionId: o.sessionId || null,
    completedAt: o.completedAt || null, convertedSaleId: o.convertedSaleId || null
  }));
  m.version = base.version;
  return m;
}
async function loadState() {
  try {
    db = await openDb();
    if (!db) {
      const raw = localStorage.getItem('ms-salesman-state');
      if (raw) state = migrateState(JSON.parse(raw));
      return;
    }
    const saved = await new Promise((res, rej) => {
      const tx = db.transaction('state', 'readonly');
      const rq = tx.objectStore('state').get('main');
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
    if (saved) state = migrateState(saved);
  } catch (e) { toast('Read error: ' + e.message, true); }
}
async function saveState() {
  try {
    if (db) {
      await new Promise((res, rej) => {
        const tx = db.transaction('state', 'readwrite');
        tx.objectStore('state').put(state, 'main');
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
    } else localStorage.setItem('ms-salesman-state', JSON.stringify(state));
    return true;
  } catch (e) { toast('Save failed: ' + e.message, true); return false; }
}

const activeSession = () => state.activeSession;
function requireDay() {
  if (!activeSession()) { toast('Start your day before recording transactions.', true); showScreen('home'); return false; }
  return true;
}
function dateText(d) { return d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'; }
function shortDateText(d) { return d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' }) : '—'; }
function timeText(d) { return d ? new Date(d).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit' }) : ''; }
function daysOld(d) { return !d ? 0 : Math.max(0, Math.floor((new Date(`${today()}T00:00:00`) - new Date(`${d.slice(0, 10)}T00:00:00`)) / 86400000)); }
function mapsLinkFor(lat, lng) { return (lat == null || lng == null || lat === '' || lng === '') ? null : `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`; }

/* ---------- Shops ---------- */
function ensureShop(name, meta = '') {
  const clean = cleanName(name); if (!clean) throw new Error('Enter a shop name.');
  let s = state.shops.find(x => cleanName(x.name).toLowerCase() === clean.toLowerCase());
  if (!s) { s = { id: makeId('shop'), name: clean, meta: cleanName(meta), createdAt: new Date().toISOString() }; state.shops.push(s); }
  else if (meta && !s.meta) s.meta = cleanName(meta);
  return s;
}
function findShopObj(shopId, shopName) {
  if (shopId) { const b = state.shops.find(s => s.id === shopId); if (b) return b; }
  if (shopName) return state.shops.find(s => cleanName(s.name).toLowerCase() === cleanName(shopName).toLowerCase()) || null;
  return null;
}
function renameShopCascade(shopId, newName, newMeta) {
  const shop = state.shops.find(x => x.id === shopId); if (!shop) return;
  const cleaned = cleanName(newName); if (!cleaned) throw new Error('Shop name cannot be empty.');
  if (state.shops.find(x => x.id !== shopId && cleanName(x.name).toLowerCase() === cleaned.toLowerCase())) throw new Error('Another shop with same name exists.');
  shop.name = cleaned; if (newMeta !== undefined) shop.meta = cleanName(newMeta);
  state.sales.forEach(s => { if (s.shopId === shopId) s.shopName = cleaned; });
  state.payments.forEach(p => { if (p.shopId === shopId) p.shopName = cleaned; });
  state.orders.forEach(o => { if (o.shopId === shopId) o.shopName = cleaned; });
}

/* ---------- Balances FIFO ---------- */
function balances() {
  const grouped = new Map();
  const keyFor = r => r.shopId ? `id:${r.shopId}` : `name:${cleanName(r.shopName || 'unknown').toLowerCase()}`;
  for (const sale of state.sales) {
    const credit = Number(sale.creditAmount || 0); if (credit <= 0) continue;
    const k = keyFor(sale);
    const row = grouped.get(k) || { shopId: sale.shopId, shopName: sale.shopName, sales: [], payments: 0 };
    row.sales.push({ date: sale.date, balance: credit }); grouped.set(k, row);
  }
  for (const p of state.payments) {
    const row = grouped.get(keyFor(p)); if (row) row.payments += Number(p.amount || 0);
  }
  return [...grouped.values()].map(row => {
    let rem = row.payments, outstanding = 0, oldestDate = null;
    row.sales.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const s of row.sales) {
      const applied = Math.min(s.balance, rem); rem -= applied;
      const due = Math.max(0, s.balance - applied);
      if (due > 0.009) { outstanding += due; if (!oldestDate) oldestDate = s.date; }
    }
    return { ...row, outstanding: Math.round(outstanding * 100) / 100, oldestDate, age: daysOld(oldestDate) };
  }).filter(x => x.outstanding > 0.009);
}

function filterByDate(list, f) {
  if (!f || f === 'ALL') return list;
  if (f === 'NONE') return [];
  return list.filter(x => x.date === f);
}
function getHomeSelectedDate() { return $('homeDateSelect')?.value || today(); }
function getRangeLabel(f) {
  if (!f || f === 'ALL') return 'All History';
  if (f === 'NONE') return 'None (Dashboard 00)';
  if (f === today()) return `Today (${shortDateText(f)})`;
  if (f === yesterday()) return `Yesterday (${shortDateText(f)})`;
  return dateText(f);
}

/* ---------- Date selectors ---------- */
function populateDateSelectors() {
  const ds = new Set([today(), yesterday()]);
  state.sessions.forEach(s => s.date && ds.add(s.date));
  state.sales.forEach(s => s.date && ds.add(s.date));
  state.payments.forEach(p => p.date && ds.add(p.date));
  state.expenses.forEach(e => e.date && ds.add(e.date));
  const sorted = [...ds].sort((a, b) => b.localeCompare(a));
  const build = () => {
    let h = `<option value="${today()}">Today (${shortDateText(today())})</option>`;
    h += `<option value="${yesterday()}">Yesterday (${shortDateText(yesterday())})</option>`;
    sorted.forEach(d => { if (d !== today() && d !== yesterday()) h += `<option value="${d}">${dateText(d)}</option>`; });
    h += `<option value="ALL">All History</option>`;
    h += `<option value="NONE">None (0 / Hide)</option>`;
    return h;
  };
  const homeSel = $('homeDateSelect');
  if (homeSel) {
    const prev = homeSel.value || today();
    homeSel.innerHTML = build();
    homeSel.value = [...homeSel.options].some(o => o.value === prev) ? prev : today();
  }
  const histSel = $('historyRangeSelect');
  if (histSel) {
    const prev = histSel.value || 'ALL';
    histSel.innerHTML = `<option value="ALL">All History (All Days)</option><option value="NONE">None</option>` + build().replace(/<option value="[^"]*">All History<\/option>|<option value="[^"]*">None \(0 \/ Hide\)<\/option>/g, '');
    histSel.value = [...histSel.options].some(o => o.value === prev) ? prev : 'ALL';
  }
  const repSel = $('reportRangeSelect');
  if (repSel) {
    const prev = repSel.value || 'ALL';
    repSel.innerHTML = `<option value="ALL">All History (All Days)</option>` + build().replace(/<option value="[^"]*">None \(0 \/ Hide\)<\/option>/g, '');
    repSel.value = [...repSel.options].some(o => o.value === prev) ? prev : 'ALL';
  }
}

/* ---------- Home render ---------- */
function renderHome() {
  const sel = getHomeSelectedDate();
  const sales = filterByDate(state.sales, sel);
  const payments = filterByDate(state.payments, sel);
  const expenses = filterByDate(state.expenses, sel);
  const value = sales.reduce((a, x) => a + Number(x.totalAmount || 0), 0);
  const cash = sales.reduce((a, x) => a + Number(x.cashAmount || 0), 0) + payments.reduce((a, x) => a + Number(x.amount || 0), 0);
  const credit = sales.reduce((a, x) => a + Number(x.creditAmount || 0), 0);
  const spend = expenses.reduce((a, x) => a + Number(x.amount || 0), 0);
  $('todaySales').textContent = money(value);
  $('todayPacks').textContent = `${sales.reduce((a, x) => a + Number(x.quantity || 0), 0)} packs`;
  $('todayCash').textContent = money(cash);
  $('todayCredit').textContent = money(credit);
  $('todayExpenses').textContent = money(spend);
  $('todayText').textContent = new Date().toLocaleDateString('en-PK', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const active = activeSession();
  $('dayState').textContent = active ? 'Day in progress' : 'Day not started';
  $('dayState').classList.toggle('active', !!active);
  $('startPanel').classList.toggle('hidden', !!active);
  $('endDayBtn').disabled = !active;
  $('endDayBtn').style.opacity = active ? 1 : 0.45;
  $('alertDaysLabel').textContent = state.settings.creditDays;
  $('reopenDayBtn')?.classList.toggle('hidden', !(state.lastClosedSessionId && !active));

  const note = $('selectedRangeNote');
  if (note) note.textContent = sel === 'NONE' ? 'Showing 00 (None selected)' : (sel === today() ? '' : getRangeLabel(sel));

  const dueOrders = state.orders.filter(o => o.status === 'pending' && o.dueDate <= today()).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const ordersCard = $('homeOrdersCard');
  if (ordersCard) {
    ordersCard.classList.toggle('hidden', dueOrders.length === 0);
    if (dueOrders.length) {
      $('homeOrdersList').innerHTML = dueOrders.map(o => `
        <div class="list-row alert" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
          <div style="flex:1"><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${o.quantity} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small></div>
          <span class="tag red">DUE</span>
        </div>`).join('');
    }
  }

  const logTitle = $('homeSalesLogTitle');
  if (logTitle) logTitle.textContent = sel === 'NONE' ? 'Sales Log (Hidden)' : (sel === 'ALL' ? 'Sales Log (All History)' : `Sales Log — ${shortDateText(sel)}`);
  const lc = $('todaySalesList');
  if (sel === 'NONE') {
    lc.innerHTML = '<div class="empty-state">Dashboard hidden (None selected). Select a date above to view data.</div>';
  } else if (!sales.length) {
    lc.innerHTML = '<div class="empty-state">No sales recorded in this range.</div>';
  } else {
    lc.innerHTML = [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(s => {
      const type = s.paymentType === 'cash' ? 'tag green' : (s.paymentType === 'credit' ? 'tag red' : 'tag');
      const tTxt = s.paymentType === 'cash' ? 'CASH' : (s.paymentType === 'credit' ? 'CREDIT' : 'PARTIAL');
      return `
        <div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;">
          <div style="flex:1"><b>${escapeHtml(s.shopName)}</b><small>${s.date !== today() ? dateText(s.date) + ' · ' : ''}${s.quantity} packs · ${timeText(s.createdAt)} ${s.latitude ? '📍' : ''}</small></div>
          <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
            <strong>${money(s.totalAmount)}</strong>
            <div style="display:flex; gap:5px; align-items:center;">
              <span class="${type}" style="font-size:7px">${tTxt}</span>
              <button onclick="event.stopPropagation();window.editSale('${s.id}')" style="background:none;border:none;color:var(--teal);font-size:10px;font-weight:bold;cursor:pointer;padding:2px;">EDIT</button>
              <button onclick="event.stopPropagation();window.deleteSale('${s.id}')" style="background:none;border:none;color:var(--red);font-size:10px;font-weight:bold;cursor:pointer;padding:2px;">DEL</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  const hc = $('homeCollectionsList');
  if (hc) {
    hc.innerHTML = (!payments.length || sel === 'NONE') ? '<div class="empty-state">No collections.</div>' :
      [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(p => `
        <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
          <div><b>💵 ${escapeHtml(p.shopName)}</b><small>${p.date !== today() ? dateText(p.date) + ' · ' : ''}${timeText(p.createdAt)}</small></div>
          <strong>${money(p.amount)}</strong>
        </div>`).join('');
  }
  const he = $('homeExpensesList');
  if (he) {
    he.innerHTML = (!expenses.length || sel === 'NONE') ? '<div class="empty-state">No expenses.</div>' :
      [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(x => `
        <div class="list-row" onclick="window.openExpenseDetail('${x.id}')" style="cursor:pointer;">
          <div><b>➖ ${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || '')} · ${x.date !== today() ? dateText(x.date) + ' · ' : ''}${timeText(x.createdAt)}</small></div>
          <strong>${money(x.amount)}</strong>
        </div>`).join('');
  }

  const alerts = balances().filter(x => x.age >= Number(state.settings.creditDays || 6));
  $('homeOverdue').innerHTML = alerts.length ? alerts.map(x => `
    <div class="list-row alert" onclick="window.openShopDetail('${x.shopId || ''}','${escapeHtml(x.shopName)}')" style="cursor:pointer;">
      <div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · ${shortDateText(x.oldestDate)}</small></div>
      <strong>${money(x.outstanding)}</strong>
    </div>`).join('') : '<div class="empty-state">No overdue balances.</div>';
}

/* ---------- Detail views ---------- */
window.openSaleDetail = function (id) {
  const sale = state.sales.find(x => x.id === id); if (!sale) return toast('Sale not found', true);
  currentDetailSaleId = id; $('detailShopName').textContent = sale.shopName || 'Shop';
  const shopObj = findShopObj(sale.shopId, sale.shopName);
  const mapsUrl = mapsLinkFor(sale.latitude, sale.longitude);
  $('saleDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Date &amp; Time</small><b>${dateText(sale.date)} · ${timeText(sale.createdAt)}</b></div>
      <div><small>Product</small><b>${escapeHtml(sale.productName || state.settings.productName)}</b></div>
      <div><small>Packs</small><b>${sale.quantity} packs</b></div>
      <div><small>Rate</small><b>${money(sale.unitPrice)}</b></div>
      <div><small>Total</small><b>${money(sale.totalAmount)}</b></div>
      <div><small>Payment</small><b>${(sale.paymentType || '').toUpperCase()}</b></div>
      <div><small>Cash</small><b>${money(sale.cashAmount)}</b></div>
      <div><small>Udhaar</small><b style="color:${Number(sale.creditAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(sale.creditAmount)}</b></div>
      ${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}
    </div>
    ${sale.note ? `<p class="tiny-note" style="margin-top:10px"><b>Note:</b> ${escapeHtml(sale.note)}</p>` : ''}`;
  $('detailLocationCard').innerHTML = sale.latitude && sale.longitude ? `
    <div class="surface-heading"><h2>Shop Location</h2></div>
    <p class="tiny-note" style="font-family:monospace">${Number(sale.latitude).toFixed(5)}, ${Number(sale.longitude).toFixed(5)} ${sale.accuracy ? `(±${Math.round(sale.accuracy)} m)` : ''}</p>
    <a href="${mapsUrl}" target="_blank" rel="noopener" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin:8px 0;">📍 Open in Google Maps</a>
    <button type="button" class="outline-btn" style="width:100%" onclick="window.refreshSaleLocation()">Update GPS</button>`
    : `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note">No GPS saved.</p>
    <button type="button" class="primary-btn" onclick="window.refreshSaleLocation()">⌖ Capture Location Now</button>`;
  showScreen('sale-detail');
};
window.refreshSaleLocation = function () {
  const sale = state.sales.find(x => x.id === currentDetailSaleId); if (!sale) return;
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  toast('Getting GPS…');
  navigator.geolocation.getCurrentPosition(async pos => {
    sale.latitude = pos.coords.latitude; sale.longitude = pos.coords.longitude; sale.accuracy = pos.coords.accuracy;
    if (await saveState()) { toast('Location saved.'); window.openSaleDetail(sale.id); renderHome(); }
  }, err => toast(err.message || 'GPS failed', true), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
};
window.openOrderDetail = function (id) {
  const o = state.orders.find(x => x.id === id); if (!o) return toast('Order not found', true);
  currentDetailOrderId = id; $('orderDetailShopName').textContent = o.shopName || 'Shop';
  const shopObj = findShopObj(o.shopId, o.shopName);
  const total = Number(o.totalAmount || (Number(o.quantity || 0) * Number(o.unitPrice || 0)));
  $('orderDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Status</small><b>${(o.status || 'pending').toUpperCase()}</b></div>
      <div><small>Due Date</small><b>${dateText(o.dueDate)}</b></div>
      <div><small>Packs</small><b>${o.quantity} packs</b></div>
      <div><small>Agreed Rate</small><b>${money(o.unitPrice)}</b></div>
      <div><small>Order Total</small><b>${money(total)}</b></div>
      <div><small>Created</small><b>${timeText(o.createdAt)}</b></div>
      ${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}
    </div>${o.note ? `<p class="tiny-note"><b>Note:</b> ${escapeHtml(o.note)}</p>` : ''}`;
  $('orderDetailLocationCard').innerHTML = o.latitude && o.longitude ? `
    <div class="surface-heading"><h2>Shop Location</h2></div>
    <p class="tiny-note" style="font-family:monospace">${Number(o.latitude).toFixed(5)}, ${Number(o.longitude).toFixed(5)}</p>
    <a href="${mapsLinkFor(o.latitude, o.longitude)}" target="_blank" rel="noopener" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin:8px 0;">📍 Open in Google Maps</a>
    <button type="button" class="outline-btn" style="width:100%" onclick="window.refreshOrderLocation()">Update GPS</button>`
    : `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note">No GPS saved.</p>
    <button type="button" class="primary-btn" onclick="window.refreshOrderLocation()">⌖ Capture Location Now</button>`;
  $('orderDetailDeliverBtn').style.display = o.status === 'pending' ? 'block' : 'none';
  $('orderDetailDoneBtn').style.display = o.status === 'pending' ? 'block' : 'none';
  showScreen('order-detail');
};
window.refreshOrderLocation = function () {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  navigator.geolocation.getCurrentPosition(async pos => {
    o.latitude = pos.coords.latitude; o.longitude = pos.coords.longitude; o.accuracy = pos.coords.accuracy;
    if (await saveState()) { toast('Location saved.'); window.openOrderDetail(o.id); renderOrders(); renderHome(); }
  }, err => toast(err.message || 'GPS failed', true), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
};
window.openPaymentDetail = function (id) {
  const p = state.payments.find(x => x.id === id); if (!p) return;
  currentDetailPaymentId = id; $('paymentDetailShop').textContent = p.shopName || 'Shop';
  $('paymentDetailBody').innerHTML = `<div class="detail-grid">
    <div><small>Amount</small><b>${money(p.amount)}</b></div>
    <div><small>Date</small><b>${dateText(p.date)} · ${timeText(p.createdAt)}</b></div>
    <div><small>Note</small><b>${escapeHtml(p.note || 'Payment received')}</b></div></div>`;
  showScreen('payment-detail');
};
window.openExpenseDetail = function (id) {
  const x = state.expenses.find(e => e.id === id); if (!x) return;
  currentDetailExpenseId = id; $('expenseDetailTitle').textContent = x.category || 'Expense';
  $('expenseDetailBody').innerHTML = `<div class="detail-grid">
    <div><small>Category</small><b>${escapeHtml(x.category)}</b></div>
    <div><small>Amount</small><b>${money(x.amount)}</b></div>
    <div><small>Date</small><b>${dateText(x.date)} · ${timeText(x.createdAt)}</b></div>
    <div><small>Description</small><b>${escapeHtml(x.description || '—')}</b></div></div>`;
  showScreen('expense-detail');
};
window.openShopDetail = function (shopId, shopName) {
  const shopObj = findShopObj(shopId, shopName); currentDetailShopId = shopObj ? shopObj.id : null;
  const name = shopObj ? shopObj.name : cleanName(shopName); $('shopDetailName').textContent = name;
  const bal = balances().find(b => (shopObj && b.shopId === shopObj.id) || cleanName(b.shopName).toLowerCase() === name.toLowerCase());
  const sales = state.sales.filter(s => (shopObj && s.shopId === shopObj.id) || cleanName(s.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const payments = state.payments.filter(p => (shopObj && p.shopId === shopObj.id) || cleanName(p.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const orders = state.orders.filter(o => (shopObj && o.shopId === shopObj.id) || cleanName(o.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)));
  const lastLoc = sales.find(s => s.latitude && s.longitude);
  $('shopDetailBody').innerHTML = `<div class="detail-grid">
    <div><small>Meta</small><b>${escapeHtml(shopObj?.meta || '—')}</b></div>
    <div><small>Outstanding</small><b style="color:${bal ? 'var(--red)' : 'var(--green)'}">${money(bal?.outstanding || 0)}</b></div>
    <div><small>Total Sales</small><b>${money(sales.reduce((a, s) => a + Number(s.totalAmount || 0), 0))}</b></div>
    <div><small>Total Packs</small><b>${sales.reduce((a, s) => a + Number(s.quantity || 0), 0)} packs</b></div>
  </div>${lastLoc ? `<a href="${mapsLinkFor(lastLoc.latitude, lastLoc.longitude)}" target="_blank" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin-top:10px;">📍 Open Shop in Google Maps</a>` : ''}`;
  $('shopDetailSales').innerHTML = sales.length ? sales.map(s => `<div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;"><div><b>${dateText(s.date)}</b><small>${s.quantity} packs @ ${money(s.unitPrice)} ${s.latitude ? '📍' : ''}</small></div><strong>${money(s.totalAmount)}</strong></div>`).join('') : '<div class="empty-state">No sales.</div>';
  $('shopDetailPayments').innerHTML = payments.length ? payments.map(p => `<div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;"><div><b>${dateText(p.date)}</b><small>${timeText(p.createdAt)}</small></div><strong>${money(p.amount)}</strong></div>`).join('') : '<div class="empty-state">No collections.</div>';
  $('shopDetailOrders').innerHTML = orders.length ? orders.map(o => `<div class="list-row" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;"><div><b>Due ${dateText(o.dueDate)}</b><small>${o.quantity} packs @ ${money(o.unitPrice)}</small></div><span class="tag ${o.status === 'done' ? 'green' : 'red'}">${o.status === 'done' ? 'DONE' : 'PENDING'}</span></div>`).join('') : '<div class="empty-state">No orders.</div>';
  const eb = $('shopDetailEditBtn');
  if (shopObj) { eb.style.display = 'block'; eb.onclick = () => window.editShopName(shopObj.id); } else eb.style.display = 'none';
  showScreen('shop-detail');
};

/* ---------- Orders render ---------- */
function renderOrders() {
  const all = state.orders || [], t = today();
  const due = all.filter(o => o.status === 'pending' && o.dueDate <= t).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const up = all.filter(o => o.status === 'pending' && o.dueDate > t).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const done = all.filter(o => o.status !== 'pending').sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate))).slice(0, 30);
  const row = (o, isDone = false) => `
    <div class="list-row ${!isDone && o.dueDate <= t ? 'alert' : ''}" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
      <div style="flex:1"><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${o.quantity} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small>${o.note ? `<small>📝 ${escapeHtml(o.note)}</small>` : ''}</div>
      <span class="tag ${isDone ? 'green' : (o.dueDate <= t ? 'red' : '')}">${isDone ? 'DONE' : (o.dueDate <= t ? 'DUE' : 'VIEW')}</span>
    </div>`;
  $('ordersDueList').innerHTML = due.length ? due.map(o => row(o, false)).join('') : '<div class="empty-state">No orders due today.</div>';
  $('ordersUpcomingList').innerHTML = up.length ? up.map(o => row(o, false)).join('') : '<div class="empty-state">No upcoming orders.</div>';
  $('ordersDoneList').innerHTML = done.length ? done.map(o => row(o, true)).join('') : '<div class="empty-state">No completed orders.</div>';
  const dl = $('shopListOrders'); if (dl) dl.innerHTML = state.shops.map(s => `<option value="${escapeHtml(s.name)}"></option>`).join('');
}
window.openOrderInSale = function (orderId) {
  const o = state.orders.find(x => x.id === orderId); if (!o) return toast('Order not found', true);
  if (!requireDay()) return;
  resetSaleForm();
  $('shopName').value = o.shopName; $('saleQty').value = o.quantity || 1; $('saleRate').value = o.unitPrice || state.settings.defaultRate;
  $('saleNote').value = o.note ? `Order (${o.dueDate}): ${o.note}` : `Order (${o.dueDate})`;
  $('convertingOrderId').value = o.id; receivedManually = false;
  if (o.latitude && o.longitude) showLocation(o.latitude, o.longitude, o.accuracy || 0); else clearLocation();
  updateSaleTotal();
  const b = $('convertingOrderBanner');
  if (b) { b.textContent = `Delivering saved order for ${o.shopName} (due ${dateText(o.dueDate)})`; b.classList.remove('hidden'); }
  $('saleFormTitle').textContent = 'Deliver Order';
  showScreen('sale');
};
window.markOrderDone = async function (id) {
  const o = state.orders.find(x => x.id === id); if (!o) return;
  o.status = 'done'; o.completedAt = new Date().toISOString();
  if (await saveState()) { toast('Order marked done.'); renderOrders(); renderHome(); if (currentDetailOrderId === id) window.openOrderDetail(id); }
};
window.deleteOrder = async function (id) {
  const o = state.orders.find(x => x.id === id); if (!o) return;
  if (!confirm(`Delete order for ${o.shopName}?`)) return;
  state.orders = state.orders.filter(x => x.id !== id);
  if (await saveState()) { toast('Order deleted.'); renderOrders(); renderHome(); if (currentDetailOrderId === id) showScreen('orders'); }
};

function renderCredit() {
  const rows = balances().sort((a, b) => b.outstanding - a.outstanding);
  const total = rows.reduce((a, x) => a + x.outstanding, 0);
  const th = Number(state.settings.creditDays || 6);
  const overdue = rows.filter(x => x.age >= th);
  $('totalOutstanding').textContent = money(total);
  $('overdueCount').textContent = `${overdue.length} overdue accounts`;
  $('creditList').innerHTML = rows.length ? rows.map(x => `
    <div class="list-row ${x.age >= th ? 'alert' : ''}" onclick="window.openShopDetail('${x.shopId || ''}','${escapeHtml(x.shopName)}')" style="cursor:pointer;">
      <div><b>${escapeHtml(x.shopName)}</b><small>${money(x.outstanding)} · oldest ${shortDateText(x.oldestDate)} · ${x.age} days</small></div>
      <span class="tag ${x.age >= th ? 'red' : 'green'}">${x.age >= th ? 'OVERDUE' : 'OPEN'}</span>
    </div>`).join('') : '<div class="empty-state">No customer credit outstanding.</div>';
  const colls = [...state.payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 60);
  $('todayCollectionsList').innerHTML = colls.length ? colls.map(p => `
    <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
      <div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)} · ${timeText(p.createdAt)}</small></div>
      <div style="display:flex;align-items:center;gap:6px;"><strong>${money(p.amount)}</strong><span class="tag green">VIEW</span></div>
    </div>`).join('') : '<div class="empty-state">No collections.</div>';
  renderShopInputs();
}
function renderExpenses() {
  const sel = getHomeSelectedDate();
  const rows = filterByDate(state.expenses, sel).slice().reverse();
  const title = $('expenseListTitle');
  if (title) title.textContent = sel === 'ALL' ? 'All Expenses' : (sel === 'NONE' ? 'Expenses (None selected)' : `Expenses — ${shortDateText(sel)}`);
  $('expenseList').innerHTML = rows.length ? rows.map(x => `
    <div class="list-row" onclick="window.openExpenseDetail('${x.id}')" style="cursor:pointer;">
      <div><b>${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || '')} · ${dateText(x.date)}</small></div>
      <div style="display:flex;align-items:center;gap:6px;"><strong>${money(x.amount)}</strong>
      <button onclick="event.stopPropagation();window.deleteExpense('${x.id}')" style="background:none;border:none;color:var(--red);font-size:10px;font-weight:bold;cursor:pointer;">DEL</button>
      </div>
    </div>`).join('') : '<div class="empty-state">No expenses recorded.</div>';
}
function renderShops() {
  const rows = state.shops.slice().sort((a, b) => a.name.localeCompare(b.name));
  const bals = balances();
  $('shopDirectory').innerHTML = rows.length ? rows.map(x => {
    const bal = bals.find(y => y.shopId === x.id);
    return `<div class="list-row" onclick="window.openShopDetail('${x.id}','${escapeHtml(x.name)}')" style="cursor:pointer;">
      <div style="flex:1"><b>${escapeHtml(x.name)}</b><small>${escapeHtml(x.meta || 'Customer')}</small></div>
      <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
        <strong>${money(bal?.outstanding || 0)}</strong>
        <button onclick="event.stopPropagation();window.editShopName('${x.id}')" style="background:none;border:none;color:var(--teal);font-size:10px;font-weight:bold;cursor:pointer;">EDIT</button>
      </div></div>`;
  }).join('') : '<div class="empty-state">No shops saved yet.</div>';
}
window.editShopName = async function (shopId) {
  const shop = state.shops.find(x => x.id === shopId); if (!shop) return;
  const nn = prompt('Shop name:', shop.name); if (nn === null) return;
  const nm = prompt('Meta (area / owner / phone):', shop.meta || ''); if (nm === null) return;
  try {
    renameShopCascade(shopId, nn, nm);
    if (await saveState()) { toast('Shop updated.'); renderShops(); renderShopInputs(); renderHome(); renderCredit(); renderOrders(); if (currentDetailShopId === shopId) window.openShopDetail(shopId, shop.name); }
  } catch (e) { toast(e.message, true); }
};

function renderHistoryScreen() {
  populateDateSelectors();
  const range = $('historyRangeSelect')?.value || 'ALL';
  const sales = filterByDate(state.sales, range);
  const payments = filterByDate(state.payments, range);
  const expenses = filterByDate(state.expenses, range);
  const orders = state.orders.filter(o => range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range))));
  $('historySummaryBox').innerHTML = [
    ['Sales', money(sales.reduce((a, s) => a + Number(s.totalAmount || 0), 0))],
    ['Packs', sales.reduce((a, s) => a + Number(s.quantity || 0), 0)],
    ['Collections', money(payments.reduce((a, p) => a + Number(p.amount || 0), 0))],
    ['Expenses', money(expenses.reduce((a, e) => a + Number(e.amount || 0), 0))]
  ].map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
  $('historySalesList').innerHTML = sales.length ? [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(s => `<div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;"><div><b>${escapeHtml(s.shopName)}</b><small>${dateText(s.date)} · ${s.quantity} packs ${s.latitude ? '📍' : ''}</small></div><strong>${money(s.totalAmount)}</strong></div>`).join('') : '<div class="empty-state">No sales.</div>';
  $('historyPaymentsList').innerHTML = payments.length ? [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(p => `<div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;"><div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)}</small></div><strong>${money(p.amount)}</strong></div>`).join('') : '<div class="empty-state">No collections.</div>';
  $('historyExpensesList').innerHTML = expenses.length ? [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(e => `<div class="list-row" onclick="window.openExpenseDetail('${e.id}')" style="cursor:pointer;"><div><b>${escapeHtml(e.category)}</b><small>${dateText(e.date)}</small></div><strong>${money(e.amount)}</strong></div>`).join('') : '<div class="empty-state">No expenses.</div>';
  $('historyOrdersList').innerHTML = orders.length ? orders.map(o => `<div class="list-row" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;"><div><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${o.quantity} packs</small></div><span class="tag ${o.status === 'done' ? 'green' : 'red'}">${(o.status || 'pending').toUpperCase()}</span></div>`).join('') : '<div class="empty-state">No orders.</div>';
}
function renderSettings() {
  $('salesmanName').value = state.settings.salesmanName || 'Salesman';
  $('defaultRate').value = state.settings.defaultRate;
  $('creditDays').value = state.settings.creditDays;
  $('deviceName').value = state.settings.deviceName;
  $('productName').value = state.settings.productName;
}
function renderShopInputs() {
  const sl = $('shopList'); if (sl) sl.innerHTML = state.shops.map(s => `<option value="${escapeHtml(s.name)}"></option>`).join('');
  const ce = $('collectionShop');
  if (ce) {
    const prev = ce.value;
    ce.innerHTML = '<option value="">Select customer</option>' + balances().map(x => `<option value="${escapeHtml(x.shopId || x.shopName)}">${escapeHtml(x.shopName)} · ${money(x.outstanding)}</option>`).join('');
    if (prev && [...ce.options].some(o => o.value === prev)) ce.value = prev;
  }
}

function showScreen(name) {
  document.querySelectorAll('.screen').forEach(x => x.classList.toggle('active', x.id === `screen-${name}`));
  document.querySelectorAll('.bottom-nav button').forEach(x => x.classList.toggle('active', x.dataset.screen === name || (name === 'settings' && x.dataset.screen === 'home')));
  if (name !== 'sale') resetSaleForm();
  if (name === 'home') renderHome();
  if (name === 'credit') renderCredit();
  if (name === 'expense') renderExpenses();
  if (name === 'shops') renderShops();
  if (name === 'orders') renderOrders();
  if (name === 'history') renderHistoryScreen();
  if (name === 'report') renderReportScreen();
  if (name === 'settings') renderSettings();
}
document.addEventListener('click', e => { const b = e.target.closest('[data-screen]'); if (b) showScreen(b.dataset.screen); });
$('openSettingsBtn')?.addEventListener('click', () => showScreen('settings'));
$('openHistoryBtn')?.addEventListener('click', () => showScreen('history'));

/* ---------- Sale form ---------- */
function updateSaleTotal() {
  const total = Math.max(0, Number($('saleQty').value || 0)) * Math.max(0, Number($('saleRate').value || 0));
  $('saleTotal').textContent = money(total);
  if (!receivedManually) $('amountReceived').value = total.toFixed(2);
  const paid = Math.min(total, Math.max(0, Number($('amountReceived').value || 0)));
  const due = total - paid;
  $('paymentHint').textContent = due > 0 ? `Balance will be added to Udhaar: ${money(due)}` : 'Fully paid sale';
  $('paymentHint').classList.toggle('due', due > 0);
}
$('saleQty').addEventListener('input', updateSaleTotal);
$('saleRate').addEventListener('input', updateSaleTotal);
$('amountReceived').addEventListener('input', () => { receivedManually = true; updateSaleTotal(); });

function clearLocation() {
  $('gpsLat').value = ''; $('gpsLng').value = ''; $('gpsAccuracy').value = '';
  $('locationStatus').textContent = 'Optional. Capture GPS when available.';
  $('locationCoords').style.display = 'none';
  const ml = $('locationMapLink'); if (ml) ml.style.display = 'none';
  $('locationBox').style.borderColor = 'var(--line)'; $('locationBox').style.background = '';
}
function showLocation(lat, lng, acc) {
  $('gpsLat').value = lat; $('gpsLng').value = lng; $('gpsAccuracy').value = acc;
  $('locationStatus').textContent = `Location saved · accuracy ${Math.round(acc || 0)} m`;
  $('locationCoords').style.display = 'block'; $('locationCoords').textContent = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  const ml = $('locationMapLink'); if (ml) { ml.style.display = 'inline-block'; ml.href = mapsLinkFor(lat, lng); }
  $('locationBox').style.borderColor = 'var(--teal)'; $('locationBox').style.background = '#f0fdfa';
}
function clearOrderLocation() {
  $('orderGpsLat').value = ''; $('orderGpsLng').value = ''; $('orderGpsAccuracy').value = '';
  $('orderLocationStatus').textContent = 'Optional. Capture shop GPS for delivery.';
  $('orderLocationCoords').style.display = 'none';
  const ml = $('orderLocationMapLink'); if (ml) ml.style.display = 'none';
  $('orderLocationBox').style.borderColor = 'var(--line)'; $('orderLocationBox').style.background = '';
}
function showOrderLocation(lat, lng, acc) {
  $('orderGpsLat').value = lat; $('orderGpsLng').value = lng; $('orderGpsAccuracy').value = acc;
  $('orderLocationStatus').textContent = `Location saved · accuracy ${Math.round(acc || 0)} m`;
  $('orderLocationCoords').style.display = 'block'; $('orderLocationCoords').textContent = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  const ml = $('orderLocationMapLink'); if (ml) { ml.style.display = 'inline-block'; ml.href = mapsLinkFor(lat, lng); }
  $('orderLocationBox').style.borderColor = 'var(--teal)'; $('orderLocationBox').style.background = '#f0fdfa';
}
function resetSaleForm() {
  $('saleForm').reset(); $('editSaleId').value = ''; $('convertingOrderId').value = '';
  $('saleFormTitle').textContent = 'New sale'; $('saveSaleBtn').textContent = 'Save sale';
  $('cancelEditBtn').classList.add('hidden');
  $('convertingOrderBanner')?.classList.add('hidden');
  receivedManually = false; clearLocation();
  $('saleRate').value = state.settings.defaultRate; $('amountReceived').value = state.settings.defaultRate;
  updateSaleTotal();
}

window.editSale = function (id) {
  const s = state.sales.find(x => x.id === id); if (!s) return toast('Sale not found', true);
  $('editSaleId').value = s.id; $('convertingOrderId').value = '';
  $('shopName').value = s.shopName; $('saleQty').value = s.quantity; $('saleRate').value = s.unitPrice;
  $('amountReceived').value = s.cashAmount; $('saleNote').value = s.note || '';
  if (s.latitude) showLocation(s.latitude, s.longitude, s.accuracy || 0); else clearLocation();
  $('saleFormTitle').textContent = 'Edit Sale'; $('saveSaleBtn').textContent = 'Update Sale';
  $('cancelEditBtn').classList.remove('hidden'); receivedManually = true; updateSaleTotal(); showScreen('sale');
};
window.deleteSale = async function (id) {
  const s = state.sales.find(x => x.id === id); if (!s) return;
  if (!confirm(`Delete sale for ${s.shopName} ${money(s.totalAmount)}?`)) return;
  state.sales = state.sales.filter(x => x.id !== id);
  if (await saveState()) { toast('Sale deleted.'); renderHome(); renderCredit(); if (currentDetailSaleId === id) showScreen('home'); }
};
window.deletePayment = async function (id) {
  const p = state.payments.find(x => x.id === id); if (!p) return;
  if (!confirm(`Delete payment ${money(p.amount)} from ${p.shopName}?`)) return;
  state.payments = state.payments.filter(x => x.id !== id);
  if (await saveState()) { toast('Payment deleted.'); renderCredit(); renderHome(); if (currentDetailPaymentId === id) showScreen('credit'); }
};
window.deleteExpense = async function (id) {
  const e = state.expenses.find(x => x.id === id); if (!e) return;
  if (!confirm(`Delete expense ${e.category} ${money(e.amount)}?`)) return;
  state.expenses = state.expenses.filter(x => x.id !== id);
  if (await saveState()) { toast('Expense deleted.'); renderExpenses(); renderHome(); if (currentDetailExpenseId === id) showScreen('expense'); }
};

$('detailEditBtn').addEventListener('click', () => currentDetailSaleId && window.editSale(currentDetailSaleId));
$('detailDeleteBtn').addEventListener('click', () => currentDetailSaleId && window.deleteSale(currentDetailSaleId));
$('detailReceiptBtn')?.addEventListener('click', () => {
  const sale = state.sales.find(x => x.id === currentDetailSaleId); if (!sale) return;
  downloadForSalesman(buildSaleReceiptHtml(sale), `Receipt-${safeFilePart(sale.shopName)}-${sale.date}.html`, 'text/html;charset=utf-8');
  toast('Receipt created — open & Print / Save PDF.');
});
$('paymentDetailDeleteBtn').addEventListener('click', () => currentDetailPaymentId && window.deletePayment(currentDetailPaymentId));
$('expenseDetailDeleteBtn').addEventListener('click', () => currentDetailExpenseId && window.deleteExpense(currentDetailExpenseId));
$('orderDetailDeliverBtn').addEventListener('click', () => currentDetailOrderId && window.openOrderInSale(currentDetailOrderId));
$('orderDetailDoneBtn').addEventListener('click', () => currentDetailOrderId && window.markOrderDone(currentDetailOrderId));
$('orderDetailDeleteBtn').addEventListener('click', () => currentDetailOrderId && window.deleteOrder(currentDetailOrderId));
$('orderDetailEditBtn').addEventListener('click', () => {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  editingOrderId = o.id; $('orderShopName').value = o.shopName; $('orderDueDate').value = o.dueDate;
  $('orderQty').value = o.quantity; $('orderRate').value = o.unitPrice; $('orderNote').value = o.note || '';
  if (o.latitude && o.longitude) showOrderLocation(o.latitude, o.longitude, o.accuracy || 0); else clearOrderLocation();
  updateOrderTotalPreview(); showScreen('orders');
});
$('orderDetailBillBtn')?.addEventListener('click', () => {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  downloadForSalesman(buildOrderBillHtml(o), `Order-Bill-${safeFilePart(o.shopName)}-${o.dueDate}.html`, 'text/html;charset=utf-8');
  toast('Order bill created — open & Print / Save PDF.');
});
$('shopDetailStatementBtn')?.addEventListener('click', () => {
  const shopObj = findShopObj(currentDetailShopId, $('shopDetailName').textContent);
  if (!shopObj) return toast('Shop not found', true);
  downloadForSalesman(buildShopStatementHtml(shopObj), `Account-Statement-${safeFilePart(shopObj.name)}.html`, 'text/html;charset=utf-8');
  toast('Account statement created — open & Print / Save PDF.');
});

$('saleForm').addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  try {
    const shop = ensureShop($('shopName').value);
    const quantity = Math.floor(Number($('saleQty').value));
    const unitPrice = Number($('saleRate').value);
    if (!Number.isFinite(quantity) || quantity < 1) throw new Error('Enter valid quantity.');
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) throw new Error('Enter valid rate.');
    const totalAmount = Math.round(quantity * unitPrice * 100) / 100;
    const rawCash = Number($('amountReceived').value);
    const cashAmount = Math.min(totalAmount, Math.max(0, Number.isFinite(rawCash) ? rawCash : 0));
    const editId = $('editSaleId').value, convertingOrderId = $('convertingOrderId').value;
    const saleData = {
      shopId: shop.id, shopName: shop.name, productName: state.settings.productName,
      quantity, unitPrice, totalAmount, cashAmount,
      creditAmount: Math.round((totalAmount - cashAmount) * 100) / 100,
      paymentType: cashAmount >= totalAmount ? 'cash' : (cashAmount <= 0 ? 'credit' : 'partial'),
      latitude: $('gpsLat').value ? Number($('gpsLat').value) : null,
      longitude: $('gpsLng').value ? Number($('gpsLng').value) : null,
      accuracy: $('gpsAccuracy').value ? Number($('gpsAccuracy').value) : null,
      note: $('saleNote').value.trim()
    };
    let savedId = null;
    if (editId) {
      const i = state.sales.findIndex(x => x.id === editId);
      if (i > -1) { state.sales[i] = { ...state.sales[i], ...saleData }; savedId = state.sales[i].id; toast('Sale updated.'); }
    } else {
      const sale = { id: makeId('sale'), date: today(), sessionId: activeSession().id, createdAt: new Date().toISOString(), ...saleData };
      state.sales.push(sale); savedId = sale.id; toast('Sale saved.');
    }
    if (convertingOrderId) {
      const ord = state.orders.find(x => x.id === convertingOrderId);
      if (ord) {
        ord.status = 'done'; ord.convertedSaleId = savedId; ord.completedAt = new Date().toISOString();
        if (ord.latitude && !saleData.latitude) {
          const s = state.sales.find(x => x.id === savedId);
          if (s) { s.latitude = ord.latitude; s.longitude = ord.longitude; s.accuracy = ord.accuracy; }
        }
      }
    }
    if (await saveState()) { renderShopInputs(); renderOrders(); showScreen('home'); }
  } catch (err) { toast(err.message, true); }
});
$('cancelEditBtn').addEventListener('click', () => { resetSaleForm(); showScreen('home'); });
$('backFromSaleBtn').addEventListener('click', () => { resetSaleForm(); showScreen('home'); });
$('quickAddFutureFromSale').addEventListener('click', () => {
  const v = $('shopName').value; if (!v.trim()) return toast('Pehle shop name likhein.', true);
  showScreen('orders'); $('orderShopName').value = v; $('orderDueDate').value = tomorrow();
  $('orderQty').value = $('saleQty').value || 1; $('orderRate').value = $('saleRate').value || state.settings.defaultRate;
  $('orderNote').value = $('saleNote').value || '';
  if ($('gpsLat').value && $('gpsLng').value) showOrderLocation(Number($('gpsLat').value), Number($('gpsLng').value), Number($('gpsAccuracy').value || 0));
  updateOrderTotalPreview();
});

$('captureLocationBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  $('locationStatus').textContent = 'Requesting location…';
  navigator.geolocation.getCurrentPosition(pos => {
    showLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy); toast('Location captured.');
  }, err => { $('locationStatus').textContent = 'Location unavailable.'; toast(err.message || 'GPS failed', true); },
  { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});
$('captureOrderLocationBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  $('orderLocationStatus').textContent = 'Requesting location…';
  navigator.geolocation.getCurrentPosition(pos => {
    showOrderLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy); toast('Location captured for order.');
  }, err => { $('orderLocationStatus').textContent = 'Location unavailable.'; toast(err.message || 'GPS failed', true); },
  { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});

function updateOrderTotalPreview() {
  const q = Math.max(0, Number($('orderQty')?.value || 0)), r = Math.max(0, Number($('orderRate')?.value || 0));
  const el = $('orderTotalPreview'); if (el) el.textContent = money(q * r);
}
$('orderQty')?.addEventListener('input', updateOrderTotalPreview);
$('orderRate')?.addEventListener('input', updateOrderTotalPreview);
$('orderForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const shop = ensureShop($('orderShopName').value);
    const dueDate = $('orderDueDate').value || tomorrow();
    const quantity = Math.max(1, Math.floor(Number($('orderQty').value) || 1));
    const unitPrice = Math.max(0, Number($('orderRate').value || state.settings.defaultRate));
    const note = cleanName($('orderNote').value);
    const payload = {
      shopId: shop.id, shopName: shop.name, dueDate, quantity, unitPrice,
      totalAmount: Math.round(quantity * unitPrice * 100) / 100, note,
      latitude: $('orderGpsLat').value ? Number($('orderGpsLat').value) : null,
      longitude: $('orderGpsLng').value ? Number($('orderGpsLng').value) : null,
      accuracy: $('orderGpsAccuracy').value ? Number($('orderGpsAccuracy').value) : null
    };
    if (editingOrderId) {
      const i = state.orders.findIndex(x => x.id === editingOrderId);
      if (i > -1) state.orders[i] = { ...state.orders[i], ...payload };
      editingOrderId = null; toast('Order updated.');
    } else {
      state.orders.push({ id: makeId('order'), status: 'pending', createdAt: new Date().toISOString(), sessionId: activeSession()?.id || null, ...payload });
      toast(`Order saved for ${shortDateText(dueDate)}.`);
    }
    if (await saveState()) {
      $('orderForm').reset(); $('orderDueDate').value = tomorrow(); $('orderRate').value = state.settings.defaultRate;
      clearOrderLocation(); updateOrderTotalPreview(); renderOrders(); renderHome();
    }
  } catch (err) { toast(err.message, true); }
});

/* ---------- Collection / Expense / Shop / Settings ---------- */
$('collectionForm').addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  try {
    const sel = $('collectionShop').value;
    const bal = balances().find(x => x.shopId === sel || x.shopName === sel);
    const amt = Number($('collectionAmount').value);
    if (!bal) throw new Error('Select customer with outstanding balance.');
    if (!Number.isFinite(amt) || amt <= 0 || amt > bal.outstanding + 0.01) throw new Error(`Enter amount up to ${money(bal.outstanding)}.`);
    state.payments.push({ id: makeId('payment'), date: today(), sessionId: activeSession().id, shopId: bal.shopId, shopName: bal.shopName, amount: amt, note: 'Payment received', createdAt: new Date().toISOString() });
    if (await saveState()) { toast('Collection saved.'); $('collectionForm').reset(); renderCredit(); renderHome(); }
  } catch (err) { toast(err.message, true); }
});
$('expenseForm').addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  const amt = Number($('expenseAmount').value);
  if (!Number.isFinite(amt) || amt <= 0) return toast('Enter valid amount.', true);
  state.expenses.push({ id: makeId('expense'), date: today(), sessionId: activeSession().id, category: $('expenseCategory').value, amount: amt, description: $('expenseDescription').value.trim(), createdAt: new Date().toISOString() });
  if (await saveState()) { toast('Expense saved.'); $('expenseForm').reset(); renderExpenses(); renderHome(); }
});
$('shopForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    ensureShop($('newShopName').value, $('newShopMeta').value.trim());
    if (await saveState()) { toast('Shop added.'); $('shopForm').reset(); renderShops(); renderShopInputs(); }
  } catch (err) { toast(err.message, true); }
});
$('settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const rate = Number($('defaultRate').value), days = Math.floor(Number($('creditDays').value));
  if (!Number.isFinite(rate) || rate < 0) return toast('Invalid default rate.', true);
  if (!Number.isFinite(days) || days < 1) return toast('Credit days >= 1.', true);
  state.settings.salesmanName = cleanName($('salesmanName').value) || 'Salesman';
  state.settings.defaultRate = rate; state.settings.creditDays = days;
  state.settings.deviceName = $('deviceName').value.trim() || 'Salesman Phone';
  state.settings.productName = $('productName').value.trim() || 'Wah Wah Nimko (Rs. 20 MRP)';
  if (await saveState()) {
    toast('Settings saved.'); $('saleRate').value = state.settings.defaultRate; receivedManually = false; updateSaleTotal(); renderHome();
  }
});

/* ---------- Day start/end ---------- */
$('startDayBtn').addEventListener('click', async () => {
  if (activeSession()) return toast('Day already open.', true);
  const op = Math.max(0, Number($('openingCash').value) || 0);
  state.activeSession = { id: makeId('day'), date: today(), openingCash: op, startedAt: new Date().toISOString(), status: 'open' };
  state.sessions.push(state.activeSession);
  $('endSummary').classList.add('hidden'); $('exportDayBtn').classList.add('hidden');
  if (await saveState()) { $('openingCash').value = '0'; toast('Day started.'); populateDateSelectors(); renderHome(); }
});
function sessionSummary(s) {
  const sales = state.sales.filter(x => x.sessionId === s.id), pay = state.payments.filter(x => x.sessionId === s.id), exp = state.expenses.filter(x => x.sessionId === s.id);
  return {
    salesValue: sales.reduce((a, x) => a + Number(x.totalAmount || 0), 0), packs: sales.reduce((a, x) => a + Number(x.quantity || 0), 0),
    cashSales: sales.reduce((a, x) => a + Number(x.cashAmount || 0), 0), credit: sales.reduce((a, x) => a + Number(x.creditAmount || 0), 0),
    collections: pay.reduce((a, x) => a + Number(x.amount || 0), 0), expenses: exp.reduce((a, x) => a + Number(x.amount || 0), 0),
    openingCash: Number(s.openingCash || 0)
  };
}
function summaryHtml(s) {
  return [
    ['Sales', money(s.salesValue)], ['Packs', s.packs], ['Cash sales', money(s.cashSales)], ['Credit', money(s.credit)],
    ['Collections', money(s.collections)], ['Expenses', money(s.expenses)],
    ['Cash expected', money(s.openingCash + s.cashSales + s.collections - s.expenses)]
  ].map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
}
$('endDayBtn').addEventListener('click', async () => {
  const s = activeSession(); if (!s) return toast('Start day first.', true);
  if (!confirm('End this day?')) return;
  const sum = sessionSummary(s); s.endedAt = new Date().toISOString(); s.status = 'closed'; s.summary = sum;
  state.lastClosedSessionId = s.id; state.activeSession = null;
  if (await saveState()) {
    renderHome(); $('endSummary').classList.remove('hidden'); $('endSummary').innerHTML = summaryHtml(sum);
    $('exportDayBtn').classList.remove('hidden'); toast('Day closed.');
  }
});
$('reopenDayBtn')?.addEventListener('click', async () => {
  if (!state.lastClosedSessionId) return;
  const s = state.sessions.find(x => x.id === state.lastClosedSessionId); if (!s) return;
  if (!confirm(`Reopen day ${s.date}?`)) return;
  s.status = 'open'; s.endedAt = null; state.activeSession = s;
  if (await saveState()) { renderHome(); $('endSummary').classList.add('hidden'); $('exportDayBtn').classList.add('hidden'); toast('Day reopened.'); }
});

/* ---------- Data Delete (Settings) ---------- */
$('deleteAllSalesBtn')?.addEventListener('click', async () => {
  if (!state.sales.length) return toast('No sales to delete.', true);
  if (!confirm(`Delete ALL ${state.sales.length} sales permanently?`)) return;
  state.sales = [];
  if (await saveState()) { toast('All sales deleted.'); populateDateSelectors(); renderHome(); renderCredit(); renderShops(); }
});
$('deleteAllPaymentsBtn')?.addEventListener('click', async () => {
  if (!state.payments.length) return toast('No collections to delete.', true);
  if (!confirm(`Delete ALL ${state.payments.length} collections?`)) return;
  state.payments = [];
  if (await saveState()) { toast('All collections deleted.'); populateDateSelectors(); renderHome(); renderCredit(); }
});
$('deleteAllExpensesBtn')?.addEventListener('click', async () => {
  if (!state.expenses.length) return toast('No expenses to delete.', true);
  if (!confirm(`Delete ALL ${state.expenses.length} expenses?`)) return;
  state.expenses = [];
  if (await saveState()) { toast('All expenses deleted.'); populateDateSelectors(); renderHome(); renderExpenses(); }
});
$('deleteAllOrdersBtn')?.addEventListener('click', async () => {
  if (!state.orders.length) return toast('No orders to delete.', true);
  if (!confirm(`Delete ALL ${state.orders.length} orders?`)) return;
  state.orders = [];
  if (await saveState()) { toast('All orders deleted.'); renderHome(); renderOrders(); }
});
$('deleteAllShopsBtn')?.addEventListener('click', async () => {
  if (!state.shops.length) return toast('No shops to delete.', true);
  if (!confirm(`Delete ALL ${state.shops.length} shops? (Sales/payments remain)`)) return;
  state.shops = [];
  if (await saveState()) { toast('All shops deleted.'); renderShops(); renderShopInputs(); renderHome(); }
});
$('clearAllDataBtn')?.addEventListener('click', async () => {
  if (!confirm('WARNING: This deletes ALL local app data. Continue?')) return;
  const typed = prompt('Type DELETE to confirm full reset:');
  if (typed !== 'DELETE') return toast('Cancelled. Type DELETE to confirm.', true);
  state = freshState();
  if (await saveState()) {
    toast('All data cleared.');
    populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings();
  }
});

/* ---------- Date filter events ---------- */
$('homeDateSelect')?.addEventListener('change', () => { renderHome(); renderExpenses(); });
$('historyRangeSelect')?.addEventListener('change', () => renderHistoryScreen());
$('reportRangeSelect')?.addEventListener('change', () => renderReportScreen());

/* ---------- Export / Folder save ---------- */
function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime }); const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function prefixedName(filename) {
  const nm = safeFilePart(state.settings.salesmanName || 'Salesman');
  return `Salesman-${nm}__${filename}`;
}
function downloadForSalesman(content, filename, mime) {
  downloadBlob(content, prefixedName(filename), mime);
}
function buildExport(session) {
  const sales = state.sales.filter(x => !session || x.sessionId === session.id);
  const payments = state.payments.filter(x => !session || x.sessionId === session.id);
  const expenses = state.expenses.filter(x => !session || x.sessionId === session.id);
  const orders = state.orders.filter(x => !session || x.sessionId === session.id);
  const ids = new Set([...sales.map(x => x.shopId), ...payments.map(x => x.shopId), ...orders.map(x => x.shopId)]);
  return {
    type: 'nimko-salesman-export', version: 2, generatedAt: new Date().toISOString(),
    salesmanName: state.settings.salesmanName, deviceName: state.settings.deviceName, settings: state.settings,
    daySession: session ? { ...session, summary: session.summary || sessionSummary(session) } : null,
    shops: state.shops.filter(x => ids.has(x.id) || !session), sales, payments, expenses, orders
  };
}
$('exportDayBtn').addEventListener('click', async () => {
  const s = state.sessions.find(x => x.id === state.lastClosedSessionId); if (!s) return toast('No closed day.', true);
  downloadForSalesman(JSON.stringify(buildExport(s), null, 2), `Sales-Data-${s.date}-${s.id}.json`, 'application/json');
  s.exportedAt = new Date().toISOString(); await saveState(); toast('Day JSON created.');
});
$('exportAllBtn')?.addEventListener('click', () => {
  downloadForSalesman(JSON.stringify(buildExport(null), null, 2), `Sales-Data-Full-${today()}.json`, 'application/json');
  toast('Full JSON export created.');
});

function getDatasetByRange(range) {
  const sales = filterByDate(state.sales, range), payments = filterByDate(state.payments, range), expenses = filterByDate(state.expenses, range);
  const orders = state.orders.filter(o => !range || range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range))));
  const shopMap = new Map();
  const ensureRow = (sid, sname) => {
    const k = sid || cleanName(sname).toLowerCase();
    if (!shopMap.has(k)) {
      const so = findShopObj(sid, sname);
      shopMap.set(k, { shopId: sid, shopName: so ? so.name : cleanName(sname), meta: so?.meta || '', packs: 0, salesValue: 0, cashSales: 0, creditGiven: 0, collections: 0 });
    }
    return shopMap.get(k);
  };
  sales.forEach(s => {
    const r = ensureRow(s.shopId, s.shopName);
    r.packs += Number(s.quantity || 0); r.salesValue += Number(s.totalAmount || 0);
    r.cashSales += Number(s.cashAmount || 0); r.creditGiven += Number(s.creditAmount || 0);
  });
  payments.forEach(p => { ensureRow(p.shopId, p.shopName).collections += Number(p.amount || 0); });
  const shopRows = [...shopMap.values()].map(r => ({ ...r, netCash: r.cashSales + r.collections, balance: Math.max(0, Math.round((r.creditGiven - r.collections) * 100) / 100) })).sort((a, b) => b.salesValue - a.salesValue);
  const totals = {
    packs: sales.reduce((a, x) => a + Number(x.quantity || 0), 0),
    salesValue: sales.reduce((a, x) => a + Number(x.totalAmount || 0), 0),
    cashSales: sales.reduce((a, x) => a + Number(x.cashAmount || 0), 0),
    creditGiven: sales.reduce((a, x) => a + Number(x.creditAmount || 0), 0),
    collections: payments.reduce((a, x) => a + Number(x.amount || 0), 0),
    expenses: expenses.reduce((a, x) => a + Number(x.amount || 0), 0)
  };
  totals.totalCashIn = totals.cashSales + totals.collections;
  totals.netAfterExpense = totals.totalCashIn - totals.expenses;
  return { range, rangeLabel: getRangeLabel(range), generatedAt: new Date().toLocaleString('en-PK'), sales, payments, expenses, orders, shopRows, totals };
}

function csvEscape(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function toCsv(rows) { return rows.map(r => r.map(csvEscape).join(',')).join('\r\n'); }

function renderReportScreen() {
  populateDateSelectors();
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  $('reportPreview').innerHTML = `<div class="end-summary" style="margin-top:0;border-top:0;padding-top:0;">
    <div><small>Range</small><b>${escapeHtml(data.rangeLabel)}</b></div>
    <div><small>Packs</small><b>${data.totals.packs}</b></div>
    <div><small>Sales</small><b>${money(data.totals.salesValue)}</b></div>
    <div><small>Cash collected</small><b>${money(data.totals.totalCashIn)}</b></div>
    <div><small>Udhaar</small><b>${money(data.totals.creditGiven)}</b></div>
    <div><small>Expenses</small><b>${money(data.totals.expenses)}</b></div>
    <div><small>Net after expense</small><b>${money(data.totals.netAfterExpense)}</b></div>
    <div><small>Orders</small><b>${data.orders.length}</b></div>
  </div>`;
}

function getSupplierOrdersData(range) {
  const orders = state.orders.filter(o => !range || range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range))));
  const sales = filterByDate(state.sales, range);
  const lines = [];
  orders.forEach(o => {
    const so = findShopObj(o.shopId, o.shopName);
    lines.push({
      source: o.status === 'done' ? 'Order (Done)' : 'Future Order', shopName: so ? so.name : o.shopName, meta: so?.meta || '',
      product: state.settings.productName, packs: Number(o.quantity || 0), rate: Number(o.unitPrice || 0),
      total: Number(o.totalAmount || (Number(o.quantity || 0) * Number(o.unitPrice || 0))),
      date: o.dueDate, note: o.note || '',
      location: (o.latitude && o.longitude) ? `${Number(o.latitude).toFixed(5)}, ${Number(o.longitude).toFixed(5)}` : '—',
      mapsLink: mapsLinkFor(o.latitude, o.longitude) || ''
    });
  });
  sales.forEach(s => {
    const so = findShopObj(s.shopId, s.shopName);
    lines.push({
      source: 'Spot Sale', shopName: so ? so.name : s.shopName, meta: so?.meta || '',
      product: s.productName || state.settings.productName, packs: Number(s.quantity || 0),
      rate: Number(s.unitPrice || 0), total: Number(s.totalAmount || 0), date: s.date, note: s.note || '',
      location: (s.latitude && s.longitude) ? `${Number(s.latitude).toFixed(5)}, ${Number(s.longitude).toFixed(5)}` : '—',
      mapsLink: mapsLinkFor(s.latitude, s.longitude) || ''
    });
  });
  lines.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return lines;
}

function buildSupplierSheetHtml(range, lines) {
  const totalPacks = lines.reduce((a, x) => a + x.packs, 0), totalValue = lines.reduce((a, x) => a + x.total, 0);
  const rowsHtml = lines.map(l => `<tr>
    <td>${escapeHtml(l.date)}</td><td>${escapeHtml(l.source)}</td>
    <td><b>${escapeHtml(l.shopName)}</b><br><small>${escapeHtml(l.meta)}</small></td>
    <td>${escapeHtml(l.product)}</td><td class="num">${l.packs}</td>
    <td class="num">${l.rate.toFixed(2)}</td><td class="num">${l.total.toFixed(2)}</td>
    <td>${escapeHtml(l.note)}</td>
    <td>${l.mapsLink ? `<a href="${l.mapsLink}" target="_blank">${escapeHtml(l.location)} (Map)</a>` : '—'}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Supplier Order & Supply Sheet</title>
<style>body{font-family:system-ui,sans-serif;color:#1a303d;margin:24px;font-size:12px}h1{font-size:20px;margin:0 0 4px}.meta{color:#526873;margin-bottom:16px;font-size:11px}table{width:100%;border-collapse:collapse;margin:12px 0;font-size:11px}th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left}th{background:#142b3b;color:#fff}.num{text-align:right}tr:nth-child(even){background:#f8fafb}.totals{background:#eef5f4;padding:10px 14px;border-radius:8px;font-weight:700;display:flex;gap:24px}@media print{.noprint{display:none}}</style></head><body>
<div class="noprint" style="margin-bottom:14px"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer">🖨 Print / Save PDF</button></div>
<h1>Supplier Order &amp; Supply Sheet</h1>
<div class="meta"><b>Salesman:</b> ${escapeHtml(state.settings.salesmanName)} &nbsp;|&nbsp; <b>Range:</b> ${escapeHtml(getRangeLabel(range))} &nbsp;|&nbsp; <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp; <b>Generated:</b> ${escapeHtml(new Date().toLocaleString('en-PK'))}</div>
<table><thead><tr><th>Date/Due</th><th>Type</th><th>Shop &amp; Meta</th><th>Product</th><th class="num">Packs</th><th class="num">Agreed Rate</th><th class="num">Total</th><th>Note</th><th>Location (Maps)</th></tr></thead>
<tbody>${rowsHtml || '<tr><td colspan="9">No records</td></tr>'}</tbody></table>
<div class="totals"><span>Lines: ${lines.length}</span><span>Total Packs: ${totalPacks}</span><span>Total Value: Rs. ${totalValue.toFixed(2)}</span></div>
</body></html>`;
}

function buildMalikReportHtml(data) {
  const s = data.totals;
  const shopRows = data.shopRows.map(r => `<tr><td>${escapeHtml(r.shopName)}</td><td>${escapeHtml(r.meta)}</td><td class="num">${r.packs}</td><td class="num">${r.salesValue.toFixed(2)}</td><td class="num">${r.cashSales.toFixed(2)}</td><td class="num">${r.creditGiven.toFixed(2)}</td><td class="num">${r.collections.toFixed(2)}</td><td class="num">${r.balance.toFixed(2)}</td></tr>`).join('');
  const salesRows = [...data.sales].sort((a, b) => String(a.date).localeCompare(String(b.date))).map(x => `<tr><td>${x.date}</td><td>${escapeHtml(x.shopName)}</td><td class="num">${x.quantity}</td><td class="num">${Number(x.unitPrice).toFixed(2)}</td><td class="num">${Number(x.totalAmount).toFixed(2)}</td><td class="num">${Number(x.cashAmount).toFixed(2)}</td><td class="num">${Number(x.creditAmount).toFixed(2)}</td><td>${escapeHtml(x.note || '')}</td></tr>`).join('');
  const expRows = data.expenses.map(x => `<tr><td>${x.date}</td><td>${escapeHtml(x.category)}</td><td>${escapeHtml(x.description || '')}</td><td class="num">${Number(x.amount).toFixed(2)}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Malik Full Business Report</title>
<style>body{font-family:system-ui,sans-serif;color:#1a303d;margin:24px;font-size:12px}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:22px 0 8px;border-bottom:2px solid #142b3b;padding-bottom:4px}.meta{color:#526873;margin-bottom:16px;font-size:11px}.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.kpi div{background:#f2f6f7;border:1px solid #dbe5e8;border-radius:8px;padding:10px}.kpi small{display:block;color:#647780;font-size:10px}.kpi b{display:block;font-size:14px;margin-top:3px}table{width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:11px}th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left}th{background:#142b3b;color:#fff}.num{text-align:right}tr:nth-child(even){background:#f8fafb}@media print{.noprint{display:none}}</style></head><body>
<div class="noprint" style="margin-bottom:14px"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer">🖨 Print / Save PDF</button></div>
<h1>MS Goods — Full Business Report (Malik / Manufacturer)</h1>
<div class="meta"><b>Salesman:</b> ${escapeHtml(state.settings.salesmanName)} &nbsp;|&nbsp; <b>Range:</b> ${escapeHtml(data.rangeLabel)} &nbsp;|&nbsp; <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp; <b>Generated:</b> ${escapeHtml(data.generatedAt)}</div>
<div class="kpi">
<div><small>Total Packs</small><b>${s.packs}</b></div><div><small>Total Sales</small><b>Rs. ${s.salesValue.toFixed(2)}</b></div>
<div><small>Cash Collected</small><b>Rs. ${s.totalCashIn.toFixed(2)}</b></div><div><small>Net After Expense</small><b>Rs. ${s.netAfterExpense.toFixed(2)}</b></div>
<div><small>Cash Sales</small><b>Rs. ${s.cashSales.toFixed(2)}</b></div><div><small>Credit</small><b>Rs. ${s.creditGiven.toFixed(2)}</b></div>
<div><small>Collections</small><b>Rs. ${s.collections.toFixed(2)}</b></div><div><small>Expenses</small><b>Rs. ${s.expenses.toFixed(2)}</b></div>
</div>
<h2>Shop-wise Summary (${data.shopRows.length})</h2><table><thead><tr><th>Shop</th><th>Meta</th><th class="num">Packs</th><th class="num">Sales</th><th class="num">Cash</th><th class="num">Credit</th><th class="num">Collections</th><th class="num">Balance</th></tr></thead><tbody>${shopRows || '<tr><td colspan="8">No data</td></tr>'}</tbody></table>
<h2>All Sales (${data.sales.length})</h2><table><thead><tr><th>Date</th><th>Shop</th><th class="num">Packs</th><th class="num">Rate</th><th class="num">Total</th><th class="num">Cash</th><th class="num">Credit</th><th>Note</th></tr></thead><tbody>${salesRows || '<tr><td colspan="8">No sales</td></tr>'}</tbody></table>
<h2>Expenses (${data.expenses.length})</h2><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${expRows || '<tr><td colspan="4">No expenses</td></tr>'}</tbody></table>
</body></html>`;
}

function getAllExportFiles(range) {
  const data = getDatasetByRange(range);
  const lines = getSupplierOrdersData(range);
  const rangeTag = range === 'ALL' ? `Full-${today()}` : (range === 'NONE' ? 'None' : range);
  const session = range !== 'ALL' && range !== 'NONE' ? (state.sessions.find(s => s.date === range) || null) : null;
  const jsonPayload = buildExport(session);
  const shopCsv = toCsv([
    ['Shop Name', 'Area/Meta', 'Packs', 'Sales Value', 'Cash Sales', 'Credit Given', 'Collections', 'Cash Total', 'Outstanding Balance'],
    ...data.shopRows.map(r => [r.shopName, r.meta, r.packs, r.salesValue.toFixed(2), r.cashSales.toFixed(2), r.creditGiven.toFixed(2), r.collections.toFixed(2), r.netCash.toFixed(2), r.balance.toFixed(2)])
  ]);
  const salesCsv = toCsv([
    ['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Payment Type', 'Note', 'Latitude', 'Longitude', 'Maps Link'],
    ...data.sales.map(s => [s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName, s.quantity, Number(s.unitPrice).toFixed(2), Number(s.totalAmount).toFixed(2), Number(s.cashAmount).toFixed(2), Number(s.creditAmount).toFixed(2), s.paymentType, s.note || '', s.latitude || '', s.longitude || '', mapsLinkFor(s.latitude, s.longitude) || ''])
  ]);
  const expCsv = toCsv([
    ['Date', 'Category', 'Description', 'Amount'],
    ...data.expenses.map(e => [e.date, e.category, e.description || '', Number(e.amount).toFixed(2)])
  ]);
  const ordCsv = toCsv([
    ['Date', 'Type', 'Shop', 'Product', 'Packs', 'Agreed Rate', 'Total', 'Note', 'Location', 'Maps Link'],
    ...lines.map(l => [l.date, l.source, l.shopName, l.product, l.packs, l.rate.toFixed(2), l.total.toFixed(2), l.note, l.location, l.mapsLink])
  ]);
  const supplierHtml = buildSupplierSheetHtml(range, lines);
  const malikHtml = buildMalikReportHtml(data);
  return {
    json: JSON.stringify(jsonPayload, null, 2),
    shopCsv: '\uFEFF' + shopCsv,
    salesCsv: '\uFEFF' + salesCsv,
    expCsv: '\uFEFF' + expCsv,
    ordCsv: '\uFEFF' + ordCsv,
    supplierHtml,
    malikHtml,
    rangeTag
  };
}

async function saveFilesToSalesmanFolder(filesObj) {
  const safeNm = safeFilePart(state.settings.salesmanName || 'Salesman');
  const folderName = `Salesman-${safeNm}`;
  const rangeTag = filesObj.rangeTag;
  if ('showDirectoryPicker' in window) {
    try {
      const rootHandle = await window.showDirectoryPicker({ id: 'salesman-exports', mode: 'readwrite' });
      const dirHandle = await rootHandle.getDirectoryHandle(folderName, { create: true });
      const writeFile = async (name, content, mime) => {
        const fh = await dirHandle.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(new Blob([content], { type: mime }));
        await w.close();
      };
      await writeFile(`Sales-Data-${rangeTag}.json`, filesObj.json, 'application/json');
      await writeFile(`Sales-${rangeTag}.csv`, filesObj.salesCsv, 'text/csv');
      await writeFile(`Shop-Ledger-${rangeTag}.csv`, filesObj.shopCsv, 'text/csv');
      await writeFile(`Expenses-${rangeTag}.csv`, filesObj.expCsv, 'text/csv');
      await writeFile(`Orders-${rangeTag}.csv`, filesObj.ordCsv, 'text/csv');
      await writeFile(`Supplier-Sheet-${rangeTag}.html`, filesObj.supplierHtml, 'text/html');
      await writeFile(`Malik-Report-${rangeTag}.html`, filesObj.malikHtml, 'text/html');
      toast(`Saved inside folder "${folderName}" (Sales data + CSVs + Reports).`);
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return toast('Folder selection cancelled.', true);
    }
  }
  downloadForSalesman(filesObj.json, `Sales-Data-${rangeTag}.json`, 'application/json');
  downloadForSalesman(filesObj.salesCsv, `Sales-${rangeTag}.csv`, 'text/csv');
  downloadForSalesman(filesObj.shopCsv, `Shop-Ledger-${rangeTag}.csv`, 'text/csv');
  downloadForSalesman(filesObj.expCsv, `Expenses-${rangeTag}.csv`, 'text/csv');
  downloadForSalesman(filesObj.ordCsv, `Orders-${rangeTag}.csv`, 'text/csv');
  downloadForSalesman(filesObj.supplierHtml, `Supplier-Sheet-${rangeTag}.html`, 'text/html');
  downloadForSalesman(filesObj.malikHtml, `Malik-Report-${rangeTag}.html`, 'text/html');
  toast('Folder API supported nahi; files Salesman-Name prefix ke sath download ho gayi.');
}

$('saveAllToFolderBtn')?.addEventListener('click', async () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const files = getAllExportFiles(range);
  await saveFilesToSalesmanFolder(files);
});
$('downloadSupplierReportBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  downloadForSalesman(buildSupplierSheetHtml(range, getSupplierOrdersData(range)), `Supplier-Sheet-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8');
  toast('Supplier sheet downloaded.');
});
$('downloadSupplierCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const lines = getSupplierOrdersData(range);
  const csv = toCsv([
    ['Date', 'Type', 'Shop', 'Meta', 'Product', 'Packs', 'Agreed Rate', 'Total Price', 'Note', 'Location', 'Maps Link'],
    ...lines.map(l => [l.date, l.source, l.shopName, l.meta, l.product, l.packs, l.rate.toFixed(2), l.total.toFixed(2), l.note, l.location, l.mapsLink])
  ]);
  downloadForSalesman('\uFEFF' + csv, `Supplier-Orders-${range === 'ALL' ? today() : range}.csv`, 'text/csv;charset=utf-8');
  toast('Supplier CSV downloaded.');
});
$('downloadMalikJsonBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const session = range === 'ALL' || range === 'NONE' ? null : (state.sessions.find(s => s.date === range) || null);
  downloadForSalesman(JSON.stringify(buildExport(session), null, 2), `Malik-Full-${range === 'ALL' ? today() : range}.json`, 'application/json');
  toast('Malik JSON downloaded.');
});
$('downloadMalikReportBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  downloadForSalesman(buildMalikReportHtml(getDatasetByRange(range)), `Malik-Report-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8');
  toast('Full report downloaded.');
});
$('downloadShopCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const d = getDatasetByRange(range);
  const csv = toCsv([['Shop', 'Meta', 'Packs', 'Sales', 'Cash', 'Credit', 'Collections', 'Cash Total', 'Balance'], ...d.shopRows.map(r => [r.shopName, r.meta, r.packs, r.salesValue.toFixed(2), r.cashSales.toFixed(2), r.creditGiven.toFixed(2), r.collections.toFixed(2), r.netCash.toFixed(2), r.balance.toFixed(2)])]);
  downloadForSalesman('\uFEFF' + csv, `Shop-Ledger-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Shop ledger CSV downloaded.');
});
$('downloadSalesCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const d = getDatasetByRange(range);
  const csv = toCsv([['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Type', 'Note', 'Lat', 'Lng', 'Maps'], ...d.sales.map(s => [s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName, s.quantity, Number(s.unitPrice).toFixed(2), Number(s.totalAmount).toFixed(2), Number(s.cashAmount).toFixed(2), Number(s.creditAmount).toFixed(2), s.paymentType, s.note || '', s.latitude || '', s.longitude || '', mapsLinkFor(s.latitude, s.longitude) || ''])]);
  downloadForSalesman('\uFEFF' + csv, `Sales-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Sales CSV downloaded.');
});
$('downloadExpensesCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const d = getDatasetByRange(range);
  const csv = toCsv([['Date', 'Category', 'Description', 'Amount'], ...d.expenses.map(e => [e.date, e.category, e.description || '', Number(e.amount).toFixed(2)])]);
  downloadForSalesman('\uFEFF' + csv, `Expenses-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Expenses CSV downloaded.');
});
$('downloadOrdersCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const lines = getSupplierOrdersData(range);
  const csv = toCsv([['Date', 'Type', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Note', 'Location', 'Maps'], ...lines.map(l => [l.date, l.source, l.shopName, l.product, l.packs, l.rate.toFixed(2), l.total.toFixed(2), l.note, l.location, l.mapsLink])]);
  downloadForSalesman('\uFEFF' + csv, `Orders-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Orders CSV downloaded.');
});

/* ---------- PROFESSIONAL BILLS & INVOICES ---------- */

function buildOrderBillHtml(order) {
  const shopObj = findShopObj(order.shopId, order.shopName);
  const total = Number(order.totalAmount || (Number(order.quantity || 0) * Number(order.unitPrice || 0)));
  const orderNum = `ORD-${order.id.slice(-8).toUpperCase()}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Order Confirmation — ${escapeHtml(order.shopName)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}
.invoice{max-width:700px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}
.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:28px 32px;display:flex;align-items:center;gap:18px}
.logo{width:56px;height:56px;border-radius:12px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:26px;font-weight:900;letter-spacing:-.04em}
.header-text h1{font-size:20px;letter-spacing:.08em;margin-bottom:4px}
.header-text small{font-size:11px;color:#a7bdc8;letter-spacing:.12em}
.meta-bar{display:flex;justify-content:space-between;padding:18px 32px;background:#f8fafb;border-bottom:1px solid #e2e9ec;font-size:12px}
.meta-bar div{display:flex;flex-direction:column;gap:3px}
.meta-bar small{color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}
.meta-bar b{color:#142b3b;font-size:13px}
.bill-to{padding:22px 32px;border-bottom:1px solid #e2e9ec}
.bill-to h2{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.08em;margin-bottom:10px;font-weight:700}
.bill-to .shop-name{font-size:18px;font-weight:800;color:#142b3b;margin-bottom:4px}
.bill-to .shop-meta{font-size:12px;color:#6c7d87}
.items{padding:22px 32px}
.items table{width:100%;border-collapse:collapse}
.items th{background:#142b3b;color:#fff;padding:10px 12px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}
.items th.num,.items td.num{text-align:right}
.items td{padding:12px;border-bottom:1px solid #eef2f4;font-size:13px}
.items tr:last-child td{border-bottom:2px solid #142b3b}
.items .product-name{font-weight:700;color:#142b3b}
.totals{padding:18px 32px;display:flex;justify-content:flex-end}
.totals-box{width:260px}
.totals-row{display:flex;justify-content:space-between;padding:8px 0;font-size:13px}
.totals-row.grand{border-top:2px solid #142b3b;margin-top:6px;padding-top:12px;font-size:16px;font-weight:800;color:#142b3b}
.note{padding:18px 32px;background:#f8fafb;border-top:1px solid #e2e9ec}
.note h3{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px;font-weight:700}
.note p{font-size:12px;color:#1a303d;line-height:1.5}
.footer{padding:22px 32px;display:flex;justify-content:space-between;align-items:flex-end;font-size:11px;color:#6c7d87}
.signature{text-align:center;border-top:1px solid #142b3b;padding-top:8px;width:180px}
.signature small{display:block;margin-top:4px;font-size:10px}
.thanks{text-align:center;padding:18px 32px;background:#e8f4f2;color:#147d78;font-size:12px;font-weight:700;letter-spacing:.04em}
.noprint{max-width:700px;margin:0 auto 14px;text-align:center}
@media print{body{background:#fff;padding:0}.noprint{display:none}.invoice{box-shadow:none;border-radius:0}}
</style></head><body>
<div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:12px 20px;border-radius:8px;font-weight:700;cursor:pointer;font-size:13px">🖨 Print / Save as PDF</button></div>
<div class="invoice">
<div class="header">
<div class="logo">M</div>
<div class="header-text"><h1>MS GOODS</h1><small>ORDER CONFIRMATION</small></div>
</div>
<div class="meta-bar">
<div><small>Order No.</small><b>${orderNum}</b></div>
<div><small>Order Date</small><b>${dateText(order.createdAt?.slice(0,10) || today())}</b></div>
<div><small>Due / Delivery</small><b>${dateText(order.dueDate)}</b></div>
<div><small>Status</small><b style="color:${order.status==='done'?'#16795b':'#a66a18'}">${(order.status||'PENDING').toUpperCase()}</b></div>
</div>
<div class="bill-to">
<h2>Bill To</h2>
<div class="shop-name">${escapeHtml(order.shopName)}</div>
<div class="shop-meta">${escapeHtml(shopObj?.meta || '—')}</div>
</div>
<div class="items">
<table>
<thead><tr><th>Product</th><th>Packs</th><th class="num">Rate</th><th class="num">Total</th></tr></thead>
<tbody>
<tr>
<td class="product-name">${escapeHtml(state.settings.productName)}</td>
<td>${order.quantity} packs</td>
<td class="num">${Number(order.unitPrice).toFixed(2)}</td>
<td class="num">${total.toFixed(2)}</td>
</tr>
</tbody>
</table>
</div>
<div class="totals">
<div class="totals-box">
<div class="totals-row"><span>Subtotal</span><span>Rs. ${total.toFixed(2)}</span></div>
<div class="totals-row grand"><span>Order Total</span><span>Rs. ${total.toFixed(2)}</span></div>
</div>
</div>
${order.note ? `<div class="note"><h3>Instructions / Note</h3><p>${escapeHtml(order.note)}</p></div>` : ''}
<div class="footer">
<div>
<div><b>MS Goods</b></div>
<div>${escapeHtml(state.settings.salesmanName)} · ${escapeHtml(state.settings.deviceName)}</div>
<div style="margin-top:6px">Generated: ${new Date().toLocaleString('en-PK')}</div>
</div>
<div class="signature">
<div style="height:40px"></div>
<small>Customer Signature</small>
</div>
</div>
<div class="thanks">Thank you for your business! · Shukriya!</div>
</div>
</body></html>`;
}

function buildShopStatementHtml(shopObj) {
  const sales = state.sales.filter(s => s.shopId === shopObj.id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const payments = state.payments.filter(p => p.shopId === shopObj.id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  
  // Merge into timeline
  const timeline = [];
  sales.forEach(s => timeline.push({ date: s.createdAt, type: 'SALE', desc: `${s.quantity} packs @ ${money(s.unitPrice)}`, debit: Number(s.totalAmount||0), credit: 0, ref: s.id }));
  payments.forEach(p => timeline.push({ date: p.createdAt, type: 'PAYMENT', desc: p.note || 'Payment received', debit: 0, credit: Number(p.amount||0), ref: p.id }));
  timeline.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  
  let runningBalance = 0;
  const rows = timeline.map(t => {
    runningBalance += t.debit - t.credit;
    return { ...t, balance: runningBalance };
  });
  
  const totalDebit = rows.reduce((a, r) => a + r.debit, 0);
  const totalCredit = rows.reduce((a, r) => a + r.credit, 0);
  const closingBalance = runningBalance;
  
  const rowsHtml = rows.map(r => `
    <tr class="${r.type==='PAYMENT'?'payment-row':''}">
      <td>${dateText(r.date.slice(0,10))}<br><small style="color:#6c7d87">${timeText(r.date)}</small></td>
      <td><span class="type-badge ${r.type.toLowerCase()}">${r.type}</span><br><small>${escapeHtml(r.desc)}</small></td>
      <td class="num">${r.debit > 0 ? money(r.debit) : '—'}</td>
      <td class="num">${r.credit > 0 ? money(r.credit) : '—'}</td>
      <td class="num balance-cell">${money(r.balance)}</td>
    </tr>`).join('');
  
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Account Statement — ${escapeHtml(shopObj.name)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}
.statement{max-width:800px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}
.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:28px 32px;display:flex;align-items:center;gap:18px}
.logo{width:56px;height:56px;border-radius:12px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:26px;font-weight:900}
.header-text h1{font-size:20px;letter-spacing:.08em;margin-bottom:4px}
.header-text small{font-size:11px;color:#a7bdc8;letter-spacing:.12em}
.shop-info{padding:22px 32px;border-bottom:1px solid #e2e9ec;display:flex;justify-content:space-between;align-items:flex-start;gap:20px;flex-wrap:wrap}
.shop-info .left h2{font-size:18px;color:#142b3b;margin-bottom:4px}
.shop-info .left p{font-size:12px;color:#6c7d87}
.shop-info .right{text-align:right}
.shop-info .right small{display:block;color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px}
.shop-info .right b{display:block;font-size:14px;color:#142b3b}
.shop-info .right .outstanding{color:#b74747;font-size:18px;font-weight:800}
.shop-info .right .outstanding.zero{color:#16795b}
.summary-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:20px 32px;background:#f8fafb;border-bottom:1px solid #e2e9ec}
.summary-card{background:#fff;padding:14px;border-radius:8px;border:1px solid #e2e9ec}
.summary-card small{display:block;color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px}
.summary-card b{display:block;font-size:16px;color:#142b3b;font-variant-numeric:tabular-nums}
.items{padding:22px 32px}
.items h3{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.08em;margin-bottom:12px;font-weight:700}
.items table{width:100%;border-collapse:collapse;font-size:12px}
.items th{background:#142b3b;color:#fff;padding:10px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}
.items th.num{text-align:right}
.items td{padding:10px;border-bottom:1px solid #eef2f4;vertical-align:top}
.items td.num{text-align:right;font-variant-numeric:tabular-nums}
.items .payment-row{background:#f0faf8}
.items .type-badge{display:inline-block;padding:2px 7px;border-radius:10px;font-size:9px;font-weight:800;letter-spacing:.04em}
.items .type-badge.sale{background:#fff6e8;color:#a66a18}
.items .type-badge.payment{background:#eaf6f0;color:#16795b}
.items .balance-cell{font-weight:700;color:#142b3b}
.footer{padding:22px 32px;display:flex;justify-content:space-between;align-items:flex-end;font-size:11px;color:#6c7d87;border-top:1px solid #e2e9ec}
.signature{text-align:center;border-top:1px solid #142b3b;padding-top:8px;width:180px}
.signature small{display:block;margin-top:4px;font-size:10px}
.noprint{max-width:800px;margin:0 auto 14px;text-align:center}
@media print{body{background:#fff;padding:0}.noprint{display:none}.statement{box-shadow:none;border-radius:0}}
</style></head><body>
<div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:12px 20px;border-radius:8px;font-weight:700;cursor:pointer;font-size:13px">🖨 Print / Save as PDF</button></div>
<div class="statement">
<div class="header">
<div class="logo">M</div>
<div class="header-text"><h1>MS GOODS</h1><small>ACCOUNT STATEMENT</small></div>
</div>
<div class="shop-info">
<div class="left">
<h2>${escapeHtml(shopObj.name)}</h2>
<p>${escapeHtml(shopObj.meta || '—')}</p>
<p style="margin-top:6px;font-size:11px">Statement generated: ${new Date().toLocaleString('en-PK')}</p>
</div>
<div class="right">
<small>Current Outstanding</small>
<b class="outstanding ${closingBalance<=0?'zero':''}">${money(closingBalance)}</b>
<small style="margin-top:8px">Total Transactions</small>
<b>${rows.length}</b>
</div>
</div>
<div class="summary-cards">
<div class="summary-card"><small>Total Purchases</small><b>${money(totalDebit)}</b></div>
<div class="summary-card"><small>Total Payments</small><b>${money(totalCredit)}</b></div>
<div class="summary-card"><small>Closing Balance</small><b style="color:${closingBalance>0?'#b74747':'#16795b'}">${money(closingBalance)}</b></div>
</div>
<div class="items">
<h3>Transaction History</h3>
<table>
<thead><tr><th>Date &amp; Time</th><th>Description</th><th class="num">Debit (Sale)</th><th class="num">Credit (Payment)</th><th class="num">Balance</th></tr></thead>
<tbody>${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:20px;color:#6c7d87">No transactions yet</td></tr>'}</tbody>
</table>
</div>
<div class="footer">
<div>
<div><b>MS Goods</b> · ${escapeHtml(state.settings.salesmanName)}</div>
<div>${escapeHtml(state.settings.deviceName)}</div>
</div>
<div class="signature">
<div style="height:40px"></div>
<small>Customer Signature</small>
</div>
</div>
</div>
</body></html>`;
}

function buildSaleReceiptHtml(sale) {
  const shopObj = findShopObj(sale.shopId, sale.shopName);
  const mapsUrl = mapsLinkFor(sale.latitude, sale.longitude);
  const bal = balances().find(b => (shopObj && b.shopId === shopObj.id) || cleanName(b.shopName).toLowerCase() === cleanName(sale.shopName).toLowerCase());
  const receiptNum = `RCP-${sale.id.slice(-8).toUpperCase()}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Receipt — ${escapeHtml(sale.shopName)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}
.receipt{max-width:500px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}
.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:24px 28px;display:flex;align-items:center;gap:16px}
.logo{width:48px;height:48px;border-radius:10px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:22px;font-weight:900}
.header-text h1{font-size:18px;letter-spacing:.08em;margin-bottom:3px}
.header-text small{font-size:10px;color:#a7bdc8;letter-spacing:.12em}
.meta-bar{display:flex;justify-content:space-between;padding:14px 28px;background:#f8fafb;border-bottom:1px solid #e2e9ec;font-size:11px}
.meta-bar div{display:flex;flex-direction:column;gap:2px}
.meta-bar small{color:#6c7d87;font-size:9px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}
.meta-bar b{color:#142b3b;font-size:12px}
.shop{padding:18px 28px;border-bottom:1px solid #e2e9ec}
.shop h2{font-size:10px;color:#6c7d87;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px;font-weight:700}
.shop .name{font-size:16px;font-weight:800;color:#142b3b;margin-bottom:3px}
.shop .meta{font-size:11px;color:#6c7d87}
.items{padding:18px 28px}
.items table{width:100%;border-collapse:collapse}
.items th{background:#142b3b;color:#fff;padding:8px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}
.items th.num,.items td.num{text-align:right}
.items td{padding:10px;border-bottom:1px solid #eef2f4;font-size:12px}
.items .product{font-weight:700;color:#142b3b}
.totals{padding:16px 28px}
.totals-row{display:flex;justify-content:space-between;padding:6px 0;font-size:12px}
.totals-row.grand{border-top:2px solid #142b3b;margin-top:6px;padding-top:10px;font-size:15px;font-weight:800;color:#142b3b}
.totals-row.credit{color:#b74747}
.payment-badge{display:inline-block;padding:4px 10px;border-radius:12px;font-size:10px;font-weight:800;letter-spacing:.04em}
.payment-badge.cash{background:#eaf6f0;color:#16795b}
.payment-badge.credit{background:#fff0ef;color:#b74747}
.payment-badge.partial{background:#fff6e8;color:#a66a18}
.note{padding:14px 28px;background:#f8fafb;border-top:1px solid #e2e9ec;font-size:11px;color:#6c7d87}
.note b{color:#142b3b}
.footer{padding:18px 28px;display:flex;justify-content:space-between;align-items:flex-end;font-size:10px;color:#6c7d87}
.signature{text-align:center;border-top:1px solid #142b3b;padding-top:6px;width:140px}
.signature small{display:block;margin-top:3px;font-size:9px}
.thanks{text-align:center;padding:14px 28px;background:#e8f4f2;color:#147d78;font-size:11px;font-weight:700;letter-spacing:.04em}
.noprint{max-width:500px;margin:0 auto 14px;text-align:center}
@media print{body{background:#fff;padding:0}.noprint{display:none}.receipt{box-shadow:none;border-radius:0}}
</style></head><body>
<div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 18px;border-radius:8px;font-weight:700;cursor:pointer;font-size:12px">🖨 Print / Save as PDF</button></div>
<div class="receipt">
<div class="header">
<div class="logo">M</div>
<div class="header-text"><h1>MS GOODS</h1><small>SALES RECEIPT</small></div>
</div>
<div class="meta-bar">
<div><small>Receipt #</small><b>${receiptNum}</b></div>
<div><small>Date</small><b>${dateText(sale.date)}</b></div>
<div><small>Time</small><b>${timeText(sale.createdAt)}</b></div>
</div>
<div class="shop">
<h2>Sold To</h2>
<div class="name">${escapeHtml(sale.shopName)}</div>
<div class="meta">${escapeHtml(shopObj?.meta || '—')}</div>
</div>
<div class="items">
<table>
<thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
<tbody>
<tr>
<td class="product">${escapeHtml(sale.productName || state.settings.productName)}</td>
<td class="num">${sale.quantity}</td>
<td class="num">${Number(sale.unitPrice).toFixed(2)}</td>
<td class="num">${Number(sale.totalAmount).toFixed(2)}</td>
</tr>
</tbody>
</table>
</div>
<div class="totals">
<div class="totals-row"><span>Total Sale Value</span><b>Rs. ${Number(sale.totalAmount).toFixed(2)}</b></div>
<div class="totals-row"><span>Cash Received</span><b>Rs. ${Number(sale.cashAmount).toFixed(2)}</b></div>
${Number(sale.creditAmount) > 0 ? `<div class="totals-row credit"><span>Balance / Udhaar</span><b>Rs. ${Number(sale.creditAmount).toFixed(2)}</b></div>` : ''}
${bal ? `<div class="totals-row"><span>Account Outstanding (Total)</span><b>Rs. ${bal.outstanding.toFixed(2)}</b></div>` : ''}
<div class="totals-row"><span>Payment Mode</span><span class="payment-badge ${(sale.paymentType||'cash').toLowerCase()}">${(sale.paymentType||'CASH').toUpperCase()}</span></div>
</div>
${sale.note ? `<div class="note"><b>Note:</b> ${escapeHtml(sale.note)}</div>` : ''}
<div class="footer">
<div>
<div><b>MS Goods</b></div>
<div>${escapeHtml(state.settings.salesmanName)} · ${escapeHtml(state.settings.deviceName)}</div>
</div>
<div class="signature">
<div style="height:35px"></div>
<small>Customer Signature</small>
</div>
</div>
<div class="thanks">Shukriya! Thank you for your business!</div>
</div>
</body></html>`;
}

/* ---------- Import JSON ---------- */
$('importJsonInput')?.addEventListener('change', async e => {
  const file = e.target.files?.[0]; if (!file) return;
  try {
    const incoming = JSON.parse(await file.text());
    if (!incoming || typeof incoming !== 'object') throw new Error('Invalid JSON.');
    const mergeArrays = (a, b) => {
      const m = new Map((a || []).map(x => [x.id, x]));
      (b || []).forEach(x => { if (x && x.id) m.set(x.id, { ...(m.get(x.id) || {}), ...x }); });
      return [...m.values()];
    };
    if (incoming.type === 'nimko-salesman-export' || incoming.sales || incoming.shops) {
      state.shops = mergeArrays(state.shops, incoming.shops);
      state.sales = mergeArrays(state.sales, incoming.sales);
      state.payments = mergeArrays(state.payments, incoming.payments);
      state.expenses = mergeArrays(state.expenses, incoming.expenses);
      state.orders = mergeArrays(state.orders, incoming.orders);
      state.sessions = mergeArrays(state.sessions, incoming.sessions);
      if (incoming.settings) state.settings = { ...state.settings, ...incoming.settings };
    } else throw new Error('Unrecognized format.');
    if (await saveState()) {
      toast('Backup imported / merged.');
      populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings();
    }
  } catch (err) { toast('Import failed: ' + err.message, true); }
  finally { e.target.value = ''; }
});

/* ---------- Init ---------- */
async function init() {
  await loadState();
  $('todayText').textContent = new Date().toLocaleDateString('en-PK', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  populateDateSelectors();
  resetSaleForm();
  renderShopInputs();
  renderHome();
  renderCredit();
  renderExpenses();
  renderShops();
  renderOrders();
  renderSettings();
  if ($('orderDueDate')) $('orderDueDate').value = tomorrow();
  if ($('orderRate')) $('orderRate').value = state.settings.defaultRate;
  updateOrderTotalPreview();
  if (!state.activeSession && state.lastClosedSessionId) {
    const closed = state.sessions.find(x => x.id === state.lastClosedSessionId);
    if (closed) {
      const sum = closed.summary || sessionSummary(closed);
      $('endSummary').classList.remove('hidden'); $('endSummary').innerHTML = summaryHtml(sum);
      $('exportDayBtn').classList.remove('hidden');
    }
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  const up = () => { const el = $('connectionState'); if (el) el.innerHTML = navigator.onLine ? '<i></i> Online' : '<i></i> Offline ready'; };
  window.addEventListener('online', up); window.addEventListener('offline', up); up();
}
init();
