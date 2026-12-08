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
  let s = String(w).toLowerCase().replace(/[’‘ʼ]/g, "'").replace(/[':]s$/u, '');
  if (s.length > 4 && s.endsWith('s')) s = s.slice(0, -1);
  return s;
}

// Words after which a period does not end the sentence (English + Swedish), and single initials ("J.").
const ABBREV_WORD = /(?:^|[\s(])(?:dr|mr|mrs|ms|st|prof|nr|no|kl|ca|t\.ex|bl\.a|e\.g|i\.e|vs|etc|jr|sr)\.$/i;
const INITIAL = /(?:^|[\s(])\p{Lu}\.$/u; // "J. Smith"; lowercase one-letter words (sv "ö", "i") do end sentences
const ABBREV = { test: (t) => ABBREV_WORD.test(t) || INITIAL.test(t) };

/** Sentences, split at . ! ? … followed by whitespace (not inside "2.5", not after "Dr."), and at newlines. */
function splitSentences(text) {
  const out = [];
  let start = 0;
  const re = /[.!?…]+["'”’»)\]]*(?=\s)|\n+/g; // also ." .” .) before the next sentence
  let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    if (m[0][0] === '.' && m[0].length === 1 && ABBREV.test(text.slice(Math.max(start, m.index - 12), end))) continue;
    out.push(text.slice(start, end));
    start = end;
  }
  out.push(text.slice(start));
  return out.filter((x) => x.trim());
}

/**
 * Key details of a message: numbers with ≥ 2 digits (single digits are often written out as words by the
 * compile step, which is fine) and capitalised words that are not at the start of a sentence (names,
 * places, products, acronyms). Each detail keeps the sentence it came from, so the user can see it in context.
 */
function keyDetails(text, { max = 40 } = {}) {
  const src = stripPartMarker(text);
  const sentences = splitSentences(src);
  const out = [];
  const seen = new Set();
  const push = (d, key) => { if (!seen.has(key)) { seen.add(key); out.push(d); } };
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    // Tokens in spoken order: numbers, and runs of capitalised words ("Margaret Hale" is one name).
    const tokens = sentence.match(/\d+(?:[ \u00a0.,]\d{3})*(?:[.,]\d+)?|[\p{L}\p{M}'’:-]+/gu) || [];
    let run = [];
    const flush = () => {
      if (run.length) push({ kind: 'name', value: run.join(' '), sentence }, `w:${run.map(nameStem).join(' ')}`);
      run = [];
    };
    tokens.forEach((tok, i) => {
      if (/^\d/.test(tok)) {
        flush();
        if (normNumber(tok).length >= 2) push({ kind: 'number', value: tok.trim(), sentence }, `n:${normNumber(tok)}`);
        return;
      }
      const clean = tok.replace(/^['’:-]+|['’:-]+$/g, '');
      // The first word of a sentence is capitalised anyway; stop words and short words are not details.
      const isName = i > 0 && clean.length >= 3 && /^\p{Lu}/u.test(clean) && !STOP.has(clean.toLowerCase());
      if (isName) run.push(clean); else flush();
    });
    flush();
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

/** Which of `details` do not appear anywhere in `docText` (the target documents after compile). */
function missingDetails(details, docText) {
  // Straight and curly apostrophes are the same letter for names (O'Brien = O’Brien).
  const lower = String(docText).toLowerCase().replace(/[’‘ʼ]/g, "'");
  const nums = new Set(numbersIn(docText).map(normNumber));
  // A multi-word name counts as present when each of its words is (word order and inflection may differ).
  // A number also counts when its digits stand alone anywhere ("10:30" said, "10.30" written).
  const digitsAlone = (n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(docText);
  // A name must be its own word ("Eva" is not found inside "evaluation"); short inflected endings may
  // follow ("Evas", "Annikas", "Jessicans").
  const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameIn = (w) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(nameStem(w))}\\p{L}{0,3}(?![\\p{L}])`, 'u').test(lower);
  // "In 2024 150 people" may be read as one number with a space separator: present if each part is.
  // A time said with a dot ("kl 12.30") and written with a colon ("12:30") or the other way round.
  const timeIn = (v) => { const t = /^(\d{1,2})[.:](\d{2})$/.exec(String(v).trim()); return Boolean(t) && new RegExp(`(?<!\\d)${t[1]}[.:]${t[2]}(?!\\d)`).test(docText); };
  const numberIn = (v) => timeIn(v) || nums.has(normNumber(v)) || digitsAlone(normNumber(v)) || (/[\s\u00a0\u202f]/.test(v) && v.split(/[\s\u00a0\u202f]+/).every((part) => digitsAlone(normNumber(part))));
  return details.filter((d) => (d.kind === 'number' ? !numberIn(d.value) : !d.value.split(' ').every(nameIn)));
}

module.exports = { keyDetails, missingDetails, stripPartMarker, nameStem };
