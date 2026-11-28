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

const emptyState = () => ({ version: 1, items: [], log: [] });
const normalize = d => ({ version: 1, items: Array.isArray(d?.items) ? d.items : [], log: Array.isArray(d?.log) ? d.log : [] });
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
let tesseractLoading;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  tesseractLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = resolve; s.onerror = () => { tesseractLoading = null; reject(new Error('Texterkennung konnte nicht geladen werden (offline?)')); };
    document.head.appendChild(s);
  });
  return tesseractLoading;
}

function openReceipt() {
  $('#receiptStep1').hidden = false;
  $('#receiptStep2').hidden = true;
  $('#receiptFile').value = '';
  $('#receiptText').value = '';
  $('#ocrProgress').hidden = true;
  $('#receiptDialog').showModal();
}

async function runOcr(file) {
  const bar = $('#ocrProgress'), status = $('#ocrStatus');
  bar.hidden = false; bar.value = 0; status.textContent = 'Lade Texterkennung…';
  try {
    await loadTesseract();
    const worker = await Tesseract.createWorker('deu', 1, {
      logger: m => {
        if (m.status === 'recognizing text') { bar.value = m.progress; status.textContent = `Lese Kassenbon… ${Math.round(m.progress * 100)} %`; }
        else status.textContent = 'Bereite vor…';
      },
    });
    const { data } = await worker.recognize(file);
    await worker.terminate();
    status.textContent = '';
    bar.hidden = true;
    showReview(data.text);
  } catch (e) {
    bar.hidden = true;
    status.textContent = 'Fehler: ' + e.message + ' – du kannst den Text auch unten einfügen.';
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

  $('#receiptFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) runOcr(f); });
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
