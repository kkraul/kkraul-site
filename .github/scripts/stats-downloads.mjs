// Manda os downloads diários da App Store (primeiros downloads por app) para o
// painel de estatísticas (kkraul.com/game-factory/admin/stats), no banco Supabase.
// Lê os relatórios DAILY dos últimos DAYS dias (padrão 40; o diário existe por 365 dias).
// Segredos: ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER e STATS_INGEST_TOKEN.
// O token só permite gravar contagens de download (função stats_ingest_downloads).
import { createSign } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY, ASC_VENDOR_NUMBER, STATS_INGEST_TOKEN } = process.env;
const DAYS = Math.min(365, Math.max(1, Number(process.env.DAYS || 40)));
const SB = 'https://imoapyvjkkzbzgujvlof.supabase.co';
const KEY = 'sb_publishable_JJlShHls_b7jCs1JIc4GQw_tmk_17GR';
const FIRST_DOWNLOAD = new Set(['1', '1F', '1T', 'F1']);

if (!STATS_INGEST_TOKEN) { console.log('Sem STATS_INGEST_TOKEN: pulando downloads do painel.'); process.exit(0); }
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
let jwt = token(), jwtAt = Date.now();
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
async function daily(day) {
  const q = new URLSearchParams({
    'filter[frequency]': 'DAILY', 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY',
    'filter[vendorNumber]': ASC_VENDOR_NUMBER, 'filter[reportDate]': day, 'filter[version]': '1_0',
  });
  const r = await ascFetch(`https://api.appstoreconnect.apple.com/v1/salesReports?${q}`);
  if (r.status === 404 || r.status === 410) return null; // sem vendas no dia, ainda não saiu, ou expirou
  if (!r.ok) throw new Error(`${day}: HTTP ${r.status} ${await r.text()}`);
  return gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8');
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const rows = [];
const end = new Date(); end.setUTCHours(0, 0, 0, 0); end.setUTCDate(end.getUTCDate() - 1);
for (let i = DAYS - 1; i >= 0; i--) {
  const d = new Date(end); d.setUTCDate(end.getUTCDate() - i);
  const day = ymd(d), tsv = await daily(day);
  if (!tsv) continue;
  const [head, ...lines] = tsv.trim().split('\n');
  const cols = head.split('\t');
  const iId = cols.indexOf('Apple Identifier'), iUnits = cols.indexOf('Units'),
    iType = cols.indexOf('Product Type Identifier'), iTitle = cols.indexOf('Title');
  const per = {};
  for (const line of lines) {
    const c = line.split('\t');
    if (!FIRST_DOWNLOAD.has(c[iType])) continue;
    const id = c[iId];
    per[id] ??= { day, app_id: id, title: c[iTitle], units: 0 };
    per[id].units += Number(c[iUnits] || 0);
  }
  rows.push(...Object.values(per));
}
console.log(`Dias lidos: ${DAYS}. Linhas (dia x app): ${rows.length}.`);
if (!rows.length) process.exit(0);

const r = await fetch(`${SB}/rest/v1/rpc/stats_ingest_downloads`, {
  method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ p_token: STATS_INGEST_TOKEN, p_rows: rows }),
});
if (!r.ok) { console.error('Falha ao gravar no painel:', r.status, await r.text()); process.exit(1); }
console.log('Downloads gravados no painel.');
