'use strict';
/* Gläschen-Vorrat – speichert inventory.json in einem privaten GitHub-Repo über die GitHub-API. */

const $ = s => document.querySelector(s);
const PFX = 'glaeschen:';
const ls = {
  get(k, d = '') { try { return localStorage.getItem(PFX + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(PFX + k, v); } catch { /* ignore */ } },
};

function config() {
  const c = window.APP_CONFIG || {};
  return {
    apiUrl: 'https://api.github.com',
    repo: (ls.get('repo') || c.dataRepo || '').trim(),   // "besitzer/repo"
    file: c.dataFile || 'inventory.json',
    token: ls.get('token'),
    user: ls.get('user'),
    keywords: ls.get('keywords', Receipt.DEFAULT_KEYWORDS.join(', ')),
  };
}

const emptyState = () => ({ version: 1, items: [], log: [], barcodes: {} });
const normalize = d => ({
  version: 1,
  items: Array.isArray(d?.items) ? d.items : [],
  log: Array.isArray(d?.log) ? d.log : [],
  barcodes: d?.barcodes && typeof d.barcodes === 'object' ? d.barcodes : {},   // EAN → { id, name, brand }
});
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const norm = s => Receipt.fold(String(s || '').trim());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let server = { data: emptyState(), commit: null };   // commit = SHA der Datei
let view = emptyState();
let queue = Promise.resolve();
let pending = 0;

/* ---------- GitHub-API ---------- */
class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function gh(method, path, body) {
  const c = config();
  const res = await fetch(`${c.apiUrl}/repos/${c.repo}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${c.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = j.message || msg; } catch { /* ignore */ }
    throw new ApiError(res.status, msg);
  }
  return res.status === 204 ? null : res.json();
}

const filePath = () => `/contents/${config().file.split('/').map(encodeURIComponent).join('/')}`;
const b64ToUtf8 = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), ch => ch.charCodeAt(0)));
function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function fetchState() {
  try {
    const f = await gh('GET', `${filePath()}?t=${Date.now()}`);
    return { data: normalize(JSON.parse(b64ToUtf8(f.content))), commit: f.sha };
  } catch (e) {
    if (e.status === 404) {
      await gh('GET', '');   // wirft 404, wenn das Repo selbst fehlt oder der Token keinen Zugriff hat
      return { data: emptyState(), commit: null };
    }
    throw e;
  }
}

async function persist(mutator, message) {
  for (let attempt = 0; ; attempt++) {
    const next = structuredClone(server.data);
    mutator(next);
    next.log = next.log.slice(-300);
    const body = { message, content: utf8ToB64(JSON.stringify(next, null, 2) + '\n'), ...(server.commit ? { sha: server.commit } : {}) };
    try {
      const res = await gh('PUT', filePath(), body);
      server = { data: next, commit: res.content.sha };
      return;
    } catch (e) {
      // 409/422 = Datei wurde inzwischen vom anderen Gerät geändert → neu laden und erneut anwenden
      if ((e.status === 409 || e.status === 422) && attempt < 3) { server = await fetchState(); continue; }
      throw e;
    }
  }
}

/** Änderung sofort anzeigen und im Hintergrund nach GitHub schreiben. */
function act(mutator, message) {
  mutator(view);
  render();
  pending++; syncState();
  queue = queue
    .then(() => persist(mutator, message))
    .catch(err => { toast('Speichern fehlgeschlagen: ' + err.message, true); return reload(true); })
    .finally(() => {
      pending--;
      if (!pending) { view = structuredClone(server.data); cacheView(); render(); }
      syncState();
    });
}

async function reload(silent) {
  const c = config();
  if (!c.token || !c.repo) { openSettings(); return; }
  if (pending) return;
  $('#sync').textContent = '⟳ lädt…';
  try {
    server = await fetchState();
    view = structuredClone(server.data);
    cacheView();
    render();
  } catch (e) {
    if (!silent) toast(e.status === 401 ? 'Token ungültig – bitte in den Einstellungen prüfen.' : 'Laden fehlgeschlagen: ' + e.message, true);
  }
  syncState();
}

function cacheView() { ls.set('cache', JSON.stringify(view)); }

/* ---------- Datenänderungen ---------- */
function logEntry(d, action, name, delta) {
  d.log.push({ ts: new Date().toISOString(), user: config().user || '', action, name, delta });
}
const label = it => (it.brand ? it.brand + ' ' : '') + it.name;

function findItem(d, { id, name, brand }) {
  return d.items.find(i => i.id === id) ||
    d.items.find(i => norm(i.name) === norm(name) && norm(i.brand) === norm(brand));
}

function applyAdd(d, entry, delta, action) {
  let it = findItem(d, entry);
  if (!it) {
    if (delta <= 0) return;
    it = { id: entry.id || uid(), name: entry.name, brand: entry.brand || '', count: 0, bestBefore: '' };
    d.items.push(it);
  }
  it.count = Math.max(0, (it.count || 0) + delta);
  if (entry.bestBefore && (!it.bestBefore || it.bestBefore > entry.bestBefore || it.count === delta)) it.bestBefore = entry.bestBefore;
  if (it.count === 0) it.bestBefore = '';
  it.updatedAt = new Date().toISOString();
  logEntry(d, action, label(it), delta);
}

function change(id, delta) {
  const it = view.items.find(i => i.id === id);
  if (!it || (delta < 0 && it.count <= 0)) return;
  act(d => applyAdd(d, { id }, delta, delta < 0 ? 'verbraucht' : 'hinzugefügt'), `${delta < 0 ? '−' : '+'}${Math.abs(delta)} ${label(it)}`);
}

/* ---------- Rendering ---------- */
function fmtDate(iso) { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; }
function mhdClass(iso) {
  if (!iso) return '';
  const days = (new Date(iso) - new Date(new Date().toDateString())) / 864e5;
  return days < 0 ? 'expired' : days <= 14 ? 'soon' : '';
}

function render() {
  const q = norm($('#search').value);
  const items = view.items
    .filter(i => !q || norm(label(i)).includes(q))
    .sort((a, b) => label(a).localeCompare(label(b), 'de'));
  const inStock = items.filter(i => i.count > 0);
  const empty = items.filter(i => i.count <= 0);
  const total = view.items.reduce((s, i) => s + Math.max(0, i.count || 0), 0);

  $('#total').textContent = total;
  $('#totalLabel').textContent = total === 1 ? 'Gläschen im Schrank' : 'Gläschen im Schrank';
  $('#sorts').textContent = `${view.items.filter(i => i.count > 0).length} Sorten`;

  const card = it => `
    <li class="item ${it.count <= 0 ? 'out' : ''}">
      <button class="info" data-edit="${esc(it.id)}">
        <span class="name">${esc(it.name)}</span>
        <span class="meta">${esc(it.brand)}${it.brand && it.bestBefore ? ' · ' : ''}${it.bestBefore ? `<span class="mhd ${mhdClass(it.bestBefore)}">MHD ${fmtDate(it.bestBefore)}</span>` : ''}</span>
      </button>
      <div class="qty">
        <button class="round" data-dec="${esc(it.id)}" aria-label="Eins verbraucht" ${it.count <= 0 ? 'disabled' : ''}>−</button>
        <span class="count">${it.count}</span>
        <button class="round plus" data-inc="${esc(it.id)}" aria-label="Eins hinzufügen">+</button>
      </div>
    </li>`;

  $('#list').innerHTML = inStock.map(card).join('') ||
    `<li class="empty-hint">${q ? 'Nichts gefunden.' : 'Der Schrank ist leer. Fügt Gläschen hinzu oder ladet einen Kassenbon hoch.'}</li>`;
  $('#emptySection').hidden = !empty.length;
  $('#emptyList').innerHTML = empty.map(card).join('');

  $('#log').innerHTML = view.log.slice(-40).reverse().map(l => `
    <li><span class="when">${new Date(l.ts).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
    <span class="what"><b>${l.delta > 0 ? '+' : ''}${l.delta}</b> ${esc(l.name)} <small>${esc(l.action)}${l.user ? ' · ' + esc(l.user) : ''}</small></span></li>`).join('') || '<li class="empty-hint">Noch keine Einträge.</li>';

  $('#names').innerHTML = [...new Set(view.items.map(i => i.name))].map(n => `<option value="${esc(n)}">`).join('');
  $('#brands').innerHTML = [...new Set(['HiPP', 'Alete', 'Babylove', 'Bebivita', 'Alnatura', 'Holle', 'Freche Freunde', ...view.items.map(i => i.brand)].filter(Boolean))].map(n => `<option value="${esc(n)}">`).join('');
}

function syncState() {
  $('#sync').textContent = pending ? '⟳ speichert…' : '✓ gespeichert';
  $('#sync').classList.toggle('busy', !!pending);
}

let toastTimer;
function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = 'toast', isError ? 6000 : 2500);
}

/* ---------- Dialog: Hinzufügen / Bearbeiten ---------- */
function openItemDialog(id) {
  const it = id && view.items.find(i => i.id === id);
  const f = $('#itemForm');
  f.reset();
  f.dataset.id = it ? it.id : '';
  $('#itemTitle').textContent = it ? 'Gläschen bearbeiten' : 'Gläschen hinzufügen';
  $('#countLabel').textContent = it ? 'Anzahl im Schrank' : 'Anzahl';
  f.name.value = it?.name || '';
  f.brand.value = it?.brand || '';
  f.count.value = it ? it.count : 1;
  f.bestBefore.value = it?.bestBefore || '';
  $('#deleteBtn').hidden = !it;
  $('#itemDialog').showModal();
  if (!it) f.name.focus();
}

function submitItem(e) {
  e.preventDefault();
  const f = e.target;
  const name = f.name.value.trim(), brand = f.brand.value.trim();
  const count = Math.max(0, parseInt(f.count.value, 10) || 0);
  const bestBefore = f.bestBefore.value;
  if (!name) return;
  const id = f.dataset.id;
  if (id) {
    const old = view.items.find(i => i.id === id);
    act(d => {
      const it = d.items.find(i => i.id === id);
      if (!it) return;
      const delta = count - it.count;
      Object.assign(it, { name, brand, count, bestBefore: count ? bestBefore : '', updatedAt: new Date().toISOString() });
      logEntry(d, 'bearbeitet', label(it), delta);
    }, `Bearbeitet: ${label(old)}`);
  } else {
    if (!count) return;
    const newId = uid();
    act(d => applyAdd(d, { id: newId, name, brand, bestBefore }, count, 'manuell hinzugefügt'), `+${count} ${brand} ${name}`.trim());
  }
  $('#itemDialog').close();
}

function deleteItem() {
  const id = $('#itemForm').dataset.id;
  const it = view.items.find(i => i.id === id);
  if (!it || !confirm(`„${label(it)}“ komplett aus der Liste entfernen?`)) return;
  act(d => {
    const idx = d.items.findIndex(i => i.id === id);
    if (idx < 0) return;
    const [gone] = d.items.splice(idx, 1);
    logEntry(d, 'entfernt', label(gone), -gone.count);
  }, `Entfernt: ${label(it)}`);
  $('#itemDialog').close();
}

/* ---------- Dialog: Kassenbon ---------- */
function openReceipt() {
  $('#receiptStep1').hidden = false;
  $('#receiptStep2').hidden = true;
  $('#receiptFile').value = '';
  $('#receiptText').value = '';
  $('#ocrProgress').hidden = true;
  $('#ocrStatus').textContent = '';
  $('#receiptDialog').showModal();
}

async function runExtract(file) {
  const bar = $('#ocrProgress'), status = $('#ocrStatus');
  bar.hidden = false; bar.value = 0; status.textContent = 'Lese Dokument…';
  try {
    const text = await Docs.extractText(file, (msg, p) => { status.textContent = msg; if (p != null) bar.value = p; });
    bar.hidden = true; status.textContent = '';
    if (!text || !text.trim()) throw new Error('Im Dokument wurde kein Text gefunden.');
    showReview(text);
  } catch (e) {
    bar.hidden = true;
    status.textContent = 'Fehler: ' + e.message + ' Du kannst den Text auch unten einfügen.';
  }
}

function showReview(text) {
  const kws = config().keywords.split(',').map(s => s.trim()).filter(Boolean);
  const { matches, others } = Receipt.parseReceipt(text, kws);
  const row = (r, checked) => `
    <tr>
      <td><input type="checkbox" ${checked ? 'checked' : ''} aria-label="übernehmen"></td>
      <td><input class="r-brand" value="${esc(r.brand)}" placeholder="Marke" list="brands"><input class="r-name" value="${esc(r.name)}" placeholder="Sorte" list="names"><small>${esc(r.raw)}</small></td>
      <td><input class="r-count" type="number" min="1" value="${r.count}" inputmode="numeric"></td>
    </tr>`;
  $('#reviewBody').innerHTML = matches.map(r => row(r, true)).join('') ||
    '<tr><td colspan="3" class="empty-hint">Keine Gläschen automatisch erkannt – wähle unten aus oder füge manuell hinzu.</td></tr>';
  $('#otherBody').innerHTML = others.map(r => row(r, false)).join('');
  $('#otherSection').hidden = !others.length;
  $('#otherSection').open = !matches.length;
  $('#receiptStep1').hidden = true;
  $('#receiptStep2').hidden = false;
  updateReceiptBtn();
}

function selectedRows() {
  return [...document.querySelectorAll('#reviewBody tr, #otherBody tr')]
    .filter(tr => tr.querySelector('input[type=checkbox]')?.checked)
    .map(tr => ({
      name: tr.querySelector('.r-name').value.trim(),
      brand: tr.querySelector('.r-brand').value.trim(),
      count: Math.max(1, parseInt(tr.querySelector('.r-count').value, 10) || 1),
    }))
    .filter(r => r.name);
}

function updateReceiptBtn() {
  const n = selectedRows().reduce((s, r) => s + r.count, 0);
  const btn = $('#receiptApply');
  btn.disabled = !n;
  btn.textContent = n ? `${n} Gläschen übernehmen` : 'Nichts ausgewählt';
}

function applyReceipt() {
  const rows = selectedRows();
  if (!rows.length) return;
  const n = rows.reduce((s, r) => s + r.count, 0);
  act(d => rows.forEach(r => applyAdd(d, r, r.count, 'Kassenbon')), `Kassenbon: +${n} Gläschen`);
  $('#receiptDialog').close();
  toast(`${n} Gläschen hinzugefügt`);
}

/* ---------- Dialog: Einstellungen ---------- */
function openSettings() {
  const c = config(), f = $('#settingsForm');
  f.user.value = c.user;
  f.token.value = '';
  f.token.required = !c.token;
  f.token.placeholder = c.token ? 'gespeichert – leer lassen zum Behalten' : 'github_pat_…';
  $('#tokenState').textContent = c.token ? '✓ gespeichert' : '';
  f.repo.value = c.repo;
  f.keywords.value = c.keywords;
  $('#advanced').open = !f.repo.value;
  if (!$('#settingsDialog').open) $('#settingsDialog').showModal();
}

function saveSettings(e) {
  e.preventDefault();
  const f = e.target;
  ls.set('user', f.user.value.trim());
  if (f.token.value.trim()) ls.set('token', f.token.value.trim());
  $('#pairedNote').hidden = true;
  ls.set('keywords', f.keywords.value.trim() || Receipt.DEFAULT_KEYWORDS.join(', '));
  const cfg = window.APP_CONFIG || {};
  ls.set('repo', f.repo.value.trim() === (cfg.dataRepo || '') ? '' : f.repo.value.trim());
  $('#settingsDialog').close();
  reload();
}

/* ---------- Barcode scannen & austragen ---------- */
const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';
let zxingLoading, scanReader = null, scanStream = null, scanBusy = false, scanMode = 'out';

function loadZxing() {
  if (window.ZXing) return Promise.resolve();
  zxingLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = ZXING_URL; s.onload = resolve;
    s.onerror = () => { zxingLoading = null; reject(new Error('Scanner konnte nicht geladen werden (offline?)')); };
    document.head.appendChild(s);
  });
  return zxingLoading;
}

function stopCamera() {
  try { scanReader?.reset(); } catch { /* ignore */ }
  scanReader = null;
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  const v = $('#scanVideo'); if (v) v.srcObject = null;
}

async function startCamera() {
  scanBusy = false;
  $('#scanCamera').hidden = false;
  $('#scanResult').hidden = true;
  $('#scanAgain').hidden = true;
  const status = $('#scanStatus');
  status.textContent = 'Kamera wird gestartet…';
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Dieser Browser erlaubt keinen Kamerazugriff.');
    const video = $('#scanVideo');
    // Native Erkennung (Chrome/Android), sonst ZXing (iPhone/iPad, Firefox)
    if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('ean_13')) {
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      video.srcObject = scanStream; await video.play();
      const detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      status.textContent = 'Barcode des Gläschens in den Rahmen halten.';
      const loop = async () => {
        if (!scanStream || scanBusy) return;
        try { const codes = await detector.detect(video); if (codes[0]) return onBarcode(codes[0].rawValue); } catch { /* weiter */ }
        requestAnimationFrame(loop);
      };
      loop();
    } else {
      await loadZxing();
      const hints = new Map();
      hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E]);
      hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      scanReader = new ZXing.BrowserMultiFormatReader(hints, 200);
      status.textContent = 'Barcode des Gläschens in den Rahmen halten.';
      await scanReader.decodeFromConstraints({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }, video, result => {
        if (result && !scanBusy) onBarcode(result.getText());
      });
    }
  } catch (e) {
    stopCamera();
    status.textContent = (e.name === 'NotAllowedError' ? 'Kamerazugriff wurde nicht erlaubt. Bitte in den Browser-Einstellungen erlauben.' : e.message) + ' Du kannst die Nummer unter dem Barcode auch eintippen.';
    document.querySelector('#scanCamera details').open = true;
  }
}

function setScanMode(mode) {
  scanMode = mode;
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  $('#scanTitle').textContent = mode === 'in' ? 'Gläschen einlagern' : 'Gläschen austragen';
  $('#scanDialog').classList.toggle('mode-in', mode === 'in');
}

function openScan(mode = 'out') {
  if (!config().token) { openSettings(); return; }
  setScanMode(mode);
  $('#scanDialog').showModal();
  startCamera();
}

function feedback() { try { navigator.vibrate?.(80); } catch { /* ignore */ } }

/** Gemerkten Artikel zum Barcode finden (per ID, sonst per Name). */
function itemForBarcode(ean) {
  const ref = view.barcodes?.[ean];
  if (!ref) return null;
  return view.items.find(i => i.id === ref.id) ||
    view.items.find(i => norm(i.name) === norm(ref.name) && norm(i.brand) === norm(ref.brand)) || null;
}

function onBarcode(ean) {
  if (scanBusy) return;
  scanBusy = true;
  feedback();
  stopCamera();
  const it = itemForBarcode(ean);
  if (scanMode === 'in') {
    const ref = view.barcodes?.[ean];
    if (it) return applyScan(it, ean, +1);
    if (ref) return applyScan({ id: uid(), name: ref.name, brand: ref.brand }, ean, +1, true);   // Sorte war gelöscht
    return showPicker(ean, null);
  }
  if (it && it.count > 0) return applyScan(it, ean, -1);
  showPicker(ean, it);
}

/** Bucht ein gescanntes Gläschen aus (−1) oder ein (+1); remember = Barcode-Zuordnung speichern. */
function applyScan(it, ean, delta, remember) {
  const { id, name, brand = '' } = it;
  act(d => {
    if (remember) d.barcodes[ean] = { id, name, brand };
    applyAdd(d, { id, name, brand }, delta, delta < 0 ? 'gescannt' : 'gescannt (eingelagert)');
  }, `Gescannt: ${delta < 0 ? '−1' : '+1'} ${label(it)}`);
  const now = view.items.find(i => i.id === id) || findItem(view, { name, brand });
  const count = now ? now.count : 0;
  showScanResult(`
    <div class="scan-ok">
      <div class="big-check ${delta > 0 ? 'in' : ''}">${delta > 0 ? '＋' : '✓'}</div>
      <div class="what">${esc(label(it))}</div>
      <div class="hint">${delta < 0 ? `ausgetragen – noch ${count} im Schrank` : `eingelagert – jetzt ${count} im Schrank`}</div>
      <button type="button" class="link" id="undoScan">Rückgängig</button>
      ${remember ? '' : '<br><button type="button" class="link" id="reassign">Falsches Gläschen? Neu zuordnen</button>'}
    </div>`);
  const target = () => (now ? { id: now.id } : { id, name, brand });
  $('#undoScan').onclick = () => {
    act(d => applyAdd(d, target(), -delta, 'Scan rückgängig'), `Scan rückgängig: ${label(it)}`);
    showScanResult('<div class="scan-ok"><div class="what">Rückgängig gemacht</div></div>');
  };
  const re = $('#reassign');
  if (re) re.onclick = () => {
    act(d => { applyAdd(d, target(), -delta, 'Scan rückgängig'); delete d.barcodes[ean]; }, `Barcode-Zuordnung gelöscht: ${label(it)}`);
    showPicker(ean, null);
  };
}

function showScanResult(html) {
  $('#scanCamera').hidden = true;
  $('#scanResult').hidden = false;
  $('#scanResult').innerHTML = html;
  $('#scanAgain').hidden = false;
}

async function lookupProduct(ean) {
  try {
    const ctrl = new AbortController(); setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=product_name,product_name_de,brands`, { signal: ctrl.signal });
    const j = await r.json();
    if (j.status !== 1 || !j.product) return null;
    return { name: j.product.product_name_de || j.product.product_name || '', brand: (j.product.brands || '').split(',')[0].trim() };
  } catch { return null; }
}

function similarity(a, b) {
  const words = s => new Set(norm(s).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['bio', 'mit', 'und', 'dem', 'monat'].includes(w)));
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let hit = 0; A.forEach(w => { if ([...B].some(x => x.startsWith(w) || w.startsWith(x))) hit++; });
  return hit / Math.min(A.size, B.size);
}

async function showPicker(ean, emptyItem) {
  const adding = scanMode === 'in';
  showScanResult(`<p class="hint">Barcode ${esc(ean)} – suche Produkt…</p>`);
  $('#scanAgain').hidden = true;
  const product = await lookupProduct(ean);
  const productLabel = product ? [product.brand, product.name].filter(Boolean).join(' ') : '';
  const pool = view.items.filter(i => adding || i.count > 0)
    .map(i => ({ i, score: productLabel ? similarity(productLabel, label(i)) : 0 }))
    .sort((a, b) => b.score - a.score || label(a.i).localeCompare(label(b.i), 'de'));
  const best = pool[0]?.score >= 0.5 ? pool[0].i.id : null;
  const guessBrand = product?.brand ? (Receipt.cleanName(product.brand).brand || product.brand) : '';
  const guessName = product?.name || '';

  showScanResult(`
    ${emptyItem ? `<p class="hint warn">„${esc(label(emptyItem))}“ ist laut Vorrat schon aufgebraucht.</p>` : ''}
    <p><b>Welches Gläschen ist das?</b><br><span class="hint">${productLabel ? 'Erkannt: ' + esc(productLabel) + '. ' : ''}Einmal auswählen, ab dann wird es automatisch erkannt.</span></p>
    ${adding ? `
      <details class="new-sort" ${pool.length && best ? '' : 'open'}>
        <summary>➕ Neue Sorte anlegen</summary>
        <form id="newSortForm" autocomplete="off">
          <input name="brand" placeholder="Marke" list="brands" value="${esc(guessBrand)}">
          <input name="name" placeholder="Sorte, z. B. Karotte mit Kartoffel" list="names" required value="${esc(guessName)}">
          <button class="primary">Anlegen &amp; einlagern</button>
        </form>
      </details>` : ''}
    ${pool.length ? `<input id="pickSearch" type="search" placeholder="${adding ? 'Oder vorhandene Sorte suchen…' : 'Suchen…'}" autocomplete="off">
    <ul class="pick-list" id="pickList"></ul>` : (adding ? '' : '<p class="empty-hint">Keine Gläschen im Vorrat.</p>')}`);
  $('#scanAgain').hidden = false;

  if (adding) $('#newSortForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = e.target.name.value.trim(), brand = e.target.brand.value.trim();
    if (!name) return;
    const existing = findItem(view, { name, brand });
    applyScan(existing || { id: uid(), name, brand }, ean, +1, true);
  });
  if (!pool.length) return;
  const renderList = () => {
    const q = norm($('#pickSearch').value);
    $('#pickList').innerHTML = pool.filter(p => !q || norm(label(p.i)).includes(q)).map(p => `
      <li><button type="button" data-pick="${esc(p.i.id)}" class="${p.i.id === best ? 'suggested' : ''}">
        <span>${esc(label(p.i))}</span><small>${p.i.count}×${p.i.id === best ? ' · Vorschlag' : ''}</small></button></li>`).join('') ||
      '<li class="empty-hint">Nichts gefunden.</li>';
  };
  renderList();
  $('#pickSearch').addEventListener('input', renderList);
  $('#pickList').addEventListener('click', e => {
    const btn = e.target.closest('[data-pick]'); if (!btn) return;
    const it = view.items.find(i => i.id === btn.dataset.pick);
    if (it) applyScan(it, ean, adding ? +1 : -1, true);
  });
}

/* ---------- Gerät verbinden (QR-Code) ---------- */
let qrLoading;
function loadQr() {
  if (window.qrcode) return Promise.resolve();
  qrLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
    s.onload = resolve; s.onerror = () => { qrLoading = null; reject(new Error('QR-Code konnte nicht geladen werden (offline?)')); };
    document.head.appendChild(s);
  });
  return qrLoading;
}

function pairLink() {
  const c = config();
  const params = new URLSearchParams({ setup: c.token });
  if (ls.get('repo')) params.set('repo', ls.get('repo'));
  return location.origin + location.pathname + '#' + params.toString();
}

async function openPair() {
  const token = $('#settingsForm').token.value.trim() || config().token;
  if (!token) { toast('Bitte zuerst einen Token eintragen.', true); return; }
  if (token !== config().token) ls.set('token', token);
  const box = $('#qr');
  box.textContent = 'Lade QR-Code…';
  $('#pairDialog').showModal();
  try {
    await loadQr();
    const qr = qrcode(0, 'M');
    qr.addData(pairLink());
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch (e) { box.textContent = e.message; }
}

async function copyPairLink() {
  try { await navigator.clipboard.writeText(pairLink()); toast('Link kopiert – auf dem anderen Gerät im Browser öffnen.'); }
  catch { toast('Kopieren nicht möglich.', true); }
}

/** Übernimmt Token aus einem Einrichtungslink (#setup=…) und entfernt ihn sofort aus der Adresszeile. */
function consumeSetupLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams(location.search);
  const token = params.get('setup') || query.get('setup');
  if (!token) return false;
  const repo = params.get('repo') || query.get('repo');
  history.replaceState(null, '', location.pathname);
  if (repo) ls.set('repo', repo);
  ls.set('token', token);
  return true;
}

/* ---------- Start ---------- */
function init() {
  const paired = consumeSetupLink();
  try { const c = JSON.parse(ls.get('cache', 'null')); if (c) view = normalize(c); } catch { /* ignore */ }
  render();

  $('#search').addEventListener('input', render);
  $('#addBtn').addEventListener('click', () => openItemDialog());
  $('#scanBtn').addEventListener('click', () => openScan('out'));
  $('#scanInBtn').addEventListener('click', () => openScan('in'));
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    if (scanMode === b.dataset.mode) return;
    setScanMode(b.dataset.mode);
    if ($('#scanCamera').hidden) startCamera();
  }));
  $('#scanAgain').addEventListener('click', startCamera);
  $('#scanDialog').addEventListener('close', stopCamera);
  $('#eanForm').addEventListener('submit', e => { e.preventDefault(); const v = e.target.ean.value.trim(); e.target.reset(); scanBusy = false; onBarcode(v); });
  $('#receiptBtn').addEventListener('click', openReceipt);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#sync').addEventListener('click', () => reload());

  document.body.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.inc) change(b.dataset.inc, +1);
    else if (b.dataset.dec) change(b.dataset.dec, -1);
    else if (b.dataset.edit) openItemDialog(b.dataset.edit);
    else if (b.dataset.close) b.closest('dialog').close();
  });

  $('#itemForm').addEventListener('submit', submitItem);
  $('#deleteBtn').addEventListener('click', deleteItem);
  $('#settingsForm').addEventListener('submit', saveSettings);
  $('#pairBtn').addEventListener('click', openPair);
  $('#copyLink').addEventListener('click', copyPairLink);
  $('#resetKeywords').addEventListener('click', () => { $('#settingsForm').keywords.value = Receipt.DEFAULT_KEYWORDS.join(', '); });

  $('#receiptFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) runExtract(f); });
  const drop = $('#dropZone');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) runExtract(f); });
  $('#parseText').addEventListener('click', () => { const t = $('#receiptText').value; if (t.trim()) showReview(t); });
  $('#receiptBack').addEventListener('click', openReceipt);
  $('#receiptApply').addEventListener('click', applyReceipt);
  $('#receiptStep2').addEventListener('input', updateReceiptBtn);
  $('#receiptStep2').addEventListener('change', updateReceiptBtn);

  window.addEventListener('hashchange', () => {
    if (!consumeSetupLink()) return;
    if ($('#settingsDialog').open) $('#settingsDialog').close();
    toast('Gerät verbunden ✓');
    if (!config().user) { openSettings(); $('#pairedNote').hidden = false; }
    reload();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reload(true); });
  if (paired) {
    toast('Gerät verbunden ✓');
    if (!config().user) { openSettings(); $('#pairedNote').hidden = false; $('#settingsForm').user.focus(); }
  }
  reload();
}

document.addEventListener('DOMContentLoaded', init);
