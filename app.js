'use strict';
/* MS Goods — Salesman PWA (v7) — Single clean copy */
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
init();'use strict';

/* ============================================================
   MS Goods — Salesman PWA (v4)
   - Bottom nav: Home, Sale, Expense, Udhaar, Orders
   - Settings via header gear / home footer
   - Future Orders with GPS + Order Detail Screen
   - Home Date/Range Selector + Full History Screen
   - Universal Click-to-Detail (Sales, Orders, Payments, Expenses, Shops)
   - Supplier Sheet (with agreed price, no financials) vs Malik Full Integration Data
   ============================================================ */

const $ = id => document.getElementById(id);

const localDateStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const today = () => localDateStr(new Date());

const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return localDateStr(d);
};

const yesterday = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return localDateStr(d);
};

const money = n =>
  `Rs. ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const makeId = prefix =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();

const freshState = () => ({
  version: 4,
  settings: {
    defaultRate: 350,
    creditDays: 6,
    deviceName: 'Salesman Phone',
    productName: 'Wah Wah Nimko (Rs. 20 MRP)'
  },
  shops: [],
  sales: [],
  payments: [],
  expenses: [],
  orders: [],
  sessions: [],
  activeSession: null,
  lastClosedSessionId: null
});

let state = freshState();
let db;
let receivedManually = false;
let toastTimer;
let currentDetailSaleId = null;
let currentDetailOrderId = null;
let currentDetailPaymentId = null;
let currentDetailExpenseId = null;
let currentDetailShopId = null;
let editingOrderId = null;

/* ============================================================
   Helpers
   ============================================================ */

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function toast(message, error = false) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.style.background = error ? '#913c3c' : '#142b3b';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ============================================================
   Persistence
   ============================================================ */

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { resolve(null); return; }
    const req = indexedDB.open('ms-goods-salesman', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('state')) d.createObjectStore('state');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function migrateState(saved) {
  const base = freshState();
  if (!saved || typeof saved !== 'object') return base;
  const merged = { ...base, ...saved };
  merged.settings = { ...base.settings, ...(saved.settings || {}) };
  for (const key of ['shops', 'sales', 'payments', 'expenses', 'orders', 'sessions']) {
    if (!Array.isArray(merged[key])) merged[key] = [];
  }
  // Normalize orders array items if coming from older schema
  merged.orders = merged.orders.map(o => ({
    id: o.id || makeId('order'),
    shopId: o.shopId || null,
    shopName: o.shopName || 'Unknown',
    dueDate: o.dueDate || today(),
    quantity: Number(o.quantity || 1),
    unitPrice: Number(o.unitPrice || merged.settings.defaultRate || 0),
    totalAmount: Number(o.totalAmount || (Number(o.quantity || 1) * Number(o.unitPrice || merged.settings.defaultRate || 0))),
    note: o.note || '',
    status: o.status || 'pending',
    latitude: o.latitude ?? null,
    longitude: o.longitude ?? null,
    accuracy: o.accuracy ?? null,
    createdAt: o.createdAt || new Date().toISOString(),
    sessionId: o.sessionId || null,
    completedAt: o.completedAt || null,
    convertedSaleId: o.convertedSaleId || null
  }));
  merged.version = base.version;
  return merged;
}

async function loadState() {
  try {
    db = await openDb();
    if (!db) {
      const raw = localStorage.getItem('ms-salesman-state');
      if (raw) state = migrateState(JSON.parse(raw));
      return;
    }
    const saved = await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readonly');
      const req = tx.objectStore('state').get('main');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (saved) state = migrateState(saved);
  } catch (e) {
    toast('Could not read local data: ' + e.message, true);
  }
}

async function saveState() {
  try {
    if (db) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('state', 'readwrite');
        tx.objectStore('state').put(state, 'main');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } else {
      localStorage.setItem('ms-salesman-state', JSON.stringify(state));
    }
    return true;
  } catch (e) {
    toast('Save failed: ' + e.message, true);
    return false;
  }
}

/* ============================================================
   Session / day gate
   ============================================================ */

function activeSession() { return state.activeSession; }

function requireDay() {
  if (!activeSession()) {
    toast('Start your day before recording transactions.', true);
    showScreen('home');
    return false;
  }
  return true;
}

/* ============================================================
   Formatting
   ============================================================ */

function dateText(d) {
  return d
    ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' })
    : '—';
}

function shortDateText(d) {
  return d
    ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' })
    : '—';
}

function timeText(d) {
  return d ? new Date(d).toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit' }) : '';
}

function daysOld(d) {
  if (!d) return 0;
  return Math.max(0, Math.floor(
    (new Date(`${today()}T00:00:00`) - new Date(`${d.slice(0, 10)}T00:00:00`)) / 86400000
  ));
}

function mapsLinkFor(lat, lng) {
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

/* ============================================================
   Shops
   ============================================================ */

function ensureShop(name, meta = '') {
  const clean = cleanName(name);
  if (!clean) throw new Error('Enter a shop name.');
  let s = state.shops.find(x => cleanName(x.name).toLowerCase() === clean.toLowerCase());
  if (!s) {
    s = { id: makeId('shop'), name: clean, meta: cleanName(meta), createdAt: new Date().toISOString() };
    state.shops.push(s);
  } else if (meta && !s.meta) {
    s.meta = cleanName(meta);
  }
  return s;
}

function findShopObj(shopId, shopName) {
  if (shopId) {
    const byId = state.shops.find(s => s.id === shopId);
    if (byId) return byId;
  }
  if (shopName) {
    const low = cleanName(shopName).toLowerCase();
    return state.shops.find(s => cleanName(s.name).toLowerCase() === low) || null;
  }
  return null;
}

function renameShopCascade(shopId, newName, newMeta) {
  const shop = state.shops.find(x => x.id === shopId);
  if (!shop) return;
  const cleaned = cleanName(newName);
  if (!cleaned) throw new Error('Shop name cannot be empty.');

  const dup = state.shops.find(
    x => x.id !== shopId && cleanName(x.name).toLowerCase() === cleaned.toLowerCase()
  );
  if (dup) throw new Error(`Another shop already named "${dup.name}".`);

  shop.name = cleaned;
  if (newMeta !== undefined) shop.meta = cleanName(newMeta);

  for (const s of state.sales) if (s.shopId === shopId) s.shopName = cleaned;
  for (const p of state.payments) if (p.shopId === shopId) p.shopName = cleaned;
  for (const o of state.orders) if (o.shopId === shopId) o.shopName = cleaned;
}

/* ============================================================
   Balances — FIFO keyed by shopId
   ============================================================ */

function balances() {
  const grouped = new Map();
  const keyFor = (row) =>
    row.shopId ? `id:${row.shopId}` : `name:${cleanName(row.shopName || 'unknown').toLowerCase()}`;

  for (const sale of state.sales) {
    const credit = Number(sale.creditAmount || 0);
    if (credit <= 0) continue;
    const key = keyFor(sale);
    const row = grouped.get(key) || {
      shopId: sale.shopId,
      shopName: sale.shopName,
      sales: [],
      payments: 0
    };
    row.sales.push({ date: sale.date, balance: credit });
    grouped.set(key, row);
  }

  for (const payment of state.payments) {
    const key = keyFor(payment);
    const row = grouped.get(key);
    if (row) row.payments += Number(payment.amount || 0);
  }

  return [...grouped.values()].map(row => {
    let remainingPayments = row.payments;
    let outstanding = 0;
    let oldestDate = null;
    row.sales.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const sale of row.sales) {
      const applied = Math.min(sale.balance, remainingPayments);
      remainingPayments -= applied;
      const due = Math.max(0, sale.balance - applied);
      if (due > 0.009) {
        outstanding += due;
        if (!oldestDate) oldestDate = sale.date;
      }
    }
    return {
      ...row,
      outstanding: Math.round(outstanding * 100) / 100,
      oldestDate,
      age: daysOld(oldestDate)
    };
  }).filter(x => x.outstanding > 0.009);
}

function filterByDate(list, dateFilter) {
  if (!dateFilter || dateFilter === 'ALL') return list;
  return list.filter(x => x.date === dateFilter);
}

function getHomeSelectedDate() {
  const sel = $('homeDateSelect');
  return sel ? sel.value : today();
}

function getRangeLabel(dateFilter) {
  if (!dateFilter || dateFilter === 'ALL') return 'All History';
  if (dateFilter === today()) return `Today (${dateText(dateFilter)})`;
  if (dateFilter === yesterday()) return `Yesterday (${dateText(dateFilter)})`;
  return dateText(dateFilter);
}

/* ============================================================
   Render — Home
   ============================================================ */

function populateDateSelectors() {
  const datesSet = new Set([today(), yesterday()]);
  for (const s of state.sessions) if (s.date) datesSet.add(s.date);
  for (const s of state.sales) if (s.date) datesSet.add(s.date);
  for (const p of state.payments) if (p.date) datesSet.add(p.date);
  for (const e of state.expenses) if (e.date) datesSet.add(e.date);

  const sortedDates = [...datesSet].sort((a, b) => b.localeCompare(a));

  const buildOptions = (selectedVal) => {
    let html = `<option value="${today()}">Today (${shortDateText(today())})</option>`;
    html += `<option value="${yesterday()}">Yesterday (${shortDateText(yesterday())})</option>`;
    for (const d of sortedDates) {
      if (d === today() || d === yesterday()) continue;
      html += `<option value="${d}">${dateText(d)}</option>`;
    }
    html += `<option value="ALL">All History (All Days)</option>`;
    return html;
  };

  const homeSel = $('homeDateSelect');
  if (homeSel) {
    const prev = homeSel.value || today();
    homeSel.innerHTML = buildOptions(prev);
    homeSel.value = ([...homeSel.options].some(o => o.value === prev)) ? prev : today();
  }

  const histSel = $('historyRangeSelect');
  if (histSel) {
    const prev = histSel.value || 'ALL';
    histSel.innerHTML = `<option value="ALL">All History (All Days)</option>` + buildOptions('').replace(/^<option[^>]*>Today[^<]*<\/option>/, '');
    if (![...histSel.options].some(o => o.value === prev)) histSel.value = 'ALL';
    else histSel.value = prev;
  }

  const repSel = $('reportRangeSelect');
  if (repSel) {
    const prev = repSel.value || 'ALL';
    repSel.innerHTML = `<option value="ALL">All History (All Days)</option>` + buildOptions('');
    if (![...repSel.options].some(o => o.value === prev)) repSel.value = 'ALL';
    else repSel.value = prev;
  }
}

function renderHome() {
  const selectedDate = getHomeSelectedDate();
  const sales = filterByDate(state.sales, selectedDate);
  const payments = filterByDate(state.payments, selectedDate);
  const expenses = filterByDate(state.expenses, selectedDate);

  const value = sales.reduce((a, x) => a + Number(x.totalAmount || 0), 0);
  const cash =
    sales.reduce((a, x) => a + Number(x.cashAmount || 0), 0) +
    payments.reduce((a, x) => a + Number(x.amount || 0), 0);
  const credit = sales.reduce((a, x) => a + Number(x.creditAmount || 0), 0);
  const spend = expenses.reduce((a, x) => a + Number(x.amount || 0), 0);

  $('todaySales').textContent = money(value);
  $('todayPacks').textContent = `${sales.reduce((a, x) => a + Number(x.quantity || 0), 0)} packs`;
  $('todayCash').textContent = money(cash);
  $('todayCredit').textContent = money(credit);
  $('todayExpenses').textContent = money(spend);
  $('todayText').textContent = new Date().toLocaleDateString('en-PK', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
  });

  const rangeNote = $('selectedRangeNote');
  if (rangeNote) {
    rangeNote.textContent = `Currently viewing: ${getRangeLabel(selectedDate)}`;
  }

  const active = activeSession();
  $('dayState').textContent = active ? 'Day in progress' : 'Day not started';
  $('dayState').classList.toggle('active', !!active);
  $('startPanel').classList.toggle('hidden', !!active);
  $('endDayBtn').disabled = !active;
  $('endDayBtn').style.opacity = active ? 1 : 0.45;
  $('alertDaysLabel').textContent = state.settings.creditDays;

  const reopenBtn = $('reopenDayBtn');
  if (reopenBtn) {
    reopenBtn.classList.toggle('hidden', !(state.lastClosedSessionId && !active));
  }

  // Home Orders (due today/overdue)
  const t = today();
  const dueOrders = state.orders
    .filter(o => o.status === 'pending' && o.dueDate <= t)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const ordersEl = $('homeOrdersList');
  if (ordersEl) {
    ordersEl.innerHTML = dueOrders.length
      ? dueOrders.map(o => `
        <div class="list-row alert" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
          <div style="flex:1">
            <b>${escapeHtml(o.shopName)}</b>
            <small>Due ${shortDateText(o.dueDate)} · ${o.quantity || 0} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small>
            ${o.note ? `<small>📝 ${escapeHtml(o.note)}</small>` : ''}
          </div>
          <span class="tag red">DETAIL →</span>
        </div>`).join('')
      : '<div class="empty-state">No pending future orders due today.</div>';
  }

  // Sales Log
  const logTitle = $('homeSalesLogTitle');
  if (logTitle) {
    logTitle.textContent = selectedDate === 'ALL' ? 'Sales Log (All History)' : `Sales Log — ${shortDateText(selectedDate)}`;
  }

  const listContainer = $('todaySalesList');
  if (sales.length === 0) {
    listContainer.innerHTML = '<div class="empty-state">No sales in this range.</div>';
  } else {
    const sortedSales = [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    listContainer.innerHTML = sortedSales.map(s => {
      const hasLoc = s.latitude ? '📍' : '';
      const type = s.paymentType === 'cash' ? 'tag green'
        : (s.paymentType === 'credit' ? 'tag red' : 'tag');
      const typeTxt = s.paymentType === 'cash' ? 'CASH'
        : (s.paymentType === 'credit' ? 'CREDIT' : 'PARTIAL');
      return `
      <div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;">
        <div style="flex:1">
          <b>${escapeHtml(s.shopName)}</b>
          <small>${s.date !== today() ? dateText(s.date) + ' · ' : ''}${s.quantity} packs · ${timeText(s.createdAt)} ${hasLoc}</small>
        </div>
        <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
          <strong>${money(s.totalAmount)}</strong>
          <div style="display:flex; gap:5px; align-items:center;">
            <span class="${type}" style="font-size:7px">${typeTxt}</span>
            <button onclick="event.stopPropagation();window.editSale('${s.id}')" style="background:none; border:none; color:var(--teal); font-size:10px; font-weight:bold; cursor:pointer; padding:2px;">EDIT</button>
            <button onclick="event.stopPropagation();window.deleteSale('${s.id}')" style="background:none; border:none; color:var(--red); font-size:10px; font-weight:bold; cursor:pointer; padding:2px;">DEL</button>
          </div>
        </div>
      </div>`;
    }).join('');
  }

  // Collections & Expenses on Home
  const homeColl = $('homeCollectionsList');
  if (homeColl) {
    const sortedPay = [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    homeColl.innerHTML = sortedPay.length
      ? sortedPay.map(p => `
        <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
          <div><b>💵 ${escapeHtml(p.shopName)}</b><small>${p.date !== today() ? dateText(p.date) + ' · ' : ''}${timeText(p.createdAt)}</small></div>
          <div style="display:flex; align-items:center; gap:6px;">
            <strong>${money(p.amount)}</strong>
            <span class="tag green">VIEW</span>
          </div>
        </div>`).join('')
      : '<div class="empty-state">No collections in this range.</div>';
  }

  const homeExp = $('homeExpensesList');
  if (homeExp) {
    const sortedExp = [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    homeExp.innerHTML = sortedExp.length
      ? sortedExp.map(x => `
        <div class="list-row" onclick="window.openExpenseDetail('${x.id}')" style="cursor:pointer;">
          <div><b>➖ ${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || 'No description')} · ${x.date !== today() ? dateText(x.date) + ' · ' : ''}${timeText(x.createdAt)}</small></div>
          <strong>${money(x.amount)}</strong>
        </div>`).join('')
      : '<div class="empty-state">No expenses in this range.</div>';
  }

  // Credit reminders (always current outstanding)
  const alerts = balances().filter(x => x.age >= Number(state.settings.creditDays || 6));
  $('homeOverdue').innerHTML = alerts.length
    ? alerts.map(x => `
      <div class="list-row alert" onclick="window.openShopDetail('${x.shopId || ''}','${escapeHtml(x.shopName)}')" style="cursor:pointer;">
        <div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · oldest due ${shortDateText(x.oldestDate)}</small></div>
        <strong>${money(x.outstanding)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No overdue balances at the moment.</div>';
}

/* ============================================================
   Detail Views — Sale, Order, Payment, Expense, Shop
   ============================================================ */

window.openSaleDetail = function (id) {
  const sale = state.sales.find(x => x.id === id);
  if (!sale) return toast('Sale not found', true);
  currentDetailSaleId = id;

  $('detailShopName').textContent = sale.shopName || 'Shop';

  const shopObj = findShopObj(sale.shopId, sale.shopName);
  const mapsUrl = mapsLinkFor(sale.latitude, sale.longitude);

  $('saleDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Date &amp; Time</small><b>${dateText(sale.date)} · ${timeText(sale.createdAt)}</b></div>
      <div><small>Product</small><b>${escapeHtml(sale.productName || state.settings.productName)}</b></div>
      <div><small>Packs</small><b>${sale.quantity} packs</b></div>
      <div><small>Rate</small><b>${money(sale.unitPrice)}</b></div>
      <div><small>Total</small><b>${money(sale.totalAmount)}</b></div>
      <div><small>Payment Type</small><b>${(sale.paymentType || '').toUpperCase()}</b></div>
      <div><small>Cash received</small><b>${money(sale.cashAmount)}</b></div>
      <div><small>Udhaar / Credit</small><b style="color:${Number(sale.creditAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(sale.creditAmount)}</b></div>
      ${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}
    </div>
    ${sale.note ? `<p class="tiny-note" style="margin-top:10px"><b>Note:</b> ${escapeHtml(sale.note)}</p>` : ''}
  `;

  $('detailLocationCard').innerHTML = sale.latitude && sale.longitude
    ? `
      <div class="surface-heading"><h2>Shop Location</h2></div>
      <p class="tiny-note" style="margin-bottom:10px; font-family:monospace;">
        ${Number(sale.latitude).toFixed(5)}, ${Number(sale.longitude).toFixed(5)}
        ${sale.accuracy ? `(±${Math.round(sale.accuracy)} m)` : ''}
      </p>
      <a href="${mapsUrl}" target="_blank" rel="noopener" class="primary-btn" style="display:block; text-align:center; text-decoration:none; margin-bottom:8px;">
        📍 Open Shop Location in Google Maps
      </a>
      <button type="button" class="outline-btn" style="width:100%" onclick="window.refreshSaleLocation()">Update GPS Location</button>
    `
    : `
      <div class="surface-heading"><h2>Shop Location</h2></div>
      <p class="tiny-note" style="margin-bottom:10px">Is sale ke liye GPS save nahi hai.</p>
      <button type="button" class="primary-btn" onclick="window.refreshSaleLocation()">⌖ Capture Location Now</button>
    `;

  showScreen('sale-detail');
};

window.refreshSaleLocation = function () {
  const sale = state.sales.find(x => x.id === currentDetailSaleId);
  if (!sale) return;
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  toast('Getting GPS location…');
  navigator.geolocation.getCurrentPosition(
    async pos => {
      sale.latitude = pos.coords.latitude;
      sale.longitude = pos.coords.longitude;
      sale.accuracy = pos.coords.accuracy;
      if (await saveState()) {
        toast('Location saved for this sale.');
        window.openSaleDetail(sale.id);
        renderHome();
      }
    },
    err => toast(err.message || 'Could not capture GPS.', true),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
};

/* ---------- Order Detail ---------- */

window.openOrderDetail = function (id) {
  const order = state.orders.find(x => x.id === id);
  if (!order) return toast('Order not found', true);
  currentDetailOrderId = id;

  $('orderDetailShopName').textContent = order.shopName || 'Shop';
  const shopObj = findShopObj(order.shopId, order.shopName);
  const mapsUrl = mapsLinkFor(order.latitude, order.longitude);
  const total = Number(order.totalAmount || (Number(order.quantity || 0) * Number(order.unitPrice || 0)));

  $('orderDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Status</small><b>${(order.status || 'pending').toUpperCase()}</b></div>
      <div><small>Due / Delivery Date</small><b>${dateText(order.dueDate)}</b></div>
      <div><small>Packs</small><b>${order.quantity} packs</b></div>
      <div><small>Agreed Rate</small><b>${money(order.unitPrice)}</b></div>
      <div><small>Order Total</small><b>${money(total)}</b></div>
      <div><small>Created</small><b>${timeText(order.createdAt)}</b></div>
      ${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}
    </div>
    ${order.note ? `<p class="tiny-note" style="margin-top:10px"><b>Note:</b> ${escapeHtml(order.note)}</p>` : ''}
  `;

  $('orderDetailLocationCard').innerHTML = order.latitude && order.longitude
    ? `
      <div class="surface-heading"><h2>Shop Location</h2></div>
      <p class="tiny-note" style="margin-bottom:10px; font-family:monospace;">
        ${Number(order.latitude).toFixed(5)}, ${Number(order.longitude).toFixed(5)}
        ${order.accuracy ? `(±${Math.round(order.accuracy)} m)` : ''}
      </p>
      <a href="${mapsUrl}" target="_blank" rel="noopener" class="primary-btn" style="display:block; text-align:center; text-decoration:none; margin-bottom:8px;">
        📍 Open Shop Location in Google Maps
      </a>
      <button type="button" class="outline-btn" style="width:100%" onclick="window.refreshOrderLocation()">Update GPS Location</button>
    `
    : `
      <div class="surface-heading"><h2>Shop Location</h2></div>
      <p class="tiny-note" style="margin-bottom:10px">Is order ke liye GPS save nahi hai.</p>
      <button type="button" class="primary-btn" onclick="window.refreshOrderLocation()">⌖ Capture Location Now</button>
    `;

  const deliverBtn = $('orderDetailDeliverBtn');
  deliverBtn.style.display = order.status === 'pending' ? 'block' : 'none';
  const doneBtn = $('orderDetailDoneBtn');
  doneBtn.style.display = order.status === 'pending' ? 'block' : 'none';

  showScreen('order-detail');
};

window.refreshOrderLocation = function () {
  const order = state.orders.find(x => x.id === currentDetailOrderId);
  if (!order) return;
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  toast('Getting GPS location…');
  navigator.geolocation.getCurrentPosition(
    async pos => {
      order.latitude = pos.coords.latitude;
      order.longitude = pos.coords.longitude;
      order.accuracy = pos.coords.accuracy;
      if (await saveState()) {
        toast('Location saved for this order.');
        window.openOrderDetail(order.id);
        renderOrders();
        renderHome();
      }
    },
    err => toast(err.message || 'Could not capture GPS.', true),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
};

/* ---------- Payment Detail ---------- */

window.openPaymentDetail = function (id) {
  const p = state.payments.find(x => x.id === id);
  if (!p) return toast('Payment not found', true);
  currentDetailPaymentId = id;
  $('paymentDetailShop').textContent = p.shopName || 'Shop';
  const shopObj = findShopObj(p.shopId, p.shopName);
  $('paymentDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Amount</small><b>${money(p.amount)}</b></div>
      <div><small>Date &amp; Time</small><b>${dateText(p.date)} · ${timeText(p.createdAt)}</b></div>
      <div><small>Note</small><b>${escapeHtml(p.note || 'Payment received')}</b></div>
      ${shopObj?.meta ? `<div><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}
    </div>
  `;
  showScreen('payment-detail');
};

/* ---------- Expense Detail ---------- */

window.openExpenseDetail = function (id) {
  const x = state.expenses.find(e => e.id === id);
  if (!x) return toast('Expense not found', true);
  currentDetailExpenseId = id;
  $('expenseDetailTitle').textContent = x.category || 'Expense';
  $('expenseDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Category</small><b>${escapeHtml(x.category)}</b></div>
      <div><small>Amount</small><b>${money(x.amount)}</b></div>
      <div><small>Date &amp; Time</small><b>${dateText(x.date)} · ${timeText(x.createdAt)}</b></div>
      <div><small>Description</small><b>${escapeHtml(x.description || '—')}</b></div>
    </div>
  `;
  showScreen('expense-detail');
};

/* ---------- Shop Detail ---------- */

window.openShopDetail = function (shopId, shopName) {
  const shopObj = findShopObj(shopId, shopName);
  currentDetailShopId = shopObj ? shopObj.id : null;

  const cleanShopName = shopObj ? shopObj.name : cleanName(shopName);
  $('shopDetailName').textContent = cleanShopName;

  const bal = balances().find(b =>
    (shopObj && b.shopId === shopObj.id) ||
    cleanName(b.shopName).toLowerCase() === cleanShopName.toLowerCase()
  );

  const sales = state.sales.filter(s =>
    (shopObj && s.shopId === shopObj.id) || cleanName(s.shopName).toLowerCase() === cleanShopName.toLowerCase()
  ).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const payments = state.payments.filter(p =>
    (shopObj && p.shopId === shopObj.id) || cleanName(p.shopName).toLowerCase() === cleanShopName.toLowerCase()
  ).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const orders = state.orders.filter(o =>
    (shopObj && o.shopId === shopObj.id) || cleanName(o.shopName).toLowerCase() === cleanShopName.toLowerCase()
  ).sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)));

  const totalSales = sales.reduce((a, s) => a + Number(s.totalAmount || 0), 0);
  const totalPacks = sales.reduce((a, s) => a + Number(s.quantity || 0), 0);
  const lastLocSale = sales.find(s => s.latitude && s.longitude);

  $('shopDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Meta / Area</small><b>${escapeHtml(shopObj?.meta || '—')}</b></div>
      <div><small>Outstanding Udhaar</small><b style="color:${bal ? 'var(--red)' : 'var(--green)'}">${money(bal?.outstanding || 0)}</b></div>
      <div><small>Total Sales</small><b>${money(totalSales)}</b></div>
      <div><small>Total Packs</small><b>${totalPacks} packs</b></div>
    </div>
    ${lastLocSale ? `
      <div style="margin-top:10px;">
        <a href="${mapsLinkFor(lastLocSale.latitude, lastLocSale.longitude)}" target="_blank" rel="noopener" class="primary-btn" style="display:block; text-align:center; text-decoration:none;">
          📍 Open Shop Location in Google Maps
        </a>
      </div>` : ''}
  `;

  $('shopDetailSales').innerHTML = sales.length
    ? sales.map(s => `
      <div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;">
        <div><b>${dateText(s.date)}</b><small>${s.quantity} packs @ ${money(s.unitPrice)} ${s.latitude ? '📍' : ''}</small></div>
        <strong>${money(s.totalAmount)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No sales yet.</div>';

  $('shopDetailPayments').innerHTML = payments.length
    ? payments.map(p => `
      <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
        <div><b>${dateText(p.date)}</b><small>${timeText(p.createdAt)}</small></div>
        <strong>${money(p.amount)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No collections yet.</div>';

  $('shopDetailOrders').innerHTML = orders.length
    ? orders.map(o => `
      <div class="list-row" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
        <div><b>Due ${dateText(o.dueDate)}</b><small>${o.quantity} packs @ ${money(o.unitPrice)} · ${(o.status || '').toUpperCase()}</small></div>
        <span class="tag ${o.status === 'done' ? 'green' : 'red'}">${o.status === 'done' ? 'DONE' : 'PENDING'}</span>
      </div>`).join('')
    : '<div class="empty-state">No orders yet.</div>';

  const editBtn = $('shopDetailEditBtn');
  if (shopObj) {
    editBtn.style.display = 'block';
    editBtn.onclick = () => window.editShopName(shopObj.id);
  } else {
    editBtn.style.display = 'none';
  }

  showScreen('shop-detail');
};

/* ============================================================
   Render — Orders
   ============================================================ */

function renderOrders() {
  const all = state.orders || [];
  const t = today();

  const due = all.filter(o => o.status === 'pending' && o.dueDate <= t)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const upcoming = all.filter(o => o.status === 'pending' && o.dueDate > t)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const done = all.filter(o => o.status !== 'pending')
    .sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate))).slice(0, 30);

  const orderRow = (o, isDone = false) => `
    <div class="list-row ${!isDone && o.dueDate <= t ? 'alert' : ''}" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
      <div style="flex:1">
        <b>${escapeHtml(o.shopName)}</b>
        <small>Due ${shortDateText(o.dueDate)} · ${o.quantity || 0} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small>
        ${o.note ? `<small>📝 ${escapeHtml(o.note)}</small>` : ''}
      </div>
      <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
        <span class="tag ${isDone ? 'green' : (o.dueDate <= t ? 'red' : '')}">${isDone ? 'DONE' : (o.dueDate <= t ? 'DUE' : 'VIEW')}</span>
      </div>
    </div>
  `;

  $('ordersDueList').innerHTML = due.length
    ? due.map(o => orderRow(o, false)).join('')
    : '<div class="empty-state">No orders due today or overdue.</div>';

  $('ordersUpcomingList').innerHTML = upcoming.length
    ? upcoming.map(o => orderRow(o, false)).join('')
    : '<div class="empty-state">No upcoming orders.</div>';

  $('ordersDoneList').innerHTML = done.length
    ? done.map(o => orderRow(o, true)).join('')
    : '<div class="empty-state">No completed orders yet.</div>';

  const dl = $('shopListOrders');
  if (dl) {
    dl.innerHTML = state.shops
      .map(s => `<option value="${escapeHtml(s.name)}"></option>`)
      .join('');
  }
}

window.openOrderInSale = function (orderId) {
  const order = state.orders.find(x => x.id === orderId);
  if (!order) return toast('Order not found', true);
  if (!requireDay()) return;

  resetSaleForm();
  $('shopName').value = order.shopName;
  $('saleQty').value = order.quantity || 1;
  $('saleRate').value = order.unitPrice || state.settings.defaultRate;
  $('saleNote').value = order.note ? `Order (${order.dueDate}): ${order.note}` : `Order (${order.dueDate})`;
  $('convertingOrderId').value = order.id;
  receivedManually = false;

  if (order.latitude && order.longitude) {
    showLocation(order.latitude, order.longitude, order.accuracy || 0);
  } else {
    clearLocation();
  }

  updateSaleTotal();

  const banner = $('convertingOrderBanner');
  if (banner) {
    banner.textContent = `Delivering saved order for ${order.shopName} (due ${dateText(order.dueDate)})`;
    banner.classList.remove('hidden');
  }

  $('saleFormTitle').textContent = 'Deliver Order';
  showScreen('sale');
};

window.markOrderDone = async function (id) {
  const o = state.orders.find(x => x.id === id);
  if (!o) return;
  o.status = 'done';
  o.completedAt = new Date().toISOString();
  if (await saveState()) {
    toast('Order marked done.');
    renderOrders();
    renderHome();
    if (currentDetailOrderId === id) window.openOrderDetail(id);
  }
};

window.deleteOrder = async function (id) {
  const o = state.orders.find(x => x.id === id);
  if (!o) return;
  if (!confirm(`Delete reminder for ${o.shopName}?`)) return;
  state.orders = state.orders.filter(x => x.id !== id);
  if (await saveState()) {
    toast('Order reminder deleted.');
    renderOrders();
    renderHome();
    if (currentDetailOrderId === id) showScreen('orders');
  }
};

/* ============================================================
   Render — Credit / Udhaar
   ============================================================ */

function renderCredit() {
  const rows = balances().sort((a, b) => b.outstanding - a.outstanding);
  const total = rows.reduce((a, x) => a + x.outstanding, 0);
  const threshold = Number(state.settings.creditDays || 6);
  const overdue = rows.filter(x => x.age >= threshold);

  $('totalOutstanding').textContent = money(total);
  $('overdueCount').textContent = `${overdue.length} overdue accounts`;

  $('creditList').innerHTML = rows.length
    ? rows.map(x => `
      <div class="list-row ${x.age >= threshold ? 'alert' : ''}" onclick="window.openShopDetail('${x.shopId || ''}','${escapeHtml(x.shopName)}')" style="cursor:pointer;">
        <div>
          <b>${escapeHtml(x.shopName)}</b>
          <small>${money(x.outstanding)} · oldest ${shortDateText(x.oldestDate)} · ${x.age} days</small>
        </div>
        <span class="tag ${x.age >= threshold ? 'red' : 'green'}">${x.age >= threshold ? 'OVERDUE' : 'OPEN'}</span>
      </div>`).join('')
    : '<div class="empty-state">No customer credit outstanding.</div>';

  const collections = [...state.payments]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 50);

  const collEl = $('todayCollectionsList');
  if (collEl) {
    collEl.innerHTML = collections.length
      ? collections.map(p => `
        <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
          <div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)} · ${timeText(p.createdAt)}</small></div>
          <div style="display:flex; align-items:center; gap:6px;">
            <strong>${money(p.amount)}</strong>
            <span class="tag green">VIEW</span>
          </div>
        </div>`).join('')
      : '<div class="empty-state">No collections.</div>';
  }

  renderShopInputs();
}

/* ============================================================
   Render — Expenses
   ============================================================ */

function renderExpenses() {
  const selectedDate = getHomeSelectedDate();
  const rows = filterByDate(state.expenses, selectedDate).slice().reverse();
  const title = $('expenseListTitle');
  if (title) {
    title.textContent = selectedDate === 'ALL' ? 'All Expenses' : `Expenses — ${shortDateText(selectedDate)}`;
  }
  $('expenseList').innerHTML = rows.length
    ? rows.map(x => `
      <div class="list-row" onclick="window.openExpenseDetail('${x.id}')" style="cursor:pointer;">
        <div><b>${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || 'No description')} · ${dateText(x.date)}</small></div>
        <div style="display:flex; align-items:center; gap:6px;">
          <strong>${money(x.amount)}</strong>
          <button onclick="event.stopPropagation();window.deleteExpense('${x.id}')" style="background:none; border:none; color:var(--red); font-size:10px; font-weight:bold; cursor:pointer; padding:2px;">DEL</button>
        </div>
      </div>`).join('')
    : '<div class="empty-state">No expenses recorded.</div>';
}

/* ============================================================
   Render — Shops
   ============================================================ */

function renderShops() {
  const rows = state.shops.slice().sort((a, b) => a.name.localeCompare(b.name));
  const bals = balances();
  $('shopDirectory').innerHTML = rows.length
    ? rows.map(x => {
        const bal = bals.find(y => y.shopId === x.id);
        return `
        <div class="list-row" onclick="window.openShopDetail('${x.id}','${escapeHtml(x.name)}')" style="cursor:pointer;">
          <div style="flex:1">
            <b>${escapeHtml(x.name)}</b>
            <small>${escapeHtml(x.meta || 'Customer')}</small>
          </div>
          <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
            <strong>${money(bal?.outstanding || 0)}</strong>
            <div style="display:flex; gap:6px;">
              <button onclick="event.stopPropagation();window.editShopName('${x.id}')" style="background:none; border:none; color:var(--teal); font-size:10px; font-weight:bold; cursor:pointer;">EDIT</button>
            </div>
          </div>
        </div>`;
      }).join('')
    : '<div class="empty-state">No shops saved yet.</div>';
}

window.editShopName = async function (shopId) {
  const shop = state.shops.find(x => x.id === shopId);
  if (!shop) return;
  const newName = prompt('Shop name (fix spelling / clean name):', shop.name);
  if (newName === null) return;
  const newMeta = prompt('Meta (area / owner / phone):', shop.meta || '');
  if (newMeta === null) return;

  try {
    renameShopCascade(shopId, newName, newMeta);
    if (await saveState()) {
      toast('Shop updated everywhere.');
      renderShops();
      renderShopInputs();
      renderHome();
      renderCredit();
      renderOrders();
      if (currentDetailShopId === shopId) window.openShopDetail(shopId, shop.name);
    }
  } catch (err) {
    toast(err.message, true);
  }
};

/* ============================================================
   Render — Full History Screen
   ============================================================ */

function renderHistoryScreen() {
  populateDateSelectors();
  const sel = $('historyRangeSelect');
  const range = sel ? sel.value : 'ALL';

  const sales = filterByDate(state.sales, range);
  const payments = filterByDate(state.payments, range);
  const expenses = filterByDate(state.expenses, range);
  const orders = state.orders.filter(o => {
    if (range === 'ALL') return true;
    return o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range);
  });

  const sumBox = $('historySummaryBox');
  if (sumBox) {
    const totalSales = sales.reduce((a, s) => a + Number(s.totalAmount || 0), 0);
    const totalPacks = sales.reduce((a, s) => a + Number(s.quantity || 0), 0);
    const totalColl = payments.reduce((a, p) => a + Number(p.amount || 0), 0);
    const totalExp = expenses.reduce((a, e) => a + Number(e.amount || 0), 0);
    sumBox.innerHTML = [
      ['Sales', money(totalSales)],
      ['Packs', totalPacks],
      ['Collections', money(totalColl)],
      ['Expenses', money(totalExp)]
    ].map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
  }

  $('historySalesList').innerHTML = sales.length
    ? [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(s => `
      <div class="list-row" onclick="window.openSaleDetail('${s.id}')" style="cursor:pointer;">
        <div><b>${escapeHtml(s.shopName)}</b><small>${dateText(s.date)} · ${s.quantity} packs ${s.latitude ? '📍' : ''}</small></div>
        <strong>${money(s.totalAmount)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No sales.</div>';

  $('historyPaymentsList').innerHTML = payments.length
    ? [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(p => `
      <div class="list-row" onclick="window.openPaymentDetail('${p.id}')" style="cursor:pointer;">
        <div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)} · ${timeText(p.createdAt)}</small></div>
        <strong>${money(p.amount)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No collections.</div>';

  $('historyExpensesList').innerHTML = expenses.length
    ? [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(e => `
      <div class="list-row" onclick="window.openExpenseDetail('${e.id}')" style="cursor:pointer;">
        <div><b>${escapeHtml(e.category)}</b><small>${escapeHtml(e.description || '')} · ${dateText(e.date)}</small></div>
        <strong>${money(e.amount)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No expenses.</div>';

  $('historyOrdersList').innerHTML = orders.length
    ? orders.map(o => `
      <div class="list-row" onclick="window.openOrderDetail('${o.id}')" style="cursor:pointer;">
        <div><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${o.quantity} packs ${o.latitude ? '📍' : ''}</small></div>
        <span class="tag ${o.status === 'done' ? 'green' : 'red'}">${(o.status || 'pending').toUpperCase()}</span>
      </div>`).join('')
    : '<div class="empty-state">No orders.</div>';
}

/* ============================================================
   Render — Settings
   ============================================================ */

function renderSettings() {
  $('defaultRate').value = state.settings.defaultRate;
  $('creditDays').value = state.settings.creditDays;
  $('deviceName').value = state.settings.deviceName;
  $('productName').value = state.settings.productName;
}

/* ============================================================
   Shop autocomplete + collection dropdown
   ============================================================ */

function renderShopInputs() {
  const list = state.shops
    .map(s => `<option value="${escapeHtml(s.name)}"></option>`)
    .join('');
  const shopListEl = $('shopList');
  if (shopListEl) shopListEl.innerHTML = list;

  const collEl = $('collectionShop');
  if (collEl) {
    const prev = collEl.value;
    collEl.innerHTML = '<option value="">Select customer</option>' +
      balances().map(x =>
        `<option value="${escapeHtml(x.shopId || x.shopName)}">${escapeHtml(x.shopName)} · ${money(x.outstanding)}</option>`
      ).join('');
    if (prev && [...collEl.options].some(o => o.value === prev)) collEl.value = prev;
  }
}

/* ============================================================
   Screen switching
   ============================================================ */

function showScreen(name) {
  document.querySelectorAll('.screen').forEach(x =>
    x.classList.toggle('active', x.id === `screen-${name}`));
  document.querySelectorAll('.bottom-nav button').forEach(x =>
    x.classList.toggle('active', x.dataset.screen === name || (name === 'settings' && x.dataset.screen === 'home')));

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

document.addEventListener('click', e => {
  const b = e.target.closest('[data-screen]');
  if (b) showScreen(b.dataset.screen);
});

$('openSettingsBtn')?.addEventListener('click', () => showScreen('settings'));
$('openHistoryBtn')?.addEventListener('click', () => showScreen('history'));

/* ============================================================
   Sale form — totals, reset, location
   ============================================================ */

function updateSaleTotal() {
  const qty = Math.max(0, Number($('saleQty').value || 0));
  const rate = Math.max(0, Number($('saleRate').value || 0));
  const total = qty * rate;
  $('saleTotal').textContent = money(total);

  if (!receivedManually) $('amountReceived').value = total.toFixed(2);

  const paid = Math.min(total, Math.max(0, Number($('amountReceived').value || 0)));
  const due = total - paid;
  $('paymentHint').textContent = due > 0
    ? `Balance will be added to Udhaar: ${money(due)}`
    : 'Fully paid sale';
  $('paymentHint').classList.toggle('due', due > 0);
}

$('saleQty').addEventListener('input', updateSaleTotal);
$('saleRate').addEventListener('input', updateSaleTotal);
$('amountReceived').addEventListener('input', () => {
  receivedManually = true;
  updateSaleTotal();
});

function clearLocation() {
  $('gpsLat').value = '';
  $('gpsLng').value = '';
  $('gpsAccuracy').value = '';
  $('locationStatus').textContent = 'Optional. Capture GPS when available.';
  $('locationCoords').style.display = 'none';
  const mapLink = $('locationMapLink');
  if (mapLink) mapLink.style.display = 'none';
  $('locationBox').style.borderColor = 'var(--line)';
  $('locationBox').style.background = '';
}

function showLocation(lat, lng, acc) {
  $('gpsLat').value = lat;
  $('gpsLng').value = lng;
  $('gpsAccuracy').value = acc;
  $('locationStatus').textContent = `Location saved · accuracy ${Math.round(acc || 0)} m`;
  $('locationCoords').style.display = 'block';
  $('locationCoords').textContent = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  const mapLink = $('locationMapLink');
  if (mapLink) {
    mapLink.style.display = 'inline-block';
    mapLink.href = mapsLinkFor(lat, lng);
  }
  $('locationBox').style.borderColor = 'var(--teal)';
  $('locationBox').style.background = '#f0fdfa';
}

function clearOrderLocation() {
  $('orderGpsLat').value = '';
  $('orderGpsLng').value = '';
  $('orderGpsAccuracy').value = '';
  $('orderLocationStatus').textContent = 'Optional. Capture shop GPS for delivery.';
  $('orderLocationCoords').style.display = 'none';
  const mapLink = $('orderLocationMapLink');
  if (mapLink) mapLink.style.display = 'none';
  $('orderLocationBox').style.borderColor = 'var(--line)';
  $('orderLocationBox').style.background = '';
}

function showOrderLocation(lat, lng, acc) {
  $('orderGpsLat').value = lat;
  $('orderGpsLng').value = lng;
  $('orderGpsAccuracy').value = acc;
  $('orderLocationStatus').textContent = `Location saved · accuracy ${Math.round(acc || 0)} m`;
  $('orderLocationCoords').style.display = 'block';
  $('orderLocationCoords').textContent = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  const mapLink = $('orderLocationMapLink');
  if (mapLink) {
    mapLink.style.display = 'inline-block';
    mapLink.href = mapsLinkFor(lat, lng);
  }
  $('orderLocationBox').style.borderColor = 'var(--teal)';
  $('orderLocationBox').style.background = '#f0fdfa';
}

function resetSaleForm() {
  $('saleForm').reset();
  $('editSaleId').value = '';
  $('convertingOrderId').value = '';
  $('saleFormTitle').textContent = 'New sale';
  $('saveSaleBtn').textContent = 'Save sale';
  $('cancelEditBtn').classList.add('hidden');
  const banner = $('convertingOrderBanner');
  if (banner) banner.classList.add('hidden');
  receivedManually = false;
  clearLocation();
  $('saleRate').value = state.settings.defaultRate;
  $('amountReceived').value = state.settings.defaultRate;
  updateSaleTotal();
}

/* ============================================================
   Global actions
   ============================================================ */

window.editSale = function (id) {
  const sale = state.sales.find(x => x.id === id);
  if (!sale) return toast('Sale not found', true);

  $('editSaleId').value = sale.id;
  $('convertingOrderId').value = '';
  $('shopName').value = sale.shopName;
  $('saleQty').value = sale.quantity;
  $('saleRate').value = sale.unitPrice;
  $('amountReceived').value = sale.cashAmount;
  $('saleNote').value = sale.note || '';

  if (sale.latitude) {
    showLocation(sale.latitude, sale.longitude, sale.accuracy || 0);
  } else {
    clearLocation();
  }

  $('saleFormTitle').textContent = 'Edit Sale';
  $('saveSaleBtn').textContent = 'Update Sale';
  $('cancelEditBtn').classList.remove('hidden');
  receivedManually = true;
  updateSaleTotal();
  showScreen('sale');
};

window.deleteSale = async function (id) {
  const sale = state.sales.find(x => x.id === id);
  if (!sale) return toast('Sale not found', true);
  if (!confirm(`Delete sale to ${sale.shopName} for ${money(sale.totalAmount)}?`)) return;
  state.sales = state.sales.filter(x => x.id !== id);
  if (await saveState()) {
    toast('Sale deleted.');
    renderHome();
    renderCredit();
    if (currentDetailSaleId === id) showScreen('home');
  }
};

window.deletePayment = async function (id) {
  const payment = state.payments.find(x => x.id === id);
  if (!payment) return toast('Payment not found', true);
  if (!confirm(`Delete payment of ${money(payment.amount)} from ${payment.shopName}?`)) return;
  state.payments = state.payments.filter(x => x.id !== id);
  if (await saveState()) {
    toast('Payment deleted.');
    renderCredit();
    renderHome();
    if (currentDetailPaymentId === id) showScreen('credit');
  }
};

window.deleteExpense = async function (id) {
  const expense = state.expenses.find(x => x.id === id);
  if (!expense) return toast('Expense not found', true);
  if (!confirm(`Delete expense "${expense.category}" for ${money(expense.amount)}?`)) return;
  state.expenses = state.expenses.filter(x => x.id !== id);
  if (await saveState()) {
    toast('Expense deleted.');
    renderExpenses();
    renderHome();
    if (currentDetailExpenseId === id) showScreen('expense');
  }
};

/* Detail screen delete button hooks */
$('detailEditBtn').addEventListener('click', () => {
  if (currentDetailSaleId) window.editSale(currentDetailSaleId);
});
$('detailDeleteBtn').addEventListener('click', () => {
  if (currentDetailSaleId) window.deleteSale(currentDetailSaleId);
});
$('paymentDetailDeleteBtn').addEventListener('click', () => {
  if (currentDetailPaymentId) window.deletePayment(currentDetailPaymentId);
});
$('expenseDetailDeleteBtn').addEventListener('click', () => {
  if (currentDetailExpenseId) window.deleteExpense(currentDetailExpenseId);
});

/* Order detail hooks */
$('orderDetailDeliverBtn').addEventListener('click', () => {
  if (currentDetailOrderId) window.openOrderInSale(currentDetailOrderId);
});
$('orderDetailDoneBtn').addEventListener('click', () => {
  if (currentDetailOrderId) window.markOrderDone(currentDetailOrderId);
});
$('orderDetailDeleteBtn').addEventListener('click', () => {
  if (currentDetailOrderId) window.deleteOrder(currentDetailOrderId);
});
$('orderDetailEditBtn').addEventListener('click', () => {
  const o = state.orders.find(x => x.id === currentDetailOrderId);
  if (!o) return;
  editingOrderId = o.id;
  $('orderShopName').value = o.shopName;
  $('orderDueDate').value = o.dueDate;
  $('orderQty').value = o.quantity;
  $('orderRate').value = o.unitPrice;
  $('orderNote').value = o.note || '';
  if (o.latitude && o.longitude) showOrderLocation(o.latitude, o.longitude, o.accuracy || 0);
  else clearOrderLocation();
  updateOrderTotalPreview();
  showScreen('orders');
  $('orderShopName').focus();
});

/* ============================================================
   Sale form submit
   ============================================================ */

$('saleForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!requireDay()) return;

  try {
    const shop = ensureShop($('shopName').value);
    const quantity = Math.floor(Number($('saleQty').value));
    const unitPrice = Number($('saleRate').value);

    if (!Number.isFinite(quantity) || quantity < 1) throw new Error('Enter a valid quantity.');
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) throw new Error('Enter a valid selling rate.');

    const totalAmount = Math.round(quantity * unitPrice * 100) / 100;
    const rawCash = Number($('amountReceived').value);
    const cashAmount = Math.min(totalAmount, Math.max(0, Number.isFinite(rawCash) ? rawCash : 0));

    const editId = $('editSaleId').value;
    const convertingOrderId = $('convertingOrderId').value;

    const saleData = {
      shopId: shop.id,
      shopName: shop.name,
      productName: state.settings.productName,
      quantity,
      unitPrice,
      totalAmount,
      cashAmount,
      creditAmount: Math.round((totalAmount - cashAmount) * 100) / 100,
      paymentType: cashAmount >= totalAmount ? 'cash' : (cashAmount <= 0 ? 'credit' : 'partial'),
      latitude: $('gpsLat').value ? Number($('gpsLat').value) : null,
      longitude: $('gpsLng').value ? Number($('gpsLng').value) : null,
      accuracy: $('gpsAccuracy').value ? Number($('gpsAccuracy').value) : null,
      note: $('saleNote').value.trim()
    };

    let savedSaleId = null;

    if (editId) {
      const idx = state.sales.findIndex(x => x.id === editId);
      if (idx > -1) {
        state.sales[idx] = { ...state.sales[idx], ...saleData };
        savedSaleId = state.sales[idx].id;
        toast('Sale updated successfully.');
      }
    } else {
      const sale = {
        id: makeId('sale'),
        date: today(),
        sessionId: activeSession().id,
        createdAt: new Date().toISOString(),
        ...saleData
      };
      state.sales.push(sale);
      savedSaleId = sale.id;
      toast('Sale saved on this phone.');
    }

    if (convertingOrderId) {
      const ord = state.orders.find(x => x.id === convertingOrderId);
      if (ord) {
        ord.status = 'done';
        ord.convertedSaleId = savedSaleId;
        ord.completedAt = new Date().toISOString();
        if (ord.latitude && !saleData.latitude) {
          // Keep order location on sale if sale didn't override
          const s = state.sales.find(x => x.id === savedSaleId);
          if (s) {
            s.latitude = ord.latitude;
            s.longitude = ord.longitude;
            s.accuracy = ord.accuracy;
          }
        }
      }
    }

    if (await saveState()) {
      renderShopInputs();
      renderOrders();
      showScreen('home');
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('cancelEditBtn').addEventListener('click', () => {
  resetSaleForm();
  showScreen('home');
});

$('backFromSaleBtn').addEventListener('click', () => {
  resetSaleForm();
  showScreen('home');
});

$('quickAddFutureFromSale').addEventListener('click', () => {
  const shopVal = $('shopName').value;
  if (!shopVal.trim()) return toast('Pehle shop ka naam likhein.', true);
  showScreen('orders');
  $('orderShopName').value = shopVal;
  $('orderDueDate').value = tomorrow();
  $('orderQty').value = $('saleQty').value || 1;
  $('orderRate').value = $('saleRate').value || state.settings.defaultRate;
  $('orderNote').value = $('saleNote').value || '';
  // Copy sale GPS if present
  if ($('gpsLat').value && $('gpsLng').value) {
    showOrderLocation(Number($('gpsLat').value), Number($('gpsLng').value), Number($('gpsAccuracy').value || 0));
  }
  updateOrderTotalPreview();
  $('orderShopName').focus();
});

/* ============================================================
   GPS capture — Sale & Order
   ============================================================ */

$('captureLocationBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS is not supported by this browser.', true);
  $('locationStatus').textContent = 'Requesting location permission…';
  navigator.geolocation.getCurrentPosition(
    pos => {
      showLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      toast('Shop location captured.');
    },
    err => {
      $('locationStatus').textContent = 'Location unavailable. You can still save the sale.';
      toast(err.message || 'Could not capture GPS.', true);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

$('captureOrderLocationBtn').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS is not supported by this browser.', true);
  $('orderLocationStatus').textContent = 'Requesting location permission…';
  navigator.geolocation.getCurrentPosition(
    pos => {
      showOrderLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      toast('Shop location captured for order.');
    },
    err => {
      $('orderLocationStatus').textContent = 'Location unavailable. You can still save order.';
      toast(err.message || 'Could not capture GPS.', true);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
});

/* ============================================================
   Order form preview + submit
   ============================================================ */

function updateOrderTotalPreview() {
  const qty = Math.max(0, Number($('orderQty')?.value || 0));
  const rate = Math.max(0, Number($('orderRate')?.value || 0));
  const el = $('orderTotalPreview');
  if (el) el.textContent = money(qty * rate);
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

    const orderPayload = {
      shopId: shop.id,
      shopName: shop.name,
      dueDate,
      quantity,
      unitPrice,
      totalAmount: Math.round(quantity * unitPrice * 100) / 100,
      note,
      latitude: $('orderGpsLat').value ? Number($('orderGpsLat').value) : null,
      longitude: $('orderGpsLng').value ? Number($('orderGpsLng').value) : null,
      accuracy: $('orderGpsAccuracy').value ? Number($('orderGpsAccuracy').value) : null
    };

    if (editingOrderId) {
      const idx = state.orders.findIndex(x => x.id === editingOrderId);
      if (idx > -1) {
        state.orders[idx] = { ...state.orders[idx], ...orderPayload };
        toast('Order updated.');
      }
      editingOrderId = null;
    } else {
      state.orders.push({
        id: makeId('order'),
        status: 'pending',
        createdAt: new Date().toISOString(),
        sessionId: activeSession()?.id || null,
        ...orderPayload
      });
      toast(`Order saved for ${shortDateText(dueDate)}.`);
    }

    if (await saveState()) {
      $('orderForm').reset();
      $('orderDueDate').value = tomorrow();
      $('orderRate').value = state.settings.defaultRate;
      clearOrderLocation();
      updateOrderTotalPreview();
      renderOrders();
      renderHome();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

/* ============================================================
   Collection, Expense, Shop, Settings forms
   ============================================================ */

$('collectionForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!requireDay()) return;
  try {
    const selected = $('collectionShop').value;
    const bal = balances().find(x => x.shopId === selected || x.shopName === selected);
    const amount = Number($('collectionAmount').value);
    if (!bal) throw new Error('Select a customer with an outstanding balance.');
    if (!Number.isFinite(amount) || amount <= 0 || amount > bal.outstanding + 0.01) {
      throw new Error(`Enter an amount up to ${money(bal.outstanding)}.`);
    }
    state.payments.push({
      id: makeId('payment'),
      date: today(),
      sessionId: activeSession().id,
      shopId: bal.shopId,
      shopName: bal.shopName,
      amount,
      note: 'Payment received',
      createdAt: new Date().toISOString()
    });
    if (await saveState()) {
      toast('Payment collection saved.');
      $('collectionForm').reset();
      renderCredit();
      renderHome();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('expenseForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!requireDay()) return;
  const amount = Number($('expenseAmount').value);
  if (!Number.isFinite(amount) || amount <= 0) return toast('Enter a valid amount.', true);
  state.expenses.push({
    id: makeId('expense'),
    date: today(),
    sessionId: activeSession().id,
    category: $('expenseCategory').value,
    amount,
    description: $('expenseDescription').value.trim(),
    createdAt: new Date().toISOString()
  });
  if (await saveState()) {
    toast('Expense saved.');
    $('expenseForm').reset();
    renderExpenses();
    renderHome();
  }
});

$('shopForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    ensureShop($('newShopName').value, $('newShopMeta').value.trim());
    if (await saveState()) {
      toast('Shop added to directory.');
      $('shopForm').reset();
      renderShops();
      renderShopInputs();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

$('settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const rate = Number($('defaultRate').value);
  const days = Math.floor(Number($('creditDays').value));
  if (!Number.isFinite(rate) || rate < 0) return toast('Enter a valid default rate.', true);
  if (!Number.isFinite(days) || days < 1) return toast('Credit days must be at least 1.', true);

  state.settings.defaultRate = rate;
  state.settings.creditDays = days;
  state.settings.deviceName = $('deviceName').value.trim() || 'Salesman Phone';
  state.settings.productName = $('productName').value.trim() || 'Wah Wah Nimko (Rs. 20 MRP)';

  if (await saveState()) {
    toast('Settings saved.');
    $('saleRate').value = state.settings.defaultRate;
    receivedManually = false;
    updateSaleTotal();
    renderHome();
  }
});

/* ============================================================
   Day sessions
   ============================================================ */

$('startDayBtn').addEventListener('click', async () => {
  if (activeSession()) return toast('Your day is already open.', true);
  const opening = Math.max(0, Number($('openingCash').value) || 0);
  state.activeSession = {
    id: makeId('day'),
    date: today(),
    openingCash: opening,
    startedAt: new Date().toISOString(),
    status: 'open'
  };
  state.sessions.push(state.activeSession);
  $('endSummary').classList.add('hidden');
  $('exportDayBtn').classList.add('hidden');
  if (await saveState()) {
    $('openingCash').value = '0';
    toast('Day started.');
    populateDateSelectors();
    renderHome();
  }
});

function sessionSummary(session) {
  const sales = state.sales.filter(x => x.sessionId === session.id);
  const payments = state.payments.filter(x => x.sessionId === session.id);
  const expenses = state.expenses.filter(x => x.sessionId === session.id);
  return {
    salesValue: sales.reduce((a, x) => a + Number(x.totalAmount || 0), 0),
    packs: sales.reduce((a, x) => a + Number(x.quantity || 0), 0),
    cashSales: sales.reduce((a, x) => a + Number(x.cashAmount || 0), 0),
    credit: sales.reduce((a, x) => a + Number(x.creditAmount || 0), 0),
    collections: payments.reduce((a, x) => a + Number(x.amount || 0), 0),
    expenses: expenses.reduce((a, x) => a + Number(x.amount || 0), 0),
    openingCash: Number(session.openingCash || 0)
  };
}

function summaryHtml(s) {
  const rows = [
    ['Sales value', money(s.salesValue)],
    ['Packs sold', s.packs],
    ['Cash sales', money(s.cashSales)],
    ['Credit created', money(s.credit)],
    ['Collections', money(s.collections)],
    ['Expenses', money(s.expenses)],
    ['Cash expected', money(s.openingCash + s.cashSales + s.collections - s.expenses)]
  ];
  return rows.map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
}

$('endDayBtn').addEventListener('click', async () => {
  const session = activeSession();
  if (!session) return toast('Start the day first.', true);
  if (!confirm('End this day? You can still export its data afterwards.')) return;

  const summary = sessionSummary(session);
  session.endedAt = new Date().toISOString();
  session.status = 'closed';
  session.summary = summary;
  state.lastClosedSessionId = session.id;
  state.activeSession = null;

  if (await saveState()) {
    renderHome();
    $('endSummary').classList.remove('hidden');
    $('endSummary').innerHTML = summaryHtml(summary);
    $('exportDayBtn').classList.remove('hidden');
    toast('Day closed. Export the file and send it to Malik.');
  }
});

$('reopenDayBtn')?.addEventListener('click', async () => {
  if (!state.lastClosedSessionId) return;
  const session = state.sessions.find(x => x.id === state.lastClosedSessionId);
  if (!session) return toast('No closed day found.', true);
  if (!confirm(`Reopen day ${session.date}? You can record more transactions.`)) return;

  session.status = 'open';
  session.endedAt = null;
  state.activeSession = session;

  if (await saveState()) {
    renderHome();
    $('endSummary').classList.add('hidden');
    $('exportDayBtn').classList.add('hidden');
    toast('Day reopened.');
  }
});

/* ============================================================
   Export helpers & datasets
   ============================================================ */

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadExport(payload, filename) {
  downloadBlob(JSON.stringify(payload, null, 2), filename, 'application/json');
}

function buildExport(session) {
  const sales = state.sales.filter(x => !session || x.sessionId === session.id);
  const payments = state.payments.filter(x => !session || x.sessionId === session.id);
  const expenses = state.expenses.filter(x => !session || x.sessionId === session.id);
  const orders = state.orders.filter(x => !session || x.sessionId === session.id);
  const shopIds = new Set([
    ...sales.map(x => x.shopId),
    ...payments.map(x => x.shopId),
    ...orders.map(x => x.shopId)
  ]);
  return {
    type: 'nimko-salesman-export',
    version: 2,
    generatedAt: new Date().toISOString(),
    deviceName: state.settings.deviceName,
    settings: state.settings,
    daySession: session
      ? { ...session, summary: session.summary || sessionSummary(session) }
      : null,
    shops: state.shops.filter(x => shopIds.has(x.id) || !session),
    sales,
    payments,
    expenses,
    orders
  };
}

$('exportDayBtn').addEventListener('click', async () => {
  const session = state.sessions.find(x => x.id === state.lastClosedSessionId);
  if (!session) return toast('No closed day is available to export.', true);
  downloadExport(buildExport(session), `Salesman-${session.date}-${session.id}.json`);
  session.exportedAt = new Date().toISOString();
  await saveState();
  toast('Day JSON file created.');
});

$('exportAllBtn')?.addEventListener('click', () => {
  downloadExport(buildExport(null), `Salesman-Full-Export-${today()}.json`);
  toast('Full mobile export created.');
});

/* ---------- Dataset by range (ALL or specific date) ---------- */

function getDatasetByRange(range) {
  const sales = filterByDate(state.sales, range);
  const payments = filterByDate(state.payments, range);
  const expenses = filterByDate(state.expenses, range);
  const orders = state.orders.filter(o => {
    if (!range || range === 'ALL') return true;
    return o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range);
  });

  const shopMap = new Map();
  const keyFor = row => row.shopId || cleanName(row.shopName).toLowerCase();

  const ensureRow = (shopId, shopName) => {
    const k = shopId || cleanName(shopName).toLowerCase();
    if (!shopMap.has(k)) {
      const shopObj = findShopObj(shopId, shopName);
      shopMap.set(k, {
        shopId,
        shopName: shopObj ? shopObj.name : cleanName(shopName),
        meta: shopObj?.meta || '',
        packs: 0,
        salesValue: 0,
        cashSales: 0,
        creditGiven: 0,
        collections: 0,
        lastLat: null,
        lastLng: null
      });
    }
    return shopMap.get(k);
  };

  for (const s of sales) {
    const r = ensureRow(s.shopId, s.shopName);
    r.packs += Number(s.quantity || 0);
    r.salesValue += Number(s.totalAmount || 0);
    r.cashSales += Number(s.cashAmount || 0);
    r.creditGiven += Number(s.creditAmount || 0);
    if (s.latitude && s.longitude) {
      r.lastLat = s.latitude;
      r.lastLng = s.longitude;
    }
  }

  for (const p of payments) {
    const r = ensureRow(p.shopId, p.shopName);
    r.collections += Number(p.amount || 0);
  }

  const shopRows = [...shopMap.values()].map(r => ({
    ...r,
    netCash: r.cashSales + r.collections,
    balance: Math.max(0, Math.round((r.creditGiven - r.collections) * 100) / 100)
  })).sort((a, b) => b.salesValue - a.salesValue);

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

  return {
    range,
    rangeLabel: getRangeLabel(range),
    generatedAt: new Date().toLocaleString('en-PK'),
    sales,
    payments,
    expenses,
    orders,
    shopRows,
    totals
  };
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows) {
  return rows.map(r => r.map(csvEscape).join(',')).join('\r\n');
}

/* ============================================================
   Report Screen preview & Export buttons
   ============================================================ */

function renderReportScreen() {
  populateDateSelectors();
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);

  $('reportPreview').innerHTML = `
    <div class="end-summary" style="margin-top:0; border-top:0; padding-top:0;">
      <div><small>Range</small><b>${escapeHtml(data.rangeLabel)}</b></div>
      <div><small>Packs sold</small><b>${data.totals.packs}</b></div>
      <div><small>Total sales</small><b>${money(data.totals.salesValue)}</b></div>
      <div><small>Cash collected</small><b>${money(data.totals.totalCashIn)}</b></div>
      <div><small>Udhaar given</small><b>${money(data.totals.creditGiven)}</b></div>
      <div><small>Expenses</small><b>${money(data.totals.expenses)}</b></div>
      <div><small>Net after expense</small><b>${money(data.totals.netAfterExpense)}</b></div>
      <div><small>Orders</small><b>${data.orders.length}</b></div>
    </div>
  `;
}

$('reportRangeSelect')?.addEventListener('change', () => {
  renderReportScreen();
  renderHome();
});
$('historyRangeSelect')?.addEventListener('change', () => renderHistoryScreen());
$('homeDateSelect')?.addEventListener('change', () => {
  renderHome();
  renderExpenses();
});

/* ---------- Supplier Sheet (Only supply/order details + agreed price) ---------- */

function getSupplierOrdersData(range) {
  // Include pending/completed orders + direct sales without orders?
  // Supplier needs: Shop Name, Location/Maps, What the order is (Product, Packs, Agreed Rate, Total), Due Date, Note.
  // We combine orders in range plus sales in range (for spot orders sold directly).
  const orders = state.orders.filter(o => {
    if (!range || range === 'ALL') return true;
    return o.dueDate === range || (o.createdAt && o.createdAt.slice(0, 10) === range);
  });

  const sales = filterByDate(state.sales, range);

  const lines = [];

  for (const o of orders) {
    const shopObj = findShopObj(o.shopId, o.shopName);
    const lat = o.latitude ?? null;
    const lng = o.longitude ?? null;
    lines.push({
      source: o.status === 'done' ? 'Order (Done)' : 'Future Order',
      shopName: shopObj ? shopObj.name : o.shopName,
      meta: shopObj?.meta || '',
      product: state.settings.productName,
      packs: Number(o.quantity || 0),
      rate: Number(o.unitPrice || 0),
      total: Number(o.totalAmount || (Number(o.quantity || 0) * Number(o.unitPrice || 0))),
      date: o.dueDate,
      note: o.note || '',
      location: (lat && lng) ? `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}` : '—',
      mapsLink: mapsLinkFor(lat, lng) || ''
    });
  }

  for (const s of sales) {
    const shopObj = findShopObj(s.shopId, s.shopName);
    lines.push({
      source: 'Spot Sale',
      shopName: shopObj ? shopObj.name : s.shopName,
      meta: shopObj?.meta || '',
      product: s.productName || state.settings.productName,
      packs: Number(s.quantity || 0),
      rate: Number(s.unitPrice || 0),
      total: Number(s.totalAmount || 0),
      date: s.date,
      note: s.note || '',
      location: (s.latitude && s.longitude) ? `${Number(s.latitude).toFixed(5)}, ${Number(s.longitude).toFixed(5)}` : '—',
      mapsLink: mapsLinkFor(s.latitude, s.longitude) || ''
    });
  }

  lines.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return lines;
}

$('downloadSupplierReportBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const lines = getSupplierOrdersData(range);
  const html = buildSupplierSheetHtml(range, lines);
  downloadBlob(html, `Supplier-Sheet-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8');
  toast('Supplier sheet downloaded. Open & Print/Save as PDF.');
});

$('downloadSupplierCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const lines = getSupplierOrdersData(range);
  const rows = [
    ['Date', 'Type', 'Shop Name', 'Shop Meta', 'Product', 'Packs', 'Agreed Rate', 'Total Price', 'Note', 'Location Coords', 'Google Maps Link'],
    ...lines.map(l => [
      l.date, l.source, l.shopName, l.meta, l.product,
      l.packs, l.rate.toFixed(2), l.total.toFixed(2),
      l.note, l.location, l.mapsLink
    ])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Supplier-Orders-${range === 'ALL' ? today() : range}.csv`, 'text/csv;charset=utf-8');
  toast('Supplier CSV downloaded.');
});

function buildSupplierSheetHtml(range, lines) {
  const totalPacks = lines.reduce((a, x) => a + x.packs, 0);
  const totalValue = lines.reduce((a, x) => a + x.total, 0);

  const rowsHtml = lines.map(l => `
    <tr>
      <td>${escapeHtml(l.date)}</td>
      <td>${escapeHtml(l.source)}</td>
      <td><b>${escapeHtml(l.shopName)}</b><br><small>${escapeHtml(l.meta)}</small></td>
      <td>${escapeHtml(l.product)}</td>
      <td class="num">${l.packs}</td>
      <td class="num">${l.rate.toFixed(2)}</td>
      <td class="num">${l.total.toFixed(2)}</td>
      <td>${escapeHtml(l.note)}</td>
      <td>${l.mapsLink ? `<a href="${l.mapsLink}" target="_blank">${escapeHtml(l.location)} (Map)</a>` : '—'}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Supplier Order & Supply Sheet — ${escapeHtml(getRangeLabel(range))}</title>
<style>
  body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1a303d;margin:24px;font-size:12px;}
  h1{font-size:20px;margin:0 0 4px;}
  .meta{color:#526873;margin-bottom:16px;font-size:11px;}
  table{width:100%;border-collapse:collapse;margin:12px 0;font-size:11px;}
  th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left;}
  th{background:#142b3b;color:#fff;font-weight:700;}
  .num{text-align:right;font-variant-numeric:tabular-nums;}
  tr:nth-child(even){background:#f8fafb;}
  .totals{background:#eef5f4;padding:10px 14px;border-radius:8px;font-weight:700;margin-top:10px;display:flex;gap:24px;}
  @media print { .noprint{display:none;} body{margin:10mm;} }
</style>
</head>
<body>
  <div class="noprint" style="margin-bottom:14px;">
    <button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer;">🖨 Print / Save as PDF</button>
  </div>
  <h1>Supplier Order &amp; Supply Sheet</h1>
  <div class="meta">
    <b>Range:</b> ${escapeHtml(getRangeLabel(range))} &nbsp;|&nbsp;
    <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp;
    <b>Device:</b> ${escapeHtml(state.settings.deviceName)} &nbsp;|&nbsp;
    <b>Generated:</b> ${escapeHtml(new Date().toLocaleString('en-PK'))}
  </div>

  <table>
    <thead>
      <tr>
        <th>Date / Due</th>
        <th>Type</th>
        <th>Shop Name &amp; Meta</th>
        <th>Product</th>
        <th class="num">Packs</th>
        <th class="num">Agreed Rate</th>
        <th class="num">Total Price</th>
        <th>Note / Instruction</th>
        <th>Location (Google Maps)</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="9">No records in this range</td></tr>'}</tbody>
  </table>

  <div class="totals">
    <span>Total Orders / Lines: ${lines.length}</span>
    <span>Total Packs: ${totalPacks}</span>
    <span>Total Agreed Value: Rs. ${totalValue.toFixed(2)}</span>
  </div>
</body>
</html>`;
}

/* ---------- Malik Full Exports ---------- */

$('downloadMalikJsonBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const session = range === 'ALL' ? null : (state.sessions.find(s => s.date === range) || null);
  downloadExport(buildExport(session), `Malik-Integration-${range === 'ALL' ? today() : range}.json`);
  toast('Malik Full JSON downloaded.');
});

$('downloadMalikReportBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  const html = buildMalikReportHtml(data);
  downloadBlob(html, `Malik-Full-Report-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8');
  toast('Full business report downloaded.');
});

$('downloadShopCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  const rows = [
    ['Shop Name', 'Area/Meta', 'Packs', 'Sales Value', 'Cash Sales', 'Credit Given', 'Collections', 'Cash Total', 'Outstanding Balance'],
    ...data.shopRows.map(r => [
      r.shopName, r.meta, r.packs,
      r.salesValue.toFixed(2), r.cashSales.toFixed(2), r.creditGiven.toFixed(2),
      r.collections.toFixed(2), r.netCash.toFixed(2), r.balance.toFixed(2)
    ])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Shop-Ledger-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Shop ledger CSV downloaded.');
});

$('downloadSalesCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  const rows = [
    ['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Payment Type', 'Note', 'Latitude', 'Longitude', 'Maps Link'],
    ...data.sales.map(s => [
      s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName,
      s.quantity, Number(s.unitPrice).toFixed(2), Number(s.totalAmount).toFixed(2),
      Number(s.cashAmount).toFixed(2), Number(s.creditAmount).toFixed(2),
      s.paymentType, s.note || '',
      s.latitude || '', s.longitude || '',
      mapsLinkFor(s.latitude, s.longitude) || ''
    ])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Sales-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Sales CSV downloaded.');
});

$('downloadExpensesCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  const rows = [
    ['Date', 'Category', 'Description', 'Amount'],
    ...data.expenses.map(e => [e.date, e.category, e.description || '', Number(e.amount).toFixed(2)])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Expenses-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Expenses CSV downloaded.');
});

$('downloadOrdersCsvBtn')?.addEventListener('click', () => {
  const range = $('reportRangeSelect')?.value || 'ALL';
  const lines = getSupplierOrdersData(range);
  const rows = [
    ['Date', 'Type', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Note', 'Latitude', 'Longitude', 'Maps Link'],
    ...lines.map(l => [
      l.date, l.source, l.shopName, l.product, l.packs,
      l.rate.toFixed(2), l.total.toFixed(2), l.note, l.location, l.mapsLink
    ])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Orders-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Orders CSV downloaded.');
});

function buildMalikReportHtml(data) {
  const s = data.totals;
  const shopRowsHtml = data.shopRows.map(r => `
    <tr>
      <td>${escapeHtml(r.shopName)}</td>
      <td>${escapeHtml(r.meta)}</td>
      <td class="num">${r.packs}</td>
      <td class="num">${r.salesValue.toFixed(2)}</td>
      <td class="num">${r.cashSales.toFixed(2)}</td>
      <td class="num">${r.creditGiven.toFixed(2)}</td>
      <td class="num">${r.collections.toFixed(2)}</td>
      <td class="num">${r.balance.toFixed(2)}</td>
    </tr>`).join('');

  const salesRowsHtml = [...data.sales]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map(x => `
      <tr>
        <td>${x.date}</td>
        <td>${escapeHtml(x.shopName)}</td>
        <td class="num">${x.quantity}</td>
        <td class="num">${Number(x.unitPrice).toFixed(2)}</td>
        <td class="num">${Number(x.totalAmount).toFixed(2)}</td>
        <td class="num">${Number(x.cashAmount).toFixed(2)}</td>
        <td class="num">${Number(x.creditAmount).toFixed(2)}</td>
        <td>${escapeHtml(x.note || '')}</td>
      </tr>`).join('');

  const expRowsHtml = data.expenses.map(x => `
    <tr>
      <td>${x.date}</td>
      <td>${escapeHtml(x.category)}</td>
      <td>${escapeHtml(x.description || '')}</td>
      <td class="num">${Number(x.amount).toFixed(2)}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Malik Full Business Report — ${escapeHtml(data.rangeLabel)}</title>
<style>
  body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1a303d;margin:24px;font-size:12px;}
  h1{font-size:20px;margin:0 0 4px;}
  h2{font-size:14px;margin:22px 0 8px;border-bottom:2px solid #142b3b;padding-bottom:4px;}
  .meta{color:#526873;margin-bottom:16px;font-size:11px;}
  .kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0;}
  .kpi div{background:#f2f6f7;border:1px solid #dbe5e8;border-radius:8px;padding:10px;}
  .kpi small{display:block;color:#647780;font-size:10px;}
  .kpi b{display:block;font-size:14px;margin-top:3px;}
  table{width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:11px;}
  th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left;}
  th{background:#142b3b;color:#fff;font-weight:700;}
  .num{text-align:right;font-variant-numeric:tabular-nums;}
  tr:nth-child(even){background:#f8fafb;}
  @media print { .noprint{display:none;} body{margin:10mm;} }
</style>
</head>
<body>
  <div class="noprint" style="margin-bottom:14px;">
    <button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer;">🖨 Print / Save as PDF</button>
  </div>
  <h1>MS Goods — Full Business Report (Malik / Manufacturer)</h1>
  <div class="meta">
    <b>Range:</b> ${escapeHtml(data.rangeLabel)} &nbsp;|&nbsp;
    <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp;
    <b>Device:</b> ${escapeHtml(state.settings.deviceName)} &nbsp;|&nbsp;
    <b>Generated:</b> ${escapeHtml(data.generatedAt)}
  </div>

  <div class="kpi">
    <div><small>Total Packs</small><b>${s.packs}</b></div>
    <div><small>Total Sales</small><b>Rs. ${s.salesValue.toFixed(2)}</b></div>
    <div><small>Cash Collected</small><b>Rs. ${s.totalCashIn.toFixed(2)}</b></div>
    <div><small>Net After Expenses</small><b>Rs. ${s.netAfterExpense.toFixed(2)}</b></div>
    <div><small>Cash Sales</small><b>Rs. ${s.cashSales.toFixed(2)}</b></div>
    <div><small>Udhaar / Credit</small><b>Rs. ${s.creditGiven.toFixed(2)}</b></div>
    <div><small>Collections</small><b>Rs. ${s.collections.toFixed(2)}</b></div>
    <div><small>Expenses</small><b>Rs. ${s.expenses.toFixed(2)}</b></div>
  </div>

  <h2>Shop-wise Summary (${data.shopRows.length})</h2>
  <table>
    <thead><tr><th>Shop</th><th>Meta</th><th class="num">Packs</th><th class="num">Sales</th><th class="num">Cash</th><th class="num">Credit</th><th class="num">Collections</th><th class="num">Balance</th></tr></thead>
    <tbody>${shopRowsHtml || '<tr><td colspan="8">No data</td></tr>'}</tbody>
  </table>

  <h2>All Sales (${data.sales.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Shop</th><th class="num">Packs</th><th class="num">Rate</th><th class="num">Total</th><th class="num">Cash</th><th class="num">Credit</th><th>Note</th></tr></thead>
    <tbody>${salesRowsHtml || '<tr><td colspan="8">No sales</td></tr>'}</tbody>
  </table>

  <h2>Expenses (${data.expenses.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="num">Amount</th></tr></thead>
    <tbody>${expRowsHtml || '<tr><td colspan="4">No expenses</td></tr>'}</tbody>
  </table>
</body>
</html>`;
}

/* ============================================================
   Import / Restore JSON Backup
   ============================================================ */

$('importJsonInput')?.addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const incoming = JSON.parse(text);
    if (!incoming || typeof incoming !== 'object') throw new Error('Invalid JSON file.');

    // Support Malik app export or full app export
    if (incoming.type === 'nimko-salesman-export') {
      const mergeArrays = (existing, added, key = 'id') => {
        const map = new Map(existing.map(x => [x[key], x]));
        for (const item of (added || [])) {
          if (item && item[key]) map.set(item[key], { ...map.get(item[key]), ...item });
        }
        return [...map.values()];
      };
      state.shops = mergeArrays(state.shops, incoming.shops);
      state.sales = mergeArrays(state.sales, incoming.sales);
      state.payments = mergeArrays(state.payments, incoming.payments);
      state.expenses = mergeArrays(state.expenses, incoming.expenses);
      state.orders = mergeArrays(state.orders, incoming.orders);
      if (Array.isArray(incoming.sessions)) state.sessions = mergeArrays(state.sessions, incoming.sessions);
      if (incoming.settings) state.settings = { ...state.settings, ...incoming.settings };
    } else if (incoming.sales || incoming.shops) {
      // Raw state object
      state = migrateState({ ...state, ...incoming });
    } else {
      throw new Error('Unrecognized backup format.');
    }

    if (await saveState()) {
      toast('Backup imported / merged successfully.');
      populateDateSelectors();
      renderShopInputs();
      renderHome();
      renderCredit();
      renderExpenses();
      renderShops();
      renderOrders();
      renderSettings();
    }
  } catch (err) {
    toast('Import failed: ' + err.message, true);
  } finally {
    e.target.value = '';
  }
});

/* ============================================================
   Init
   ============================================================ */

async function init() {
  await loadState();

  $('todayText').textContent = new Date().toLocaleDateString('en-PK', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
  });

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
      const summary = closed.summary || sessionSummary(closed);
      $('endSummary').classList.remove('hidden');
      $('endSummary').innerHTML = summaryHtml(summary);
      $('exportDayBtn').classList.remove('hidden');
    }
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const updateOnline = () => {
    const el = $('connectionState');
    if (!el) return;
    el.innerHTML = navigator.onLine ? '<i></i> Online' : '<i></i> Offline ready';
  };
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();
}

init();'use strict';

/* MS Goods — Salesman PWA (v7)
   Clean Home + None filter + Data Delete + Salesman folder save */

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
    salesmanName: 'Salesman',
    defaultRate: 350,
    creditDays: 6,
    deviceName: 'Salesman Phone',
    productName: 'Wah Wah Nimko (Rs. 20 MRP)'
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

/* Persistence */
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

/* Shops */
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

/* Balances FIFO */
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

/* Date selectors */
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

/* Home render */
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

  // Note
  const note = $('selectedRangeNote');
  if (note) note.textContent = sel === 'NONE' ? 'Showing 00 (None selected)' : (sel === today() ? '' : getRangeLabel(sel));

  // Due orders card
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

  // Sales log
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

  // Collections & Expenses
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

  // Overdue (always live outstanding)
  const alerts = balances().filter(x => x.age >= Number(state.settings.creditDays || 6));
  $('homeOverdue').innerHTML = alerts.length ? alerts.map(x => `
    <div class="list-row alert" onclick="window.openShopDetail('${x.shopId || ''}','${escapeHtml(x.shopName)}')" style="cursor:pointer;">
      <div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · ${shortDateText(x.oldestDate)}</small></div>
      <strong>${money(x.outstanding)}</strong>
    </div>`).join('') : '<div class="empty-state">No overdue balances.</div>';
}

/* Detail views */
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

/* Orders render */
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

/* Sale form */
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

/* Collection / Expense / Shop / Settings */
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

/* Day start/end */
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

/* Data Delete (Settings) */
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
  if (!confirm('WARNING: This deletes ALL local app data (sales, payments, expenses, orders, shops, sessions). Continue?')) return;
  const typed = prompt('Type DELETE to confirm full reset:');
  if (typed !== 'DELETE') return toast('Cancelled. Type DELETE to confirm.', true);
  state = freshState();
  if (await saveState()) {
    toast('All data cleared.');
    populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings();
  }
});

/* Date filter events */
$('homeDateSelect')?.addEventListener('change', () => { renderHome(); renderExpenses(); });
$('historyRangeSelect')?.addEventListener('change', () => renderHistoryScreen());
$('reportRangeSelect')?.addEventListener('change', () => renderReportScreen());

/* Export / Folder save */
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

/* Build all files map for folder save */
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
      // fall through to downloads
    }
  }
  // Fallback downloads with folder prefix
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

/* Import JSON */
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

/* Init */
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
