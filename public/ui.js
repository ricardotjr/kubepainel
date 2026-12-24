// A chave chega no link (#key=…) e fica só neste navegador, nesta porta. Sai do endereço para não ir parar em prints e favoritos.
async function takeKey() {
  const given = new URLSearchParams(location.hash.slice(1)), fresh = given.get('key');
  if (fresh === null) return false;
  given.delete('key');
  history.replaceState(null, '', `${location.pathname}${given.size ? `#${given}` : ''}`);
  if (fresh === localStorage.getItem('kp:key')) return false;
  // Um site pode abrir este endereço com uma chave inventada: ela só entra no lugar da boa se o painel a reconhecer.
  if (!await fetch('/api/kubectl', { headers: { 'X-Kubepainel': fresh } }).then((r) => r.ok, () => false)) return false;
  localStorage.setItem('kp:key', fresh);
  return true;
}
await takeKey();
// Servidor reiniciado com a página aberta: o link novo só muda o trecho depois do #, e o navegador não recarrega sozinho.
addEventListener('hashchange', async () => { if (await takeKey()) location.reload(); });
export const key = () => localStorage.getItem('kp:key') ?? '';

export const $ = (s, r = document) => r.querySelector(s);

/** h('div.cls', {props}, ...filhos): texto sempre entra como texto, nunca como HTML. */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null) continue;
    if (k in el) el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

export async function api(path, params = {}, signal) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null));
  return read(await fetch(`/api/${path}?${q}`, { signal, headers: { 'X-Kubepainel': key() } }).catch(offline));
}
export async function post(path, body, signal) {
  return read(await fetch(`/api/${path}`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-Kubepainel': key() }, body: JSON.stringify(body) }).catch(offline));
}
function offline(e) {
  if (e.name === 'AbortError') throw e;
  throw new Error('O kubepainel não está respondendo. Ele ainda está rodando no terminal?');
}
async function read(r) {
  const d = await r.json();
  if (!r.ok) throw Object.assign(new Error(d.error || `Erro ${r.status}`), { status: r.status });
  return d;
}

let toastTimer;
export function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
export const copy = (text) => navigator.clipboard.writeText(text).then(() => toast('Copiado'), () => toast('O navegador bloqueou a cópia'));

export const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`kp:${k}`)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(`kp:${k}`, JSON.stringify(v)); },
};

export function age(ts) {
  const s = Math.max(0, (Date.now() - Date.parse(ts)) / 1000);
  if (Number.isNaN(s)) return '';
  if (s < 120) return `${Math.floor(s)}s`;
  if (s < 7200) return `${Math.floor(s / 60)}m`;
  if (s < 172800) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

let opened = null; // a lista que está na tela
/** Lista com busca, navegável por teclado. Abre no item com `current`, que também leva a marca ✓. Devolve como desenhar de novo, que não faz nada se outra lista já tomou o lugar. */
export function picker(anchor, { placeholder, items, onPick, free }) {
  const pop = $('#pop'), input = $('input', pop), box = $('[role=listbox]', pop);
  const r = anchor.getBoundingClientRect(), me = opened = {}, above = r.top > innerHeight - r.bottom && innerHeight - r.bottom < 360; // perto do rodapé, abre para cima
  pop.style.top = above ? 'auto' : `${r.bottom + 4}px`; pop.style.bottom = above ? `${innerHeight - r.top + 4}px` : 'auto';
  input.value = ''; input.placeholder = placeholder;
  let cur = 0, shown = [], moved = false;
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items().filter((i) => words.every((w) => i.search.toLowerCase().includes(w)));
    if (free && input.value.trim() && !shown.some((i) => i.value === input.value.trim())) shown.push({ value: input.value.trim(), label: `Usar "${input.value.trim()}"`, search: '' });
    // Até a pessoa navegar ou buscar, o destaque segue o item atual, mesmo se a lista for recarregada.
    if (!moved && !words.length) cur = shown.findIndex((i) => i.current);
    cur = Math.max(0, Math.min(cur, shown.length - 1));
    box.replaceChildren(...shown.map((i, n) => h(`div.opt${n === cur ? '.cur' : ''}`, { role: 'option', ariaSelected: String(!!i.current), onclick: () => pick(i) }, h('span', null, i.label), i.current && h('span.good', { title: 'Selecionado agora' }, '✓'), i.extra?.(draw))));
    if (!shown.length) box.append(h('div.empty', null, 'Nada encontrado'));
    $('.cur', box)?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { pop.hidden = true; document.removeEventListener('mousedown', outside); };
  const pick = (i) => { close(); onPick(i.value); };
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  input.oninput = () => { cur = 0; moved = false; draw(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') cur++; else if (e.key === 'ArrowUp') cur--;
    else if (e.key === 'Enter') { if (shown[cur]) pick(shown[cur]); return; }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); anchor.focus(); return; } else return;
    moved = true; e.preventDefault(); draw();
  };
  pop.hidden = false; pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`; draw(); input.focus();
  setTimeout(() => document.addEventListener('mousedown', outside));
  return () => { if (me === opened && !pop.hidden) draw(); };
}
