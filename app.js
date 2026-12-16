'use strict';

/* ============================================================
   MS Goods — Salesman PWA (v3)
   Features:
   - Future / Tomorrow Order Reminders (Order Book)
   - Tap sale row -> Sale Detail + Google Maps link
   - Clean shop names + cascade rename
   - Clean Supplier/Manufacturer Report (Printable HTML + CSV)
   ============================================================ */

const $ = id => document.getElementById(id);

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const money = n =>
  `Rs. ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const makeId = prefix =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();

const freshState = () => ({
  version: 3,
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

/* ============================================================
   Shops (clean name normalization + cascade rename)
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

function renameShopCascade(shopId, newName, newMeta) {
  const shop = state.shops.find(x => x.id === shopId);
  if (!shop) return;
  const cleaned = cleanName(newName);
  if (!cleaned) throw new Error('Shop name cannot be empty.');

  // Prevent duplicate name
  const dup = state.shops.find(
    x => x.id !== shopId && cleanName(x.name).toLowerCase() === cleaned.toLowerCase()
  );
  if (dup) throw new Error(`Another shop already named "${dup.name}".`);

  shop.name = cleaned;
  if (newMeta !== undefined) shop.meta = cleanName(newMeta);

  // Cascade updated name to all transactions linked by shopId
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
      shopId: sale.shopId, shopName: sale.shopName, sales: [], payments: 0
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

function todayRows(list) {
  return list.filter(x => x.date === today());
}

function pendingOrders() {
  return (state.orders || []).filter(o => o.status === 'pending');
}

function dueOrdersTodayOrOverdue() {
  const t = today();
  return pendingOrders()
    .filter(o => o.dueDate <= t)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
}

/* ============================================================
   Render — Home
   ============================================================ */

function renderHome() {
  const sales = todayRows(state.sales);
  const payments = todayRows(state.payments);
  const expenses = todayRows(state.expenses);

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

  // Home Orders (due today / overdue)
  const dueOrders = dueOrdersTodayOrOverdue();
  const ordersEl = $('homeOrdersList');
  if (ordersEl) {
    ordersEl.innerHTML = dueOrders.length
      ? dueOrders.map(o => `
        <div class="list-row alert" onclick="window.openOrderInSale('${o.id}')" style="cursor:pointer;">
          <div>
            <b>${escapeHtml(o.shopName)}</b>
            <small>Due ${dateText(o.dueDate)} · ${o.quantity || 0} packs ${o.note ? '· ' + escapeHtml(o.note) : ''}</small>
          </div>
          <span class="tag red">DELIVER</span>
        </div>`).join('')
      : '<div class="empty-state">No pending future orders due today.</div>';
  }

  // Today's sales log (tap row -> detail)
  const listContainer = $('todaySalesList');
  if (sales.length === 0) {
    listContainer.innerHTML = '<div class="empty-state">No sales recorded yet today.</div>';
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
          <small>${s.quantity} packs · ${timeText(s.createdAt)} ${hasLoc}</small>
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

  const alerts = balances().filter(x => x.age >= Number(state.settings.creditDays || 6));
  $('homeOverdue').innerHTML = alerts.length
    ? alerts.map(x => `
      <div class="list-row alert">
        <div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · oldest due ${dateText(x.oldestDate)}</small></div>
        <strong>${money(x.outstanding)}</strong>
      </div>`).join('')
    : '<div class="empty-state">No overdue balances at the moment.</div>';
}

/* ============================================================
   Sale Detail + Google Maps
   ============================================================ */

window.openSaleDetail = function (id) {
  const sale = state.sales.find(x => x.id === id);
  if (!sale) return toast('Sale not found', true);
  currentDetailSaleId = id;

  $('detailShopName').textContent = sale.shopName || 'Shop';

  const mapsUrl = sale.latitude && sale.longitude
    ? `https://www.google.com/maps/search/?api=1&query=${sale.latitude},${sale.longitude}`
    : null;

  $('saleDetailBody').innerHTML = `
    <div class="detail-grid">
      <div><small>Date</small><b>${dateText(sale.date)} · ${timeText(sale.createdAt)}</b></div>
      <div><small>Product</small><b>${escapeHtml(sale.productName || state.settings.productName)}</b></div>
      <div><small>Packs</small><b>${sale.quantity} packs</b></div>
      <div><small>Rate</small><b>${money(sale.unitPrice)}</b></div>
      <div><small>Total</small><b>${money(sale.totalAmount)}</b></div>
      <div><small>Payment</small><b>${(sale.paymentType || '').toUpperCase()}</b></div>
      <div><small>Cash received</small><b>${money(sale.cashAmount)}</b></div>
      <div><small>Udhaar / Credit</small><b style="color:${Number(sale.creditAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(sale.creditAmount)}</b></div>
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

$('detailEditBtn').addEventListener('click', () => {
  if (currentDetailSaleId) window.editSale(currentDetailSaleId);
});

$('detailDeleteBtn').addEventListener('click', () => {
  if (currentDetailSaleId) window.deleteSale(currentDetailSaleId);
});

/* ============================================================
   Render — Orders / Reminders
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
    <div class="list-row ${!isDone && o.dueDate <= t ? 'alert' : ''}">
      <div style="flex:1">
        <b>${escapeHtml(o.shopName)}</b>
        <small>Due ${dateText(o.dueDate)} · ${o.quantity || 0} packs ${o.unitPrice ? '@ ' + money(o.unitPrice) : ''}</small>
        ${o.note ? `<small>📝 ${escapeHtml(o.note)}</small>` : ''}
      </div>
      <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end;">
        ${!isDone ? `
          <button onclick="window.openOrderInSale('${o.id}')" style="background:var(--teal); color:white; border:none; border-radius:6px; padding:5px 8px; font-size:9px; font-weight:800;">DELIVER</button>
          <button onclick="window.markOrderDone('${o.id}')" style="background:none; border:none; color:var(--muted); font-size:9px; font-weight:700;">Mark Done</button>
        ` : `<span class="tag ${o.status === 'done' ? 'green' : ''}">${(o.status || '').toUpperCase()}</span>`}
        <button onclick="window.deleteOrder('${o.id}')" style="background:none; border:none; color:var(--red); font-size:9px; font-weight:700;">Delete</button>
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

  // Populate datalist for orders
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
  }
};

$('orderForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const shop = ensureShop($('orderShopName').value);
    const dueDate = $('orderDueDate').value || tomorrow();
    const quantity = Math.max(1, Math.floor(Number($('orderQty').value) || 1));
    const unitPrice = Math.max(0, Number($('orderRate').value || state.settings.defaultRate));
    const note = cleanName($('orderNote').value);

    state.orders.push({
      id: makeId('order'),
      shopId: shop.id,
      shopName: shop.name,
      dueDate,
      quantity,
      unitPrice,
      totalAmount: Math.round(quantity * unitPrice * 100) / 100,
      note,
      status: 'pending',
      createdAt: new Date().toISOString(),
      sessionId: activeSession()?.id || null
    });

    if (await saveState()) {
      toast(`Order saved for ${dateText(dueDate)}.`);
      $('orderForm').reset();
      $('orderDueDate').value = tomorrow();
      $('orderRate').value = state.settings.defaultRate;
      renderOrders();
      renderHome();
    }
  } catch (err) {
    toast(err.message, true);
  }
});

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
      <div class="list-row ${x.age >= threshold ? 'alert' : ''}">
        <div>
          <b>${escapeHtml(x.shopName)}</b>
          <small>${money(x.outstanding)} · oldest ${dateText(x.oldestDate)} · ${x.age} days</small>
        </div>
        <span class="tag ${x.age >= threshold ? 'red' : 'green'}">${x.age >= threshold ? 'OVERDUE' : 'OPEN'}</span>
      </div>`).join('')
    : '<div class="empty-state">No customer credit outstanding.</div>';

  const collections = todayRows(state.payments)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const collEl = $('todayCollectionsList');
  if (collEl) {
    collEl.innerHTML = collections.length
      ? collections.map(p => `
        <div class="list-row">
          <div><b>${escapeHtml(p.shopName)}</b><small>${timeText(p.createdAt)}</small></div>
          <div style="display:flex; align-items:center; gap:6px;">
            <strong>${money(p.amount)}</strong>
            <button onclick="window.deletePayment('${p.id}')" style="background:none; border:none; color:var(--red); font-size:10px; font-weight:bold; cursor:pointer; padding:2px;">DEL</button>
          </div>
        </div>`).join('')
      : '<div class="empty-state">No collections today.</div>';
  }

  renderShopInputs();
}

/* ============================================================
   Render — Expenses
   ============================================================ */

function renderExpenses() {
  const rows = todayRows(state.expenses).slice().reverse();
  $('expenseList').innerHTML = rows.length
    ? rows.map(x => `
      <div class="list-row">
        <div><b>${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || 'No description')}</small></div>
        <div style="display:flex; align-items:center; gap:6px;">
          <strong>${money(x.amount)}</strong>
          <button onclick="window.deleteExpense('${x.id}')" style="background:none; border:none; color:var(--red); font-size:10px; font-weight:bold; cursor:pointer; padding:2px;">DEL</button>
        </div>
      </div>`).join('')
    : '<div class="empty-state">No expenses recorded today.</div>';
}

/* ============================================================
   Render — Shops (with inline rename/edit)
   ============================================================ */

function renderShops() {
  const rows = state.shops.slice().sort((a, b) => a.name.localeCompare(b.name));
  const bals = balances();
  $('shopDirectory').innerHTML = rows.length
    ? rows.map(x => {
        const bal = bals.find(y => y.shopId === x.id);
        return `
        <div class="list-row">
          <div style="flex:1">
            <b>${escapeHtml(x.name)}</b>
            <small>${escapeHtml(x.meta || 'Customer')}</small>
          </div>
          <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
            <strong>${money(bal?.outstanding || 0)}</strong>
            <div style="display:flex; gap:6px;">
              <button onclick="window.editShopName('${x.id}')" style="background:none; border:none; color:var(--teal); font-size:10px; font-weight:bold; cursor:pointer;">EDIT</button>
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
    }
  } catch (err) {
    toast(err.message, true);
  }
};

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
    collEl.innerHTML = '<option value="">Select customer</option>' +
      balances().map(x =>
        `<option value="${escapeHtml(x.shopId || x.shopName)}">${escapeHtml(x.shopName)} · ${money(x.outstanding)}</option>`
      ).join('');
  }
}

/* ============================================================
   Screen switching
   ============================================================ */

function showScreen(name) {
  document.querySelectorAll('.screen').forEach(x =>
    x.classList.toggle('active', x.id === `screen-${name}`));
  document.querySelectorAll('.bottom-nav button').forEach(x =>
    x.classList.toggle('active', x.dataset.screen === name));

  if (name !== 'sale') resetSaleForm();

  if (name === 'home') renderHome();
  if (name === 'credit') renderCredit();
  if (name === 'expense') renderExpenses();
  if (name === 'shops') renderShops();
  if (name === 'orders') renderOrders();
  if (name === 'report') renderReportScreen();
  if (name === 'settings') renderSettings();
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-screen]');
  if (b) showScreen(b.dataset.screen);
});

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
    mapLink.href = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  $('locationBox').style.borderColor = 'var(--teal)';
  $('locationBox').style.background = '#f0fdfa';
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
  }
};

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
      }
    }

    if (await saveState()) {
      renderShopInputs();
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
  $('orderShopName').focus();
});

/* ============================================================
   GPS capture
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
    toast('Day closed. Export the file and send it to Maker.');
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
   Export — JSON + Clean Supplier Report + CSV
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
  const shopIds = new Set([...sales.map(x => x.shopId), ...payments.map(x => x.shopId)]);
  return {
    type: 'nimko-salesman-export',
    version: 1,
    generatedAt: new Date().toISOString(),
    deviceName: state.settings.deviceName,
    daySession: session
      ? { ...session, summary: session.summary || sessionSummary(session) }
      : null,
    shops: state.shops.filter(x => shopIds.has(x.id)),
    sales,
    payments,
    expenses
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

/* ---------- Clean Report data builder ---------- */

function getReportDataset(sessionId) {
  const session = sessionId ? state.sessions.find(s => s.id === sessionId) : null;
  const sales = state.sales.filter(x => !session || x.sessionId === session.id);
  const payments = state.payments.filter(x => !session || x.sessionId === session.id);
  const expenses = state.expenses.filter(x => !session || x.sessionId === session.id);

  // Shop-wise ledger for this dataset
  const shopMap = new Map();
  const keyFor = row => row.shopId || cleanName(row.shopName).toLowerCase();

  const ensureRow = (shopId, shopName) => {
    const k = shopId || cleanName(shopName).toLowerCase();
    if (!shopMap.has(k)) {
      const shopObj = state.shops.find(s => s.id === shopId || cleanName(s.name).toLowerCase() === cleanName(shopName).toLowerCase());
      shopMap.set(k, {
        shopId,
        shopName: shopObj ? shopObj.name : cleanName(shopName),
        meta: shopObj?.meta || '',
        packs: 0,
        salesValue: 0,
        cashSales: 0,
        creditGiven: 0,
        collections: 0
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
    session,
    rangeLabel: session ? `Day: ${session.date}` : 'Full History (All Days)',
    generatedAt: new Date().toLocaleString('en-PK'),
    sales,
    payments,
    expenses,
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

function populateReportRangeSelect() {
  const sel = $('reportRangeSelect');
  if (!sel) return;
  const current = sel.value;
  const sessions = [...state.sessions].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  sel.innerHTML = `<option value="">Full History (All Days)</option>` +
    sessions.map(s => `<option value="${s.id}">${s.date} (${s.status})</option>`).join('');
  if (current && [...sel.options].some(o => o.value === current)) sel.value = current;
}

function renderReportScreen() {
  populateReportRangeSelect();
  const sessionId = $('reportRangeSelect').value || '';
  const data = getReportDataset(sessionId);

  $('reportPreview').innerHTML = `
    <div class="surface-heading">
      <h2>Summary — ${escapeHtml(data.rangeLabel)}</h2>
    </div>
    <div class="end-summary" style="margin-top:0; border-top:0; padding-top:0;">
      <div><small>Total packs sold</small><b>${data.totals.packs}</b></div>
      <div><small>Total sales</small><b>${money(data.totals.salesValue)}</b></div>
      <div><small>Cash sales</small><b>${money(data.totals.cashSales)}</b></div>
      <div><small>Udhaar / Credit</small><b>${money(data.totals.creditGiven)}</b></div>
      <div><small>Collections</small><b>${money(data.totals.collections)}</b></div>
      <div><small>Expenses</small><b>${money(data.totals.expenses)}</b></div>
      <div><small>Total cash collected</small><b>${money(data.totals.totalCashIn)}</b></div>
      <div><small>Net after expense</small><b>${money(data.totals.netAfterExpense)}</b></div>
    </div>
    <div style="margin-top:12px;">
      <small class="muted">Shops covered: ${data.shopRows.length} · Sales entries: ${data.sales.length} · Generated: ${escapeHtml(data.generatedAt)}</small>
    </div>
  `;
}

$('reportRangeSelect')?.addEventListener('change', () => renderReportScreen());

$('downloadReportHtmlBtn')?.addEventListener('click', () => {
  const sessionId = $('reportRangeSelect').value || '';
  const data = getReportDataset(sessionId);
  const html = buildPrintableReportHtml(data);
  const fname = `Supplier-Report-${data.session ? data.session.date : 'Full-' + today()}.html`;
  downloadBlob(html, fname, 'text/html;charset=utf-8');
  toast('Printable report downloaded. Open & Print/Save as PDF.');
});

$('downloadShopCsvBtn')?.addEventListener('click', () => {
  const sessionId = $('reportRangeSelect').value || '';
  const data = getReportDataset(sessionId);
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
  const sessionId = $('reportRangeSelect').value || '';
  const data = getReportDataset(sessionId);
  const rows = [
    ['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Payment Type', 'Note', 'Latitude', 'Longitude', 'Maps Link'],
    ...data.sales.map(s => [
      s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName,
      s.quantity, Number(s.unitPrice).toFixed(2), Number(s.totalAmount).toFixed(2),
      Number(s.cashAmount).toFixed(2), Number(s.creditAmount).toFixed(2),
      s.paymentType, s.note || '',
      s.latitude || '', s.longitude || '',
      (s.latitude && s.longitude) ? `https://www.google.com/maps/search/?api=1&query=${s.latitude},${s.longitude}` : ''
    ])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Sales-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Sales CSV downloaded.');
});

$('downloadExpensesCsvBtn')?.addEventListener('click', () => {
  const sessionId = $('reportRangeSelect').value || '';
  const data = getReportDataset(sessionId);
  const rows = [
    ['Date', 'Category', 'Description', 'Amount'],
    ...data.expenses.map(e => [e.date, e.category, e.description || '', Number(e.amount).toFixed(2)])
  ];
  downloadBlob('\uFEFF' + toCsv(rows), `Expenses-${today()}.csv`, 'text/csv;charset=utf-8');
  toast('Expenses CSV downloaded.');
});

$('downloadJsonBackupBtn')?.addEventListener('click', () => {
  const sessionId = $('reportRangeSelect').value || '';
  const session = sessionId ? state.sessions.find(s => s.id === sessionId) : null;
  downloadExport(buildExport(session), `App-Backup-${session ? session.date : today()}.json`);
  toast('JSON backup downloaded.');
});

function buildPrintableReportHtml(data) {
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
<title>MS Goods — Supplier Report — ${escapeHtml(data.rangeLabel)}</title>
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
  .footer{margin-top:26px;font-size:10px;color:#647780;border-top:1px solid #dbe5e8;padding-top:10px;}
  @media print { .noprint{display:none;} body{margin:10mm;} }
</style>
</head>
<body>
  <div class="noprint" style="margin-bottom:14px;">
    <button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer;">🖨 Print / Save as PDF</button>
  </div>
  <h1>MS Goods — Sales &amp; Distribution Report</h1>
  <div class="meta">
    <b>Range:</b> ${escapeHtml(data.rangeLabel)} &nbsp;|&nbsp;
    <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp;
    <b>Device:</b> ${escapeHtml(state.settings.deviceName)} &nbsp;|&nbsp;
    <b>Generated:</b> ${escapeHtml(data.generatedAt)}
  </div>

  <div class="kpi">
    <div><small>Total Packs Sold</small><b>${s.packs}</b></div>
    <div><small>Total Sales</small><b>Rs. ${s.salesValue.toFixed(2)}</b></div>
    <div><small>Cash Collected</small><b>Rs. ${s.totalCashIn.toFixed(2)}</b></div>
    <div><small>Net After Expenses</small><b>Rs. ${s.netAfterExpense.toFixed(2)}</b></div>
    <div><small>Cash Sales</small><b>Rs. ${s.cashSales.toFixed(2)}</b></div>
    <div><small>Udhaar / Credit Given</small><b>Rs. ${s.creditGiven.toFixed(2)}</b></div>
    <div><small>Old Udhaar Collections</small><b>Rs. ${s.collections.toFixed(2)}</b></div>
    <div><small>Expenses</small><b>Rs. ${s.expenses.toFixed(2)}</b></div>
  </div>

  <h2>Shop-wise Summary (${data.shopRows.length} shops)</h2>
  <table>
    <thead>
      <tr>
        <th>Shop</th><th>Area / Meta</th><th class="num">Packs</th>
        <th class="num">Sales</th><th class="num">Cash</th>
        <th class="num">Credit</th><th class="num">Collections</th><th class="num">Balance</th>
      </tr>
    </thead>
    <tbody>${shopRowsHtml || '<tr><td colspan="8">No data</td></tr>'}</tbody>
  </table>

  <h2>All Sales Details (${data.sales.length})</h2>
  <table>
    <thead>
      <tr>
        <th>Date</th><th>Shop</th><th class="num">Packs</th><th class="num">Rate</th>
        <th class="num">Total</th><th class="num">Cash</th><th class="num">Credit</th><th>Note</th>
      </tr>
    </thead>
    <tbody>${salesRowsHtml || '<tr><td colspan="8">No sales</td></tr>'}</tbody>
  </table>

  <h2>Expenses (${data.expenses.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="num">Amount</th></tr></thead>
    <tbody>${expRowsHtml || '<tr><td colspan="4">No expenses</td></tr>'}</tbody>
  </table>

  <div class="footer">
    Report generated from MS Goods Salesman App. Clean data snapshot for manufacturer / supplier reconciliation.
  </div>
</body>
</html>`;
}

/* ============================================================
   Init
   ============================================================ */

async function init() {
  await loadState();

  $('todayText').textContent = new Date().toLocaleDateString('en-PK', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
  });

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

init();
