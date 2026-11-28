// Parser für Kassenbons, Rechnungen und Bestell-E-Mails: erkennt Gläschen-Positionen in Text.
//
// Ablauf:
//  1. Text in Zeilen zerlegen (leere Zeilen trennen Blöcke).
//  2. "Kopfzeilen" finden: Zeilen mit einem Preis (Grundpreise wie "7,63 € je 1 kg" zählen nicht).
//     Steht in der Kopfzeile nur die Marke (z. B. dm: "HiPP | 1,45 € | 2 | 2,90 €"),
//     gehören die folgenden Zeilen ohne Preis als Artikelname dazu.
//  3. Menge aus der Kopfzeile (Mengenspalte, "2 x", "Menge: 2") oder Nachbarzeilen ermitteln.
//  4. Einordnen: Gläschen (Babykost im Glas) vs. weitere Positionen (Snacks, Zubehör …).
(function (root) {
  'use strict';

  // Preis: "1,45" / "1.45" – aber kein Datum (24.11.2026) und keine Telefonnummer
  const PRICE_SRC = '(?<![\\d.,])-?\\d{1,4}[.,]\\d{2}(?![.,]?\\d)';
  const PRICE = new RegExp(PRICE_SRC, 'g');
  const hasPrice = s => new RegExp(PRICE_SRC).test(s);
  const UNIT_PRICE = new RegExp(PRICE_SRC + '\\s*(?:€|eur)?\\s*(?:je|pro|/)\\s*(?:1\\s*|100\\s*|1000\\s*)?(?:kg|g|l|ml|st\\.?|stk\\.?|stück)\\.?', 'gi');
  const QTY_LINE = /^(\d{1,2})\s*(?:stk\.?|st\.?)?\s*[x×*]\s*-?\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_A = /(?:^|\s)(\d{1,2})\s*(?:stk\.?\s*|st\.?\s*)?[x×*]\s*\d{1,3}[.,]\d{2}/i;
  const QTY_INLINE_B = /\d{1,3}[.,]\d{2}\s*[x×*]\s*(\d{1,2})(?![\d.,])/i;
  const QTY_LEADING = /^\s*(\d{1,2})\s*[x×]\s+(?=\D)/i;                       // "3 x HiPP …"
  const QTY_LABEL = /\b(?:menge|anzahl|st(?:ü|ue)ckzahl|qty|quantity)\s*:?\s*(\d{1,3})(?![\d.,])/i;
  const PACK = /\b(\d{1,2})\s*er[\s-]?(?:pack(?:ung)?|set|karton)\b|\(?\b(\d{1,2})\s*[x×]\s*\d{2,4}\s*g\b\)?/i;
  const TOTALS = /summe|gesamt|betrag|versand|lieferkosten|gutschein|coupon|rabatt|r[uü]ckgeld|kartenzahlung|preisvorteil|ersparnis|\b(zu zahlen|bar|gegeben|mwst|ust|netto|brutto|steuer|ec[- ]?karte|girocard|visa|mastercard|paypal|payback|bonus|pfand)\b/i;
  const STOP = /gmbh|registergericht|www\.|@|seite \d+ von|servicenummer|ust-id|telefon|rechnungsadresse|lieferadresse|kundennummer|bestellnummer|rechnungsnummer|artikelbezeichnung|einzelpreis/i;

  // kein Gläschen: Zubehör, Pflege, Snacks, Trockenprodukte, Quetschbeutel
  const NOT_JAR = /(feucht)?t(ü|ue)cher|windel|shampoo|lotion|pflege|waschgel|badezusatz|schnuller|sauger|flasche|zahnb(ü|ue)rste|wipes|puder|\b(ö|oe)l\b|backmischung|snack|sticks?\b|stangen|knusper|reiswaffel|waffeln|riegel|flocken|pulver|milchnahrung|anfangsmilch|folgemilch|\bpre\b|\btee\b|quetsch|beutel|pouch/i;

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
    'babydream', 'erdbär', 'gläschen', 'glas', 'nach dem 4', 'ab dem 4', 'ab dem 5', 'ab 4', 'ab 5', 'ab 6',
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
    const m = line.match(QTY_INLINE_A) || line.match(QTY_INLINE_B) || line.match(QTY_LEADING) || line.match(QTY_LABEL);
    if (m) return parseInt(m[1], 10);
    if (line.includes('|')) {                                  // Tabellenzeile: Zelle nur mit Zahl = Menge
      const cell = line.split('|').map(c => c.trim()).find(c => /^\d{1,2}$/.test(c));
      if (cell) return parseInt(cell, 10);
    }
    return null;
  }

  function packOf(text) {
    const m = text.match(PACK);
    const n = m ? parseInt(m[1] || m[2], 10) : 1;
    return n > 1 && n <= 24 ? n : 1;
  }

  /** Gewicht in Gramm, falls angegeben ("190 g", "190g", "190 g ,"). */
  function weightOf(text) {
    const m = text.replace(UNIT_PRICE, ' ').match(/\b(\d{2,4})\s*(?:g|gr)\b/i);
    return m ? parseInt(m[1], 10) : null;
  }

  function cleanName(text) {
    let s = text
      .replace(UNIT_PRICE, ' ')
      .split('|').filter(c => !/^\s*\d{1,2}\s*$/.test(c)).join(' ')   // Mengen-Zelle entfernen
      .replace(/\s+/g, ' ')
      .replace(QTY_INLINE_A, ' ')
      .replace(QTY_INLINE_B, ' ')
      .replace(QTY_LEADING, ' ')
      .replace(new RegExp(QTY_LABEL.source, 'gi'), ' ')
      .replace(new RegExp(PACK.source, 'gi'), ' ')
      .replace(/\b(?:art(?:ikel)?[-.\s]?nr\.?|ean)\s*:?\s*\d+/gi, ' ')
      .replace(PRICE, ' ')
      .replace(/\((?:\d|§|#|[A-D])\)/g, ' ')                  // Steuer-/Fußnotenmarker (2), (§)
      .replace(/^\s*\d{4,}\s+/, ' ')                           // Artikelnummer vorne
      .replace(/\b(?:eur)\b|€/gi, ' ')
      .replace(/\b(?:ab|nach)\s+(?:dem\s*)?(?:\.{3}|…|\d{1,2}\.?\s*(?:monat|mon\.?)|(?=[,\s]|$))/gi, ' ')   // Altersangabe
      .replace(/\b\d{1,2}\.\s*monat\b/gi, ' ')
      .replace(/\.{3}|…/g, ' ')
      .replace(/[*#|_=<>~]+/g, ' ')
      .replace(/\(\s*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s+,/g, ',')
      .replace(/\s+(?:mit|in|und|auf|ab)\s*(?=,|$)/gi, '')       // abgeschnittene Wörter vor Komma
      .replace(/,\s*bio\b\.?/gi, '')                           // ", Bio"
      .replace(/,(\s*,)+/g, ',')
      .trim()
      .replace(/(?:\s+\d{1,2})+$/, '')                          // übrig gebliebene Mengen-Zellen
      .replace(/\s+[A-D12]$/i, '')                              // Steuerklasse hinten (Kassenbon)
      .trim();
    let brand = '';
    for (const [re, label] of BRANDS) {
      if (re.test(s)) { brand = label; s = s.replace(re, ' ').replace(/\s+/g, ' ').trim(); break; }
    }
    s = titleCase(s).replace(/^[\s\-.,:;]+|[\s\-.,:;]+$/g, '').replace(/\s+,/g, ',');
    return { name: s, brand };
  }

  function parseReceipt(text, keywords) {
    const kws = (keywords && keywords.length ? keywords : DEFAULT_KEYWORDS)
      .map(k => fold(k.trim())).filter(Boolean);
    const lines = String(text).split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim());
    const isBlank = l => l.length < 2;
    const isNoise = l => TOTALS.test(l) || STOP.test(l);
    const isHeader = l => !isBlank(l) && !QTY_LINE.test(l) && hasPrice(l.replace(UNIT_PRICE, ' '));
    const usedQty = new Set();
    const items = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isBlank(line) || line.length > 160 || QTY_LINE.test(line) || isNoise(line)) continue;
      if (/(?<![\d.,])-\d{1,4}[.,]\d{2}/.test(line)) continue;    // negative Beträge = Rabatte
      if ((line.match(/\p{L}/gu) || []).length < 3) continue;

      const header = isHeader(line);
      const keywordLine = kws.some(k => fold(line).includes(k));
      if (!header && !keywordLine) continue;

      // Artikelname: Steht in der Kopfzeile nur die Marke, folgen die Namenszeilen darunter.
      let full = line;
      let j = i + 1;
      const headName = cleanName(line).name;
      if (header && headName.length < 20 && headName.split(' ').length <= 2) {
        for (let n = 0; n < 3 && j < lines.length; n++, j++) {
          const next = lines[j];
          if (isBlank(next) || isHeader(next) || isNoise(next) || QTY_LINE.test(next) || QTY_LABEL.test(next) || next.length > 120) break;
          full += ' ' + next;
        }
      }

      let count = qtyOf(line);
      for (let k = j; count == null && k <= j + 2 && k < lines.length; k++) {   // "Menge: 2" darunter
        const m = lines[k].match(QTY_LABEL);
        if (m && !usedQty.has(k)) { count = parseInt(m[1], 10); usedQty.add(k); break; }
        if (isBlank(lines[k]) || (k > j && isHeader(lines[k]))) break;
      }
      if (count == null && lines[i + 1] && QTY_LINE.test(lines[i + 1]) && !usedQty.has(i + 1)) {
        count = parseInt(lines[i + 1].match(QTY_LINE)[1], 10); usedQty.add(i + 1);
      }
      if (count == null && i > 0 && QTY_LINE.test(lines[i - 1]) && !usedQty.has(i - 1)) {
        count = parseInt(lines[i - 1].match(QTY_LINE)[1], 10); usedQty.add(i - 1);
      }

      const { name, brand } = cleanName(full);
      i = j - 1;                                               // Namenszeilen überspringen
      if ((name.match(/\p{L}/gu) || []).length < 3) continue;
      const weight = weightOf(full);
      const isBaby = kws.some(k => fold(full).includes(k)) || !!brand;
      const jarWeight = weight == null || (weight >= 80 && weight <= 260);
      const jar = isBaby && jarWeight && !NOT_JAR.test(full);
      items.push({ raw: full, name, brand, count: (count || 1) * packOf(full), jar });
    }

    const merge = arr => {
      const map = new Map();
      for (const r of arr) {
        const key = fold(r.brand + '|' + r.name);
        if (map.has(key)) map.get(key).count += r.count;
        else map.set(key, { raw: r.raw, name: r.name, brand: r.brand, count: r.count });
      }
      return [...map.values()];
    };
    return { matches: merge(items.filter(r => r.jar)), others: merge(items.filter(r => !r.jar)) };
  }

  const api = { parseReceipt, cleanName, fold, DEFAULT_KEYWORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Receipt = api;
})(typeof window !== 'undefined' ? window : globalThis);
