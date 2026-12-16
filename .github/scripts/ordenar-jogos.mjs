// Reordena os cards de <div class="games"> em index.html pelo total de downloads
// (primeiros downloads) de cada app na App Store, lido dos Sales Reports da
// App Store Connect API. Empate: ordem alfabética. Cards sem link da App Store
// (em revisão) vão para o fim, também em ordem alfabética.
// Segredos: ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER.
import { createSign } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER } = process.env;
const START = process.env.START_MONTH || '2025-06'; // primeiro mês a somar
const FILE = process.env.INDEX_FILE || 'index.html';
// Primeiros downloads (não conta atualizações nem re-downloads).
const FIRST_DOWNLOAD = new Set(['1', '1F', '1T', 'F1']);

for (const [k, v] of Object.entries({ ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER })) {
  if (!v) { console.error(`Falta o segredo ${k}`); process.exit(1); }
}

const b64u = (b) => Buffer.from(b).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: ASC_ISSUER_ID, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' }));
  const sig = createSign('SHA256').update(`${head}.${body}`)
    .sign({ key: ASC_PRIVATE_KEY.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64u(sig)}`;
}

let jwt = token();
let jwtAt = Date.now();
// A API da Apple às vezes devolve 401 (ou 429/5xx) num pedido isolado, no meio de
// uma sequência que estava funcionando. Tenta de novo com token novo e espera crescente.
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function ascFetch(url) {
  for (let tentativa = 1; ; tentativa++) {
    if (Date.now() - jwtAt > 15 * 60 * 1000) { jwt = token(); jwtAt = Date.now(); }
    const r = await fetch(url, { headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/a-gzip' } });
    const transitorio = r.status === 401 || r.status === 429 || r.status >= 500;
    if (!transitorio || tentativa >= 4) return r;
    console.log(`HTTP ${r.status}; tentando de novo (${tentativa}/3).`);
    await r.arrayBuffer().catch(() => {});
    jwt = token(); jwtAt = Date.now();
    await sleep(5000 * tentativa);
  }
}
async function report(frequency, reportDate) {
  const q = new URLSearchParams({
    'filter[frequency]': frequency, 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY',
    'filter[vendorNumber]': ASC_VENDOR_NUMBER, 'filter[reportDate]': reportDate, 'filter[version]': '1_0',
  });
  const r = await ascFetch(`https://api.appstoreconnect.apple.com/v1/salesReports?${q}`);
  // 404: sem vendas no período ou relatório ainda não saiu. 410: relatório expirou
  // (diário 365 dias, mensal 12 meses; anual fica para sempre).
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw new Error(`${frequency} ${reportDate}: HTTP ${r.status} ${await r.text()}`);
  return gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8');
}

function addTsv(tsv, totals) {
  const [head, ...rows] = tsv.trim().split('\n');
  const cols = head.split('\t');
  const iId = cols.indexOf('Apple Identifier'), iUnits = cols.indexOf('Units'), iType = cols.indexOf('Product Type Identifier');
  for (const row of rows) {
    const c = row.split('\t');
    if (!FIRST_DOWNLOAD.has(c[iType])) continue;
    totals[c[iId]] = (totals[c[iId]] || 0) + Number(c[iUnits] || 0);
  }
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const ym = (d) => ymd(d).slice(0, 7);

async function addDaily(from, to, totals) { // inclusive, datas UTC
  for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const t = await report('DAILY', ymd(d));
    if (t) addTsv(t, totals);
  }
}

const totals = {};
const today = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
const yesterday = new Date(today); yesterday.setUTCDate(today.getUTCDate() - 1);
const thisMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
const prevMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));

// Mês fechado: relatório mensal. O do mês passado pode ainda não ter saído; aí soma os diários.
async function addMonth(m, totals) {
  const t = await report('MONTHLY', ym(m));
  if (t) return addTsv(t, totals);
  if (m.getTime() === prevMonth.getTime()) {
    const end = new Date(thisMonth); end.setUTCDate(0);
    await addDaily(m, end, totals);
  }
}

const startYear = Number(START.slice(0, 4));
const curYear = today.getUTCFullYear();
// Anos fechados: relatório anual. Se ainda não saiu (começo de janeiro), soma os meses.
for (let y = startYear; y < curYear; y++) {
  const t = await report('YEARLY', String(y));
  if (t) { addTsv(t, totals); continue; }
  for (let m = new Date(Date.UTC(y, 0, 1)); m.getUTCFullYear() === y; m.setUTCMonth(m.getUTCMonth() + 1)) {
    await addMonth(new Date(m), totals);
  }
}
// Ano atual: meses fechados + dias do mês atual até ontem.
for (let m = new Date(Date.UTC(curYear, 0, 1)); m < thisMonth; m.setUTCMonth(m.getUTCMonth() + 1)) {
  await addMonth(new Date(m), totals);
}
if (yesterday >= thisMonth) await addDaily(thisMonth, yesterday, totals);

// Sem contagens no log: o repositório é público e os logs das Actions também.
console.log(`Apps com downloads: ${Object.keys(totals).length}.`);

// Reordenar os cards
const html = readFileSync(FILE, 'utf8');
const m = html.match(/(<div class="games">\n)([\s\S]*?)(\n<\/div>\n<section class="tile me")/);
if (!m) { console.error('Não achei <div class="games"> em ' + FILE); process.exit(1); }
const cards = m[2].split(/(?=<article class="tile game")/).map((s) => s.replace(/\n+$/, ''));
const ranked = cards.map((card, i) => {
  const id = card.match(/apps\.apple\.com\/[^"]*?id(\d+)/)?.[1];
  const name = card.match(/<h3>(.*?)<\/h3>/)?.[1];
  return { card, i, id, name, n: id ? (totals[id] || 0) : -1 };
});
ranked.sort((a, b) => b.n - a.n || (a.name || '').localeCompare(b.name || '', 'pt-BR'));
ranked.forEach((r, i) => console.log(`${i + 1}. ${r.name}${r.n < 0 ? ' (em revisão)' : ''}`));
const out = html.replace(m[0], m[1] + ranked.map((r) => r.card).join('\n') + m[3]);
if (out === html) console.log('Ordem já está certa.');
else { writeFileSync(FILE, out); console.log('Ordem atualizada.'); }
