'use strict';
// Detail guard: a deterministic check that the concrete details of a spoken message (numbers and
// names) actually made it into the documents after the compile step. LLM compile steps tend to drop
// exactly these ("about 40 euros", "Jessica's sister Maud") when they smooth text. No LLM involved.

// Capitalised words that are not details (sentence-level words that speech-to-text capitalises).
const STOP = new Set([
  'i', "i'm", "i've", "i'll", "i'd", 'ok', 'okay', 'oh', 'yes', 'no', 'hey', 'hi', 'hello', 'so', 'and', 'but', 'the', 'then',
  'jag', 'och', 'men', 'så', 'ja', 'nej', 'hej', 'okej',
]);

/** Remove the "[Part N of M ...]" marker the pipeline adds to long messages. */
function stripPartMarker(text) {
  return String(text).replace(/^\[Part \d+ of \d+[^\]]*\]\s*/, '');
}

/** Number → digits only, so "10 000", "10,000" and "10000" (or "2.5" and "2,5") compare equal. */
function normNumber(s) {
  return String(s).replace(/[^\d]/g, '');
}

const NUMBER_RE = /\d+(?:[  .,]\d{3})*(?:[.,]\d+)?/g;

function numbersIn(text) {
  return (String(text).match(NUMBER_RE) || []).map((n) => n.trim());
}

/** Name stem for matching inflected forms: "Jessica's", "Jessicas" (sv genitive) → "jessica". */
function nameStem(w) {
  let s = String(w).toLowerCase().replace(/['’:]s$/u, '');
  if (s.length > 4 && s.endsWith('s')) s = s.slice(0, -1);
  return s;
}

/**
 * Key details of a message: numbers with ≥ 2 digits (single digits are often written out as words by the
 * compile step, which is fine) and capitalised words that are not at the start of a sentence (names,
 * places, products, acronyms). Each detail keeps the sentence it came from, so the user can see it in context.
 */
function keyDetails(text, { max = 40 } = {}) {
  const src = stripPartMarker(text);
  const sentences = src.match(/[^.!?…\n]+[.!?…]*/g) || [src];
  const out = [];
  const seen = new Set();
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    for (const n of numbersIn(sentence)) {
      const key = `n:${normNumber(n)}`;
      if (normNumber(n).length < 2 || seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: 'number', value: n, sentence });
    }
    const words = sentence.match(/[\p{L}\p{M}\p{N}'’:-]+/gu) || [];
    words.forEach((w, i) => {
      const clean = w.replace(/^['’:-]+|['’:-]+$/g, '');
      if (i === 0 || clean.length < 3 || !/^\p{Lu}/u.test(clean)) return; // first word of a sentence is capitalised anyway
      if (STOP.has(clean.toLowerCase())) return;
      const key = `w:${nameStem(clean)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ kind: 'name', value: clean, sentence });
    });
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

/** Which of `details` do not appear anywhere in `docText` (the target documents after compile). */
function missingDetails(details, docText) {
  const lower = String(docText).toLowerCase();
  const nums = new Set(numbersIn(docText).map(normNumber));
  return details.filter((d) => (d.kind === 'number' ? !nums.has(normNumber(d.value)) : !lower.includes(nameStem(d.value))));
}

module.exports = { keyDetails, missingDetails, stripPartMarker, nameStem };
