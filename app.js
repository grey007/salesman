'use strict';
/* MS Goods — Salesman PWA (v9 HARDENED) — dual persistence + auto-recovery + sanitized migration + delegated safe clicks */
const $ = id => document.getElementById(id);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const localDateStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => localDateStr(new Date());
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return localDateStr(d); };
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return localDateStr(d); };
const money = n => `Rs. ${num(n).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const makeId = p => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const cleanName = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
const safeFilePart = s => cleanName(s).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'Salesman';
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, c => ESC_MAP[c]); }
const isDateStr = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(`${v}T00:00:00`).getTime());
const freshState = () => ({
  version: 6,
  settings: { salesmanName: 'Salesman', defaultRate: 350, creditDays: 6, deviceName: 'Salesman Phone', productName: 'Wah Wah Nimko (Rs. 20 MRP)' },
  shops: [], sales: [], payments: [], expenses: [], orders: [], sessions: [], activeSession: null, lastClosedSessionId: null
});
let state = freshState();
let db = null, receivedManually = false, toastTimer = null;
let currentDetailSaleId = null, currentDetailOrderId = null, currentDetailPaymentId = null, currentDetailExpenseId = null, currentDetailShopId = null;
let editingOrderId = null;
let snapCursor = 0, saveCount = 0, memoryMode = false, storageWarned = false, initDone = false;
function toast(msg, err = false) {
  const el = $('toast'); if (!el) return;
  el.textContent = String(msg ?? ''); el.style.background = err ? '#913c3c' : '#142b3b';
  el.classList.add('show'); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
/* ---------- Hardened persistence: IndexedDB primary + localStorage mirror + rotating snapshots ---------- */
const DB_NAME = 'ms-goods-salesman', DB_VERSION = 2;
const MIRROR_KEY = 'ms-salesman-state', RESCUE_KEY = 'ms-salesman-rescue';
const SNAP_KEYS = ['snap-0', 'snap-1', 'snap-2'];
function safeParse(s) { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
function readLocal(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function storageAvailable() { try { const k = '__ms_probe'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return true; } catch (e) { return false; } }
function looksLikeState(v) { return !!v && typeof v === 'object' && (Array.isArray(v.sales) || Array.isArray(v.shops) || Array.isArray(v.sessions) || !!v.settings); }
function openDb() {
  return new Promise(res => {
    if (!('indexedDB' in window)) return res(null);
    let settled = false;
    const finish = v => { if (!settled) { settled = true; res(v); } };
    let r;
    try { r = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return finish(null); }
    const timer = setTimeout(() => finish(null), 5000);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('state')) d.createObjectStore('state');
      if (!d.objectStoreNames.contains('backups')) d.createObjectStore('backups');
    };
    r.onsuccess = () => {
      clearTimeout(timer);
      const d = r.result;
      d.onversionchange = () => { try { d.close(); } catch (e) {} if (db === d) db = null; };
      finish(d);
    };
    r.onerror = () => { clearTimeout(timer); finish(null); };
    r.onblocked = () => { clearTimeout(timer); finish(null); };
  });
}
function idbRead(storeName, key) {
  return new Promise(res => {
    if (!db) return res(null);
    try {
      const tx = db.transaction(storeName, 'readonly');
      const rq = tx.objectStore(storeName).get(key);
      rq.onsuccess = () => res(rq.result ?? null);
      rq.onerror = () => res(null);
      tx.onabort = () => res(null);
    } catch (e) { res(null); }
  });
}
function idbWrite(storeName, key, value) {
  return new Promise((res, rej) => {
    if (!db) return rej(new Error('Database unavailable'));
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => res(true);
      tx.onerror = () => rej(tx.error || new Error('Write failed'));
      tx.onabort = () => rej(tx.error || new Error('Write aborted'));
    } catch (e) { rej(e); }
  });
}
function writeMirror(json) {
  try { localStorage.setItem(MIRROR_KEY, json); return true; }
  catch (e) {
    try { localStorage.removeItem(RESCUE_KEY); localStorage.setItem(MIRROR_KEY, json); return true; }
    catch (e2) { return false; }
  }
}
function rotateSnapshot(json) {
  if (!db) return;
  const key = SNAP_KEYS[snapCursor % SNAP_KEYS.length];
  snapCursor += 1;
  idbWrite('backups', key, { savedAt: new Date().toISOString(), json }).catch(() => {});
}
function emergencyRescue(json) {
  try { window.__msRescueJSON = json; } catch (e) {}
  try { localStorage.setItem(RESCUE_KEY, json); } catch (e) {}
}
function requestPersistence() {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {}
}
async function loadState() {
  db = await openDb();
  let recoveredFrom = '';
  let raw = await idbRead('state', 'main');
  if (!looksLikeState(raw)) {
    raw = null;
    for (const k of SNAP_KEYS) {
      const snap = await idbRead('backups', k);
      const parsed = safeParse(snap && snap.json);
      if (looksLikeState(parsed)) { raw = parsed; recoveredFrom = 'snapshot backup'; break; }
    }
    if (!raw) {
      const mirror = safeParse(readLocal(MIRROR_KEY));
      if (looksLikeState(mirror)) { raw = mirror; recoveredFrom = 'mirror backup'; }
    }
    if (!raw) {
      const rescue = safeParse(readLocal(RESCUE_KEY));
      if (looksLikeState(rescue)) { raw = rescue; recoveredFrom = 'emergency rescue'; }
    }
  }
  if (raw) {
    state = migrateState(raw);
    if (recoveredFrom) { toast(`Data recovered from ${recoveredFrom}.`); await saveState(); }
  } else {
    state = freshState();
  }
  if (!db && !storageAvailable()) {
    memoryMode = true; storageWarned = true;
    toast('Storage blocked (private mode?). Data stays in memory — export JSON before closing!', true);
  }
}
async function saveState() {
  let json;
  try { json = JSON.stringify(state); } catch (e) { toast('Save failed: unreadable data.', true); return false; }
  let idbOk = false;
  if (db) { try { await idbWrite('state', 'main', state); idbOk = true; } catch (e) { idbOk = false; } }
  const mirrorOk = writeMirror(json);
  if (idbOk) { saveCount += 1; if (saveCount % 10 === 1) rotateSnapshot(json); }
  if (idbOk || mirrorOk) {
    if (memoryMode) { memoryMode = false; storageWarned = false; toast('Storage working again — data saved.'); }
    return true;
  }
  memoryMode = true;
  emergencyRescue(json);
  if (!storageWarned) { storageWarned = true; toast('Storage full or blocked! Data in memory only — export JSON now (Settings).', true); }
  return false;
}
async function snapshotBeforeDanger(label) {
  try {
    const json = JSON.stringify(state);
    emergencyRescue(json);
    if (db) await idbWrite('backups', 'pre-danger', { savedAt: new Date().toISOString(), label: String(label || ''), json }).catch(() => {});
  } catch (e) {}
}
window.restoreLastSnapshot = async function () {
  const snap = db ? await idbRead('backups', 'pre-danger') : null;
  const parsed = safeParse(snap && snap.json) || safeParse(readLocal(RESCUE_KEY));
  if (!looksLikeState(parsed)) return toast('No rescue snapshot found.', true);
  if (!confirm(`Restore snapshot from ${snap && snap.savedAt ? snap.savedAt : 'emergency rescue'}? Current data will be replaced.`)) return;
  state = migrateState(parsed);
  if (await saveState()) { toast('Snapshot restored.'); populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings(); }
};
/* ---------- Sanitized migration (repairs every record, never throws) ---------- */
const sanText = (v, max) => String(v ?? '').slice(0, max);
const sanDate = (v, fb) => { const s = String(v ?? '').slice(0, 10); return isDateStr(s) ? s : fb; };
const sanIso = (v, fb) => { const d = new Date(v); return v && !isNaN(d.getTime()) ? d.toISOString() : fb; };
const sanId = (v, p) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)) ? v : makeId(p);
const sanCoord = (v, limit) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= limit ? n : null; };
const sanRef = v => (typeof v === 'string' && v) ? v.slice(0, 64) : null;
function migrateState(saved) {
  const base = freshState();
  if (!saved || typeof saved !== 'object') return base;
  const m = { ...base, ...saved };
  const nowIso = new Date().toISOString();
  m.settings = { ...base.settings, ...(saved.settings || {}) };
  m.settings.salesmanName = cleanName(m.settings.salesmanName) || 'Salesman';
  m.settings.defaultRate = Math.max(0, num(m.settings.defaultRate, 350));
  m.settings.creditDays = Math.max(1, Math.floor(num(m.settings.creditDays, 6)));
  m.settings.deviceName = cleanName(m.settings.deviceName) || 'Salesman Phone';
  m.settings.productName = cleanName(m.settings.productName) || base.settings.productName;
  ['shops', 'sales', 'payments', 'expenses', 'orders', 'sessions'].forEach(k => { if (!Array.isArray(m[k])) m[k] = []; m[k] = m[k].filter(x => x && typeof x === 'object'); });
  m.shops = m.shops.map(s => ({ id: sanId(s.id, 'shop'), name: cleanName(s.name) || 'Unnamed Shop', meta: cleanName(s.meta), createdAt: sanIso(s.createdAt, nowIso) }));
  m.sales = m.sales.map(s => {
    const quantity = Math.max(0, Math.floor(num(s.quantity, 0)));
    const unitPrice = Math.max(0, num(s.unitPrice, 0));
    const totalAmount = Math.max(0, num(s.totalAmount, quantity * unitPrice));
    const cashAmount = Math.min(totalAmount, Math.max(0, num(s.cashAmount, 0)));
    const creditAmount = Math.max(0, num(s.creditAmount, Math.round((totalAmount - cashAmount) * 100) / 100));
    const paymentType = ['cash', 'credit', 'partial'].includes(s.paymentType) ? s.paymentType : (cashAmount >= totalAmount ? 'cash' : (cashAmount <= 0 ? 'credit' : 'partial'));
    return {
      id: sanId(s.id, 'sale'), date: sanDate(s.date, today()), sessionId: sanRef(s.sessionId), createdAt: sanIso(s.createdAt, nowIso),
      shopId: sanRef(s.shopId), shopName: cleanName(s.shopName) || 'Unknown', productName: sanText(s.productName, 120),
      quantity, unitPrice, totalAmount, cashAmount, creditAmount, paymentType,
      latitude: sanCoord(s.latitude, 90), longitude: sanCoord(s.longitude, 180),
      accuracy: s.accuracy == null ? null : Math.max(0, num(s.accuracy, 0)), note: sanText(s.note, 500)
    };
  });
  m.payments = m.payments.map(p => ({
    id: sanId(p.id, 'payment'), date: sanDate(p.date, today()), sessionId: sanRef(p.sessionId),
    shopId: sanRef(p.shopId), shopName: cleanName(p.shopName) || 'Unknown',
    amount: Math.max(0, num(p.amount, 0)), note: sanText(p.note, 300) || 'Payment received', createdAt: sanIso(p.createdAt, nowIso)
  }));
  m.expenses = m.expenses.map(x => ({
    id: sanId(x.id, 'expense'), date: sanDate(x.date, today()), sessionId: sanRef(x.sessionId),
    category: cleanName(x.category).slice(0, 40) || 'Other', amount: Math.max(0, num(x.amount, 0)),
    description: sanText(x.description, 300), createdAt: sanIso(x.createdAt, nowIso)
  }));
  m.orders = m.orders.map(o => {
    const quantity = Math.max(1, Math.floor(num(o.quantity, 1)));
    const unitPrice = Math.max(0, num(o.unitPrice, m.settings.defaultRate));
    return {
      id: sanId(o.id, 'order'), shopId: sanRef(o.shopId), shopName: cleanName(o.shopName) || 'Unknown',
      dueDate: sanDate(o.dueDate, today()), quantity, unitPrice,
      totalAmount: Math.max(0, num(o.totalAmount, quantity * unitPrice)), note: sanText(o.note, 500),
      status: o.status === 'done' ? 'done' : 'pending',
      latitude: sanCoord(o.latitude, 90), longitude: sanCoord(o.longitude, 180),
      accuracy: o.accuracy == null ? null : Math.max(0, num(o.accuracy, 0)),
      createdAt: sanIso(o.createdAt, nowIso), sessionId: sanRef(o.sessionId),
      completedAt: o.completedAt ? sanIso(o.completedAt, nowIso) : null, convertedSaleId: sanRef(o.convertedSaleId)
    };
  });
  m.sessions = m.sessions.map(s => ({
    id: sanId(s.id, 'day'), date: sanDate(s.date, today()), openingCash: Math.max(0, num(s.openingCash, 0)),
    startedAt: sanIso(s.startedAt, nowIso), endedAt: s.endedAt ? sanIso(s.endedAt, nowIso) : null,
    status: s.status === 'closed' ? 'closed' : 'open',
    summary: (s.summary && typeof s.summary === 'object') ? s.summary : null,
    exportedAt: s.exportedAt ? sanIso(s.exportedAt, nowIso) : null
  }));
  if (m.activeSession && typeof m.activeSession === 'object' && m.activeSession.id) {
    const found = m.sessions.find(x => x.id === m.activeSession.id);
    if (found) { m.activeSession = found; } else { m.sessions.push(m.activeSession); }
    m.activeSession.status = 'open'; m.activeSession.endedAt = null;
  } else m.activeSession = null;
  m.lastClosedSessionId = sanRef(m.lastClosedSessionId);
  m.version = base.version;
  return m;
}
const activeSession = () => state.activeSession;
function requireDay() { if (!activeSession()) { toast('Start your day before recording transactions.', true); showScreen('home'); return false; } return true; }
function dateText(d) { return isDateStr(String(d ?? '').slice(0, 10)) ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'; }
function shortDateText(d) { return isDateStr(String(d ?? '').slice(0, 10)) ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-PK', { day: '2-digit', month: 'short' }) : '—'; }
function timeText(d) { const t = new Date(d); return d && !isNaN(t.getTime()) ? t.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit' }) : ''; }
function daysOld(d) { return !isDateStr(String(d ?? '').slice(0, 10)) ? 0 : Math.max(0, Math.floor((new Date(`${today()}T00:00:00`) - new Date(`${String(d).slice(0, 10)}T00:00:00`)) / 86400000)); }
function mapsLinkFor(lat, lng) { const la = sanCoord(lat, 90), ln = sanCoord(lng, 180); return (la == null || ln == null) ? null : `https://www.google.com/maps/search/?api=1&query=${la},${ln}`; }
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
    const credit = num(sale.creditAmount); if (credit <= 0) continue;
    const k = keyFor(sale);
    const row = grouped.get(k) || { shopId: sale.shopId, shopName: sale.shopName, sales: [], payments: 0 };
    row.sales.push({ date: sale.date, balance: credit }); grouped.set(k, row);
  }
  for (const p of state.payments) { const row = grouped.get(keyFor(p)); if (row) row.payments += num(p.amount); }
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
function filterByDate(list, f) { if (!f || f === 'ALL') return list; if (f === 'NONE') return []; return list.filter(x => x.date === f); }
function getHomeSelectedDate() { return $('homeDateSelect')?.value || today(); }
function getRangeLabel(f) {
  if (!f || f === 'ALL') return 'All History';
  if (f === 'NONE') return 'None (Dashboard 00)';
  if (f === today()) return `Today (${shortDateText(f)})`;
  if (f === yesterday()) return `Yesterday (${shortDateText(f)})`;
  return dateText(f);
}
/* ---------- Date selectors (rebuilt without fragile regex) ---------- */
function populateDateSelectors() {
  const ds = new Set([today(), yesterday()]);
  const addD = v => { if (isDateStr(v)) ds.add(v); };
  state.sessions.forEach(s => addD(s.date));
  state.sales.forEach(s => addD(s.date));
  state.payments.forEach(p => addD(p.date));
  state.expenses.forEach(e => addD(e.date));
  const sorted = [...ds].sort((a, b) => b.localeCompare(a));
  const opt = (v, label) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`;
  const dayOpts = opt(today(), `Today (${shortDateText(today())})`) + opt(yesterday(), `Yesterday (${shortDateText(yesterday())})`) + sorted.filter(d => d !== today() && d !== yesterday()).map(d => opt(d, dateText(d))).join('');
  const setSel = (el, html, fallback) => { if (!el) return; const prev = el.value || fallback; el.innerHTML = html; el.value = [...el.options].some(o => o.value === prev) ? prev : fallback; };
  setSel($('homeDateSelect'), dayOpts + opt('ALL', 'All History') + opt('NONE', 'None (0 / Hide)'), today());
  setSel($('historyRangeSelect'), opt('ALL', 'All History (All Days)') + opt('NONE', 'None') + dayOpts, 'ALL');
  setSel($('reportRangeSelect'), opt('ALL', 'All History (All Days)') + dayOpts + opt('ALL', 'All History'), 'ALL');
}
/* ---------- Home render (data-action delegated rows — apostrophe-safe) ---------- */
function renderHome() {
  const sel = getHomeSelectedDate();
  const sales = filterByDate(state.sales, sel);
  const payments = filterByDate(state.payments, sel);
  const expenses = filterByDate(state.expenses, sel);
  const value = sales.reduce((a, x) => a + num(x.totalAmount), 0);
  const cash = sales.reduce((a, x) => a + num(x.cashAmount), 0) + payments.reduce((a, x) => a + num(x.amount), 0);
  const credit = sales.reduce((a, x) => a + num(x.creditAmount), 0);
  const spend = expenses.reduce((a, x) => a + num(x.amount), 0);
  $('todaySales').textContent = money(value);
  $('todayPacks').textContent = `${sales.reduce((a, x) => a + num(x.quantity), 0)} packs`;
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
      $('homeOrdersList').innerHTML = dueOrders.map(o => `<div class="list-row alert" data-action="order-detail" data-id="${escapeHtml(o.id)}" style="cursor:pointer;"><div style="flex:1"><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${num(o.quantity)} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small></div><span class="tag red">DUE</span></div>`).join('');
    }
  }
  const logTitle = $('homeSalesLogTitle');
  if (logTitle) logTitle.textContent = sel === 'NONE' ? 'Sales Log (Hidden)' : (sel === 'ALL' ? 'Sales Log (All History)' : `Sales Log — ${shortDateText(sel)}`);
  const lc = $('todaySalesList');
  if (sel === 'NONE') { lc.innerHTML = '<div class="empty-state">Dashboard hidden (None selected). Select a date above to view data.</div>'; }
  else if (!sales.length) { lc.innerHTML = '<div class="empty-state">No sales recorded in this range.</div>'; }
  else {
    lc.innerHTML = [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(s => {
      const type = s.paymentType === 'cash' ? 'tag green' : (s.paymentType === 'credit' ? 'tag red' : 'tag');
      const tTxt = s.paymentType === 'cash' ? 'CASH' : (s.paymentType === 'credit' ? 'CREDIT' : 'PARTIAL');
      return `<div class="list-row" data-action="sale-detail" data-id="${escapeHtml(s.id)}" style="cursor:pointer;"><div style="flex:1"><b>${escapeHtml(s.shopName)}</b><small>${s.date !== today() ? dateText(s.date) + ' · ' : ''}${num(s.quantity)} packs · ${timeText(s.createdAt)} ${s.latitude ? '📍' : ''}</small></div><div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;"><strong>${money(s.totalAmount)}</strong><div style="display:flex; gap:5px; align-items:center;"><span class="${type}" style="font-size:7px">${tTxt}</span><button data-action="edit-sale" data-id="${escapeHtml(s.id)}" style="background:none;border:none;color:var(--teal);font-size:10px;font-weight:bold;cursor:pointer;padding:2px;">EDIT</button><button data-action="delete-sale" data-id="${escapeHtml(s.id)}" style="background:none;border:none;color:var(--red);font-size:10px;font-weight:bold;cursor:pointer;padding:2px;">DEL</button></div></div></div>`;
    }).join('');
  }
  const hc = $('homeCollectionsList');
  if (hc) { hc.innerHTML = (!payments.length || sel === 'NONE') ? '<div class="empty-state">No collections.</div>' : [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(p => `<div class="list-row" data-action="payment-detail" data-id="${escapeHtml(p.id)}" style="cursor:pointer;"><div><b>💵 ${escapeHtml(p.shopName)}</b><small>${p.date !== today() ? dateText(p.date) + ' · ' : ''}${timeText(p.createdAt)}</small></div><strong>${money(p.amount)}</strong></div>`).join(''); }
  const he = $('homeExpensesList');
  if (he) { he.innerHTML = (!expenses.length || sel === 'NONE') ? '<div class="empty-state">No expenses.</div>' : [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(x => `<div class="list-row" data-action="expense-detail" data-id="${escapeHtml(x.id)}" style="cursor:pointer;"><div><b>➖ ${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || '')} · ${x.date !== today() ? dateText(x.date) + ' · ' : ''}${timeText(x.createdAt)}</small></div><strong>${money(x.amount)}</strong></div>`).join(''); }
  const alerts = balances().filter(x => x.age >= num(state.settings.creditDays, 6));
  $('homeOverdue').innerHTML = alerts.length ? alerts.map(x => `<div class="list-row alert" data-action="shop-detail" data-id="${escapeHtml(x.shopId || '')}" data-name="${escapeHtml(x.shopName)}" style="cursor:pointer;"><div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · ${shortDateText(x.oldestDate)}</small></div><strong>${money(x.outstanding)}</strong></div>`).join('') : '<div class="empty-state">No overdue balances.</div>';
}
/* ---------- Detail views ---------- */
window.openSaleDetail = function (id) {
  const sale = state.sales.find(x => x.id === id); if (!sale) return toast('Sale not found', true);
  currentDetailSaleId = id; $('detailShopName').textContent = sale.shopName || 'Shop';
  const shopObj = findShopObj(sale.shopId, sale.shopName);
  const mapsUrl = mapsLinkFor(sale.latitude, sale.longitude);
  $('saleDetailBody').innerHTML = `<div class="detail-grid"><div><small>Date &amp; Time</small><b>${dateText(sale.date)} · ${timeText(sale.createdAt)}</b></div><div><small>Product</small><b>${escapeHtml(sale.productName || state.settings.productName)}</b></div><div><small>Packs</small><b>${num(sale.quantity)} packs</b></div><div><small>Rate</small><b>${money(sale.unitPrice)}</b></div><div><small>Total</small><b>${money(sale.totalAmount)}</b></div><div><small>Payment</small><b>${escapeHtml((sale.paymentType || '').toUpperCase())}</b></div><div><small>Cash</small><b>${money(sale.cashAmount)}</b></div><div><small>Udhaar</small><b style="color:${num(sale.creditAmount) > 0 ? 'var(--red)' : 'var(--green)'}">${money(sale.creditAmount)}</b></div>${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}</div>${sale.note ? `<p class="tiny-note" style="margin-top:10px"><b>Note:</b> ${escapeHtml(sale.note)}</p>` : ''}`;
  $('detailLocationCard').innerHTML = mapsUrl ? `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note" style="font-family:monospace">${Number(sale.latitude).toFixed(5)}, ${Number(sale.longitude).toFixed(5)} ${sale.accuracy ? `(±${Math.round(num(sale.accuracy))} m)` : ''}</p><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin:8px 0;">📍 Open in Google Maps</a><button type="button" class="outline-btn" style="width:100%" data-action="refresh-sale-gps">Update GPS</button>` : `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note">No GPS saved.</p><button type="button" class="primary-btn" data-action="refresh-sale-gps">⌖ Capture Location Now</button>`;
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
  const total = num(o.totalAmount, num(o.quantity) * num(o.unitPrice));
  $('orderDetailBody').innerHTML = `<div class="detail-grid"><div><small>Status</small><b>${escapeHtml((o.status || 'pending').toUpperCase())}</b></div><div><small>Due Date</small><b>${dateText(o.dueDate)}</b></div><div><small>Packs</small><b>${num(o.quantity)} packs</b></div><div><small>Agreed Rate</small><b>${money(o.unitPrice)}</b></div><div><small>Order Total</small><b>${money(total)}</b></div><div><small>Created</small><b>${timeText(o.createdAt)}</b></div>${shopObj?.meta ? `<div style="grid-column:1/-1"><small>Shop Meta</small><b>${escapeHtml(shopObj.meta)}</b></div>` : ''}</div>${o.note ? `<p class="tiny-note"><b>Note:</b> ${escapeHtml(o.note)}</p>` : ''}`;
  const mapsUrl = mapsLinkFor(o.latitude, o.longitude);
  $('orderDetailLocationCard').innerHTML = mapsUrl ? `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note" style="font-family:monospace">${Number(o.latitude).toFixed(5)}, ${Number(o.longitude).toFixed(5)}</p><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin:8px 0;">📍 Open in Google Maps</a><button type="button" class="outline-btn" style="width:100%" data-action="refresh-order-gps">Update GPS</button>` : `<div class="surface-heading"><h2>Shop Location</h2></div><p class="tiny-note">No GPS saved.</p><button type="button" class="primary-btn" data-action="refresh-order-gps">⌖ Capture Location Now</button>`;
  const deliverBtn = $('orderDetailDeliverBtn'), doneBtn = $('orderDetailDoneBtn');
  if (deliverBtn) deliverBtn.style.display = o.status === 'pending' ? 'block' : 'none';
  if (doneBtn) doneBtn.style.display = o.status === 'pending' ? 'block' : 'none';
  showScreen('order-detail');
};
window.refreshOrderLocation = function () {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  toast('Getting GPS…');
  navigator.geolocation.getCurrentPosition(async pos => {
    o.latitude = pos.coords.latitude; o.longitude = pos.coords.longitude; o.accuracy = pos.coords.accuracy;
    if (await saveState()) { toast('Location saved.'); window.openOrderDetail(o.id); renderOrders(); renderHome(); }
  }, err => toast(err.message || 'GPS failed', true), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
};
window.openPaymentDetail = function (id) {
  const p = state.payments.find(x => x.id === id); if (!p) return;
  currentDetailPaymentId = id; $('paymentDetailShop').textContent = p.shopName || 'Shop';
  $('paymentDetailBody').innerHTML = `<div class="detail-grid"><div><small>Amount</small><b>${money(p.amount)}</b></div><div><small>Date</small><b>${dateText(p.date)} · ${timeText(p.createdAt)}</b></div><div><small>Note</small><b>${escapeHtml(p.note || 'Payment received')}</b></div></div>`;
  showScreen('payment-detail');
};
window.openExpenseDetail = function (id) {
  const x = state.expenses.find(e => e.id === id); if (!x) return;
  currentDetailExpenseId = id; $('expenseDetailTitle').textContent = x.category || 'Expense';
  $('expenseDetailBody').innerHTML = `<div class="detail-grid"><div><small>Category</small><b>${escapeHtml(x.category)}</b></div><div><small>Amount</small><b>${money(x.amount)}</b></div><div><small>Date</small><b>${dateText(x.date)} · ${timeText(x.createdAt)}</b></div><div><small>Description</small><b>${escapeHtml(x.description || '—')}</b></div></div>`;
  showScreen('expense-detail');
};
window.openShopDetail = function (shopId, shopName) {
  const shopObj = findShopObj(shopId, shopName); currentDetailShopId = shopObj ? shopObj.id : null;
  const name = shopObj ? shopObj.name : cleanName(shopName); $('shopDetailName').textContent = name;
  const bal = balances().find(b => (shopObj && b.shopId === shopObj.id) || cleanName(b.shopName).toLowerCase() === name.toLowerCase());
  const sales = state.sales.filter(s => (shopObj && s.shopId === shopObj.id) || cleanName(s.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const payments = state.payments.filter(p => (shopObj && p.shopId === shopObj.id) || cleanName(p.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const orders = state.orders.filter(o => (shopObj && o.shopId === shopObj.id) || cleanName(o.shopName).toLowerCase() === name.toLowerCase()).sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)));
  const lastLoc = sales.find(s => mapsLinkFor(s.latitude, s.longitude));
  const lastMaps = lastLoc ? mapsLinkFor(lastLoc.latitude, lastLoc.longitude) : null;
  $('shopDetailBody').innerHTML = `<div class="detail-grid"><div><small>Meta</small><b>${escapeHtml(shopObj?.meta || '—')}</b></div><div><small>Outstanding</small><b style="color:${bal ? 'var(--red)' : 'var(--green)'}">${money(bal?.outstanding || 0)}</b></div><div><small>Total Sales</small><b>${money(sales.reduce((a, s) => a + num(s.totalAmount), 0))}</b></div><div><small>Total Packs</small><b>${sales.reduce((a, s) => a + num(s.quantity), 0)} packs</b></div></div>${lastMaps ? `<a href="${escapeHtml(lastMaps)}" target="_blank" rel="noopener" class="primary-btn" style="display:block;text-align:center;text-decoration:none;margin-top:10px;">📍 Open Shop in Google Maps</a>` : ''}`;
  $('shopDetailSales').innerHTML = sales.length ? sales.map(s => `<div class="list-row" data-action="sale-detail" data-id="${escapeHtml(s.id)}" style="cursor:pointer;"><div><b>${dateText(s.date)}</b><small>${num(s.quantity)} packs @ ${money(s.unitPrice)} ${s.latitude ? '📍' : ''}</small></div><strong>${money(s.totalAmount)}</strong></div>`).join('') : '<div class="empty-state">No sales.</div>';
  $('shopDetailPayments').innerHTML = payments.length ? payments.map(p => `<div class="list-row" data-action="payment-detail" data-id="${escapeHtml(p.id)}" style="cursor:pointer;"><div><b>${dateText(p.date)}</b><small>${timeText(p.createdAt)}</small></div><strong>${money(p.amount)}</strong></div>`).join('') : '<div class="empty-state">No collections.</div>';
  $('shopDetailOrders').innerHTML = orders.length ? orders.map(o => `<div class="list-row" data-action="order-detail" data-id="${escapeHtml(o.id)}" style="cursor:pointer;"><div><b>Due ${dateText(o.dueDate)}</b><small>${num(o.quantity)} packs @ ${money(o.unitPrice)}</small></div><span class="tag ${o.status === 'done' ? 'green' : 'red'}">${o.status === 'done' ? 'DONE' : 'PENDING'}</span></div>`).join('') : '<div class="empty-state">No orders.</div>';
  const eb = $('shopDetailEditBtn');
  if (eb) { if (shopObj) { eb.style.display = 'block'; eb.onclick = () => window.editShopName(shopObj.id); } else eb.style.display = 'none'; }
  showScreen('shop-detail');
};
// CONTINUE PART 2 — wait for me./* ---------- Orders render ---------- */
function renderOrders() {
  const all = state.orders || [], t = today();
  const due = all.filter(o => o.status === 'pending' && o.dueDate <= t).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const up = all.filter(o => o.status === 'pending' && o.dueDate > t).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  const done = all.filter(o => o.status !== 'pending').sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate))).slice(0, 30);
  const row = (o, isDone = false) => `<div class="list-row ${!isDone && o.dueDate <= t ? 'alert' : ''}" data-action="order-detail" data-id="${escapeHtml(o.id)}" style="cursor:pointer;"><div style="flex:1"><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${num(o.quantity)} packs @ ${money(o.unitPrice)} ${o.latitude ? '📍' : ''}</small>${o.note ? `<small>📝 ${escapeHtml(o.note)}</small>` : ''}</div><span class="tag ${isDone ? 'green' : (o.dueDate <= t ? 'red' : '')}">${isDone ? 'DONE' : (o.dueDate <= t ? 'DUE' : 'VIEW')}</span></div>`;
  const dl = $('ordersDueList'); if (dl) dl.innerHTML = due.length ? due.map(o => row(o, false)).join('') : '<div class="empty-state">No orders due today.</div>';
  const ul = $('ordersUpcomingList'); if (ul) ul.innerHTML = up.length ? up.map(o => row(o, false)).join('') : '<div class="empty-state">No upcoming orders.</div>';
  const cl = $('ordersDoneList'); if (cl) cl.innerHTML = done.length ? done.map(o => row(o, true)).join('') : '<div class="empty-state">No completed orders.</div>';
  const sl = $('shopListOrders'); if (sl) sl.innerHTML = state.shops.map(s => `<option value="${escapeHtml(s.name)}"></option>`).join('');
}
window.openOrderInSale = function (orderId) {
  const o = state.orders.find(x => x.id === orderId); if (!o) return toast('Order not found', true);
  if (!requireDay()) return;
  resetSaleForm();
  $('shopName').value = o.shopName; $('saleQty').value = num(o.quantity, 1); $('saleRate').value = num(o.unitPrice, state.settings.defaultRate);
  $('saleNote').value = o.note ? `Order (${o.dueDate}): ${o.note}` : `Order (${o.dueDate})`;
  $('convertingOrderId').value = o.id; receivedManually = false;
  if (o.latitude != null && o.longitude != null) showLocation(o.latitude, o.longitude, num(o.accuracy)); else clearLocation();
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
  await snapshotBeforeDanger('delete-order');
  state.orders = state.orders.filter(x => x.id !== id);
  if (await saveState()) { toast('Order deleted.'); renderOrders(); renderHome(); if (currentDetailOrderId === id) showScreen('orders'); }
};
function renderCredit() {
  const rows = balances().sort((a, b) => b.outstanding - a.outstanding);
  const total = rows.reduce((a, x) => a + num(x.outstanding), 0);
  const th = num(state.settings.creditDays, 6);
  const overdue = rows.filter(x => x.age >= th);
  const to = $('totalOutstanding'); if (to) to.textContent = money(total);
  const oc = $('overdueCount'); if (oc) oc.textContent = `${overdue.length} overdue accounts`;
  const cl = $('creditList');
  if (cl) cl.innerHTML = rows.length ? rows.map(x => `<div class="list-row ${x.age >= th ? 'alert' : ''}" data-action="shop-detail" data-id="${escapeHtml(x.shopId || '')}" data-name="${escapeHtml(x.shopName)}" style="cursor:pointer;"><div><b>${escapeHtml(x.shopName)}</b><small>${money(x.outstanding)} · oldest ${shortDateText(x.oldestDate)} · ${x.age} days</small></div><span class="tag ${x.age >= th ? 'red' : 'green'}">${x.age >= th ? 'OVERDUE' : 'OPEN'}</span></div>`).join('') : '<div class="empty-state">No customer credit outstanding.</div>';
  const colls = [...state.payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 60);
  const tc = $('todayCollectionsList');
  if (tc) tc.innerHTML = colls.length ? colls.map(p => `<div class="list-row" data-action="payment-detail" data-id="${escapeHtml(p.id)}" style="cursor:pointer;"><div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)} · ${timeText(p.createdAt)}</small></div><div style="display:flex;align-items:center;gap:6px;"><strong>${money(p.amount)}</strong><span class="tag green">VIEW</span></div></div>`).join('') : '<div class="empty-state">No collections.</div>';
  renderShopInputs();
}
function renderExpenses() {
  const sel = getHomeSelectedDate();
  const rows = filterByDate(state.expenses, sel).slice().reverse();
  const title = $('expenseListTitle');
  if (title) title.textContent = sel === 'ALL' ? 'All Expenses' : (sel === 'NONE' ? 'Expenses (None selected)' : `Expenses — ${shortDateText(sel)}`);
  const el = $('expenseList');
  if (el) el.innerHTML = rows.length ? rows.map(x => `<div class="list-row" data-action="expense-detail" data-id="${escapeHtml(x.id)}" style="cursor:pointer;"><div><b>${escapeHtml(x.category)}</b><small>${escapeHtml(x.description || '')} · ${dateText(x.date)}</small></div><div style="display:flex;align-items:center;gap:6px;"><strong>${money(x.amount)}</strong><button data-action="delete-expense" data-id="${escapeHtml(x.id)}" style="background:none;border:none;color:var(--red);font-size:10px;font-weight:bold;cursor:pointer;">DEL</button></div></div>`).join('') : '<div class="empty-state">No expenses recorded.</div>';
}
function renderShops() {
  const rows = state.shops.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const bals = balances();
  const dir = $('shopDirectory');
  if (dir) dir.innerHTML = rows.length ? rows.map(x => {
    const bal = bals.find(y => y.shopId === x.id);
    return `<div class="list-row" data-action="shop-detail" data-id="${escapeHtml(x.id)}" data-name="${escapeHtml(x.name)}" style="cursor:pointer;"><div style="flex:1"><b>${escapeHtml(x.name)}</b><small>${escapeHtml(x.meta || 'Customer')}</small></div><div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;"><strong>${money(bal?.outstanding || 0)}</strong><button data-action="edit-shop" data-id="${escapeHtml(x.id)}" style="background:none;border:none;color:var(--teal);font-size:10px;font-weight:bold;cursor:pointer;">EDIT</button></div></div>`;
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
  const orders = state.orders.filter(o => range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && String(o.createdAt).slice(0, 10) === range))));
  const sb = $('historySummaryBox');
  if (sb) sb.innerHTML = [['Sales', money(sales.reduce((a, s) => a + num(s.totalAmount), 0))], ['Packs', sales.reduce((a, s) => a + num(s.quantity), 0)], ['Collections', money(payments.reduce((a, p) => a + num(p.amount), 0))], ['Expenses', money(expenses.reduce((a, e) => a + num(e.amount), 0))]].map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
  const hs = $('historySalesList');
  if (hs) hs.innerHTML = sales.length ? [...sales].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(s => `<div class="list-row" data-action="sale-detail" data-id="${escapeHtml(s.id)}" style="cursor:pointer;"><div><b>${escapeHtml(s.shopName)}</b><small>${dateText(s.date)} · ${num(s.quantity)} packs ${s.latitude ? '📍' : ''}</small></div><strong>${money(s.totalAmount)}</strong></div>`).join('') : '<div class="empty-state">No sales.</div>';
  const hp = $('historyPaymentsList');
  if (hp) hp.innerHTML = payments.length ? [...payments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(p => `<div class="list-row" data-action="payment-detail" data-id="${escapeHtml(p.id)}" style="cursor:pointer;"><div><b>${escapeHtml(p.shopName)}</b><small>${dateText(p.date)}</small></div><strong>${money(p.amount)}</strong></div>`).join('') : '<div class="empty-state">No collections.</div>';
  const he = $('historyExpensesList');
  if (he) he.innerHTML = expenses.length ? [...expenses].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(e => `<div class="list-row" data-action="expense-detail" data-id="${escapeHtml(e.id)}" style="cursor:pointer;"><div><b>${escapeHtml(e.category)}</b><small>${dateText(e.date)}</small></div><strong>${money(e.amount)}</strong></div>`).join('') : '<div class="empty-state">No expenses.</div>';
  const ho = $('historyOrdersList');
  if (ho) ho.innerHTML = orders.length ? orders.map(o => `<div class="list-row" data-action="order-detail" data-id="${escapeHtml(o.id)}" style="cursor:pointer;"><div><b>${escapeHtml(o.shopName)}</b><small>Due ${shortDateText(o.dueDate)} · ${num(o.quantity)} packs</small></div><span class="tag ${o.status === 'done' ? 'green' : 'red'}">${escapeHtml((o.status || 'pending').toUpperCase())}</span></div>`).join('') : '<div class="empty-state">No orders.</div>';
}
function renderSettings() {
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('salesmanName', state.settings.salesmanName || 'Salesman');
  set('defaultRate', state.settings.defaultRate);
  set('creditDays', state.settings.creditDays);
  set('deviceName', state.settings.deviceName);
  set('productName', state.settings.productName);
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
function safeRun(fn, label) { try { fn(); } catch (e) { toast((label || 'View') + ' error: ' + (e && e.message ? e.message : 'unknown'), true); } }
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(x => x.classList.toggle('active', x.id === `screen-${name}`));
  document.querySelectorAll('.bottom-nav button').forEach(x => x.classList.toggle('active', x.dataset.screen === name || (name === 'settings' && x.dataset.screen === 'home')));
  if (name !== 'sale') safeRun(resetSaleForm, 'Sale form');
  if (name === 'home') safeRun(renderHome, 'Home');
  if (name === 'credit') safeRun(renderCredit, 'Udhaar');
  if (name === 'expense') safeRun(renderExpenses, 'Expenses');
  if (name === 'shops') safeRun(renderShops, 'Shops');
  if (name === 'orders') safeRun(renderOrders, 'Orders');
  if (name === 'history') safeRun(renderHistoryScreen, 'History');
  if (name === 'report') safeRun(renderReportScreen, 'Reports');
  if (name === 'settings') safeRun(renderSettings, 'Settings');
  window.scrollTo(0, 0);
}
/* ---------- Single delegated click handler (data-action rows + data-screen nav) ---------- */
document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const act = t.closest('[data-action]');
  if (act) {
    const id = act.dataset.id || '';
    const a = act.dataset.action;
    if (a === 'sale-detail') window.openSaleDetail(id);
    else if (a === 'edit-sale') window.editSale(id);
    else if (a === 'delete-sale') window.deleteSale(id);
    else if (a === 'order-detail') window.openOrderDetail(id);
    else if (a === 'payment-detail') window.openPaymentDetail(id);
    else if (a === 'expense-detail') window.openExpenseDetail(id);
    else if (a === 'delete-expense') window.deleteExpense(id);
    else if (a === 'shop-detail') window.openShopDetail(id, act.dataset.name || '');
    else if (a === 'edit-shop') window.editShopName(id);
    else if (a === 'refresh-sale-gps') window.refreshSaleLocation();
    else if (a === 'refresh-order-gps') window.refreshOrderLocation();
    return;
  }
  const nav = t.closest('[data-screen]');
  if (nav) showScreen(nav.dataset.screen);
});
$('openSettingsBtn')?.addEventListener('click', () => showScreen('settings'));
$('openHistoryBtn')?.addEventListener('click', () => showScreen('history'));
/* ---------- Sale form ---------- */
function updateSaleTotal() {
  const qEl = $('saleQty'), rEl = $('saleRate'), aEl = $('amountReceived');
  if (!qEl || !rEl || !aEl) return;
  const total = Math.max(0, num(qEl.value)) * Math.max(0, num(rEl.value));
  const st = $('saleTotal'); if (st) st.textContent = money(total);
  if (!receivedManually) aEl.value = total.toFixed(2);
  const paid = Math.min(total, Math.max(0, num(aEl.value)));
  const due = total - paid;
  const ph = $('paymentHint');
  if (ph) { ph.textContent = due > 0 ? `Balance will be added to Udhaar: ${money(due)}` : 'Fully paid sale'; ph.classList.toggle('due', due > 0); }
}
$('saleQty')?.addEventListener('input', updateSaleTotal);
$('saleRate')?.addEventListener('input', updateSaleTotal);
$('amountReceived')?.addEventListener('input', () => { receivedManually = true; updateSaleTotal(); });
function clearLocation() {
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('gpsLat', ''); set('gpsLng', ''); set('gpsAccuracy', '');
  const ls = $('locationStatus'); if (ls) ls.textContent = 'Optional. Capture GPS when available.';
  const lc = $('locationCoords'); if (lc) lc.style.display = 'none';
  const ml = $('locationMapLink'); if (ml) ml.style.display = 'none';
  const lb = $('locationBox'); if (lb) { lb.style.borderColor = 'var(--line)'; lb.style.background = ''; }
}
function showLocation(lat, lng, acc) {
  const la = sanCoord(lat, 90), ln = sanCoord(lng, 180);
  if (la == null || ln == null) return clearLocation();
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('gpsLat', la); set('gpsLng', ln); set('gpsAccuracy', Math.max(0, num(acc)));
  const ls = $('locationStatus'); if (ls) ls.textContent = `Location saved · accuracy ${Math.round(num(acc))} m`;
  const lc = $('locationCoords'); if (lc) { lc.style.display = 'block'; lc.textContent = `${la.toFixed(5)}, ${ln.toFixed(5)}`; }
  const ml = $('locationMapLink'); if (ml) { ml.style.display = 'inline-block'; ml.href = mapsLinkFor(la, ln) || '#'; }
  const lb = $('locationBox'); if (lb) { lb.style.borderColor = 'var(--teal)'; lb.style.background = '#f0fdfa'; }
}
function clearOrderLocation() {
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('orderGpsLat', ''); set('orderGpsLng', ''); set('orderGpsAccuracy', '');
  const ls = $('orderLocationStatus'); if (ls) ls.textContent = 'Optional. Capture shop GPS for delivery.';
  const lc = $('orderLocationCoords'); if (lc) lc.style.display = 'none';
  const ml = $('orderLocationMapLink'); if (ml) ml.style.display = 'none';
  const lb = $('orderLocationBox'); if (lb) { lb.style.borderColor = 'var(--line)'; lb.style.background = ''; }
}
function showOrderLocation(lat, lng, acc) {
  const la = sanCoord(lat, 90), ln = sanCoord(lng, 180);
  if (la == null || ln == null) return clearOrderLocation();
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('orderGpsLat', la); set('orderGpsLng', ln); set('orderGpsAccuracy', Math.max(0, num(acc)));
  const ls = $('orderLocationStatus'); if (ls) ls.textContent = `Location saved · accuracy ${Math.round(num(acc))} m`;
  const lc = $('orderLocationCoords'); if (lc) { lc.style.display = 'block'; lc.textContent = `${la.toFixed(5)}, ${ln.toFixed(5)}`; }
  const ml = $('orderLocationMapLink'); if (ml) { ml.style.display = 'inline-block'; ml.href = mapsLinkFor(la, ln) || '#'; }
  const lb = $('orderLocationBox'); if (lb) { lb.style.borderColor = 'var(--teal)'; lb.style.background = '#f0fdfa'; }
}
function resetSaleForm() {
  const f = $('saleForm'); if (!f) return;
  f.reset();
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('editSaleId', ''); set('convertingOrderId', '');
  const ft = $('saleFormTitle'); if (ft) ft.textContent = 'New sale';
  const sb = $('saveSaleBtn'); if (sb) sb.textContent = 'Save sale';
  $('cancelEditBtn')?.classList.add('hidden');
  $('convertingOrderBanner')?.classList.add('hidden');
  receivedManually = false; clearLocation();
  set('saleRate', state.settings.defaultRate); set('amountReceived', state.settings.defaultRate);
  updateSaleTotal();
}
window.editSale = function (id) {
  const s = state.sales.find(x => x.id === id); if (!s) return toast('Sale not found', true);
  const set = (id2, v) => { const el = $(id2); if (el) el.value = v; };
  set('editSaleId', s.id); set('convertingOrderId', '');
  set('shopName', s.shopName); set('saleQty', s.quantity); set('saleRate', s.unitPrice);
  set('amountReceived', s.cashAmount); set('saleNote', s.note || '');
  if (s.latitude != null && s.longitude != null) showLocation(s.latitude, s.longitude, num(s.accuracy)); else clearLocation();
  const ft = $('saleFormTitle'); if (ft) ft.textContent = 'Edit Sale';
  const sb = $('saveSaleBtn'); if (sb) sb.textContent = 'Update Sale';
  $('cancelEditBtn')?.classList.remove('hidden');
  receivedManually = true; updateSaleTotal(); showScreen('sale');
};
window.deleteSale = async function (id) {
  const s = state.sales.find(x => x.id === id); if (!s) return;
  if (!confirm(`Delete sale for ${s.shopName} ${money(s.totalAmount)}?`)) return;
  await snapshotBeforeDanger('delete-sale');
  state.sales = state.sales.filter(x => x.id !== id);
  if (await saveState()) { toast('Sale deleted.'); renderHome(); renderCredit(); if (currentDetailSaleId === id) showScreen('home'); }
};
window.deletePayment = async function (id) {
  const p = state.payments.find(x => x.id === id); if (!p) return;
  if (!confirm(`Delete payment ${money(p.amount)} from ${p.shopName}?`)) return;
  await snapshotBeforeDanger('delete-payment');
  state.payments = state.payments.filter(x => x.id !== id);
  if (await saveState()) { toast('Payment deleted.'); renderCredit(); renderHome(); if (currentDetailPaymentId === id) showScreen('credit'); }
};
window.deleteExpense = async function (id) {
  const e = state.expenses.find(x => x.id === id); if (!e) return;
  if (!confirm(`Delete expense ${e.category} ${money(e.amount)}?`)) return;
  await snapshotBeforeDanger('delete-expense');
  state.expenses = state.expenses.filter(x => x.id !== id);
  if (await saveState()) { toast('Expense deleted.'); renderExpenses(); renderHome(); if (currentDetailExpenseId === id) showScreen('expense'); }
};
$('detailEditBtn')?.addEventListener('click', () => currentDetailSaleId && window.editSale(currentDetailSaleId));
$('detailDeleteBtn')?.addEventListener('click', () => currentDetailSaleId && window.deleteSale(currentDetailSaleId));
$('detailReceiptBtn')?.addEventListener('click', () => {
  const sale = state.sales.find(x => x.id === currentDetailSaleId); if (!sale) return;
  downloadForSalesman(buildSaleReceiptHtml(sale), `Receipt-${safeFilePart(sale.shopName)}-${sale.date}.html`, 'text/html;charset=utf-8');
  toast('Receipt created — open & Print / Save PDF.');
});
$('paymentDetailDeleteBtn')?.addEventListener('click', () => currentDetailPaymentId && window.deletePayment(currentDetailPaymentId));
$('expenseDetailDeleteBtn')?.addEventListener('click', () => currentDetailExpenseId && window.deleteExpense(currentDetailExpenseId));
$('orderDetailDeliverBtn')?.addEventListener('click', () => currentDetailOrderId && window.openOrderInSale(currentDetailOrderId));
$('orderDetailDoneBtn')?.addEventListener('click', () => currentDetailOrderId && window.markOrderDone(currentDetailOrderId));
$('orderDetailDeleteBtn')?.addEventListener('click', () => currentDetailOrderId && window.deleteOrder(currentDetailOrderId));
$('orderDetailEditBtn')?.addEventListener('click', () => {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  editingOrderId = o.id;
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('orderShopName', o.shopName); set('orderDueDate', o.dueDate);
  set('orderQty', o.quantity); set('orderRate', o.unitPrice); set('orderNote', o.note || '');
  if (o.latitude != null && o.longitude != null) showOrderLocation(o.latitude, o.longitude, num(o.accuracy)); else clearOrderLocation();
  updateOrderTotalPreview(); showScreen('orders');
});
$('orderDetailBillBtn')?.addEventListener('click', () => {
  const o = state.orders.find(x => x.id === currentDetailOrderId); if (!o) return;
  downloadForSalesman(buildOrderBillHtml(o), `Order-Bill-${safeFilePart(o.shopName)}-${o.dueDate}.html`, 'text/html;charset=utf-8');
  toast('Order bill created — open & Print / Save PDF.');
});
$('shopDetailStatementBtn')?.addEventListener('click', () => {
  const shopObj = findShopObj(currentDetailShopId, $('shopDetailName')?.textContent || '');
  if (!shopObj) return toast('Shop not found', true);
  downloadForSalesman(buildShopStatementHtml(shopObj), `Account-Statement-${safeFilePart(shopObj.name)}.html`, 'text/html;charset=utf-8');
  toast('Account statement created — open & Print / Save PDF.');
});
$('saleForm')?.addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  try {
    const shop = ensureShop($('shopName').value);
    const quantity = Math.floor(num($('saleQty').value));
    const unitPrice = num($('saleRate').value);
    if (!Number.isFinite(quantity) || quantity < 1) throw new Error('Enter valid quantity.');
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) throw new Error('Enter valid rate.');
    const totalAmount = Math.round(quantity * unitPrice * 100) / 100;
    const rawCash = num($('amountReceived').value);
    const cashAmount = Math.min(totalAmount, Math.max(0, Number.isFinite(rawCash) ? rawCash : 0));
    const editId = $('editSaleId').value, convertingOrderId = $('convertingOrderId').value;
    const saleData = {
      shopId: shop.id, shopName: shop.name, productName: state.settings.productName,
      quantity, unitPrice, totalAmount, cashAmount,
      creditAmount: Math.round((totalAmount - cashAmount) * 100) / 100,
      paymentType: cashAmount >= totalAmount ? 'cash' : (cashAmount <= 0 ? 'credit' : 'partial'),
      latitude: sanCoord($('gpsLat').value, 90), longitude: sanCoord($('gpsLng').value, 180),
      accuracy: $('gpsAccuracy').value ? Math.max(0, num($('gpsAccuracy').value)) : null,
      note: String($('saleNote').value || '').trim().slice(0, 500)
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
        if (ord.latitude != null && saleData.latitude == null) {
          const s = state.sales.find(x => x.id === savedId);
          if (s) { s.latitude = ord.latitude; s.longitude = ord.longitude; s.accuracy = ord.accuracy; }
        }
      }
    }
    if (await saveState()) { renderShopInputs(); renderOrders(); showScreen('home'); }
  } catch (err) { toast(err.message, true); }
});
$('cancelEditBtn')?.addEventListener('click', () => { resetSaleForm(); showScreen('home'); });
$('backFromSaleBtn')?.addEventListener('click', () => { resetSaleForm(); showScreen('home'); });
$('quickAddFutureFromSale')?.addEventListener('click', () => {
  const v = $('shopName').value; if (!v.trim()) return toast('Pehle shop name likhein.', true);
  showScreen('orders');
  const set = (id, val) => { const el = $(id); if (el) el.value = val; };
  set('orderShopName', v); set('orderDueDate', tomorrow());
  set('orderQty', $('saleQty').value || 1); set('orderRate', $('saleRate').value || state.settings.defaultRate);
  set('orderNote', $('saleNote').value || '');
  if ($('gpsLat').value && $('gpsLng').value) showOrderLocation(num($('gpsLat').value), num($('gpsLng').value), num($('gpsAccuracy').value));
  updateOrderTotalPreview();
});
$('captureLocationBtn')?.addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  $('locationStatus').textContent = 'Requesting location…';
  navigator.geolocation.getCurrentPosition(pos => { showLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy); toast('Location captured.'); }, err => { $('locationStatus').textContent = 'Location unavailable.'; toast(err.message || 'GPS failed', true); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});
$('captureOrderLocationBtn')?.addEventListener('click', () => {
  if (!navigator.geolocation) return toast('GPS not supported.', true);
  $('orderLocationStatus').textContent = 'Requesting location…';
  navigator.geolocation.getCurrentPosition(pos => { showOrderLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy); toast('Location captured for order.'); }, err => { $('orderLocationStatus').textContent = 'Location unavailable.'; toast(err.message || 'GPS failed', true); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});
function updateOrderTotalPreview() {
  const q = Math.max(0, num($('orderQty')?.value)), r = Math.max(0, num($('orderRate')?.value));
  const el = $('orderTotalPreview'); if (el) el.textContent = money(q * r);
}
$('orderQty')?.addEventListener('input', updateOrderTotalPreview);
$('orderRate')?.addEventListener('input', updateOrderTotalPreview);
$('orderForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const shop = ensureShop($('orderShopName').value);
    const rawDue = $('orderDueDate').value;
    const dueDate = isDateStr(rawDue) ? rawDue : tomorrow();
    const quantity = Math.max(1, Math.floor(num($('orderQty').value, 1)));
    const unitPrice = Math.max(0, num($('orderRate').value, state.settings.defaultRate));
    const note = cleanName($('orderNote').value);
    const payload = {
      shopId: shop.id, shopName: shop.name, dueDate, quantity, unitPrice,
      totalAmount: Math.round(quantity * unitPrice * 100) / 100, note,
      latitude: sanCoord($('orderGpsLat').value, 90), longitude: sanCoord($('orderGpsLng').value, 180),
      accuracy: $('orderGpsAccuracy').value ? Math.max(0, num($('orderGpsAccuracy').value)) : null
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
$('collectionForm')?.addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  try {
    const sel = $('collectionShop').value;
    const bal = balances().find(x => x.shopId === sel || x.shopName === sel);
    const amt = Math.round(num($('collectionAmount').value) * 100) / 100;
    if (!bal) throw new Error('Select customer with outstanding balance.');
    if (!Number.isFinite(amt) || amt <= 0 || amt > bal.outstanding + 0.01) throw new Error(`Enter amount up to ${money(bal.outstanding)}.`);
    state.payments.push({ id: makeId('payment'), date: today(), sessionId: activeSession().id, shopId: bal.shopId, shopName: bal.shopName, amount: amt, note: 'Payment received', createdAt: new Date().toISOString() });
    if (await saveState()) { toast('Collection saved.'); $('collectionForm').reset(); renderCredit(); renderHome(); }
  } catch (err) { toast(err.message, true); }
});
$('expenseForm')?.addEventListener('submit', async e => {
  e.preventDefault(); if (!requireDay()) return;
  const amt = Math.round(num($('expenseAmount').value) * 100) / 100;
  if (!Number.isFinite(amt) || amt <= 0) return toast('Enter valid amount.', true);
  state.expenses.push({ id: makeId('expense'), date: today(), sessionId: activeSession().id, category: cleanName($('expenseCategory').value).slice(0, 40) || 'Other', amount: amt, description: String($('expenseDescription').value || '').trim().slice(0, 300), createdAt: new Date().toISOString() });
  if (await saveState()) { toast('Expense saved.'); $('expenseForm').reset(); renderExpenses(); renderHome(); }
});
$('shopForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    ensureShop($('newShopName').value, String($('newShopMeta').value || '').trim());
    if (await saveState()) { toast('Shop added.'); $('shopForm').reset(); renderShops(); renderShopInputs(); }
  } catch (err) { toast(err.message, true); }
});
$('settingsForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const rate = num($('defaultRate').value), days = Math.floor(num($('creditDays').value));
  if (!Number.isFinite(rate) || rate < 0) return toast('Invalid default rate.', true);
  if (!Number.isFinite(days) || days < 1) return toast('Credit days >= 1.', true);
  state.settings.salesmanName = cleanName($('salesmanName').value) || 'Salesman';
  state.settings.defaultRate = rate; state.settings.creditDays = days;
  state.settings.deviceName = cleanName($('deviceName').value) || 'Salesman Phone';
  state.settings.productName = cleanName($('productName').value) || 'Wah Wah Nimko (Rs. 20 MRP)';
  if (await saveState()) { toast('Settings saved.'); $('saleRate').value = state.settings.defaultRate; receivedManually = false; updateSaleTotal(); renderHome(); }
});
/* ---------- Day start/end ---------- */
$('startDayBtn')?.addEventListener('click', async () => {
  if (activeSession()) return toast('Day already open.', true);
  const op = Math.max(0, num($('openingCash').value));
  state.activeSession = { id: makeId('day'), date: today(), openingCash: op, startedAt: new Date().toISOString(), status: 'open' };
  state.sessions.push(state.activeSession);
  $('endSummary')?.classList.add('hidden'); $('exportDayBtn')?.classList.add('hidden');
  if (await saveState()) { $('openingCash').value = '0'; toast('Day started.'); populateDateSelectors(); renderHome(); }
});
function sessionSummary(s) {
  const sales = state.sales.filter(x => x.sessionId === s.id), pay = state.payments.filter(x => x.sessionId === s.id), exp = state.expenses.filter(x => x.sessionId === s.id);
  return {
    salesValue: sales.reduce((a, x) => a + num(x.totalAmount), 0), packs: sales.reduce((a, x) => a + num(x.quantity), 0),
    cashSales: sales.reduce((a, x) => a + num(x.cashAmount), 0), credit: sales.reduce((a, x) => a + num(x.creditAmount), 0),
    collections: pay.reduce((a, x) => a + num(x.amount), 0), expenses: exp.reduce((a, x) => a + num(x.amount), 0),
    openingCash: num(s.openingCash)
  };
}
function summaryHtml(s) {
  return [['Sales', money(s.salesValue)], ['Packs', s.packs], ['Cash sales', money(s.cashSales)], ['Credit', money(s.credit)], ['Collections', money(s.collections)], ['Expenses', money(s.expenses)], ['Cash expected', money(num(s.openingCash) + num(s.cashSales) + num(s.collections) - num(s.expenses))]].map(x => `<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
}
$('endDayBtn')?.addEventListener('click', async () => {
  const s = activeSession(); if (!s) return toast('Start day first.', true);
  if (!confirm('End this day?')) return;
  const sum = sessionSummary(s);
  s.endedAt = new Date().toISOString(); s.status = 'closed'; s.summary = sum;
  state.lastClosedSessionId = s.id; state.activeSession = null;
  if (await saveState()) {
    renderHome();
    const es = $('endSummary'); if (es) { es.classList.remove('hidden'); es.innerHTML = summaryHtml(sum); }
    $('exportDayBtn')?.classList.remove('hidden');
    toast('Day closed.');
  }
});
$('reopenDayBtn')?.addEventListener('click', async () => {
  if (!state.lastClosedSessionId) return;
  const s = state.sessions.find(x => x.id === state.lastClosedSessionId); if (!s) return;
  if (!confirm(`Reopen day ${s.date}?`)) return;
  s.status = 'open'; s.endedAt = null; state.activeSession = s;
  if (await saveState()) { renderHome(); $('endSummary')?.classList.add('hidden'); $('exportDayBtn')?.classList.add('hidden'); toast('Day reopened.'); }
});
/* ---------- Data Delete (auto-snapshot before every destructive action) ---------- */
$('deleteAllSalesBtn')?.addEventListener('click', async () => {
  if (!state.sales.length) return toast('No sales to delete.', true);
  if (!confirm(`Delete ALL ${state.sales.length} sales permanently?`)) return;
  await snapshotBeforeDanger('delete-all-sales');
  state.sales = [];
  if (await saveState()) { toast('All sales deleted.'); populateDateSelectors(); renderHome(); renderCredit(); renderShops(); }
});
$('deleteAllPaymentsBtn')?.addEventListener('click', async () => {
  if (!state.payments.length) return toast('No collections to delete.', true);
  if (!confirm(`Delete ALL ${state.payments.length} collections?`)) return;
  await snapshotBeforeDanger('delete-all-payments');
  state.payments = [];
  if (await saveState()) { toast('All collections deleted.'); populateDateSelectors(); renderHome(); renderCredit(); }
});
$('deleteAllExpensesBtn')?.addEventListener('click', async () => {
  if (!state.expenses.length) return toast('No expenses to delete.', true);
  if (!confirm(`Delete ALL ${state.expenses.length} expenses?`)) return;
  await snapshotBeforeDanger('delete-all-expenses');
  state.expenses = [];
  if (await saveState()) { toast('All expenses deleted.'); populateDateSelectors(); renderHome(); renderExpenses(); }
});
$('deleteAllOrdersBtn')?.addEventListener('click', async () => {
  if (!state.orders.length) return toast('No orders to delete.', true);
  if (!confirm(`Delete ALL ${state.orders.length} orders?`)) return;
  await snapshotBeforeDanger('delete-all-orders');
  state.orders = [];
  if (await saveState()) { toast('All orders deleted.'); renderHome(); renderOrders(); }
});
$('deleteAllShopsBtn')?.addEventListener('click', async () => {
  if (!state.shops.length) return toast('No shops to delete.', true);
  if (!confirm(`Delete ALL ${state.shops.length} shops? (Sales/payments remain)`)) return;
  await snapshotBeforeDanger('delete-all-shops');
  state.shops = [];
  if (await saveState()) { toast('All shops deleted.'); renderShops(); renderShopInputs(); renderHome(); }
});
$('clearAllDataBtn')?.addEventListener('click', async () => {
  if (!confirm('WARNING: This deletes ALL local app data. Continue?')) return;
  const typed = prompt('Type DELETE to confirm full reset:');
  if (typed !== 'DELETE') return toast('Cancelled. Type DELETE to confirm.', true);
  await snapshotBeforeDanger('clear-all-data');
  state = freshState();
  if (await saveState()) { toast('All data cleared.'); populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings(); }
});
/* ---------- Date filter events ---------- */
$('homeDateSelect')?.addEventListener('change', () => { renderHome(); renderExpenses(); });
$('historyRangeSelect')?.addEventListener('change', () => renderHistoryScreen());
$('reportRangeSelect')?.addEventListener('change', () => renderReportScreen());
// CONTINUE PART 3 — wait for me.
