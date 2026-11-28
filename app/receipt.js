// Parser für Kassenbons und Bestell-E-Mails: erkennt Gläschen-Positionen in Text.
(function (root) {
  'use strict';

  const PRICE = /-?\d{1,4}[.,]\d{2}(?!\d)/g;
  const QTY_LINE = /^(\d{1,2})\s*(?:stk\.?|st\.?)?\s*[x×*]\s*-?\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_A = /(?:^|\s)(\d{1,2})\s*(?:stk\.?\s*|st\.?\s*)?[x×*]\s*\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_B = /\d{1,3}[.,]\d{2}\s*[x×*]\s*(\d{1,2})(?![\d.,])/i;
  const QTY_LEADING = /^\s*(\d{1,2})\s*[x×]\s+(?=\D)/i;                       // "3 x HiPP …" / "3x HiPP …"
  const QTY_LABEL = /\b(?:menge|anzahl|st(?:ü|ue)ckzahl|qty|quantity)\s*:?\s*(\d{1,3})(?![\d.,])/i;
  const PACK = /\b(\d{1,2})\s*er[\s-]?(?:pack(?:ung)?|set|karton)\b|\(?\b(\d{1,2})\s*[x×]\s*\d{2,4}\s*g\b\)?/i;
  const TOTALS = /\b(summe|zwischensumme|gesamtsumme|gesamt|zu zahlen|bar|gegeben|r[uü]ckgeld|mwst|ust|netto|brutto|steuer|ec[- ]?karte|girocard|visa|mastercard|paypal|kartenzahlung|betrag|rechnungsbetrag|payback|bonus|rabatt|versand|versandkosten|lieferkosten|gutschein)\b/i;

  const NON_FOOD = /(feucht)?t(ü|ue)cher|windel|creme|shampoo|lotion|pflege|waschgel|badezusatz|schnuller|sauger|flasche|zahnb(ü|ue)rste|wipes|puder|\b(ö|oe)l\b/i;

  const BRANDS = [
    [/\bhipp\b/i, 'HiPP'],
    [/\balete\b/i, 'Alete'],
    [/\bbaby\s?love\b/i, 'Babylove'],
    [/\bbebivita\b/i, 'Bebivita'],
    [/\balnatura\b/i, 'Alnatura'],
    [/\bholle\b/i, 'Holle'],
    [/\bfreche\s+freunde\b/i, 'Freche Freunde'],
    [/\bbaby\s?dream\b/i, 'Babydream'],
    [/\berdb(?:ä|ae|a)r\b/i, 'Erdbär'],
    [/\bdemeter\b/i, 'Demeter'],
  ];

  const DEFAULT_KEYWORDS = [
    'hipp', 'alete', 'babylove', 'bebivita', 'alnatura', 'holle', 'freche freunde',
    'babydream', 'erdbär', 'gläschen', 'glas', 'nach dem 4', 'ab 4', 'ab 5', 'ab 6',
    'ab 8', 'ab 10', 'ab 12', 'menü', 'brei', 'babynahrung',
  ];

  function fold(s) {
    return String(s).toLowerCase()
      .replace(/ä|ae/g, 'a').replace(/ö|oe/g, 'o').replace(/ü|ue/g, 'u').replace(/ß/g, 'ss');
  }

  function titleCase(s) {
    if (s !== s.toUpperCase()) return s;
    return s.toLowerCase().replace(/(^|[\s\-/(&+])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  }

  function qtyOf(line) {
    let m = line.match(QTY_INLINE_A) || line.match(QTY_INLINE_B) || line.match(QTY_LEADING) || line.match(QTY_LABEL);
    if (m) return parseInt(m[1], 10);
    if (line.includes('|')) {                                  // Tabellenzeile: Zelle nur mit Zahl = Menge
      const cell = line.split('|').map(c => c.trim()).find(c => /^\d{1,2}$/.test(c));
      if (cell) return parseInt(cell, 10);
    }
    return null;
  }

  function packOf(line) {
    const m = line.match(PACK);
    const n = m ? parseInt(m[1] || m[2], 10) : 1;
    return n > 1 && n <= 24 ? n : 1;
  }

  function cleanName(line) {
    let s = line
      .replace(QTY_INLINE_A, ' ')
      .replace(QTY_INLINE_B, ' ')
      .replace(QTY_LEADING, ' ')
      .replace(new RegExp(QTY_LABEL.source, 'gi'), ' ')
      .replace(new RegExp(PACK.source, 'gi'), ' ')
      .replace(/\b(?:art(?:ikel)?[-\s]?nr\.?|ean)\s*:?\s*\d+/gi, ' ')
      .replace(PRICE, ' ')
      .replace(/^\s*\d{4,}\s+/, ' ')                           // Artikelnummer vorne
      .replace(/\b(?:eur|€)\b/gi, ' ')
      .replace(/[*#|_=<>~€]+/g, ' ')
      .replace(/\(\s*\)/g, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(/(?:\s+\d{1,2})+$/, '')                          // übrig gebliebene Mengen-Zellen
      .replace(/\s+[A-D12]$/i, '')                              // Steuerklasse hinten
      .trim();
    let brand = '';
    for (const [re, label] of BRANDS) {
      if (re.test(s)) { brand = label; s = s.replace(re, ' ').replace(/\s+/g, ' ').trim(); break; }
    }
    s = titleCase(s).replace(/^[\s\-.,:;]+|[\s\-.,:;]+$/g, '').replace(/\s+,/g, ',');
    return { name: s || (brand ? 'Gläschen' : ''), brand };
  }

  function parseReceipt(text, keywords) {
    const kws = (keywords && keywords.length ? keywords : DEFAULT_KEYWORDS)
      .map(k => fold(k.trim())).filter(Boolean);
    const lines = String(text).split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length >= 3);
    const usedQty = new Set();
    const matches = [];
    const others = [];
    const isLabelOnly = l => QTY_LABEL.test(l) && cleanName(l).name === '';

    lines.forEach((line, i) => {
      if (line.length > 160) return;                           // Fließtext / Werbung
      if (QTY_LINE.test(line) || TOTALS.test(line)) return;
      const letters = (line.match(/\p{L}/gu) || []).length;
      if (letters < 3) return;
      const f = fold(line);
      const isMatch = kws.some(k => f.includes(k)) && !NON_FOOD.test(line);
      const hasPrice = PRICE.test(line); PRICE.lastIndex = 0;
      if (!isMatch && !hasPrice) return;

      let count = qtyOf(line);
      // Menge in den folgenden Zeilen ("Menge: 2"), typisch für Bestell-E-Mails
      for (let k = 1; count == null && k <= 3 && lines[i + k]; k++) {
        const next = lines[i + k];
        const m = next.match(QTY_LABEL);
        if (m && !usedQty.has(i + k)) { count = parseInt(m[1], 10); usedQty.add(i + k); break; }
        if (kws.some(kw => fold(next).includes(kw)) && !isLabelOnly(next)) break;  // nächstes Produkt
      }
      if (count == null && lines[i + 1] && QTY_LINE.test(lines[i + 1]) && !usedQty.has(i + 1)) {
        count = parseInt(lines[i + 1].match(QTY_LINE)[1], 10); usedQty.add(i + 1);
      }
      if (count == null && i > 0 && QTY_LINE.test(lines[i - 1]) && !usedQty.has(i - 1)) {
        count = parseInt(lines[i - 1].match(QTY_LINE)[1], 10); usedQty.add(i - 1);
      }
      const pack = packOf(line);
      const { name, brand } = cleanName(line);
      if (!name) return;
      (isMatch ? matches : others).push({ raw: line, name, brand, count: (count || 1) * pack });
    });

    const merge = arr => {
      const map = new Map();
      for (const r of arr) {
        const key = fold(r.brand + '|' + r.name);
        if (map.has(key)) map.get(key).count += r.count; else map.set(key, { ...r });
      }
      return [...map.values()];
    };
    return { matches: merge(matches), others: merge(others) };
  }

  const api = { parseReceipt, cleanName, fold, DEFAULT_KEYWORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Receipt = api;
})(typeof window !== 'undefined' ? window : globalThis);
