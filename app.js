'use strict';
const $ = id => document.getElementById(id);
const today = () => new Date().toISOString().slice(0,10);
const money = n => `Rs. ${Number(n||0).toLocaleString('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const makeId = prefix => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`;
const freshState = () => ({version:1,settings:{defaultRate:350,creditDays:6,deviceName:'Salesman Phone',productName:'Wah Wah Nimko (Rs. 20 MRP)'},shops:[],sales:[],payments:[],expenses:[],sessions:[],activeSession:null,lastClosedSessionId:null});

let state = freshState(); 
let db; 
let receivedManually = false;
let toastTimer;

// --- Helpers ---
function toast(message,error=false){
  const el=$('toast'); 
  el.textContent=message;
  el.style.background=error?'#913c3c':'#142b3b';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>el.classList.remove('show'),2600);
}

function openDb(){
  return new Promise((resolve,reject)=>{
    if(!('indexedDB' in window)){resolve(null);return;}
    const req=indexedDB.open('ms-goods-salesman',1);
    req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains('state'))d.createObjectStore('state');};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}

async function loadState(){
  try{
    db=await openDb();
    if(!db){
      const raw=localStorage.getItem('ms-salesman-state');
      if(raw)state={...freshState(),...JSON.parse(raw)};
      return;
    }
    const saved=await new Promise((resolve,reject)=>{
      const tx=db.transaction('state','readonly');
      const req=tx.objectStore('state').get('main');
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    if(saved)state={...freshState(),...saved};
  }catch(e){toast('Could not read local data: '+e.message,true);}
}

async function saveState(){
  try{
    if(db){
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('state','readwrite');
        tx.objectStore('state').put(state,'main');
        tx.oncomplete=resolve;
        tx.onerror=()=>reject(tx.error);
      });
    }else localStorage.setItem('ms-salesman-state',JSON.stringify(state));
    return true;
  }catch(e){toast('Save failed: '+e.message,true);return false;}
}

function activeSession(){return state.activeSession;}
function requireDay(){if(!activeSession()){toast('Start your day before recording transactions.',true);showScreen('home');return false;}return true;}
function dateText(d){return d?new Date(`${d.slice(0,10)}T00:00:00`).toLocaleDateString('en-PK',{day:'2-digit',month:'short'}):'—';}
function timeText(d){return d?new Date(d).toLocaleTimeString('en-PK',{hour:'2-digit',minute:'2-digit'}):'';}
function daysOld(d){if(!d)return 0;return Math.max(0,Math.floor((new Date(`${today()}T00:00:00`)-new Date(`${d.slice(0,10)}T00:00:00`))/86400000));}

function ensureShop(name,meta=''){
  const clean=String(name||'').trim();
  if(!clean)throw new Error('Enter a shop name.');
  let s=state.shops.find(x=>x.name.toLowerCase()===clean.toLowerCase());
  if(!s){s={id:makeId('shop'),name:clean,meta,createdAt:new Date().toISOString()};state.shops.push(s);}
  else if(meta && !s.meta)s.meta=meta;
  return s;
}

function balances(){
  const grouped=new Map();
  for(const sale of state.sales){
    const credit=Number(sale.creditAmount||0);
    if(credit <=0)continue;
    const key=String(sale.shopName||sale.shopId||'unknown').trim().toLowerCase();
    const row=grouped.get(key)||{shopId:sale.shopId,shopName:sale.shopName,sales:[],payments:0};
    row.sales.push({date:sale.date,balance:credit});
    grouped.set(key,row);
  }
  for(const payment of state.payments){
    const key=String(payment.shopName||payment.shopId||'unknown').trim().toLowerCase();
    const row=grouped.get(key);
    if(row)row.payments+=Number(payment.amount||0);
  }
  return [...grouped.values()].map(row=>{
    let remainingPayments=row.payments;
    let outstanding=0;
    let oldestDate=null;
    row.sales.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    for(const sale of row.sales){
      const applied=Math.min(sale.balance,remainingPayments);
      remainingPayments-=applied;
      const due=Math.max(0,sale.balance-applied);
      if(due >.009){outstanding+=due;if(!oldestDate)oldestDate=sale.date;}
    }
    return {...row,outstanding:Math.round(outstanding*100)/100,oldestDate,age:daysOld(oldestDate)};
  }).filter(x=>x.outstanding >.009);
}

function todayRows(list){return list.filter(x=>x.date===today());}

// --- Render Functions ---

function renderHome(){
  const sales=todayRows(state.sales),payments=todayRows(state.payments),expenses=todayRows(state.expenses);
  const value=sales.reduce((a,x)=>a+Number(x.totalAmount||0),0);
  const cash=sales.reduce((a,x)=>a+Number(x.cashAmount||0),0)+payments.reduce((a,x)=>a+Number(x.amount||0),0);
  const credit=sales.reduce((a,x)=>a+Number(x.creditAmount||0),0);
  const spend=expenses.reduce((a,x)=>a+Number(x.amount||0),0);

  $('todaySales').textContent=money(value);
  $('todayPacks').textContent=`${sales.reduce((a,x)=>a+Number(x.quantity||0),0)} packs`;
  $('todayCash').textContent=money(cash);
  $('todayCredit').textContent=money(credit);
  $('todayExpenses').textContent=money(spend);
  $('todayText').textContent=new Date().toLocaleDateString('en-PK',{weekday:'long',day:'2-digit',month:'long',year:'numeric'});

  const active=activeSession();
  $('dayState').textContent=active?'Day in progress':'Day not started';
  $('dayState').classList.toggle('active',!!active);
  $('startPanel').classList.toggle('hidden',!!active);
  $('endDayBtn').disabled=!active;
  $('endDayBtn').style.opacity=active?1:.45;
  $('alertDaysLabel').textContent=state.settings.creditDays;

  // 1. Live Sales List Rendering
  const listContainer = $('todaySalesList');
  if(sales.length === 0) {
    listContainer.innerHTML = '<div class="empty-state">No sales recorded yet today.</div>';
  } else {
    // Sort newest first
    const sortedSales = [...sales].sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt));
    listContainer.innerHTML = sortedSales.map(s => {
      const hasLoc = s.latitude ? '📍' : '';
      const type = s.paymentType === 'cash' ? 'tag green' : (s.paymentType === 'credit' ? 'tag red' : 'tag');
      const typeTxt = s.paymentType === 'cash' ? 'CASH' : (s.paymentType === 'credit' ? 'CREDIT' : 'PARTIAL');
      return `
      <div class="list-row">
        <div style="flex:1">
          <b>${escapeHtml(s.shopName)}</b> 
          <small>${s.quantity} packs · ${timeText(s.createdAt)} ${hasLoc}</small>
        </div>
        <div style="text-align:right; display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
          <strong>${money(s.totalAmount)}</strong>
          <div style="display:flex; gap:5px; align-items:center;">
            <span class="${type}" style="font-size:7px">${typeTxt}</span>
            <button onclick="window.editSale('${s.id}')" style="background:none; border:none; color:var(--teal); font-size:10px; font-weight:bold; cursor:pointer;">EDIT</button>
          </div>
        </div>
      </div>`;
    }).join('');
  }

  const alerts=balances().filter(x=>x.age >=Number(state.settings.creditDays||6));
  $('homeOverdue').innerHTML=alerts.length?alerts.map(x=>`<div class="list-row alert"><div><b>${escapeHtml(x.shopName)}</b><small>${x.age} days · oldest due ${dateText(x.oldestDate)}</small></div><strong>${money(x.outstanding)}</strong></div>`).join(''):'<div class="empty-state">No overdue balances at the moment.</div>';
}

function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

function showScreen(name){
  document.querySelectorAll('.screen').forEach(x=>x.classList.toggle('active',x.id===`screen-${name}`));
  document.querySelectorAll('.bottom-nav button').forEach(x=>x.classList.toggle('active',x.dataset.screen===name));
  
  // Reset forms when switching screens
  if(name !== 'sale') resetSaleForm();
  
  if(name==='home')renderHome();
  if(name==='credit')renderCredit();
  if(name==='expense')renderExpenses();
  if(name==='shops')renderShops();
  if(name==='settings')renderSettings();
}

document.addEventListener('click',e=>{const b=e.target.closest('[data-screen]');if(b)showScreen(b.dataset.screen);});

function renderShopInputs(){
  const list=state.shops.map(s=>`<option value="${escapeHtml(s.name)}"></option>`).join('');
  $('shopList').innerHTML=list;
  $('collectionShop').innerHTML='<option value="">Select customer</option>'+balances().map(x=>`<option value="${escapeHtml(x.shopId||x.shopName)}">${escapeHtml(x.shopName)} · ${money(x.outstanding)}</option>`).join('');
}

function updateSaleTotal(){
  const total=Math.max(0,Number($('saleQty').value||0)) * Math.max(0,Number($('saleRate').value||0));
  $('saleTotal').textContent=money(total);
  if(!receivedManually)$('amountReceived').value=total.toFixed(2);
  const paid=Math.min(total,Math.max(0,Number($('amountReceived').value||0)));
  const due=total-paid;
  $('paymentHint').textContent=due >0? `Balance will be added to Udhaar: ${money(due)}` :'Fully paid sale';
  $('paymentHint').classList.toggle('due',due >0);
}

$('saleQty').addEventListener('input',updateSaleTotal);
$('saleRate').addEventListener('input',updateSaleTotal);
$('amountReceived').addEventListener('input',()=>{receivedManually=true;updateSaleTotal();});

// 2. Edit Sale Function (Global for onclick access)
window.editSale = function(id) {
  const sale = state.sales.find(x => x.id === id);
  if(!sale) return toast('Sale not found', true);

  // Populate Form
  $('editSaleId').value = sale.id;
  $('shopName').value = sale.shopName;
  $('saleQty').value = sale.quantity;
  $('saleRate').value = sale.unitPrice;
  $('amountReceived').value = sale.cashAmount;
  $('saleNote').value = sale.note || '';
  
  // Restore GPS
  if(sale.latitude) {
    $('gpsLat').value = sale.latitude;
    $('gpsLng').value = sale.longitude;
    $('gpsAccuracy').value = sale.accuracy;
    $('locationStatus').textContent = `Location saved · accuracy ${Math.round(sale.accuracy)} m`;
    $('locationCoords').style.display = 'block';
    $('locationCoords').textContent = `${sale.latitude}, ${sale.longitude}`;
    $('locationBox').style.borderColor = 'var(--teal)';
  } else {
    clearLocation();
  }

  // UI Changes
  $('saleFormTitle').textContent = "Edit Sale";
  $('saveSaleBtn').textContent = "Update Sale";
  $('cancelEditBtn').classList.remove('hidden');
  receivedManually = true; // Prevent auto-overwriting amount
  updateSaleTotal();
  showScreen('sale');
};

function resetSaleForm() {
  $('saleForm').reset();
  $('editSaleId').value = '';
  $('saleFormTitle').textContent = "New sale";
  $('saveSaleBtn').textContent = "Save sale";
  $('cancelEditBtn').classList.add('hidden');
  receivedManually = false;
  clearLocation();
  $('saleRate').value=state.settings.defaultRate;
  $('amountReceived').value=state.settings.defaultRate;
  updateSaleTotal();
}

$('cancelEditBtn').addEventListener('click', () => {
  resetSaleForm();
  showScreen('home');
});

function clearLocation() {
  $('gpsLat').value=''; $('gpsLng').value=''; $('gpsAccuracy').value='';
  $('locationStatus').textContent='Optional. Capture GPS when available.';
  $('locationCoords').style.display='none';
  $('locationBox').style.borderColor='var(--line)';
}

// 3. Updated Submit Handler (Create or Update)
$('saleForm').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!requireDay())return;
  
  try{
    const shop=ensureShop($('shopName').value);
    const quantity=Math.floor(Number($('saleQty').value));
    const unitPrice=Number($('saleRate').value);
    const totalAmount=Math.round(quantity * unitPrice*100)/100;
    const cashAmount=Math.min(totalAmount,Math.max(0,Number($('amountReceived').value)));
    
    if(quantity <1||unitPrice <=0)throw new Error('Enter a valid quantity and selling rate.');
    if(cashAmount <0)throw new Error('Amount received cannot be negative.');

    const editId = $('editSaleId').value;
    
    const saleData = {
      shopId:shop.id,
      shopName:shop.name,
      productName:state.settings.productName,
      quantity,
      unitPrice,
      totalAmount,
      cashAmount,
      creditAmount:Math.round((totalAmount-cashAmount)*100)/100,
      paymentType:cashAmount >=totalAmount?'cash':cashAmount <=0?'credit':'partial',
      latitude:$('gpsLat').value?Number($('gpsLat').value):null,
      longitude:$('gpsLng').value?Number($('gpsLng').value):null,
      accuracy:$('gpsAccuracy').value?Number($('gpsAccuracy').value):null,
      note:$('saleNote').value.trim()
    };

    if(editId) {
      // UPDATE Existing
      const idx = state.sales.findIndex(x => x.id === editId);
      if(idx > -1) {
        state.sales[idx] = { ...state.sales[idx], ...saleData };
        toast('Sale updated successfully.');
      }
    } else {
      // CREATE New
      const sale={
        id:makeId('sale'),
        date:today(),
        sessionId:activeSession().id,
        createdAt:new Date().toISOString(),
        ...saleData
      };
      state.sales.push(sale);
      toast('Sale saved on this phone.');
    }

    if(await saveState()){
      resetSaleForm();
      renderHome();
      renderShopInputs();
      showScreen('home');
    }
  }catch(err){toast(err.message,true);}
});

// GPS Capture with Visual Feedback
$('captureLocationBtn').addEventListener('click',()=>{
  if(!navigator.geolocation)return toast('GPS is not supported by this browser.',true);
  $('locationStatus').textContent='Requesting location permission…';
  navigator.geolocation.getCurrentPosition(pos=>{
    $('gpsLat').value=pos.coords.latitude;
    $('gpsLng').value=pos.coords.longitude;
    $('gpsAccuracy').value=pos.coords.accuracy;
    
    // Visual Feedback
    $('locationStatus').textContent=`Location saved · accuracy ${Math.round(pos.coords.accuracy)} m`;
    $('locationCoords').style.display='block';
    $('locationCoords').textContent=`${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`;
    $('locationBox').style.borderColor='var(--teal)';
    $('locationBox').style.background='#f0fdfa';
    
    toast('Shop location captured.');
  },err=>{
    $('locationStatus').textContent='Location unavailable. You can still save the sale.';
    toast(err.message||'Could not capture GPS.',true);
  },{enableHighAccuracy:true,timeout:12000,maximumAge:60000});
});

// ... (Rest of the functions: collectionForm, expenseForm, shopForm, renderCredit, renderExpenses, renderShops, renderSettings, startDay, endDay, export logic remain exactly the same as your original file) ...

// Just ensuring the other event listeners are attached correctly (copy paste from your original file below this line)
$('collectionForm').addEventListener('submit',async e=>{e.preventDefault();if(!requireDay())return;try{const selected=$('collectionShop').value;const bal=balances().find(x=>x.shopId===selected||x.shopName===selected);const amount=Number($('collectionAmount').value);if(!bal)throw new Error('Select a customer with an outstanding balance.');if(amount <=0||amount >bal.outstanding+.01)throw new Error(`Enter an amount up to ${money(bal.outstanding)}.`);state.payments.push({id:makeId('payment'),date:today(),sessionId:activeSession().id,shopId:bal.shopId,shopName:bal.shopName,amount,note:'Payment received',createdAt:new Date().toISOString()});if(await saveState()){toast('Payment collection saved.');$('collectionForm').reset();renderCredit();renderHome();}}catch(err){toast(err.message,true);}});

$('expenseForm').addEventListener('submit',async e=>{e.preventDefault();if(!requireDay())return;const amount=Number($('expenseAmount').value);if(amount <=0)return toast('Enter a valid amount.',true);state.expenses.push({id:makeId('expense'),date:today(),sessionId:activeSession().id,category:$('expenseCategory').value,amount,description:$('expenseDescription').value.trim(),createdAt:new Date().toISOString()});if(await saveState()){toast('Expense saved.');$('expenseForm').reset();renderExpenses();renderHome();}});

$('shopForm').addEventListener('submit',async e=>{e.preventDefault();try{ensureShop($('newShopName').value,$('newShopMeta').value.trim());if(await saveState()){toast('Shop added to directory.');$('shopForm').reset();renderShops();renderShopInputs();}}catch(err){toast(err.message,true);}});

function renderCredit(){const rows=balances().sort((a,b)=>b.outstanding-a.outstanding);const total=rows.reduce((a,x)=>a+x.outstanding,0);const overdue=rows.filter(x=>x.age >=Number(state.settings.creditDays||6));$('totalOutstanding').textContent=money(total);$('overdueCount').textContent=`${overdue.length} overdue accounts`;$('creditList').innerHTML=rows.length?rows.map(x=>`<div class="list-row ${x.age>=Number(state.settings.creditDays||6)?'alert':''}"><div><b>${escapeHtml(x.shopName)}</b><small>${money(x.outstanding)} · oldest ${dateText(x.oldestDate)} · ${x.age} days</small></div><span class="tag ${x.age>=Number(state.settings.creditDays||6)?'red':'green'}">${x.age>=Number(state.settings.creditDays||6)?'OVERDUE':'OPEN'}</span></div>`).join(''):'<div class="empty-state">No customer credit outstanding.</div>';renderShopInputs();}

function renderExpenses(){const rows=todayRows(state.expenses).slice().reverse();$('expenseList').innerHTML=rows.length?rows.map(x=>`<div class="list-row"><div><b>${escapeHtml(x.category)}</b><small>${escapeHtml(x.description||'No description')}</small></div><strong>${money(x.amount)}</strong></div>`).join(''):'<div class="empty-state">No expenses recorded today.</div>';}

function renderShops(){const rows=state.shops.slice().sort((a,b)=>a.name.localeCompare(b.name));$('shopDirectory').innerHTML=rows.length?rows.map(x=>{const bal=balances().find(y=>y.shopId===x.id);return `<div class="list-row"><div><b>${escapeHtml(x.name)}</b><small>${escapeHtml(x.meta||'Customer')}</small></div><div style="text-align:right"><strong>${money(bal?.outstanding||0)}</strong><small>outstanding</small></div></div>`;}).join(''):'<div class="empty-state">No shops saved yet.</div>';}

function renderSettings(){$('defaultRate').value=state.settings.defaultRate;$('creditDays').value=state.settings.creditDays;$('deviceName').value=state.settings.deviceName;}

$('settingsForm').addEventListener('submit',async e=>{e.preventDefault();state.settings.defaultRate=Math.max(0,Number($('defaultRate').value));state.settings.creditDays=Math.max(1,Math.floor(Number($('creditDays').value)));state.settings.deviceName=$('deviceName').value.trim()||'Salesman Phone';if(await saveState()){toast('Settings saved.');$('saleRate').value=state.settings.defaultRate;receivedManually=false;updateSaleTotal();renderHome();}});

$('startDayBtn').addEventListener('click',async()=>{if(activeSession())return toast('Your day is already open.',true);state.activeSession={id:makeId('day'),date:today(),openingCash:Math.max(0,Number($('openingCash').value||0)),startedAt:new Date().toISOString(),status:'open'};state.sessions.push(state.activeSession);$('endSummary').classList.add('hidden');$('exportDayBtn').classList.add('hidden');if(await saveState()){toast('Day started.');renderHome();}});

function sessionSummary(session){const sales=state.sales.filter(x=>x.sessionId===session.id);const payments=state.payments.filter(x=>x.sessionId===session.id);const expenses=state.expenses.filter(x=>x.sessionId===session.id);return {salesValue:sales.reduce((a,x)=>a+x.totalAmount,0),packs:sales.reduce((a,x)=>a+x.quantity,0),cashSales:sales.reduce((a,x)=>a+x.cashAmount,0),credit:sales.reduce((a,x)=>a+x.creditAmount,0),collections:payments.reduce((a,x)=>a+x.amount,0),expenses:expenses.reduce((a,x)=>a+x.amount,0),openingCash:session.openingCash||0};}

$('endDayBtn').addEventListener('click',async()=>{const session=activeSession();if(!session)return toast('Start the day first.',true);if(!confirm('End this day? You can still export its data afterwards.'))return;const summary=sessionSummary(session);session.endedAt=new Date().toISOString();session.status='closed';session.summary=summary;state.lastClosedSessionId=session.id;state.activeSession=null;if(await saveState()){renderHome();$('endSummary').classList.remove('hidden');$('endSummary').innerHTML=[['Sales value',money(summary.salesValue)],['Packs sold',summary.packs],['Cash sales',money(summary.cashSales)],['Credit created',money(summary.credit)],['Collections',money(summary.collections)],['Expenses',money(summary.expenses)],['Cash expected',money(summary.openingCash+summary.cashSales+summary.collections-summary.expenses)]].map(x=>`<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');$('exportDayBtn').classList.remove('hidden');toast('Day closed. Export the file and send it to Maker.');}});

function downloadExport(payload,filename){const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}

function buildExport(session){const sales=state.sales.filter(x=>!session||x.sessionId===session.id);const payments=state.payments.filter(x=>!session||x.sessionId===session.id);const expenses=state.expenses.filter(x=>!session||x.sessionId===session.id);const shopIds=new Set([...sales.map(x=>x.shopId),...payments.map(x=>x.shopId)]);return {type:'nimko-salesman-export',version:1,generatedAt:new Date().toISOString(),deviceName:state.settings.deviceName,daySession:session?{...session,summary:session.summary||sessionSummary(session)}:null,shops:state.shops.filter(x=>shopIds.has(x.id)),sales,payments,expenses};}

$('exportDayBtn').addEventListener('click',async()=>{const session=state.sessions.find(x=>x.id===state.lastClosedSessionId);if(!session)return toast('No closed day is available to export.',true);const payload=buildExport(session);downloadExport(payload,`Salesman-${session.date}-${session.id}.json`);session.exportedAt=new Date().toISOString();await saveState();toast('Day file created. Share it with the Maker laptop.');});

$('exportAllBtn')?.addEventListener('click',()=>{downloadExport(buildExport(null),`Salesman-Full-Export-${today()}.json`);toast('Full mobile export created.');});

async function init(){
  await loadState();
  $('todayText').textContent=new Date().toLocaleDateString('en-PK',{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
  $('saleRate').value=state.settings.defaultRate;
  $('amountReceived').value=state.settings.defaultRate;
  $('productName').value=state.settings.productName;
  renderShopInputs();
  renderHome();
  renderCredit();
  renderExpenses();
  renderShops();
  renderSettings();
  if(!state.activeSession && state.lastClosedSessionId){
    const closed=state.sessions.find(x=>x.id===state.lastClosedSessionId);
    if(closed){
      const summary=closed.summary||sessionSummary(closed);
      $('endSummary').classList.remove('hidden');
      $('endSummary').innerHTML=[['Sales value',money(summary.salesValue)],['Packs sold',summary.packs],['Cash sales',money(summary.cashSales)],['Credit created',money(summary.credit)],['Collections',money(summary.collections)],['Expenses',money(summary.expenses)],['Cash expected',money(summary.openingCash+summary.cashSales+summary.collections-summary.expenses)]].map(x=>`<div><small>${x[0]}</small><b>${x[1]}</b></div>`).join('');
      $('exportDayBtn').classList.remove('hidden');
    }
  }
  if('serviceWorker' in navigator){navigator.serviceWorker.register('./sw.js').catch(()=>{});}
  window.addEventListener('online',()=>{$('connectionState').innerHTML='<i></i> Online';});
  window.addEventListener('offline',()=>{$('connectionState').innerHTML='<i></i> Offline ready';});
}
init();