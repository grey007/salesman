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
      <div><small>Sta