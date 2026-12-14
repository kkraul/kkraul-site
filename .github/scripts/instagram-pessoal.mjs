// Mostra ou esconde o link do Instagram pessoal (@kkraul_) no index.html,
// abrindo a página pública do perfil uma vez por dia (igual a um visitante).
// Se a resposta não for conclusiva (bloqueio, pedido de login, erro), NÃO muda nada.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'index.html';
const USER = process.argv[2] || 'kkraul_';
const TESTE = process.argv.includes('--teste');

async function checar(u) {
  const r = await fetch(`https://www.instagram.com/${encodeURIComponent(u)}/`, { redirect: 'manual', headers: { 'user-agent': 'kkraul-site-check/1.0' } });
  const h = await r.text();
  if (r.status === 404) return ['inativo', 'página 404'];
  if (r.status === 200) {
    const og = (h.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || '';
    if (og.toLowerCase().includes('@' + u.toLowerCase())) return ['ativo', 'perfil encontrado'];
    if (/Page Not Found|this page isn(&#x27;|')t available|Página não encontrada/i.test(h)) return ['inativo', 'página não encontrada'];
  }
  return ['?', `resposta ${r.status} ${r.headers.get('location') || ''}`.trim()];
}

let estado, nota;
try { [estado, nota] = await checar(USER); } catch (e) { [estado, nota] = ['?', String(e.message || e)]; }
console.log(`@${USER}: ${estado} (${nota})`);
if (TESTE) process.exit(0);
if (estado === '?') { console.log('Checagem inconclusiva: não mudei nada.'); process.exit(0); }

const html = readFileSync(FILE, 'utf8');
const re = /<a data-ig-pessoal(?: hidden)? /;
if (!re.test(html)) { console.error('Não achei <a data-ig-pessoal ...> em ' + FILE); process.exit(1); }
const novo = html.replace(re, estado === 'ativo' ? '<a data-ig-pessoal ' : '<a data-ig-pessoal hidden ');
if (novo !== html) { writeFileSync(FILE, novo); console.log(estado === 'ativo' ? 'Link mostrado.' : 'Link escondido.'); }
else console.log('Nada a mudar.');
