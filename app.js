'use strict';
/* =====================================================================
   POS 結帳系統（離線網頁版）
   資料存在這台裝置瀏覽器的 IndexedDB；請定期用「備份」匯出。
   ===================================================================== */

/* ---------- 小工具 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;   // 本地日期（不是 UTC）
const hms = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const money = n => '$' + Math.round(n).toLocaleString('en-US');
const numText = n => String(parseFloat(Number(n).toFixed(3)));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- IndexedDB ---------- */
let db;
const openDB = () => new Promise((ok, no) => {
  const r = indexedDB.open('pos-db', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
    d.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true }).createIndex('date', 'date');
    d.createObjectStore('meta', { keyPath: 'key' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const store = (n, m = 'readonly') => db.transaction(n, m).objectStore(n);
const rq = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const all = n => rq(store(n).getAll());
const putMany = (n, items) => new Promise((ok, no) => {
  const t = db.transaction(n, 'readwrite'); const s = t.objectStore(n);
  items.forEach(i => s.put(i));
  t.oncomplete = () => ok(); t.onerror = () => no(t.error); t.onabort = () => no(t.error);
});
const delKey = (n, k) => rq(store(n, 'readwrite').delete(k));
const getMeta = async k => (await rq(store('meta').get(k)))?.value;
const setMeta = (k, v) => rq(store('meta', 'readwrite').put({ key: k, value: v }));
const txRange = (a, b) => rq(store('transactions').index('date').getAll(IDBKeyRange.bound(a, b)));
const replaceAll = (products, transactions) => new Promise((ok, no) => {
  const t = db.transaction(['products', 'transactions'], 'readwrite');
  const p = t.objectStore('products'), x = t.objectStore('transactions');
  p.clear(); x.clear();
  products.forEach(i => p.put(i)); transactions.forEach(i => x.put(i));
  t.oncomplete = () => ok(); t.onerror = () => no(t.error); t.onabort = () => no(t.error);
});

/* ---------- 狀態 ---------- */
let products = [];
let cart = [];
let curCat = '';

const DEFAULT_PRODUCTS = [
  ['海鮮', '鮭魚', 100, 80, 50, 1], ['海鮮', '章魚', 200, 150, 100, 1],
  ['水產', '昆布', 100, 80, 50, 0], ['水產', '海帶', 200, 150, 100, 1],
  ['肉類', '牛肉', 300, 250, 200, 0], ['肉類', '豬肉', 180, 150, 120, 0],
  ['飲料', '紅茶', 20, 10, 30, 0], ['乾貨', '豆皮', 80, 60, 100, 0],
].map(([category, name, restaurant, banquet, retail, s]) => ({ category, name, restaurant, banquet, retail, isScale: !!s }));

/* ---------- 彈出視窗 ---------- */
const stack = [];
function modal(render, onAct, opts = {}) {
  const back = document.createElement('div'); back.className = 'backdrop';
  const box = document.createElement('div'); box.className = 'modal ' + (opts.cls || '');
  back.appendChild(box); $('#modals').appendChild(back);
  const api = {
    box, onKey: null,
    close() { back.remove(); const i = stack.indexOf(api); if (i >= 0) stack.splice(i, 1); opts.onClose?.(); },
    update() { box.innerHTML = render(api); },
  };
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (b) onAct(b.dataset.act, b.dataset, api, e);
  });
  box.addEventListener('input', e => opts.onInput?.(e, api));
  box.addEventListener('change', e => opts.onChange?.(e, api));
  stack.push(api); api.update(); opts.onMount?.(api);
  return api;
}
document.addEventListener('keydown', e => {            // 實體鍵盤（Mac 開發測試用）
  const top = stack[stack.length - 1];
  if (!top?.onKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (/^[0-9.]$/.test(e.key)) top.onKey(e.key);
  else if (e.key === 'Backspace') top.onKey('B');
  else if (e.key === 'Enter') top.onKey('OK');
});

const head = (title, closeBtn = true) =>
  `<div class="mhead"><h2>${esc(title)}</h2>${closeBtn ? '<button data-act="close">關閉</button>' : ''}</div>`;

const numpadHtml = (dot = true, clear = true) => `
  <div class="numpad">
    ${[7, 8, 9, 4, 5, 6, 1, 2, 3].map(n => `<button data-act="k" data-k="${n}">${n}</button>`).join('')}
    ${clear ? '<button class="c" data-act="k" data-k="C">C</button>' : '<span></span>'}
    <button data-act="k" data-k="0">0</button>
    ${dot ? '<button data-act="k" data-k=".">.</button>' : '<button class="b" data-act="k" data-k="B">⌫</button>'}
    ${dot ? '<button class="b" data-act="k" data-k="B" style="grid-column:1/-1;min-height:48px">⌫ 退格</button>' : ''}
  </div>`;

function confirmBox(msg, okText = '確定') {
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    modal(() => `${head('請確認', false)}<div class="mbody" style="font-size:22px;line-height:1.5">${esc(msg).replace(/\n/g, '<br>')}</div>
      <div class="mfoot"><button class="btn gray" data-act="no">取消</button><button class="btn orange" data-act="yes">${esc(okText)}</button></div>`,
      (a, _, api) => { fin(a === 'yes'); api.close(); }, { cls: 'pin', onClose: () => fin(false) });
  });
}
function alertBox(title, bodyHtml) {
  return new Promise(res => modal(() => `${head(title, false)}<div class="mbody">${bodyHtml}</div>
    <div class="mfoot"><button class="btn green" data-act="ok">好</button></div>`,
    (_, __, api) => { api.close(); res(); }, { cls: 'pin', onClose: res }));
}

/* ---------- PIN（加鹽雜湊，不存明碼） ---------- */
const enc = s => new TextEncoder().encode(s);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function hashPin(pin, salt, algo) {
  if (algo === 'pbkdf2') {
    const k = await crypto.subtle.importKey('raw', enc(pin), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc(salt), iterations: 100000, hash: 'SHA-256' }, k, 256));
  }
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57, s = salt + pin;          // 沒有 crypto.subtle 時的備用（只在非安全環境）
  for (let r = 0; r < 5000; r++) for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677);
  }
  return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
}
const hasSubtle = () => !!(window.crypto && crypto.subtle);
async function setPin(pin) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const algo = hasSubtle() ? 'pbkdf2' : 'simple';
  await setMeta('pin', { salt, algo, hash: await hashPin(pin, salt, algo) });
}
async function checkPin(pin) {
  const r = await getMeta('pin'); if (!r) return false;
  if (r.algo === 'pbkdf2' && !hasSubtle()) return false;
  return (await hashPin(pin, r.salt, r.algo)) === r.hash;
}

let failCount = 0, lockedUntil = 0;
/** mode: 'login' | 'verify'（要再輸入 PIN 才能做的事）| 'new'（設定新 PIN）*/
function pinDialog(mode, title) {
  return new Promise(res => {
    const S = { v: '', first: '', msg: '', step: 1 };
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    const label = () => mode === 'new' ? (S.step === 1 ? '請設定 4～8 位數字 PIN' : '請再輸入一次確認') : '請輸入 PIN';
    const render = () => `${head(title, mode === 'verify')}<div class="mbody">
      <div class="hint" style="text-align:center">${label()}</div>
      <div class="dots">${S.v.split('').map(() => '<i></i>').join('')}</div>
      <div class="err">${esc(S.msg)}</div>${numpadHtml(false)}
      <button class="btn green big" style="width:100%" data-act="ok">確認</button></div>`;
    const submit = async api => {
      if (S.v.length < 4) { S.msg = 'PIN 至少 4 位數'; return api.update(); }
      if (mode === 'new') {
        if (S.step === 1) { S.first = S.v; S.v = ''; S.step = 2; S.msg = ''; return api.update(); }
        if (S.v !== S.first) { S.v = ''; S.first = ''; S.step = 1; S.msg = '兩次不一致，請重新設定'; return api.update(); }
        await setPin(S.v); fin(true); return api.close();
      }
      if (Date.now() < lockedUntil) { S.msg = `錯誤次數過多，請 ${Math.ceil((lockedUntil - Date.now()) / 1000)} 秒後再試`; S.v = ''; return api.update(); }
      if (await checkPin(S.v)) { failCount = 0; fin(true); return api.close(); }
      failCount++; S.v = ''; S.msg = 'PIN 錯誤';
      if (failCount >= 5) { lockedUntil = Date.now() + 30000; failCount = 0; S.msg = '錯誤 5 次，鎖定 30 秒'; }
      api.update();
    };
    const key = (k, api) => {
      if (k === 'C') S.v = ''; else if (k === 'B') S.v = S.v.slice(0, -1);
      else if (k === 'OK') return submit(api); else if (/\d/.test(k) && S.v.length < 8) S.v += k;
      S.msg = ''; api.update();
    };
    modal(render, (a, d, api) => {
      if (a === 'k') key(d.k, api); else if (a === 'ok') submit(api); else if (a === 'close') api.close();
    }, { cls: 'pin', onClose: () => fin(false), onMount: api => { api.onKey = k => key(k, api); } });
  });
}
const askPin = (why = '請輸入 PIN') => pinDialog('verify', why);

/* ---------- 單位換算 ---------- */
const UNITS = { kg: ['公斤', 1], g: ['公克', 0.001], jin: ['台斤', 0.6], liang: ['台兩', 0.6 / 16] };
const toKg = (v, u) => Math.round(v * UNITS[u][1] * 1000) / 1000;
const qtyText = (qty, unit) => unit === 'kg' ? `${numText(qty)} kg` : `${numText(qty)}`;

/* ---------- 商品 / 分類 ---------- */
async function loadProducts() {
  products = (await all('products')).sort((a, b) => a.category.localeCompare(b.category, 'zh-Hant') || a.name.localeCompare(b.name, 'zh-Hant'));
  const cats = [...new Set(products.map(p => p.category))];
  if (!cats.includes(curCat)) curCat = cats[0] || '';
  renderCatalog();
}
function renderCatalog() {
  const cats = [...new Set(products.map(p => p.category))];
  $('#cats').innerHTML = cats.map(c => `<button class="cat ${c === curCat ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  const list = products.filter(p => p.category === curCat);
  $('#products').innerHTML = list.length ? list.map(p =>
    `<button class="prod" data-pid="${p.id}">${p.isScale ? '<span class="tag">秤重</span>' : ''}${esc(p.name)}</button>`).join('')
    : '<div class="empty">尚無商品，請到「後台」新增</div>';
}

/* ---------- 購物車 ---------- */
const cartTotal = () => cart.reduce((s, i) => s + i.total, 0);
function renderCart() {
  $('#cart-list').innerHTML = cart.length ? cart.map((i, idx) => `
    <div class="line"><div class="info"><div class="nm">${esc(i.name)}</div>
    <div class="sub">${qtyText(i.qty, i.unit)}${i.unit === 'kg' ? '' : ' 件'} × ${money(i.unitPrice)}${i.unit === 'kg' ? '/kg' : ''}</div></div>
    <div class="amt">${money(i.total)}</div><button class="x" data-rm="${idx}" aria-label="移除">✕</button></div>`).join('')
    : '<div class="empty">點左邊商品加入</div>';
  $('#cart-total').textContent = money(cartTotal());
}

/* ---------- 商品選擇視窗（數量 / 秤重） ---------- */
function openProduct(prod) {
  const tiers = [['餐廳', prod.restaurant], ['喜宴', prod.banquet], ['零售', prod.retail]];
  const S = { mode: prod.isScale ? 'weight' : 'qty', q: '1', fresh: true, w: '', unit: 'kg', price: 0 };
  const amount = () => S.mode === 'qty' ? (parseInt(S.q, 10) || 0) : toKg(parseFloat(S.w) || 0, S.unit);
  const total = () => S.mode === 'qty' ? S.price * amount() : Math.round(S.price * amount());
  const render = () => {
    const w = S.mode === 'weight';
    return `${head(prod.name)}<div class="mbody split"><div>
      ${prod.isScale ? `<div class="row seg"><button class="${!w ? 'on' : ''}" data-act="mode" data-m="qty">按數量</button><button class="${w ? 'on' : ''}" data-act="mode" data-m="weight">按重量</button></div>` : ''}
      ${w ? `<div class="row seg">${Object.entries(UNITS).map(([k, [n]]) => `<button class="${S.unit === k ? 'on' : ''}" data-act="unit" data-u="${k}">${n}</button>`).join('')}</div>` : ''}
      <div class="display">${w ? `${S.w || '0'}<small>${UNITS[S.unit][0]}${S.unit !== 'kg' && S.w ? `≈ ${numText(amount())} kg` : ''}</small>` : `${S.q}<small>件</small>`}</div>
      <div class="hint">${w ? '單價以每公斤計算' : '輸入數量後選擇單價'}</div>
      <div class="row">${tiers.map(([n, p], i) => `<button class="price-btn ${S.price === p && S.price > 0 && S.pi === i ? 'on' : ''}" data-act="price" data-i="${i}" ${p > 0 ? '' : 'disabled'}>${n}<b>${money(p)}</b>${w ? '/kg' : ''}</button>`).join('')}</div>
      <div class="total-line"><span>小計</span><b>${money(total())}</b></div></div>
      <div>${numpadHtml(w)}</div></div>
      <div class="mfoot"><button class="btn gray" data-act="close">取消</button><button class="btn green big" data-act="add">加入購物車</button></div>`;
  };
  const key = (k, api) => {
    if (S.mode === 'qty') {
      if (k === 'C') { S.q = '1'; S.fresh = true; } else if (k === 'B') { S.q = S.q.length > 1 ? S.q.slice(0, -1) : '1'; }
      else if (/\d/.test(k)) { S.q = S.fresh ? k : (S.q + k).slice(0, 3); S.fresh = false; if (S.q === '0') { S.q = '1'; S.fresh = true; } }
    } else {
      if (k === 'C') S.w = ''; else if (k === 'B') S.w = S.w.slice(0, -1);
      else if (k === '.') { if (!S.w.includes('.')) S.w = (S.w || '0') + '.'; }
      else if (/\d/.test(k) && S.w.length < 8) S.w = S.w === '0' ? k : S.w + k;
    }
    api.update();
  };
  const add = async api => {
    const amt = amount();
    if (S.price <= 0) return toast('請選擇單價');
    if (amt <= 0) return toast(S.mode === 'qty' ? '數量必須大於 0' : '重量必須大於 0');
    if (S.mode === 'weight' && amt > 30 && !await confirmBox(`重量 ${numText(amt)} 公斤，確定嗎？\n（請確認單位是否輸入正確）`)) return;
    if (S.mode === 'qty' && amt > 50 && !await confirmBox(`數量 ${amt}，確定嗎？`)) return;
    cart.push({ name: prod.name, unit: S.mode === 'qty' ? 'pcs' : 'kg', qty: amt, unitPrice: S.price, total: total() });
    renderCart(); api.close();
  };
  modal(render, (a, d, api) => {
    if (a === 'close') api.close();
    else if (a === 'k') key(d.k, api);
    else if (a === 'mode') { S.mode = d.m; api.update(); }
    else if (a === 'unit') { S.unit = d.u; S.w = ''; api.update(); }
    else if (a === 'price') { S.pi = +d.i; S.price = tiers[S.pi][1]; api.update(); }
    else if (a === 'add') add(api);
  }, { cls: 'mid', onMount: api => { api.onKey = k => k === 'OK' ? add(api) : key(k, api); } });
}

/* ---------- 結帳 ---------- */
function openCheckout() {
  if (!cart.length) return toast('購物車是空的');
  const total = cartTotal();
  const S = { cash: '' };
  const cashN = () => parseInt(S.cash || '0', 10);
  const render = () => {
    const c = cashN(), diff = c - total;
    return `${head('結帳')}<div class="mbody split"><div>
      <div style="max-height:130px;overflow-y:auto;font-size:16px;color:#455a64">${cart.map(i =>
        `<div style="display:flex;justify-content:space-between"><span>${esc(i.name)} ${qtyText(i.qty, i.unit)}</span><span>${money(i.total)}</span></div>`).join('')}</div>
      <div class="total-line"><span>應收</span><b>${money(total)}</b></div>
      <div class="display">${money(c)}<small>收現金</small></div>
      <div class="total-line" style="margin:6px 0"><span>${diff >= 0 ? '找零' : '不足'}</span><b style="color:${diff >= 0 ? 'var(--green)' : 'var(--red)'}">${c ? money(Math.abs(diff)) : '—'}</b></div>
      <div class="row"><button data-act="exact">剛好 ${money(total)}</button>${[100, 500, 1000].map(a => `<button data-act="q" data-v="${a}">${money(a)}</button>`).join('')}</div>
      </div><div>${numpadHtml(false)}</div></div>
      <div class="mfoot"><button class="btn gray" data-act="close">返回</button><button class="btn green big" data-act="ok" ${c >= total ? '' : 'disabled'}>確認結帳</button></div>`;
  };
  const key = (k, api) => {
    if (k === 'C') S.cash = ''; else if (k === 'B') S.cash = S.cash.slice(0, -1);
    else if (/\d/.test(k) && S.cash.length < 7) S.cash = (S.cash + k).replace(/^0+(?=\d)/, '');
    api.update();
  };
  const confirmPay = async api => {
    const c = cashN(); if (c < total) return toast('金額不足');
    const now = new Date(), oid = now.getTime();
    const rows = cart.map(i => ({ orderId: oid, date: ymd(now), time: hms(now), name: i.name, unit: i.unit, qty: i.qty, unitPrice: i.unitPrice, price: i.total, voided: false }));
    try { await putMany('transactions', rows); } catch (e) { return alertBox('儲存失敗', `<p>${esc(e.message || e)}</p><p>請不要清空購物車，再試一次。</p>`); }
    cart = []; renderCart(); refreshChip(); api.close();
    await alertBox('結帳完成', `<div class="total-line"><span>總計</span><b>${money(total)}</b></div><div class="total-line"><span>收現</span><b style="color:var(--ink)">${money(c)}</b></div><div class="hint" style="text-align:center">找零</div><div class="change">${money(c - total)}</div>`);
  };
  modal(render, (a, d, api) => {
    if (a === 'close') api.close(); else if (a === 'k') key(d.k, api);
    else if (a === 'q') { S.cash = d.v; api.update(); } else if (a === 'exact') { S.cash = String(total); api.update(); }
    else if (a === 'ok') confirmPay(api);
  }, { cls: 'mid', onMount: api => { api.onKey = k => k === 'OK' ? confirmPay(api) : key(k, api); } });
}

/* ---------- 計算機（不使用 eval） ---------- */
function calcEval(src) {
  const t = src.match(/\d+\.?\d*|\.\d+|[()+\-*/]/g) || []; let i = 0;
  const expr = () => { let v = term(); while (t[i] === '+' || t[i] === '-') { const o = t[i++]; const r = term(); v = o === '+' ? v + r : v - r; } return v; };
  const term = () => { let v = fac(); while (t[i] === '*' || t[i] === '/') { const o = t[i++]; const r = fac(); v = o === '*' ? v * r : v / r; } return v; };
  const fac = () => {
    const x = t[i++]; if (x === '-') return -fac();
    if (x === '(') { const v = expr(); if (t[i++] !== ')') throw 0; return v; }
    if (x === undefined || !/^[\d.]/.test(x)) throw 0; return parseFloat(x);
  };
  const v = expr(); if (i !== t.length || !isFinite(v)) throw 0; return v;
}
function openCalc() {
  let s = '';
  const keys = ['7', '8', '9', '/', '4', '5', '6', '*', '1', '2', '3', '-', '0', '.', '=', '+'];
  modal(() => `${head('計算機')}<div class="mbody"><div class="display">${esc(s) || '0'}</div>
    <div class="numpad" style="grid-template-columns:repeat(4,1fr)">${keys.map(k => `<button data-act="k" data-k="${k}">${k === '*' ? '×' : k === '/' ? '÷' : k}</button>`).join('')}</div>
    <div class="row"><button class="btn red" data-act="k" data-k="C">清除</button><button data-act="k" data-k="B">⌫</button></div></div>`,
    (a, d, api) => {
      if (a === 'close') return api.close();
      if (a !== 'k') return;
      const k = d.k;
      if (k === 'C') s = ''; else if (k === 'B') s = s.slice(0, -1);
      else if (k === '=') { try { s = String(parseFloat(calcEval(s).toFixed(8))); } catch { s = '錯誤'; } }
      else { if (s === '錯誤') s = ''; s += k; }
      api.update();
    });
}

/* ---------- 報表 ---------- */
async function openReport(kind) {
  const S = { period: kind === 'day' ? ymd(new Date()) : ymd(new Date()).slice(0, 7), view: 'sum', rows: [] };
  const load = async () => {
    S.rows = kind === 'day' ? await txRange(S.period, S.period) : await txRange(S.period + '-01', S.period + '-31');
    S.rows.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.id - b.id);
  };
  const summarize = () => {
    const act = S.rows.filter(r => !r.voided), g = new Map();
    act.forEach(r => { const k = r.name + '|' + r.unit; const o = g.get(k) || { name: r.name, unit: r.unit, qty: 0, rev: 0 }; o.qty += r.qty; o.rev += r.price; g.set(k, o); });
    const list = [...g.values()].sort((a, b) => b.rev - a.rev);
    return { list, rev: act.reduce((s, r) => s + r.price, 0), orders: new Set(act.map(r => r.orderId)).size, voided: S.rows.length - act.length };
  };
  const render = () => {
    const sm = summarize(), title = kind === 'day' ? '日報表' : '月報表';
    const body = S.view === 'sum' ? `<table><thead><tr><th class="l">商品</th><th>數量 / 重量</th><th>營收</th><th>佔比</th></tr></thead><tbody>
      ${sm.list.map(r => `<tr><td class="l">${esc(r.name)}</td><td>${qtyText(r.qty, r.unit)}</td><td>${money(r.rev)}</td><td>${sm.rev ? (r.rev / sm.rev * 100).toFixed(1) : 0}%</td></tr>`).join('')
      || '<tr><td colspan="4" class="empty">此期間無交易紀錄</td></tr>'}
      ${sm.list.length ? `<tr class="total"><td class="l">合計</td><td></td><td>${money(sm.rev)}</td><td>100%</td></tr>` : ''}</tbody></table>`
      : `<table><thead><tr><th>${kind === 'day' ? '時間' : '日期時間'}</th><th class="l">商品</th><th>數量 / 重量</th><th>金額</th><th class="no-print"></th></tr></thead><tbody>
      ${S.rows.map(r => `<tr class="${r.voided ? 'void' : ''}"><td>${kind === 'day' ? r.time : r.date.slice(5) + ' ' + r.time.slice(0, 5)}</td><td class="l">${esc(r.name)}</td><td>${qtyText(r.qty, r.unit)}</td><td>${money(r.price)}</td>
      <td class="act no-print">${r.voided ? '已作廢' : `<button class="btn red sm" data-act="void" data-id="${r.id}">作廢</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">此期間無交易紀錄</td></tr>'}</tbody></table>`;
    return `${head(title + ' ' + S.period)}<div class="mbody">
      <div class="toolbar no-print"><input type="${kind === 'day' ? 'date' : 'month'}" value="${S.period}" data-role="period" style="max-width:220px">
        <div class="seg" style="display:flex;gap:6px;flex:none"><button class="${S.view === 'sum' ? 'on' : ''}" data-act="view" data-v="sum">彙總</button><button class="${S.view === 'det' ? 'on' : ''}" data-act="view" data-v="det">明細／作廢</button></div>
        <span style="flex:1"></span><button class="btn blue sm" data-act="csv">匯出 CSV</button><button class="btn orange sm" data-act="print">列印／存成 PDF</button></div>
      <div class="cards"><div class="card"><span>總營收</span><b>${money(sm.rev)}</b></div><div class="card"><span>結帳筆數</span><b>${sm.orders}</b></div><div class="card"><span>商品項目</span><b>${sm.list.length}</b></div>${sm.voided ? `<div class="card" style="background:#ffebee"><span>已作廢品項</span><b>${sm.voided}</b></div>` : ''}</div>
      ${body}<div class="hint" style="margin-top:8px">產生時間：${ymd(new Date())} ${hms(new Date())}</div></div>`;
  };
  await load();
  modal(render, async (a, d, api) => {
    if (a === 'close') api.close();
    else if (a === 'view') { S.view = d.v; api.update(); }
    else if (a === 'print') window.print();
    else if (a === 'csv') {
      const lines = [['日期', '時間', '商品', '單位', '數量', '金額', '狀態']].concat(S.rows.map(r => [r.date, r.time, r.name, r.unit === 'kg' ? '公斤' : '件', numText(r.qty), r.price, r.voided ? '作廢' : '']));
      const csv = '﻿' + lines.map(l => l.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      saveFile(`report_${S.period}.csv`, new Blob([csv], { type: 'text/csv' }));
    } else if (a === 'void') {
      const row = S.rows.find(r => r.id === +d.id); if (!row) return;
      if (!await askPin('作廢需要 PIN')) return;
      if (!await confirmBox(`作廢「${row.name} ${qtyText(row.qty, row.unit)}  ${money(row.price)}」？`, '作廢')) return;
      row.voided = true; row.voidedAt = ymd(new Date()) + ' ' + hms(new Date());
      await putMany('transactions', [row]); toast('已作廢'); refreshChip(); api.update();
    }
  }, {
    cls: 'wide',
    onChange: async (e, api) => { if (e.target.dataset.role === 'period' && e.target.value) { S.period = e.target.value; await load(); api.update(); } },
  });
}

/* ---------- 備份 / 還原 ---------- */
async function saveFile(name, blob) {
  const file = new File([blob], name, { type: blob.type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function buildBackup() {
  return { app: 'pos-web', version: 1, exportedAt: ymd(new Date()) + 'T' + hms(new Date()), products: await all('products'), transactions: await all('transactions') };
}
async function markBackedUp(data) {
  const maxId = data.transactions.reduce((m, t) => Math.max(m, t.id), 0);
  await setMeta('backup', { date: ymd(new Date()), maxId }); refreshChip();
}
async function refreshChip() {
  const chip = $('#backup-chip'); if (!db) return;
  const txs = await all('transactions'), b = (await getMeta('backup')) || { date: '', maxId: 0 };
  const n = txs.filter(t => t.id > b.maxId).length;
  chip.hidden = n === 0;
  chip.textContent = `未備份 ${n} 筆`;
  chip.className = 'chip' + (b.date === ymd(new Date()) ? ' ok' : '');
}
/** 備份：share=true 用系統分享（Drive、Line…），否則下載檔案。成功回傳 true */
async function runBackup(share) {
  const data = await buildBackup(), name = `pos-backup-${ymd(new Date())}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  if (share) {
    try { await navigator.share({ files: [new File([blob], name, { type: 'application/json' })], title: name }); }
    catch (e) { if (e.name !== 'AbortError') toast('分享失敗，請改用「下載備份檔」'); return false; }
  } else saveFile(name, blob);
  await markBackedUp(data); toast('已備份'); return true;
}
const canShareFiles = () => !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.json', { type: 'application/json' })] }));

async function openBackup() {
  const b = (await getMeta('backup')) || null;
  const canShare = canShareFiles();
  modal(() => `${head('備份與還原')}<div class="mbody">
    <p class="hint">資料只存在這台裝置。請每天關店前備份一次，並存到雲端或其他裝置。</p>
    <p>上次備份：<b>${b ? esc(b.date) : '尚未備份'}</b></p>
    ${canShare ? '<button class="btn green big" style="width:100%;margin-bottom:10px" data-act="share">分享／存到雲端（Drive、Line…）</button>' : ''}
    <button class="btn ${canShare ? 'blue' : 'green big'}" style="width:100%;margin-bottom:10px" data-act="download">下載備份檔</button>
    <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
    <button class="btn red" style="width:100%" data-act="restore">還原備份（會取代目前所有資料）</button>
    <input type="file" id="restore-file" accept=".json,application/json" hidden></div>`,
    async (a, d, api) => {
      if (a === 'close') return api.close();
      if (a === 'download' || a === 'share') {
        if (await runBackup(a === 'share')) api.close();
      } else if (a === 'restore') {
        if (!await askPin('還原需要 PIN')) return;
        $('#restore-file', api.box).click();
      }
    }, {
      onChange: async (e, api) => {
        if (e.target.id !== 'restore-file' || !e.target.files[0]) return;
        try {
          const data = JSON.parse(await e.target.files[0].text());
          if (data.app !== 'pos-web' || !Array.isArray(data.products) || !Array.isArray(data.transactions)) throw new Error('不是有效的備份檔');
          if (!await confirmBox(`將還原：\n商品 ${data.products.length} 筆、交易 ${data.transactions.length} 筆\n目前資料會被取代，確定嗎？`, '還原')) return;
          await replaceAll(data.products, data.transactions);
          await markBackedUp(data); await loadProducts(); renderCart(); api.close(); toast('還原完成');
        } catch (err) { alertBox('還原失敗', `<p>${esc(err.message || err)}</p>`); }
        e.target.value = '';
      },
    });
}

/* ---------- 後台：商品管理 ---------- */
async function openAdmin() {
  if (!await askPin('進入後台需要 PIN')) return;
  let q = '';
  const listHtml = () => {
    const rows = products.filter(p => !q || p.name.includes(q) || p.category.includes(q));
    return `<table><thead><tr><th>分類</th><th class="l">商品</th><th>餐廳</th><th>喜宴</th><th>零售</th><th>秤重</th><th></th></tr></thead><tbody>
      ${rows.map(p => `<tr><td>${esc(p.category)}</td><td class="l">${esc(p.name)}</td><td>${p.restaurant}</td><td>${p.banquet}</td><td>${p.retail}</td><td>${p.isScale ? '✓' : ''}</td>
      <td style="white-space:nowrap"><button class="btn blue sm" data-act="edit" data-id="${p.id}">修改</button> <button class="btn red sm" data-act="del" data-id="${p.id}">刪除</button></td></tr>`).join('')
      || '<tr><td colspan="7" class="empty">沒有商品</td></tr>'}</tbody></table>`;
  };
  modal(() => `${head('後台：商品管理')}<div class="mbody">
    <div class="toolbar"><button class="btn green sm" data-act="add">＋ 新增商品</button><input type="search" placeholder="搜尋商品或分類" data-role="q">
      <button class="sm" data-act="pin">修改 PIN</button></div><div id="adm-list">${listHtml()}</div></div>`,
    async (a, d, api) => {
      const refresh = () => { $('#adm-list', api.box).innerHTML = listHtml(); };
      if (a === 'close') api.close();
      else if (a === 'add') productForm(null, refresh);
      else if (a === 'edit') productForm(products.find(p => p.id === +d.id), refresh);
      else if (a === 'del') {
        const p = products.find(x => x.id === +d.id);
        if (p && await confirmBox(`刪除「${p.name}」？\n（過去的交易紀錄不會受影響）`, '刪除')) { await delKey('products', p.id); await loadProducts(); refresh(); }
      } else if (a === 'pin') {
        if (await pinDialog('new', '修改 PIN')) toast('PIN 已更新');
      }
    }, { cls: 'wide', onInput: (e, api) => { if (e.target.dataset.role === 'q') { q = e.target.value.trim(); $('#adm-list', api.box).innerHTML = listHtml(); } } });
}
function productForm(p, done) {
  const cats = [...new Set(products.map(x => x.category))];
  const f = (label, id, val, extra = '') => `<label class="f"><span>${label}</span><input type="text" id="${id}" value="${esc(val ?? '')}" ${extra}></label>`;
  modal(() => `${head(p ? '修改商品' : '新增商品')}<div class="mbody">
    <label class="f"><span>分類</span><input type="text" id="f-cat" list="cat-list" value="${esc(p?.category ?? curCat)}"><datalist id="cat-list">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
    ${f('商品名稱', 'f-name', p?.name)}
    ${f('餐廳價', 'f-r', p?.restaurant ?? 0, 'inputmode="numeric"')}${f('喜宴價', 'f-b', p?.banquet ?? 0, 'inputmode="numeric"')}${f('零售價', 'f-t', p?.retail ?? 0, 'inputmode="numeric"')}
    <label class="f"><span>秤重商品</span><input type="checkbox" id="f-s" ${p?.isScale ? 'checked' : ''} style="width:28px;height:28px"><small style="color:var(--muted)">勾選後，價格視為每公斤單價</small></label></div>
    <div class="mfoot"><button class="btn gray" data-act="close">取消</button><button class="btn green" data-act="save">儲存</button></div>`,
    async (a, d, api) => {
      if (a === 'close') return api.close();
      const v = id => $('#' + id, api.box).value.trim();
      const category = v('f-cat'), name = v('f-name');
      if (!category || !name) return toast('分類和商品名稱不能為空');
      const pr = ['f-r', 'f-b', 'f-t'].map(id => v(id));
      if (pr.some(x => !/^\d+$/.test(x))) return toast('價格必須是整數');
      if (products.some(x => x.category === category && x.name === name && x.id !== p?.id)) return toast('此分類已有同名商品');
      const rec = { ...(p || {}), category, name, restaurant: +pr[0], banquet: +pr[1], retail: +pr[2], isScale: $('#f-s', api.box).checked };
      await putMany('products', [rec]); await loadProducts(); done(); api.close(); toast('已儲存');
    });
}

/* ---------- 退出 ---------- */
async function exitApp() {
  const txs = await all('transactions'), b = (await getMeta('backup')) || { date: '', maxId: 0 };
  const n = txs.filter(t => t.id > b.maxId).length, canShare = canShareFiles();
  modal(() => `${head('退出 POS')}<div class="mbody">
      <p style="font-size:22px;margin:0 0 8px">退出前要先備份嗎？</p>
      <p class="hint">上次備份：<b>${b.date ? esc(b.date) : '尚未備份'}</b>　未備份交易：<b style="color:${n ? 'var(--red)' : 'var(--green)'}">${n} 筆</b></p>
      ${cart.length ? '<p style="color:var(--red)">⚠ 購物車還有商品，退出後會清空。</p>' : ''}
      <button class="btn green big" style="width:100%;margin:8px 0" data-act="backup">${canShare ? '備份（分享／存到雲端）後退出' : '下載備份檔後退出'}</button>
      ${canShare ? '<button class="btn blue" style="width:100%;margin-bottom:8px" data-act="backup-dl">下載備份檔後退出</button>' : ''}
      <button class="btn gray" style="width:100%" data-act="skip">不備份，直接退出</button></div>
      <div class="mfoot"><button class="btn gray" data-act="close">取消，繼續使用</button></div>`,
    async (a, d, api) => {
      if (a === 'close') return api.close();
      if (a === 'backup' || a === 'backup-dl') {
        if (!await runBackup(a === 'backup' && canShare)) return;   // 備份失敗或取消 → 留在這裡
      } else if (a !== 'skip') return;
      api.close(); leaveApp();
    }, { cls: 'pin' });
}
function leaveApp() {
  cart = []; renderCart(); $('#app').hidden = true;
  modal(() => `${head('已退出 POS', false)}<div class="mbody" style="text-align:center">
      <p style="font-size:20px">已登出並鎖定，可以關閉這個 App 了。</p>
      <p class="hint">Android：從螢幕底部上滑，或按「最近使用」後將此 App 滑掉。<br>iPad：從螢幕底部上滑到中間，再將此 App 往上滑掉。</p></div>
      <div class="mfoot"><button class="btn green big" data-act="again">重新進入</button></div>`,
    (a, d, api) => { if (a === 'again') { api.close(); unlock(); } }, { cls: 'pin' });
  try { window.close(); } catch { /* 瀏覽器通常不允許，無妨 */ }
}

/* ---------- 啟動 ---------- */
function tickClock() { $('#clock').textContent = ymd(new Date()) + ' ' + hms(new Date()); }

async function unlock() {
  $('#app').hidden = true;
  const has = await getMeta('pin');
  if (!has) {
    if (!hasSubtle()) console.warn('此環境沒有 crypto.subtle，PIN 使用備用雜湊。請用 https 或 localhost 開啟以取得完整保護。');
    await pinDialog('new', '首次使用：設定 PIN');
  } else await pinDialog('login', '請輸入 PIN 解鎖');
  $('#app').hidden = false;
  refreshChip();
}

async function boot() {
  db = await openDB();
  navigator.storage?.persist?.();                       // 要求瀏覽器不要自動清除資料
  if (!(await all('products')).length && !(await getMeta('seeded'))) { await putMany('products', DEFAULT_PRODUCTS); await setMeta('seeded', true); }
  await loadProducts(); renderCart(); tickClock(); setInterval(tickClock, 1000);

  $('#cats').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) { curCat = b.dataset.cat; renderCatalog(); } });
  $('#products').addEventListener('click', e => { const b = e.target.closest('[data-pid]'); if (b) openProduct(products.find(p => p.id === +b.dataset.pid)); });
  $('#cart-list').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { cart.splice(+b.dataset.rm, 1); renderCart(); } });
  $('#btn-clear').addEventListener('click', async () => { if (cart.length && await confirmBox('清空購物車？')) { cart = []; renderCart(); } });
  $('#btn-checkout').addEventListener('click', openCheckout);
  $('.topbar').addEventListener('click', e => {
    const b = e.target.closest('[data-nav]'); if (!b) return;
    ({ day: () => openReport('day'), month: () => openReport('month'), admin: openAdmin, calc: openCalc, backup: openBackup, lock: unlock, exit: exitApp })[b.dataset.nav]();
  });
  window.addEventListener('beforeunload', e => { if (cart.length) { e.preventDefault(); e.returnValue = ''; } });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  await unlock();
}
boot().catch(e => { document.body.innerHTML = `<pre style="padding:20px">啟動失敗：${esc(e.message || e)}</pre>`; });
