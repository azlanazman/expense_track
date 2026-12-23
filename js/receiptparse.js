// Screenshot / receipt text -> expense fields. Pure functions (no DOM, no Firestore); the text comes from js/ocr.js
// (OCR of a screenshot) or from shared text. Everything it returns is a suggestion the person confirms in the Add sheet.
import { aliasMap, matchAt, suggest } from './quickparse.js';

const MONTHS = { jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogos: 8, sep: 9, sept: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12 };
const MON_RE = '(jan|feb|mar|mac|apr|may|mei|jun|jul|aug|ogos|sept?|oct|okt|nov|dec|dis)[a-z]*';

const GOOD_WORDS = /\b(total|amount|paid|payment|pay|jumlah|bayaran|grand|debit|charged|purchase|pembelian|transaction amount)\b/i;
const BAD_WORDS  = /\b(balance|baki|cashback|rebate|points?|mata|change|tax|sst|gst|service|rounding|discount|diskaun|saving|saved|fee|reload|limit|tender|cash)\b/i;
const CHROME = /^(transaction|details?|success(ful)?|status|reference|ref|id|date|time|amount|total|payment|method|wallet|balance|receipt|thank|thanks|back|share|done|close|ok|view|invoice|tel|gst|sst|tax|cashier|paid|completed|pay|merchant|to|from|rm|myr|no|order|category|type|authorised|authorized|approved)\b/i;

const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y, m, d, today) {
  if (y < 2020 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1) return null;
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);   // allow today and a day of slack
  return dt > t ? null : iso(y, m, d);
}

export function findDate(text, today = new Date()) {
  let m;
  const tryAll = [
    [new RegExp('\\b(20\\d{2})[-/.](\\d{1,2})[-/.](\\d{1,2})\\b', 'g'), x => [+x[1], +x[2], +x[3]]],
    [new RegExp('\\b(\\d{1,2})\\s*[-/.]\\s*(\\d{1,2})\\s*[-/.]\\s*(\\d{2,4})\\b', 'g'), x => [x[3].length === 2 ? 2000 + +x[3] : +x[3], +x[2], +x[1]]],   // day first
    [new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+' + MON_RE + ',?[\\s-]+(\\d{4}|\\d{2})\\b(?!:)', 'gi'), x => [x[3].length === 2 ? 2000 + +x[3] : +x[3], MONTHS[x[2].toLowerCase()], +x[1]]],
    [new RegExp('\\b' + MON_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b', 'gi'), x => [+x[3], MONTHS[x[1].toLowerCase()], +x[2]]],
  ];
  for (const [re, pick] of tryAll) {
    while ((m = re.exec(text))) {
      const [y, mo, d] = pick(m);
      const ok = validDate(y, mo, d, today);
      if (ok) return ok;
    }
  }
  // no year shown ("3 Oct, 8:14 PM", "Oct 3"): this year, or last year when that would be in the future
  const noYear = [
    [new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+' + MON_RE + '\\b(?![\\s-]*,?[\\s-]*\\d{4})', 'gi'), x => [MONTHS[x[2].toLowerCase()], +x[1]]],
    [new RegExp('\\b' + MON_RE + '\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*[:,]?\\s*\\d{4})', 'gi'), x => [MONTHS[x[1].toLowerCase()], +x[2]]],
  ];
  for (const [re, pick] of noYear) {
    while ((m = re.exec(text))) {
      const [mo, d] = pick(m);
      const ok = validDate(today.getFullYear(), mo, d, today) || validDate(today.getFullYear() - 1, mo, d, today);
      if (ok) return ok;
    }
  }
  return null;
}

// Every money-looking figure in the text, scored by what surrounds it
export function findAmount(text) {
  const lines = text.split(/\r?\n/);
  const found = [];
  lines.forEach((line, li) => {
    const re = /(-|–|−)?\s*(RM|MYR)?\s*(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\b/gi;
    let m;
    while ((m = re.exec(line))) {
      const value = parseFloat(m[3].replace(/,/g, '') + '.' + m[4]);
      if (!(value > 0) || value >= 1000000) continue;
      let score = 0;
      if (m[2]) score += 3;
      if (m[1]) score += 2;
      if (GOOD_WORDS.test(line)) score += 5;
      if (BAD_WORDS.test(line)) score -= 6;
      if (li === 0) score += 0.5;
      found.push({ value, score, li });
    }
  });
  if (!found.length) return null;
  found.sort((a, b) => b.score - a.score || a.li - b.li || b.value - a.value);
  return found[0].value;
}

function tidy(s) {
  let t = s.replace(/[|_~=<>{}\[\]\\^`]+/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)]+$/g, '');
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length > 3 && letters === letters.toUpperCase()) t = t.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  return t.slice(0, 40);
}

export function findMerchant(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  // "Paid to  Grab", or the line after a bare "To" / "Merchant" label
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:paid to|payment to|pay to|merchant|merchant name|recipient|store|outlet|to)\b[\s:]*(.*)$/i.exec(lines[i]);
    if (m) {
      const rest = tidy(m[1]);
      if (/[A-Za-z]{3}/.test(rest)) return rest;
      if (lines[i + 1] && /[A-Za-z]{3}/.test(lines[i + 1]) && !CHROME.test(lines[i + 1])) return tidy(lines[i + 1]);
    }
  }
  for (const l of lines) {
    const letters = (l.match(/[A-Za-z]/g) || []).length;
    if (letters < 3 || letters < l.replace(/\s/g, '').length * 0.5) continue;   // mostly digits or symbols
    if (CHROME.test(l) || /\d+\.\d{2}/.test(l)) continue;
    const t = tidy(l);
    if (t.length >= 3) return t;
  }
  return '';
}

const GENERIC = new Set(['card', 'credit', 'debit', 'wallet', 'bank', 'pay', 'cash', 'visa', 'master', 'mastercard', 'online']);

export function findPayment(text, pays) {
  text = String(text).replace(/\b(tngd|rfid)\b/gi, 'tng');   // TNGD (DuitNow QR) and RFID toll payments are Touch n Go
  const map = aliasMap(pays);
  const tokens = text.split(/\s+/).filter(Boolean);
  const hits = {};
  for (let i = 0; i < tokens.length; i++) {
    const m = matchAt(tokens, i, map);
    if (m && !(m[1] === 1 && GENERIC.has(tokens[i].toLowerCase().replace(/[^a-z]/g, '')))) { hits[m[0]] = (hits[m[0]] || 0) + 1; i += m[1] - 1; }
  }
  const best = Object.entries(hits).sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

export function parseReceiptText(text, { cats = [], pays = [], learn = null, today = new Date() } = {}) {
  const t = String(text || '');
  const out = { amount: findAmount(t), date: findDate(t, today), merchant: findMerchant(t), payment: findPayment(t, pays), category: null, learned: null };
  const s = suggest(out.merchant, learn, cats, pays);
  if (s) {
    if (s.category) { out.category = s.category; out.learned = s; }
    if (!out.payment && s.payment) { out.payment = s.payment; out.learned = s; }
  }
  return out;
}

// ── A list of transactions (history screen of an e-wallet or bank app) ───────
// `lines` are the OCR lines with positions ({ t, x0, y0, x1, y1 }). Every amount ("-RM18.00") is an anchor; the other
// lines are attached to the nearest anchor by height, so each row gets its own merchant, date and payment method and
// nothing leaks between rows. Returns { rows } with 2+ rows when the screenshot looks like a list, else { rows: [] }.

const AMOUNT_RE = /([-–−+])?\s*(RM|MYR)?\s*(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?![\d]|\.\d|\s*[ap]\.?m\b)/gi;
const MONEY_IN = /\b(reload|top[\s-]?up|refund|cash\s?back|received?|credited|credit adjustment|transfer from|salary|income|deposit|reversal|duitnow from)\b/i;
const NOT_AMOUNT = /\b(balance|baki|available|limit|points?|mata|rebate|saving|saved|fee|tax|sst|gst|rounding|discount)\b/i;
const STATUS = /^(success(ful)?|completed|pending|failed|processing|approved|payment|purchase|transfer|transaction|debit|credit|refund|reload|top[\s-]?up|view all|see all|history|transaction history|activity|recent|all|filter|today|yesterday)\b[\s.:!]*$/i;
const TIME_RE = /\b\d{1,2}[:.]\d{2}\s*([ap]\.?m\.?)?/gi;

function medianOf(a) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; }

function relDate(text, today) {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (/\btoday\b|\bhari ini\b/i.test(text)) return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  if (/\byesterday\b|\bsemalam\b|\bkelmarin\b/i.test(text)) { d.setDate(d.getDate() - 1); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  return null;
}

const MON_ONLY = new RegExp('\\b\\d{1,2}(?:st|nd|rd|th)?[\\s-]+' + MON_RE + '\\b,?(?:[\\s-]+(?:\\d{4}|\\d{2})\\b(?!:))?|\\b' + MON_RE + '[\\s-]+\\d{1,2}(?:st|nd|rd|th)?\\b,?(?:[\\s-]+\\d{4}\\b)?', 'gi');

// The row's name: its first real text line; when a further text line follows and another one comes after that
// (merchant, "Restaurant", then a payment-type line such as "DuitNow QR"), the second is joined to the first.
function rowMerchant(texts) {
  const cands = [];
  for (const raw of texts) {
    let t = raw.replace(AMOUNT_RE, ' ');
    t = t.replace(TIME_RE, ' ').replace(/\b\d{1,2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{2,4}\b/g, ' ').replace(/\b20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, ' ');
    t = t.replace(MON_ONLY, ' ');
    t = t.replace(/^[\s,.:;-]+/, '').replace(/^(?:paid to|payment to|pay to|transfer to|purchase at|purchase from|payment for|to)\b\s*[:\-]?\s*/i, '');
    t = t.replace(/\s+/g, ' ').trim();
    const letters = (t.match(/[A-Za-z]/g) || []).length;
    if (letters < 3 || letters < t.replace(/\s/g, '').length * 0.5) continue;
    if (STATUS.test(t) || NOT_AMOUNT.test(t) || (CHROME.test(t) && t.split(' ').length <= 2)) continue;
    if (tidy(t).length >= 3) cands.push(tidy(t));
  }
  if (!cands.length) return '';
  if (cands.length >= 3 && cands[1].length <= 24) return (cands[0] + ' ' + cands[1]).slice(0, 40);
  return cands[0];
}

export function parseTransactions(rawLines, { cats = [], pays = [], learn = null, today = new Date() } = {}) {
  const lines = (rawLines || []).map(l => ({ ...l, cy: (l.y0 + l.y1) / 2, h: Math.max(1, l.y1 - l.y0) })).filter(l => l.t).sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  if (lines.length < 4) return { rows: [] };
  const medH = medianOf(lines.map(l => l.h));

  // 1. anchors: every amount figure that is not a balance, fee, points…
  const anchors = [];
  lines.forEach(l => {
    AMOUNT_RE.lastIndex = 0;
    let m;
    while ((m = AMOUNT_RE.exec(l.t))) {
      const value = parseFloat(m[3].replace(/,/g, '') + '.' + m[4]);
      if (!(value > 0) || value >= 1000000) continue;
      const before = l.t.slice(0, m.index) + ' ' + l.t.slice(m.index + m[0].length);
      if (NOT_AMOUNT.test(before)) continue;
      anchors.push({ line: l, value, plus: m[1] === '+', marked: !!(m[1] || m[2]), cy: l.cy });
    }
  });
  // a figure beside a "Balance" / "Fee" label on the same line is skipped too
  const hasAmount = t => new RegExp(AMOUNT_RE.source, 'i').test(t);
  const clean = anchors.filter(a => !lines.some(l => l !== a.line && !hasAmount(l.t) && Math.abs(l.cy - a.cy) < medH * 0.7 && NOT_AMOUNT.test(l.t)));
  if (clean.length < 2) return { rows: [], found: clean.length };

  // 2. every other line goes to the nearest anchor, if it is close enough
  const anchorLines = new Set(clean.map(a => a.line));
  // how far a line may sit from its amount: up to half the usual row spacing (rows are tall, lines are small)
  const sorted = clean.map(a => a.cy).sort((x, y) => x - y);
  const gaps = sorted.slice(1).map((y, i) => y - sorted[i]).filter(g => g > medH);
  const maxD = Math.max(medH * 2.6, gaps.length ? medianOf(gaps) * 0.5 : 0);
  const attached = new Map(clean.map(a => [a, []]));
  const loose = [];
  lines.forEach(l => {
    if (anchorLines.has(l)) return;
    let best = null, bd = Infinity;
    clean.forEach(a => { const d = Math.abs(a.cy - l.cy); if (d < bd) { bd = d; best = a; } });
    if (best && bd <= maxD) attached.get(best).push(l); else loose.push(l);
  });

  // 3. date headers ("3 Oct 2026" above a group of rows) and the screen's own text (for the payment method)
  const heads = loose.map(l => ({ cy: l.cy, date: findDate(l.t, today) || relDate(l.t, today) })).filter(h => h.date);
  const screenText = loose.map(l => l.t).join('\n');

  const rows = [];
  let prev = null;
  clean.sort((a, b) => a.cy - b.cy).forEach(a => {
    const near = attached.get(a).sort((x, y) => x.cy - y.cy || x.x0 - y.x0);
    const sameLine = [a.line, ...near].map(l => l.t);
    const text = sameLine.join('\n');
    const own = findDate(text, today) || relDate(text, today);
    let date = own, guess = false;
    if (!date) {
      const h = [...heads].reverse().find(x => x.cy < a.cy);
      date = h ? h.date : prev;
      guess = !h;   // inherited from the row above: shown as "check the date"
    }
    const merchant = rowMerchant([...near.map(l => l.t), a.line.t]);
    const sign = a.plus;
    const isIn = sign || MONEY_IN.test(text);
    const payment = findPayment(text, pays) || findPayment(screenText, pays);
    const s = suggest(merchant, learn, cats, pays);
    rows.push({
      merchant, amount: a.value, date, dateOwn: !!own, dateGuess: guess,
      dir: isIn ? 'in' : 'out',
      marked: a.marked, total: /\b(total|subtotal|change|cash|tender|rounding)\b/i.test(text),
      payment: payment || (s && s.payment) || null,
      category: s && s.category ? s.category : null, learned: s || null,
    });
    if (date) prev = date;
  });

  // list mode only when the dates show these are separate transactions (a receipt has one date and item prices)
  const ownDates = rows.filter(r => r.dateOwn).length;
  const headDates = new Set(heads.map(h => h.date)).size;
  // ...or when 3+ rows all carry a signed / "RM" amount and a name (history screens that show no dates at all)
  const named = rows.filter(r => r.marked && r.merchant && !r.total).length;
  if (!(ownDates >= 2 || (headDates >= 2 && rows.length >= 2) || named >= 3)) return { rows: [], found: rows.length };
  rows.forEach(r => { if (!r.date) { const t = today; r.date = iso(t.getFullYear(), t.getMonth() + 1, t.getDate()); r.dateGuess = true; } });
  return { rows };
}

// ── One payment notification (title + text sent from the phone) ──────────────
// { text, title, app, receivedAt } -> a row for the review list. Wording differs per app, so this is deliberately
// loose: the amount is the first "RM" figure that is not a balance, the name comes from "paid to X" / "at X" style
// phrases (else the notification title), the account from the app name or anything that names it.

const IN_WORDS = /\b(received?|credited|credit of|reload(ed)?|top[\s-]?up|refund(ed)?|cash\s?back|transfer(red)? from|salary|deposit(ed)?|reversal|duitnow from|money in)\b/i;
// where a name stops: the next small word of the sentence, punctuation or the end (minus words that start that pattern)
const nameEnd = (skip = '') => '(?=\\s*(?:' + ['on', 'using', 'via', 'with', 'for', 'ref', 'from', 'card', 'at'].filter(w => w !== skip).map(w => '\\b' + w + '\\b').join('|') + '|[.,;(]|$))';
// run on the text with amounts removed ("You have paid  to GRAB on 10 Oct")
const NAME_PATTERNS = [
  new RegExp('\\b(?:paid|pay|payment|sent|transferred?)\\s+(?:successfully\\s+)?to\\s+(.+?)' + nameEnd(), 'i'),
  new RegExp('\\b(?:spent|purchase|purchased|transaction|charged|debited|paid|payment)\\b.*?\\b(?:at|@)\\s+(.+?)' + nameEnd('at'), 'i'),
  new RegExp('\\b(?:debited|charged|deducted)\\b.*?\\bfor\\s+(.+?)' + nameEnd('for'), 'i'),
  new RegExp('\\b(?:merchant|payee|recipient)\\s*[:\\-]\\s*(.+?)' + nameEnd(), 'i'),
  new RegExp('(?:^|\\s)(?:at|@)\\s+(.+?)' + nameEnd('at'), 'i'),
];
const GENERIC_TITLE = /^(payment|payment (successful|received|made|alert)|transaction( alert)?|success(ful)?|you('ve| have) paid|duitnow( qr)?|notification|alert|wallet|google wallet|touch ?'?n ?go( ewallet)?|tng( ewallet)?|cimb( octo)?( my)?|octo( my)?|maybank|mae|spay|samsung (pay|wallet)|card payment|debit card|credit card)$/i;

function isoFromReceived(s) {
  const m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || ''));
  if (!m) return null;
  return iso(+m[1], +m[2], +m[3]);
}

// A one-time code message ("Your TAC is 123456", "123456 is your OTP"). Needs the code itself next to the word, so a
// payment that only says "never share your TAC" is kept.
const CODE_WORD = '(?:TAC|OTP|one[- ]time (?:password|passcode|pin|code)|(?:verification|security|authori[sz]ation) code|passcode|kod (?:pengesahan|keselamatan|transaksi))';
const CODE_AFTER  = new RegExp(`\\b${CODE_WORD}\\b(?: no\\.)?[^\\d\\n.]{0,25}\\b\\d{4,8}\\b(?![.,]\\d)`, 'i');
const CODE_BEFORE = new RegExp(`\\b\\d{4,8}\\b (?:is|ialah|adalah)\\b[^\\d\\n.]{0,30}\\b${CODE_WORD}\\b`, 'i');
export function looksLikeSecurityCode(text) {
  const s = String(text || '');
  return CODE_AFTER.test(s) || CODE_BEFORE.test(s);
}

export function parseNotification({ text = '', title = '', app = '', receivedAt = '' } = {}, { cats = [], pays = [], learn = null, today = new Date() } = {}) {
  const body = String(text || ''), head = String(title || '');
  const full = [head, body].filter(Boolean).join('\n');

  // amount: scored like a receipt, but "RM 18" without sen counts too
  let amount = findAmount(full);
  if (!amount) {
    const m = /\b(?:RM|MYR)\s?(\d{1,3}(?:,\d{3})+|\d+)(?![\d.])/i.exec(full);
    if (m) { const v = parseFloat(m[1].replace(/,/g, '')); if (v > 0 && v < 1000000) amount = v; }
  }

  // merchant
  const flat = full.replace(AMOUNT_RE, ' ').replace(/\s+/g, ' ');
  let merchant = '';
  for (const re of NAME_PATTERNS) {
    const m = re.exec(flat);
    if (m) { merchant = tidy(m[1]); if (/[A-Za-z]{3}/.test(merchant)) break; merchant = ''; }
  }
  if (!merchant) {
    for (const l of [head, ...body.split(/\r?\n/)]) {
      const t = tidy(l.replace(AMOUNT_RE, ' '));
      if (/[A-Za-z]{3}/.test(t) && !GENERIC_TITLE.test(t) && !STATUS.test(t) && !NOT_AMOUNT.test(t)) { merchant = t; break; }
    }
  }

  // date: when it arrived, else a date inside the text, else today (flagged)
  let date = isoFromReceived(receivedAt) || findDate(full, today) || relDate(full, today);
  const dateGuess = !date;
  if (!date) date = iso(today.getFullYear(), today.getMonth() + 1, today.getDate());

  const payment = findPayment(app + ' ' + full, pays);
  const s = suggest(merchant, learn, cats, pays);
  const dir = IN_WORDS.test(full) && !/\b(paid|spent|purchase|debited)\b/i.test(full) ? 'in' : 'out';
  return {
    merchant, amount: amount || 0, date, dateGuess, dir,
    payment: payment || (s && s.payment) || null,
    category: s && s.category ? s.category : null, learned: s || null,
    source: (full.replace(/\s+/g, ' ').trim() + (app ? '  [' + app + ']' : '')).slice(0, 240),
  };
}
