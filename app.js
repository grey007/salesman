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
/* ---------- Export helpers (hardened) ---------- */
let fatalWarned = false;
const IMPORT_MAX_BYTES = 25 * 1024 * 1024;
function downloadBlob(content, filename, mime) {
  try {
    const blob = new Blob([content], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = String(filename || 'export.txt');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 1500);
  } catch (e) { toast('Download failed: ' + (e && e.message ? e.message : 'unknown'), true); }
}
function prefixedName(filename) { const nm = safeFilePart(state.settings.salesmanName || 'Salesman'); return `Salesman-${nm}__${filename}`; }
function downloadForSalesman(content, filename, mime) { downloadBlob(content, prefixedName(filename), mime); }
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
    shops: state.shops.filter(x => ids.has(x.id) || !session), sales, payments, expenses, orders,
    sessions: session ? state.sessions.filter(s => s.id === session.id) : state.sessions.slice(),
    activeSession: session ? null : state.activeSession,
    lastClosedSessionId: session ? null : state.lastClosedSessionId
  };
}
$('exportDayBtn')?.addEventListener('click', async () => {
  const s = state.sessions.find(x => x.id === state.lastClosedSessionId); if (!s) return toast('No closed day.', true);
  downloadForSalesman(JSON.stringify(buildExport(s), null, 2), `Sales-Data-${s.date}-${s.id}.json`, 'application/json');
  s.exportedAt = new Date().toISOString(); await saveState(); toast('Day JSON created.');
});
$('exportAllBtn')?.addEventListener('click', () => { downloadForSalesman(JSON.stringify(buildExport(null), null, 2), `Sales-Data-Full-${today()}.json`, 'application/json'); toast('Full JSON export created.'); });
function getDatasetByRange(range) {
  const sales = filterByDate(state.sales, range), payments = filterByDate(state.payments, range), expenses = filterByDate(state.expenses, range);
  const orders = state.orders.filter(o => !range || range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && String(o.createdAt).slice(0, 10) === range))));
  const shopMap = new Map();
  const ensureRow = (sid, sname) => { const k = sid || cleanName(sname).toLowerCase(); if (!shopMap.has(k)) { const so = findShopObj(sid, sname); shopMap.set(k, { shopId: sid, shopName: so ? so.name : cleanName(sname), meta: so?.meta || '', packs: 0, salesValue: 0, cashSales: 0, creditGiven: 0, collections: 0 }); } return shopMap.get(k); };
  sales.forEach(s => { const r = ensureRow(s.shopId, s.shopName); r.packs += num(s.quantity); r.salesValue += num(s.totalAmount); r.cashSales += num(s.cashAmount); r.creditGiven += num(s.creditAmount); });
  payments.forEach(p => { ensureRow(p.shopId, p.shopName).collections += num(p.amount); });
  const shopRows = [...shopMap.values()].map(r => ({ ...r, netCash: r.cashSales + r.collections, balance: Math.max(0, Math.round((r.creditGiven - r.collections) * 100) / 100) })).sort((a, b) => b.salesValue - a.salesValue);
  const totals = { packs: sales.reduce((a, x) => a + num(x.quantity), 0), salesValue: sales.reduce((a, x) => a + num(x.totalAmount), 0), cashSales: sales.reduce((a, x) => a + num(x.cashAmount), 0), creditGiven: sales.reduce((a, x) => a + num(x.creditAmount), 0), collections: payments.reduce((a, x) => a + num(x.amount), 0), expenses: expenses.reduce((a, x) => a + num(x.amount), 0) };
  totals.totalCashIn = totals.cashSales + totals.collections; totals.netAfterExpense = totals.totalCashIn - totals.expenses;
  return { range, rangeLabel: getRangeLabel(range), generatedAt: new Date().toLocaleString('en-PK'), sales, payments, expenses, orders, shopRows, totals };
}
function csvEscape(v) {
  let s = String(v ?? '');
  if (/^[=@]/.test(s) || /^[+\-](?!\d)/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(rows) { return rows.map(r => r.map(csvEscape).join(',')).join('\r\n'); }
function renderReportScreen() {
  populateDateSelectors();
  const range = $('reportRangeSelect')?.value || 'ALL';
  const data = getDatasetByRange(range);
  const rp = $('reportPreview'); if (!rp) return;
  rp.innerHTML = `<div class="end-summary" style="margin-top:0;border-top:0;padding-top:0;"><div><small>Range</small><b>${escapeHtml(data.rangeLabel)}</b></div><div><small>Packs</small><b>${data.totals.packs}</b></div><div><small>Sales</small><b>${money(data.totals.salesValue)}</b></div><div><small>Cash collected</small><b>${money(data.totals.totalCashIn)}</b></div><div><small>Udhaar</small><b>${money(data.totals.creditGiven)}</b></div><div><small>Expenses</small><b>${money(data.totals.expenses)}</b></div><div><small>Net after expense</small><b>${money(data.totals.netAfterExpense)}</b></div><div><small>Orders</small><b>${data.orders.length}</b></div></div>`;
}
function getSupplierOrdersData(range) {
  const orders = state.orders.filter(o => !range || range === 'ALL' ? true : (range === 'NONE' ? false : (o.dueDate === range || (o.createdAt && String(o.createdAt).slice(0, 10) === range))));
  const sales = filterByDate(state.sales, range);
  const lines = [];
  orders.forEach(o => { const so = findShopObj(o.shopId, o.shopName); const ml = mapsLinkFor(o.latitude, o.longitude); lines.push({ source: o.status === 'done' ? 'Order (Done)' : 'Future Order', shopName: so ? so.name : o.shopName, meta: so?.meta || '', product: state.settings.productName, packs: num(o.quantity), rate: num(o.unitPrice), total: num(o.totalAmount, num(o.quantity) * num(o.unitPrice)), date: o.dueDate, note: o.note || '', location: ml ? `${num(o.latitude).toFixed(5)}, ${num(o.longitude).toFixed(5)}` : '—', mapsLink: ml || '' }); });
  sales.forEach(s => { const so = findShopObj(s.shopId, s.shopName); const ml = mapsLinkFor(s.latitude, s.longitude); lines.push({ source: 'Spot Sale', shopName: so ? so.name : s.shopName, meta: so?.meta || '', product: s.productName || state.settings.productName, packs: num(s.quantity), rate: num(s.unitPrice), total: num(s.totalAmount), date: s.date, note: s.note || '', location: ml ? `${num(s.latitude).toFixed(5)}, ${num(s.longitude).toFixed(5)}` : '—', mapsLink: ml || '' }); });
  lines.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return lines;
}
function buildSupplierSheetHtml(range, lines) {
  const totalPacks = lines.reduce((a, x) => a + num(x.packs), 0), totalValue = lines.reduce((a, x) => a + num(x.total), 0);
  const rowsHtml = lines.map(l => `<tr><td>${escapeHtml(l.date)}</td><td>${escapeHtml(l.source)}</td><td><b>${escapeHtml(l.shopName)}</b><br><small>${escapeHtml(l.meta)}</small></td><td>${escapeHtml(l.product)}</td><td class="num">${num(l.packs)}</td><td class="num">${num(l.rate).toFixed(2)}</td><td class="num">${num(l.total).toFixed(2)}</td><td>${escapeHtml(l.note)}</td><td>${l.mapsLink ? `<a href="${escapeHtml(l.mapsLink)}" target="_blank" rel="noopener">${escapeHtml(l.location)} (Map)</a>` : '—'}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Supplier Order & Supply Sheet</title><style>body{font-family:system-ui,sans-serif;color:#1a303d;margin:24px;font-size:12px}h1{font-size:20px;margin:0 0 4px}.meta{color:#526873;margin-bottom:16px;font-size:11px}table{width:100%;border-collapse:collapse;margin:12px 0;font-size:11px}th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left}th{background:#142b3b;color:#fff}.num{text-align:right}tr:nth-child(even){background:#f8fafb}.totals{background:#eef5f4;padding:10px 14px;border-radius:8px;font-weight:700;display:flex;gap:24px}@media print{.noprint{display:none}}</style></head><body><div class="noprint" style="margin-bottom:14px"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer">🖨 Print / Save PDF</button></div><h1>Supplier Order &amp; Supply Sheet</h1><div class="meta"><b>Salesman:</b> ${escapeHtml(state.settings.salesmanName)} &nbsp;|&nbsp; <b>Range:</b> ${escapeHtml(getRangeLabel(range))} &nbsp;|&nbsp; <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp; <b>Generated:</b> ${escapeHtml(new Date().toLocaleString('en-PK'))}</div><table><thead><tr><th>Date/Due</th><th>Type</th><th>Shop &amp; Meta</th><th>Product</th><th class="num">Packs</th><th class="num">Agreed Rate</th><th class="num">Total</th><th>Note</th><th>Location (Maps)</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="9">No records</td></tr>'}</tbody></table><div class="totals"><span>Lines: ${lines.length}</span><span>Total Packs: ${totalPacks}</span><span>Total Value: Rs. ${totalValue.toFixed(2)}</span></div></body></html>`;
}
function buildMalikReportHtml(data) {
  const s = data.totals;
  const shopRows = data.shopRows.map(r => `<tr><td>${escapeHtml(r.shopName)}</td><td>${escapeHtml(r.meta)}</td><td class="num">${num(r.packs)}</td><td class="num">${num(r.salesValue).toFixed(2)}</td><td class="num">${num(r.cashSales).toFixed(2)}</td><td class="num">${num(r.creditGiven).toFixed(2)}</td><td class="num">${num(r.collections).toFixed(2)}</td><td class="num">${num(r.balance).toFixed(2)}</td></tr>`).join('');
  const salesRows = [...data.sales].sort((a, b) => String(a.date).localeCompare(String(b.date))).map(x => `<tr><td>${escapeHtml(x.date)}</td><td>${escapeHtml(x.shopName)}</td><td class="num">${num(x.quantity)}</td><td class="num">${num(x.unitPrice).toFixed(2)}</td><td class="num">${num(x.totalAmount).toFixed(2)}</td><td class="num">${num(x.cashAmount).toFixed(2)}</td><td class="num">${num(x.creditAmount).toFixed(2)}</td><td>${escapeHtml(x.note || '')}</td></tr>`).join('');
  const expRows = data.expenses.map(x => `<tr><td>${escapeHtml(x.date)}</td><td>${escapeHtml(x.category)}</td><td>${escapeHtml(x.description || '')}</td><td class="num">${num(x.amount).toFixed(2)}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Malik Full Business Report</title><style>body{font-family:system-ui,sans-serif;color:#1a303d;margin:24px;font-size:12px}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:22px 0 8px;border-bottom:2px solid #142b3b;padding-bottom:4px}.meta{color:#526873;margin-bottom:16px;font-size:11px}.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}.kpi div{background:#f2f6f7;border:1px solid #dbe5e8;border-radius:8px;padding:10px}.kpi small{display:block;color:#647780;font-size:10px}.kpi b{display:block;font-size:14px;margin-top:3px}table{width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:11px}th,td{border:1px solid #d8e2e6;padding:6px 7px;text-align:left}th{background:#142b3b;color:#fff}.num{text-align:right}tr:nth-child(even){background:#f8fafb}@media print{.noprint{display:none}}</style></head><body><div class="noprint" style="margin-bottom:14px"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 16px;border-radius:7px;font-weight:700;cursor:pointer">🖨 Print / Save PDF</button></div><h1>MS Goods — Full Business Report (Malik / Manufacturer)</h1><div class="meta"><b>Salesman:</b> ${escapeHtml(state.settings.salesmanName)} &nbsp;|&nbsp; <b>Range:</b> ${escapeHtml(data.rangeLabel)} &nbsp;|&nbsp; <b>Product:</b> ${escapeHtml(state.settings.productName)} &nbsp;|&nbsp; <b>Generated:</b> ${escapeHtml(data.generatedAt)}</div><div class="kpi"><div><small>Total Packs</small><b>${num(s.packs)}</b></div><div><small>Total Sales</small><b>Rs. ${num(s.salesValue).toFixed(2)}</b></div><div><small>Cash Collected</small><b>Rs. ${num(s.totalCashIn).toFixed(2)}</b></div><div><small>Net After Expense</small><b>Rs. ${num(s.netAfterExpense).toFixed(2)}</b></div><div><small>Cash Sales</small><b>Rs. ${num(s.cashSales).toFixed(2)}</b></div><div><small>Credit</small><b>Rs. ${num(s.creditGiven).toFixed(2)}</b></div><div><small>Collections</small><b>Rs. ${num(s.collections).toFixed(2)}</b></div><div><small>Expenses</small><b>Rs. ${num(s.expenses).toFixed(2)}</b></div></div><h2>Shop-wise Summary (${data.shopRows.length})</h2><table><thead><tr><th>Shop</th><th>Meta</th><th class="num">Packs</th><th class="num">Sales</th><th class="num">Cash</th><th class="num">Credit</th><th class="num">Collections</th><th class="num">Balance</th></tr></thead><tbody>${shopRows || '<tr><td colspan="8">No data</td></tr>'}</tbody></table><h2>All Sales (${data.sales.length})</h2><table><thead><tr><th>Date</th><th>Shop</th><th class="num">Packs</th><th class="num">Rate</th><th class="num">Total</th><th class="num">Cash</th><th class="num">Credit</th><th>Note</th></tr></thead><tbody>${salesRows || '<tr><td colspan="8">No sales</td></tr>'}</tbody></table><h2>Expenses (${data.expenses.length})</h2><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${expRows || '<tr><td colspan="4">No expenses</td></tr>'}</tbody></table></body></html>`;
}
function getAllExportFiles(range) {
  const data = getDatasetByRange(range); const lines = getSupplierOrdersData(range);
  const rangeTag = range === 'ALL' ? `Full-${today()}` : (range === 'NONE' ? 'None' : range);
  const session = range !== 'ALL' && range !== 'NONE' ? (state.sessions.find(s => s.date === range) || null) : null;
  const jsonPayload = buildExport(session);
  const shopCsv = toCsv([['Shop Name', 'Area/Meta', 'Packs', 'Sales Value', 'Cash Sales', 'Credit Given', 'Collections', 'Cash Total', 'Outstanding Balance'], ...data.shopRows.map(r => [r.shopName, r.meta, r.packs, num(r.salesValue).toFixed(2), num(r.cashSales).toFixed(2), num(r.creditGiven).toFixed(2), num(r.collections).toFixed(2), num(r.netCash).toFixed(2), num(r.balance).toFixed(2)])]);
  const salesCsv = toCsv([['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Payment Type', 'Note', 'Latitude', 'Longitude', 'Maps Link'], ...data.sales.map(s => [s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName, s.quantity, num(s.unitPrice).toFixed(2), num(s.totalAmount).toFixed(2), num(s.cashAmount).toFixed(2), num(s.creditAmount).toFixed(2), s.paymentType, s.note || '', s.latitude ?? '', s.longitude ?? '', mapsLinkFor(s.latitude, s.longitude) || ''])]);
  const expCsv = toCsv([['Date', 'Category', 'Description', 'Amount'], ...data.expenses.map(e => [e.date, e.category, e.description || '', num(e.amount).toFixed(2)])]);
  const ordCsv = toCsv([['Date', 'Type', 'Shop', 'Product', 'Packs', 'Agreed Rate', 'Total', 'Note', 'Location', 'Maps Link'], ...lines.map(l => [l.date, l.source, l.shopName, l.product, l.packs, num(l.rate).toFixed(2), num(l.total).toFixed(2), l.note, l.location, l.mapsLink])]);
  const supplierHtml = buildSupplierSheetHtml(range, lines); const malikHtml = buildMalikReportHtml(data);
  return { json: JSON.stringify(jsonPayload, null, 2), shopCsv: '\uFEFF' + shopCsv, salesCsv: '\uFEFF' + salesCsv, expCsv: '\uFEFF' + expCsv, ordCsv: '\uFEFF' + ordCsv, supplierHtml, malikHtml, rangeTag };
}
async function saveFilesToSalesmanFolder(filesObj) {
  const safeNm = safeFilePart(state.settings.salesmanName || 'Salesman');
  const folderName = `Salesman-${safeNm}`; const rangeTag = filesObj.rangeTag;
  if ('showDirectoryPicker' in window) {
    try {
      const rootHandle = await window.showDirectoryPicker({ id: 'salesman-exports', mode: 'readwrite' });
      const dirHandle = await rootHandle.getDirectoryHandle(folderName, { create: true });
      const writeFile = async (name, content, mime) => { const fh = await dirHandle.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(new Blob([content], { type: mime })); await w.close(); };
      await writeFile(`Sales-Data-${rangeTag}.json`, filesObj.json, 'application/json');
      await writeFile(`Sales-${rangeTag}.csv`, filesObj.salesCsv, 'text/csv');
      await writeFile(`Shop-Ledger-${rangeTag}.csv`, filesObj.shopCsv, 'text/csv');
      await writeFile(`Expenses-${rangeTag}.csv`, filesObj.expCsv, 'text/csv');
      await writeFile(`Orders-${rangeTag}.csv`, filesObj.ordCsv, 'text/csv');
      await writeFile(`Supplier-Sheet-${rangeTag}.html`, filesObj.supplierHtml, 'text/html');
      await writeFile(`Malik-Report-${rangeTag}.html`, filesObj.malikHtml, 'text/html');
      toast(`Saved inside folder "${folderName}" (Sales data + CSVs + Reports).`); return;
    } catch (e) { if (e && e.name === 'AbortError') return toast('Folder selection cancelled.', true); }
  }
  const downloads = [
    [filesObj.json, `Sales-Data-${rangeTag}.json`, 'application/json'],
    [filesObj.salesCsv, `Sales-${rangeTag}.csv`, 'text/csv'],
    [filesObj.shopCsv, `Shop-Ledger-${rangeTag}.csv`, 'text/csv'],
    [filesObj.expCsv, `Expenses-${rangeTag}.csv`, 'text/csv'],
    [filesObj.ordCsv, `Orders-${rangeTag}.csv`, 'text/csv'],
    [filesObj.supplierHtml, `Supplier-Sheet-${rangeTag}.html`, 'text/html'],
    [filesObj.malikHtml, `Malik-Report-${rangeTag}.html`, 'text/html']
  ];
  for (const [content, name, mime] of downloads) { downloadForSalesman(content, name, mime); await new Promise(r => setTimeout(r, 250)); }
  toast('Folder API supported nahi; files Salesman-Name prefix ke sath download ho gayi.');
}
$('saveAllToFolderBtn')?.addEventListener('click', async () => { const range = $('reportRangeSelect')?.value || 'ALL'; const files = getAllExportFiles(range); await saveFilesToSalesmanFolder(files); });
$('downloadSupplierReportBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; downloadForSalesman(buildSupplierSheetHtml(range, getSupplierOrdersData(range)), `Supplier-Sheet-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8'); toast('Supplier sheet downloaded.'); });
$('downloadSupplierCsvBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const lines = getSupplierOrdersData(range); const csv = toCsv([['Date', 'Type', 'Shop', 'Meta', 'Product', 'Packs', 'Agreed Rate', 'Total Price', 'Note', 'Location', 'Maps Link'], ...lines.map(l => [l.date, l.source, l.shopName, l.meta, l.product, l.packs, num(l.rate).toFixed(2), num(l.total).toFixed(2), l.note, l.location, l.mapsLink])]); downloadForSalesman('\uFEFF' + csv, `Supplier-Orders-${range === 'ALL' ? today() : range}.csv`, 'text/csv;charset=utf-8'); toast('Supplier CSV downloaded.'); });
$('downloadMalikJsonBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const session = range === 'ALL' || range === 'NONE' ? null : (state.sessions.find(s => s.date === range) || null); downloadForSalesman(JSON.stringify(buildExport(session), null, 2), `Malik-Full-${range === 'ALL' ? today() : range}.json`, 'application/json'); toast('Malik JSON downloaded.'); });
$('downloadMalikReportBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; downloadForSalesman(buildMalikReportHtml(getDatasetByRange(range)), `Malik-Report-${range === 'ALL' ? today() : range}.html`, 'text/html;charset=utf-8'); toast('Full report downloaded.'); });
$('downloadShopCsvBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const d = getDatasetByRange(range); const csv = toCsv([['Shop', 'Meta', 'Packs', 'Sales', 'Cash', 'Credit', 'Collections', 'Cash Total', 'Balance'], ...d.shopRows.map(r => [r.shopName, r.meta, r.packs, num(r.salesValue).toFixed(2), num(r.cashSales).toFixed(2), num(r.creditGiven).toFixed(2), num(r.collections).toFixed(2), num(r.netCash).toFixed(2), num(r.balance).toFixed(2)])]); downloadForSalesman('\uFEFF' + csv, `Shop-Ledger-${today()}.csv`, 'text/csv;charset=utf-8'); toast('Shop ledger CSV downloaded.'); });
$('downloadSalesCsvBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const d = getDatasetByRange(range); const csv = toCsv([['Date', 'Time', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Cash', 'Credit', 'Type', 'Note', 'Lat', 'Lng', 'Maps'], ...d.sales.map(s => [s.date, timeText(s.createdAt), s.shopName, s.productName || state.settings.productName, s.quantity, num(s.unitPrice).toFixed(2), num(s.totalAmount).toFixed(2), num(s.cashAmount).toFixed(2), num(s.creditAmount).toFixed(2), s.paymentType, s.note || '', s.latitude ?? '', s.longitude ?? '', mapsLinkFor(s.latitude, s.longitude) || ''])]); downloadForSalesman('\uFEFF' + csv, `Sales-${today()}.csv`, 'text/csv;charset=utf-8'); toast('Sales CSV downloaded.'); });
$('downloadExpensesCsvBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const d = getDatasetByRange(range); const csv = toCsv([['Date', 'Category', 'Description', 'Amount'], ...d.expenses.map(e => [e.date, e.category, e.description || '', num(e.amount).toFixed(2)])]); downloadForSalesman('\uFEFF' + csv, `Expenses-${today()}.csv`, 'text/csv;charset=utf-8'); toast('Expenses CSV downloaded.'); });
$('downloadOrdersCsvBtn')?.addEventListener('click', () => { const range = $('reportRangeSelect')?.value || 'ALL'; const lines = getSupplierOrdersData(range); const csv = toCsv([['Date', 'Type', 'Shop', 'Product', 'Packs', 'Rate', 'Total', 'Note', 'Location', 'Maps'], ...lines.map(l => [l.date, l.source, l.shopName, l.product, l.packs, num(l.rate).toFixed(2), num(l.total).toFixed(2), l.note, l.location, l.mapsLink])]); downloadForSalesman('\uFEFF' + csv, `Orders-${today()}.csv`, 'text/csv;charset=utf-8'); toast('Orders CSV downloaded.'); });
/* ---------- Print / Receipt / Bill / Statement ---------- */
function buildSaleReceiptHtml(sale) {
  const shopObj = findShopObj(sale.shopId, sale.shopName);
  const bal = balances().find(b => (shopObj && b.shopId === shopObj.id) || cleanName(b.shopName).toLowerCase() === cleanName(sale.shopName).toLowerCase());
  const receiptNum = `RCP-${String(sale.id).slice(-8).toUpperCase()}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Receipt — ${escapeHtml(sale.shopName)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}.receipt{max-width:500px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:24px 28px;display:flex;align-items:center;gap:16px}.logo{width:48px;height:48px;border-radius:10px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:22px;font-weight:900}.header-text h1{font-size:18px;letter-spacing:.08em;margin-bottom:3px}.header-text small{font-size:10px;color:#a7bdc8;letter-spacing:.12em}.meta-bar{display:flex;justify-content:space-between;padding:14px 28px;background:#f8fafb;border-bottom:1px solid #e2e9ec;font-size:11px}.meta-bar div{display:flex;flex-direction:column;gap:2px}.meta-bar small{color:#6c7d87;font-size:9px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}.meta-bar b{color:#142b3b;font-size:12px}.shop{padding:18px 28px;border-bottom:1px solid #e2e9ec}.shop h2{font-size:10px;color:#6c7d87;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px;font-weight:700}.shop .name{font-size:16px;font-weight:800;color:#142b3b;margin-bottom:3px}.shop .meta{font-size:11px;color:#6c7d87}.items{padding:18px 28px}.items table{width:100%;border-collapse:collapse}.items th{background:#142b3b;color:#fff;padding:8px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}.items th.num,.items td.num{text-align:right}.items td{padding:10px;border-bottom:1px solid #eef2f4;font-size:12px}.items .product{font-weight:700;color:#142b3b}.totals{padding:16px 28px}.totals-row{display:flex;justify-content:space-between;padding:6px 0;font-size:12px}.totals-row.grand{border-top:2px solid #142b3b;margin-top:6px;padding-top:10px;font-size:15px;font-weight:800;color:#142b3b}.totals-row.credit{color:#b74747}.payment-badge{display:inline-block;padding:4px 10px;border-radius:12px;font-size:10px;font-weight:800;letter-spacing:.04em}.payment-badge.cash{background:#eaf6f0;color:#16795b}.payment-badge.credit{background:#fff0ef;color:#b74747}.payment-badge.partial{background:#fff6e8;color:#a66a18}.note{padding:14px 28px;background:#f8fafb;border-top:1px solid #e2e9ec;font-size:11px;color:#6c7d87}.note b{color:#142b3b}.footer{padding:18px 28px;display:flex;justify-content:space-between;align-items:flex-end;font-size:10px;color:#6c7d87}.signature{text-align:center;border-top:1px solid #142b3b;padding-top:6px;width:140px}.signature small{display:block;margin-top:3px;font-size:9px}.thanks{text-align:center;padding:14px 28px;background:#e8f4f2;color:#147d78;font-size:11px;font-weight:700;letter-spacing:.04em}.noprint{max-width:500px;margin:0 auto 14px;text-align:center}@media print{body{background:#fff;padding:0}.noprint{display:none}.receipt{box-shadow:none;border-radius:0}}</style></head><body><div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:10px 18px;border-radius:8px;font-weight:700;cursor:pointer;font-size:12px">🖨 Print / Save as PDF</button></div><div class="receipt"><div class="header"><div class="logo">M</div><div class="header-text"><h1>MS GOODS</h1><small>SALES RECEIPT</small></div></div><div class="meta-bar"><div><small>Receipt #</small><b>${receiptNum}</b></div><div><small>Date</small><b>${dateText(sale.date)}</b></div><div><small>Time</small><b>${timeText(sale.createdAt)}</b></div></div><div class="shop"><h2>Sold To</h2><div class="name">${escapeHtml(sale.shopName)}</div><div class="meta">${escapeHtml(shopObj?.meta || '—')}</div></div><div class="items"><table><thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody><tr><td class="product">${escapeHtml(sale.productName || state.settings.productName)}</td><td class="num">${num(sale.quantity)}</td><td class="num">${num(sale.unitPrice).toFixed(2)}</td><td class="num">${num(sale.totalAmount).toFixed(2)}</td></tr></tbody></table></div><div class="totals"><div class="totals-row"><span>Total Sale Value</span><b>Rs. ${num(sale.totalAmount).toFixed(2)}</b></div><div class="totals-row"><span>Cash Received</span><b>Rs. ${num(sale.cashAmount).toFixed(2)}</b></div>${num(sale.creditAmount) > 0 ? `<div class="totals-row credit"><span>Balance / Udhaar</span><b>Rs. ${num(sale.creditAmount).toFixed(2)}</b></div>` : ''}${bal ? `<div class="totals-row"><span>Account Outstanding (Total)</span><b>Rs. ${num(bal.outstanding).toFixed(2)}</b></div>` : ''}<div class="totals-row"><span>Payment Mode</span><span class="payment-badge ${escapeHtml((sale.paymentType || 'cash').toLowerCase())}">${escapeHtml((sale.paymentType || 'CASH').toUpperCase())}</span></div></div>${sale.note ? `<div class="note"><b>Note:</b> ${escapeHtml(sale.note)}</div>` : ''}<div class="footer"><div><div><b>MS Goods</b></div><div>${escapeHtml(state.settings.salesmanName)} · ${escapeHtml(state.settings.deviceName)}</div></div><div class="signature"><div style="height:35px"></div><small>Customer Signature</small></div></div><div class="thanks">Shukriya! Thank you for your business!</div></div></body></html>`;
}
function buildOrderBillHtml(order) {
  const shopObj = findShopObj(order.shopId, order.shopName);
  const total = num(order.totalAmount, num(order.quantity) * num(order.unitPrice));
  const orderNum = `ORD-${String(order.id).slice(-8).toUpperCase()}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Order Confirmation — ${escapeHtml(order.shopName)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}.invoice{max-width:700px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:28px 32px;display:flex;align-items:center;gap:18px}.logo{width:56px;height:56px;border-radius:12px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:26px;font-weight:900;letter-spacing:-.04em}.header-text h1{font-size:20px;letter-spacing:.08em;margin-bottom:4px}.header-text small{font-size:11px;color:#a7bdc8;letter-spacing:.12em}.meta-bar{display:flex;justify-content:space-between;padding:18px 32px;background:#f8fafb;border-bottom:1px solid #e2e9ec;font-size:12px}.meta-bar div{display:flex;flex-direction:column;gap:3px}.meta-bar small{color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}.meta-bar b{color:#142b3b;font-size:13px}.bill-to{padding:22px 32px;border-bottom:1px solid #e2e9ec}.bill-to h2{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.08em;margin-bottom:10px;font-weight:700}.bill-to .shop-name{font-size:18px;font-weight:800;color:#142b3b;margin-bottom:4px}.bill-to .shop-meta{font-size:12px;color:#6c7d87}.items{padding:22px 32px}.items table{width:100%;border-collapse:collapse}.items th{background:#142b3b;color:#fff;padding:10px 12px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}.items th.num,.items td.num{text-align:right}.items td{padding:12px;border-bottom:1px solid #eef2f4;font-size:13px}.items tr:last-child td{border-bottom:2px solid #142b3b}.items .product-name{font-weight:700;color:#142b3b}.totals{padding:18px 32px;display:flex;justify-content:flex-end}.totals-box{width:260px}.totals-row{display:flex;justify-content:space-between;padding:8px 0;font-size:13px}.totals-row.grand{border-top:2px solid #142b3b;margin-top:6px;padding-top:12px;font-size:16px;font-weight:800;color:#142b3b}.note{padding:18px 32px;background:#f8fafb;border-top:1px solid #e2e9ec}.note h3{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px;font-weight:700}.note p{font-size:12px;color:#1a303d;line-height:1.5}.footer{padding:22px 32px;display:flex;justify-content:space-between;align-items:flex-end;font-size:11px;color:#6c7d87}.signature{text-align:center;border-top:1px solid #142b3b;padding-top:8px;width:180px}.signature small{display:block;margin-top:4px;font-size:10px}.thanks{text-align:center;padding:18px 32px;background:#e8f4f2;color:#147d78;font-size:12px;font-weight:700;letter-spacing:.04em}.noprint{max-width:700px;margin:0 auto 14px;text-align:center}@media print{body{background:#fff;padding:0}.noprint{display:none}.invoice{box-shadow:none;border-radius:0}}</style></head><body><div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:12px 20px;border-radius:8px;font-weight:700;cursor:pointer;font-size:13px">🖨 Print / Save as PDF</button></div><div class="invoice"><div class="header"><div class="logo">M</div><div class="header-text"><h1>MS GOODS</h1><small>ORDER CONFIRMATION</small></div></div><div class="meta-bar"><div><small>Order No.</small><b>${orderNum}</b></div><div><small>Order Date</small><b>${dateText(String(order.createdAt || '').slice(0, 10) || today())}</b></div><div><small>Due / Delivery</small><b>${dateText(order.dueDate)}</b></div><div><small>Status</small><b style="color:${order.status === 'done' ? '#16795b' : '#a66a18'}">${escapeHtml((order.status || 'PENDING').toUpperCase())}</b></div></div><div class="bill-to"><h2>Bill To</h2><div class="shop-name">${escapeHtml(order.shopName)}</div><div class="shop-meta">${escapeHtml(shopObj?.meta || '—')}</div></div><div class="items"><table><thead><tr><th>Product</th><th>Packs</th><th class="num">Rate</th><th class="num">Total</th></tr></thead><tbody><tr><td class="product-name">${escapeHtml(state.settings.productName)}</td><td>${num(order.quantity)} packs</td><td class="num">${num(order.unitPrice).toFixed(2)}</td><td class="num">${total.toFixed(2)}</td></tr></tbody></table></div><div class="totals"><div class="totals-box"><div class="totals-row"><span>Subtotal</span><span>Rs. ${total.toFixed(2)}</span></div><div class="totals-row grand"><span>Order Total</span><span>Rs. ${total.toFixed(2)}</span></div></div></div>${order.note ? `<div class="note"><h3>Instructions / Note</h3><p>${escapeHtml(order.note)}</p></div>` : ''}<div class="footer"><div><div><b>MS Goods</b></div><div>${escapeHtml(state.settings.salesmanName)} · ${escapeHtml(state.settings.deviceName)}</div><div style="margin-top:6px">Generated: ${escapeHtml(new Date().toLocaleString('en-PK'))}</div></div><div class="signature"><div style="height:40px"></div><small>Customer Signature</small></div></div><div class="thanks">Thank you for your business! · Shukriya!</div></div></body></html>`;
}
function buildShopStatementHtml(shopObj) {
  const nameKey = cleanName(shopObj.name).toLowerCase();
  const match = r => r.shopId === shopObj.id || cleanName(r.shopName).toLowerCase() === nameKey;
  const sales = state.sales.filter(match).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const payments = state.payments.filter(match).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const timeline = [];
  sales.forEach(s => timeline.push({ date: s.createdAt, type: 'SALE', desc: `${num(s.quantity)} packs @ ${money(s.unitPrice)}`, debit: num(s.totalAmount), credit: 0, ref: s.id }));
  payments.forEach(p => timeline.push({ date: p.createdAt, type: 'PAYMENT', desc: p.note || 'Payment received', debit: 0, credit: num(p.amount), ref: p.id }));
  timeline.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let runningBalance = 0;
  const rows = timeline.map(t => { runningBalance += t.debit - t.credit; return { ...t, balance: runningBalance }; });
  const totalDebit = rows.reduce((a, r) => a + r.debit, 0);
  const totalCredit = rows.reduce((a, r) => a + r.credit, 0);
  const closingBalance = runningBalance;
  const rowsHtml = rows.map(r => `<tr class="${r.type === 'PAYMENT' ? 'payment-row' : ''}"><td>${dateText(String(r.date).slice(0, 10))}<br><small style="color:#6c7d87">${timeText(r.date)}</small></td><td><span class="type-badge ${r.type.toLowerCase()}">${r.type}</span><br><small>${escapeHtml(r.desc)}</small></td><td class="num">${r.debit > 0 ? money(r.debit) : '—'}</td><td class="num">${r.credit > 0 ? money(r.credit) : '—'}</td><td class="num balance-cell">${money(r.balance)}</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Account Statement — ${escapeHtml(shopObj.name)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',system-ui,sans-serif;color:#1a303d;background:#f5f7f8;padding:20px}.statement{max-width:800px;margin:0 auto;background:#fff;border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.08);overflow:hidden}.header{background:linear-gradient(135deg,#142b3b 0%,#1e3d52 100%);color:#fff;padding:28px 32px;display:flex;align-items:center;gap:18px}.logo{width:56px;height:56px;border-radius:12px;background:#e5f2ef;color:#142b3b;display:grid;place-items:center;font-size:26px;font-weight:900}.header-text h1{font-size:20px;letter-spacing:.08em;margin-bottom:4px}.header-text small{font-size:11px;color:#a7bdc8;letter-spacing:.12em}.shop-info{padding:22px 32px;border-bottom:1px solid #e2e9ec;display:flex;justify-content:space-between;align-items:flex-start;gap:20px;flex-wrap:wrap}.shop-info .left h2{font-size:18px;color:#142b3b;margin-bottom:4px}.shop-info .left p{font-size:12px;color:#6c7d87}.shop-info .right{text-align:right}.shop-info .right small{display:block;color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:3px}.shop-info .right b{display:block;font-size:14px;color:#142b3b}.shop-info .right .outstanding{color:#b74747;font-size:18px;font-weight:800}.shop-info .right .outstanding.zero{color:#16795b}.summary-cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:20px 32px;background:#f8fafb;border-bottom:1px solid #e2e9ec}.summary-card{background:#fff;padding:14px;border-radius:8px;border:1px solid #e2e9ec}.summary-card small{display:block;color:#6c7d87;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-bottom:4px}.summary-card b{display:block;font-size:16px;color:#142b3b;font-variant-numeric:tabular-nums}.items{padding:22px 32px}.items h3{font-size:11px;color:#6c7d87;text-transform:uppercase;letter-spacing:.08em;margin-bottom:12px;font-weight:700}.items table{width:100%;border-collapse:collapse;font-size:12px}.items th{background:#142b3b;color:#fff;padding:10px 10px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.04em;font-weight:700}.items th.num{text-align:right}.items td{padding:10px;border-bottom:1px solid #eef2f4;vertical-align:top}.items td.num{text-align:right;font-variant-numeric:tabular-nums}.items .payment-row{background:#f0faf8}.items .type-badge{display:inline-block;padding:2px 7px;border-radius:10px;font-size:9px;font-weight:800;letter-spacing:.04em}.items .type-badge.sale{background:#fff6e8;color:#a66a18}.items .type-badge.payment{background:#eaf6f0;color:#16795b}.items .balance-cell{font-weight:700;color:#142b3b}.footer{padding:22px 32px;display:flex;justify-content:space-between;align-items:flex-end;font-size:11px;color:#6c7d87;border-top:1px solid #e2e9ec}.signature{text-align:center;border-top:1px solid #142b3b;padding-top:8px;width:180px}.signature small{display:block;margin-top:4px;font-size:10px}.noprint{max-width:800px;margin:0 auto 14px;text-align:center}@media print{body{background:#fff;padding:0}.noprint{display:none}.statement{box-shadow:none;border-radius:0}}</style></head><body><div class="noprint"><button onclick="window.print()" style="background:#147d78;color:#fff;border:0;padding:12px 20px;border-radius:8px;font-weight:700;cursor:pointer;font-size:13px">🖨 Print / Save as PDF</button></div><div class="statement"><div class="header"><div class="logo">M</div><div class="header-text"><h1>MS GOODS</h1><small>ACCOUNT STATEMENT</small></div></div><div class="shop-info"><div class="left"><h2>${escapeHtml(shopObj.name)}</h2><p>${escapeHtml(shopObj.meta || '—')}</p><p style="margin-top:6px;font-size:11px">Statement generated: ${escapeHtml(new Date().toLocaleString('en-PK'))}</p></div><div class="right"><small>Current Outstanding</small><b class="outstanding ${closingBalance <= 0 ? 'zero' : ''}">${money(closingBalance)}</b><small style="margin-top:8px">Total Transactions</small><b>${rows.length}</b></div></div><div class="summary-cards"><div class="summary-card"><small>Total Purchases</small><b>${money(totalDebit)}</b></div><div class="summary-card"><small>Total Payments</small><b>${money(totalCredit)}</b></div><div class="summary-card"><small>Closing Balance</small><b style="color:${closingBalance > 0 ? '#b74747' : '#16795b'}">${money(closingBalance)}</b></div></div><div class="items"><h3>Transaction History</h3><table><thead><tr><th>Date &amp; Time</th><th>Description</th><th class="num">Debit (Sale)</th><th class="num">Credit (Payment)</th><th class="num">Balance</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:20px;color:#6c7d87">No transactions yet</td></tr>'}</tbody></table></div><div class="footer"><div><div><b>MS Goods</b> · ${escapeHtml(state.settings.salesmanName)}</div><div>${escapeHtml(state.settings.deviceName)}</div></div><div class="signature"><div style="height:40px"></div><small>Customer Signature</small></div></div></div></body></html>`;
}
/* ---------- Import JSON (size-capped, validated, sanitized, snapshot-first) ---------- */
function readFileText(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result || ''));
    r.onerror = () => rej(r.error || new Error('Could not read file.'));
    r.readAsText(file);
  });
}
function mergeById(existing, incoming, prefix) {
  const m = new Map((Array.isArray(existing) ? existing : []).filter(x => x && typeof x === 'object').map(x => [x.id, x]));
  (Array.isArray(incoming) ? incoming : []).forEach(x => {
    if (!x || typeof x !== 'object') return;
    const id = (typeof x.id === 'string' && x.id) ? x.id : makeId(prefix);
    m.set(id, { ...(m.get(id) || {}), ...x, id });
  });
  return [...m.values()];
}
$('importJsonInput')?.addEventListener('change', async e => {
  const input = e.target; const file = input.files && input.files[0]; if (!file) return;
  try {
    if (num(file.size) > IMPORT_MAX_BYTES) throw new Error('File too large (max 25 MB).');
    const incoming = safeParse(await readFileText(file));
    if (!incoming || typeof incoming !== 'object') throw new Error('Invalid JSON.');
    if (!(incoming.type === 'nimko-salesman-export' || Array.isArray(incoming.sales) || Array.isArray(incoming.shops))) throw new Error('Unrecognized format.');
    await snapshotBeforeDanger('import');
    const combined = {
      ...state,
      settings: { ...state.settings, ...(incoming.settings || {}) },
      shops: mergeById(state.shops, incoming.shops, 'shop'),
      sales: mergeById(state.sales, incoming.sales, 'sale'),
      payments: mergeById(state.payments, incoming.payments, 'payment'),
      expenses: mergeById(state.expenses, incoming.expenses, 'expense'),
      orders: mergeById(state.orders, incoming.orders, 'order'),
      sessions: mergeById(state.sessions, incoming.sessions, 'day'),
      activeSession: state.activeSession || (incoming.activeSession && typeof incoming.activeSession === 'object' ? incoming.activeSession : null),
      lastClosedSessionId: state.lastClosedSessionId || sanRef(incoming.lastClosedSessionId)
    };
    state = migrateState(combined);
    if (await saveState()) { toast('Backup imported / merged.'); populateDateSelectors(); renderShopInputs(); renderHome(); renderCredit(); renderExpenses(); renderShops(); renderOrders(); renderSettings(); }
  } catch (err) { toast('Import failed: ' + (err && err.message ? err.message : 'unknown'), true); }
  finally { try { input.value = ''; } catch (e2) {} }
});
/* ---------- Init + global crash guards + watchdogs ---------- */
function rescueOnce() {
  try { emergencyRescue(JSON.stringify(state)); } catch (e) {}
  if (!fatalWarned) { fatalWarned = true; toast('Unexpected error — your data was kept safe in memory.', true); }
}
async function init() {
  if (initDone) return; initDone = true;
  await loadState();
  requestPersistence();
  const tt = $('todayText'); if (tt) tt.textContent = new Date().toLocaleDateString('en-PK', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  populateDateSelectors();
  safeRun(resetSaleForm, 'Sale form');
  safeRun(renderShopInputs, 'Shop inputs');
  safeRun(renderHome, 'Home');
  safeRun(renderCredit, 'Udhaar');
  safeRun(renderExpenses, 'Expenses');
  safeRun(renderShops, 'Shops');
  safeRun(renderOrders, 'Orders');
  safeRun(renderSettings, 'Settings');
  if ($('orderDueDate')) $('orderDueDate').value = tomorrow();
  if ($('orderRate')) $('orderRate').value = state.settings.defaultRate;
  safeRun(updateOrderTotalPreview, 'Order preview');
  if (!state.activeSession && state.lastClosedSessionId) {
    const closed = state.sessions.find(x => x.id === state.lastClosedSessionId);
    const es = $('endSummary');
    if (closed && es) { const sum = closed.summary || sessionSummary(closed); es.classList.remove('hidden'); es.innerHTML = summaryHtml(sum); $('exportDayBtn')?.classList.remove('hidden'); }
  }
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch (e) {} }
  const up = () => { const el = $('connectionState'); if (el) el.innerHTML = navigator.onLine ? '<i></i> Online' : '<i></i> Offline ready'; };
  window.addEventListener('online', up); window.addEventListener('offline', up); up();
  window.addEventListener('error', rescueOnce);
  window.addEventListener('unhandledrejection', rescueOnce);
  const flush = () => { try { writeMirror(JSON.stringify(state)); } catch (e) {} };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
    else { populateDateSelectors(); safeRun(renderHome, 'Home'); }
  });
  let lastSeenDate = today();
  setInterval(() => {
    if (memoryMode) saveState();
    if (today() !== lastSeenDate) { lastSeenDate = today(); populateDateSelectors(); safeRun(renderHome, 'Home'); safeRun(renderExpenses, 'Expenses'); }
  }, 30000);
}
init().catch(e => { try { toast('Startup error: ' + (e && e.message ? e.message : 'unknown'), true); } catch (e2) {} });
