// Text aus hochgeladenen Dokumenten holen: Fotos (OCR), PDF, E-Mail (.eml), HTML, Text.
(function (root) {
  'use strict';

  const CDN = {
    tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
    pdfjs: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
    pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
  };

  /* ---------- E-Mail (MIME) ---------- */
  function splitHead(raw) {
    const m = raw.match(/\r?\n\r?\n/);
    if (!m) return { head: raw, body: '' };
    return { head: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
  }
  function headers(head) {
    const h = {};
    head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach(l => {
      const i = l.indexOf(':');
      if (i > 0) h[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
    });
    return h;
  }
  const param = (value, name) => {
    const m = (value || '').match(new RegExp(name + '\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))', 'i'));
    return m ? (m[1] ?? m[2]) : '';
  };
  const binToBytes = s => Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);
  function decodeBytes(bytes, charset) {
    try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
  }
  function decodeQP(s) {
    s = s.replace(/=\r?\n/g, '');
    const out = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.substr(i + 1, 2))) { out.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
      else out.push(s.charCodeAt(i) & 0xff);
    }
    return Uint8Array.from(out);
  }
  function bodyBytes(body, encoding) {
    encoding = (encoding || '').toLowerCase();
    if (encoding === 'base64') { try { return binToBytes(atob(body.replace(/[^A-Za-z0-9+/=]/g, ''))); } catch { return new Uint8Array(); } }
    if (encoding === 'quoted-printable') return decodeQP(body);
    return binToBytes(body);
  }

  /** Zerlegt eine .eml-Datei (als Binärstring) in Text-, HTML- und PDF-Teile. */
  function parseEml(raw, out = { text: [], html: [], pdf: [] }) {
    const { head, body } = splitHead(raw);
    const h = headers(head);
    const type = (h['content-type'] || 'text/plain').toLowerCase();
    const enc = h['content-transfer-encoding'];
    if (type.startsWith('multipart/')) {
      const boundary = param(h['content-type'], 'boundary');
      if (!boundary) return out;
      const parts = body.split('--' + boundary);
      for (const part of parts.slice(1)) {
        if (part.startsWith('--')) break;
        parseEml(part.replace(/^\r?\n/, ''), out);
      }
    } else if (type.startsWith('message/rfc822')) {
      parseEml(decodeBytes(bodyBytes(body, enc), 'latin1'), out);
    } else if (type.startsWith('text/html')) {
      out.html.push(decodeBytes(bodyBytes(body, enc), param(h['content-type'], 'charset')));
    } else if (type.startsWith('text/plain')) {
      out.text.push(decodeBytes(bodyBytes(body, enc), param(h['content-type'], 'charset')));
    } else if (type.includes('pdf') || /\.pdf"?$/i.test(param(h['content-disposition'] || h['content-type'], 'filename') || param(h['content-type'], 'name'))) {
      out.pdf.push(bodyBytes(body, enc));
    }
    return out;
  }

  /* ---------- HTML ---------- */
  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,head,title').forEach(e => e.remove());
    // innerste Tabellenzeilen zu "Zelle | Zelle | Zelle" zusammenfassen
    [...doc.querySelectorAll('tr')].forEach(tr => {
      if (tr.querySelector('tr')) return;                        // äußere Layout-Tabellen auslassen
      const cells = [...tr.children].filter(c => /^(TD|TH)$/.test(c.tagName))
        .map(c => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (cells.length) tr.replaceWith(doc.createTextNode('\n' + cells.join(' | ') + '\n'));
    });
    doc.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
    doc.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,table,section').forEach(e => e.append('\n'));
    return (doc.body?.textContent || '').replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  /* ---------- Bibliotheken nachladen ---------- */
  const loaded = {};
  function loadScript(src) {
    return loaded[src] ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve;
      s.onerror = () => { delete loaded[src]; reject(new Error('Bibliothek konnte nicht geladen werden (offline?)')); };
      document.head.appendChild(s);
    });
  }
  let pdfjsPromise;
  function loadPdfjs() {
    return pdfjsPromise ||= import(CDN.pdfjs).then(m => { m.GlobalWorkerOptions.workerSrc = CDN.pdfWorker; return m; })
      .catch(e => { pdfjsPromise = null; throw new Error('PDF-Leser konnte nicht geladen werden (offline?)'); });
  }

  /* ---------- OCR ---------- */
  async function ocr(images, onStatus) {
    onStatus('Lade Texterkennung…', 0);
    await loadScript(CDN.tesseract);
    let page = 0;
    const worker = await root.Tesseract.createWorker('deu', 1, {
      logger: m => {
        if (m.status === 'recognizing text') {
          const p = (page + m.progress) / images.length;
          onStatus(`Lese Text${images.length > 1 ? ` (Seite ${page + 1}/${images.length})` : ''}… ${Math.round(p * 100)} %`, p);
        }
      },
    });
    const texts = [];
    try {
      for (; page < images.length; page++) texts.push((await worker.recognize(images[page])).data.text);
    } finally { await worker.terminate(); }
    return texts.join('\n');
  }

  /* ---------- PDF ---------- */
  async function pdfText(bytes, onStatus) {
    onStatus('Lade PDF-Leser…', 0);
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      onStatus(`Lese PDF-Seite ${p}/${doc.numPages}…`, p / doc.numPages);
      const content = await (await doc.getPage(p)).getTextContent();
      // Textstücke nach Zeilen (y-Position) gruppieren
      const rows = [];
      for (const it of content.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = it.transform[5], x = it.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) < 3);
        if (!row) rows.push(row = { y, parts: [] });
        row.parts.push({ x, s: it.str, w: it.width || 0 });
      }
      rows.sort((a, b) => b.y - a.y);
      // typischen Zeilenabstand ermitteln; deutlich größere Abstände = Leerzeile (Blockgrenze)
      const gaps = rows.slice(1).map((r, k) => rows[k].y - r.y).filter(g => g > 0).sort((a, b) => a - b);
      const lineGap = gaps.length ? gaps[Math.floor(gaps.length / 3)] : 12;
      rows.forEach((r, k) => {
        if (k > 0 && rows[k - 1].y - r.y > lineGap * 1.6) out.push('');
        r.parts.sort((a, b) => a.x - b.x);
        let line = '', end = null;
        for (const pt of r.parts) {
          if (end != null) line += pt.x - end > 25 ? ' | ' : ' ';
          line += pt.s.trim(); end = pt.x + pt.w;
        }
        out.push(line);
      });
      out.push('');
    }
    let text = out.join('\n');
    // Gescanntes PDF ohne Textebene → Seiten rendern und OCR
    if (text.replace(/\s/g, '').length < 40) {
      const images = [];
      for (let p = 1; p <= Math.min(doc.numPages, 5); p++) {
        const page = await doc.getPage(p);
        const vp = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = vp.width; canvas.height = vp.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        images.push(canvas);
      }
      text = await ocr(images, onStatus);
    }
    return text;
  }

  /* ---------- Einstieg ---------- */
  const readBin = file => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsBinaryString(file); });

  async function extractText(file, onStatus = () => {}) {
    const name = (file.name || '').toLowerCase();
    const type = (file.type || '').toLowerCase();
    if (type.startsWith('image/') || /\.(jpe?g|png|heic|webp|gif|bmp)$/.test(name)) return ocr([file], onStatus);
    if (type === 'application/pdf' || name.endsWith('.pdf')) return pdfText(new Uint8Array(await file.arrayBuffer()), onStatus);
    if (type === 'message/rfc822' || name.endsWith('.eml')) {
      onStatus('Lese E-Mail…', 0.5);
      const parts = parseEml(await readBin(file));
      if (parts.html.length) return parts.html.map(htmlToText).join('\n');
      if (parts.text.length) return parts.text.join('\n');
      if (parts.pdf.length) {
        const texts = [];
        for (const b of parts.pdf) texts.push(await pdfText(b, onStatus));
        return texts.join('\n');
      }
      throw new Error('In der E-Mail wurde kein lesbarer Inhalt gefunden.');
    }
    if (type === 'text/html' || /\.html?$/.test(name)) return htmlToText(await file.text());
    if (type.startsWith('text/') || /\.(txt|csv)$/.test(name)) return file.text();
    if (name.endsWith('.msg')) throw new Error('Outlook-.msg wird nicht unterstützt. Bitte die E-Mail als PDF speichern oder den Text einfügen.');
    throw new Error('Dieses Dateiformat wird nicht unterstützt.');
  }

  const api = { extractText, parseEml, htmlToText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Docs = api;
})(typeof window !== 'undefined' ? window : globalThis);
