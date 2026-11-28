// Kassenbon-Parser: erkennt Gläschen-Positionen in OCR-Text.
(function (root) {
  'use strict';

  const PRICE = /-?\d{1,3}[.,]\d{2}(?!\d)/g;
  const QTY_LINE = /^(\d{1,2})\s*(?:stk\.?|st\.?)?\s*[x×*]\s*-?\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_A = /(?:^|\s)(\d{1,2})\s*(?:stk\.?\s*|st\.?\s*)?[x×*]\s*\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_B = /\d{1,3}[.,]\d{2}\s*[x×*]\s*(\d{1,2})(?![\d.,])/i;
  const TOTALS = /\b(summe|zwischensumme|gesamt|zu zahlen|bar|gegeben|r[uü]ckgeld|mwst|netto|brutto|steuer|ec[- ]?karte|girocard|visa|mastercard|kartenzahlung|betrag|payback|bonus|rabatt)\b/i;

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
    const a = line.match(QTY_INLINE_A);
    if (a) return parseInt(a[1], 10);
    const b = line.match(QTY_INLINE_B);
    if (b) return parseInt(b[1], 10);
    return null;
  }

  function cleanName(line) {
    let s = line
      .replace(QTY_INLINE_A, ' ')
      .replace(QTY_INLINE_B, ' ')
      .replace(PRICE, ' ')
      .replace(/^\s*\d{4,}\s+/, ' ')            // Artikelnummer vorne
      .replace(/\b(?:eur|€)\b/gi, ' ')
      .replace(/[*#|_=<>~€]+/g, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(/\s+[A-D12]$/i, '')               // Steuerklasse hinten
      .trim();
    let brand = '';
    for (const [re, label] of BRANDS) {
      if (re.test(s)) { brand = label; s = s.replace(re, ' ').replace(/\s+/g, ' ').trim(); break; }
    }
    s = titleCase(s).replace(/^[\s\-.,:]+|[\s\-.,:]+$/g, '');
    return { name: s || (brand ? 'Gläschen' : ''), brand };
  }

  function parseReceipt(text, keywords) {
    const kws = (keywords && keywords.length ? keywords : DEFAULT_KEYWORDS)
      .map(k => fold(k.trim())).filter(Boolean);
    const lines = String(text).split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length >= 3);
    const usedQty = new Set();
    const matches = [];
    const others = [];

    lines.forEach((line, i) => {
      if (QTY_LINE.test(line) || TOTALS.test(line)) return;
      const letters = (line.match(/\p{L}/gu) || []).length;
      if (letters < 3) return;
      const f = fold(line);
      const isMatch = kws.some(k => f.includes(k));
      const hasPrice = PRICE.test(line); PRICE.lastIndex = 0;
      if (!isMatch && !hasPrice) return;

      let count = qtyOf(line);
      if (count == null && lines[i + 1] && QTY_LINE.test(lines[i + 1]) && !usedQty.has(i + 1)) {
        count = parseInt(lines[i + 1].match(QTY_LINE)[1], 10); usedQty.add(i + 1);
      }
      if (count == null && i > 0 && QTY_LINE.test(lines[i - 1]) && !usedQty.has(i - 1)) {
        count = parseInt(lines[i - 1].match(QTY_LINE)[1], 10); usedQty.add(i - 1);
      }
      const { name, brand } = cleanName(line);
      if (!name) return;
      (isMatch ? matches : others).push({ raw: line, name, brand, count: count || 1 });
    });

    // gleiche Positionen zusammenfassen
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
