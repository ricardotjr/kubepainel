// Nota de alterações em memória: aplicar, reverter e ver o que vai mudar.
import { $, api, h, post, toast } from './ui.js';
import { changes } from './diff.js';
import { openPending } from './editor.js';

let items = [], opts = null, busy = false;
const plural = (n) => (n === 1 ? '1 alteração' : `${n} alterações`);
const here = () => items.filter((i) => i.ctx.id === opts.current());
const label = (i) => `${i.kind}/${i.name}`;

/** current(): id do contexto na tela; envTag(env); short(nome); onApplied([{ item, result }]). */
export function setupPending(o) {
  opts = o;
  addEventListener('focus', () => refreshPending()); // outra aba pode ter mudado
  return refreshPending();
}
export async function refreshPending() {
  try { items = await api('pending'); } catch { return; } // servidor fora: os outros avisos já dizem
  draw();
}
export const pendingFor = (ref) => items.find((i) => i.op === 'replace' && i.ctx.id === ref.ctx && i.gv === ref.gv && i.resource === ref.resource && i.ns === ref.ns && i.name === ref.name);

/** Botão que só age no segundo clique. */
function armed(text, ask, run) {
  let on = false, t;
  const b = h('button', { type: 'button', onclick: () => {
    clearTimeout(t);
    if (on) { on = false; b.textContent = text; run(); return; }
    on = true; b.textContent = ask;
    t = setTimeout(() => { on = false; b.textContent = text; }, 5000);
  } }, text);
  return b;
}

export function draw() {
  const bar = $('#pend'), mine = here(), others = items.length - mine.length;
  bar.hidden = !items.length;
  if (!items.length) { bar.replaceChildren(); return; }
  const failed = mine.filter((i) => i.error).length;
  const text = mine.length ? [h('b', null, `${plural(mine.length)} em memória`), ` neste cluster, ainda não ${mine.length === 1 ? 'aplicada' : 'aplicadas'}.`, failed > 0 && h('span.bad', null, ` ${failed} com erro.`), others > 0 && ` Mais ${others} em outros clusters.`]
    : [h('b', null, `${plural(others)} em memória`), ' em outros clusters.'];
  bar.replaceChildren(h('span', null, text), h('span.grow'), h('button', { type: 'button', onclick: () => details() }, 'Detalhes'),
    ...(mine.length ? [armed('Reverter', mine.length === 1 ? 'Confirmar: descartar' : `Confirmar: descartar ${mine.length}`, () => discard(mine)),
      h('button.primary', { type: 'button', disabled: busy, onclick: () => apply(mine) }, busy ? 'Aplicando…' : 'Aplicar')] : []));
}

async function discard(list) {
  for (const i of list) await post('pending/discard', { id: i.id }).catch((e) => toast(e.message));
  await refreshPending();
  toast(list.length === 1 ? 'Alteração descartada. O cluster não mudou.' : 'Alterações descartadas. O cluster não mudou.');
  if ($('#dlg').open) details();
}

/** Aplica na ordem em que foram guardadas e para no primeiro erro, porque a próxima pode depender dela. */
async function apply(list, sure) {
  if (busy) return;
  if (!sure && list.some((i) => i.ctx.env === 'prod')) { details('Este cluster é de produção. Confira o que vai mudar e marque a confirmação para aplicar.'); return; }
  busy = true; draw();
  const inDialog = $('#dlg').open;
  if (inDialog) $('#dlg .dbody').inert = true;
  const done = [];
  let error = null;
  for (const item of list) {
    try { done.push({ item, result: await post('pending/apply', { id: item.id }) }); } catch (e) { error = `${label(item)}: ${e.message}`; break; }
  }
  busy = false;
  await refreshPending();
  if (done.length) {
    toast(`Aplicado: ${done.map((d) => label(d.item)).join(', ')}`);
    opts.onApplied(done);
  }
  if (error) details(`${error}${list.length > 1 ? `\n${done.length} de ${list.length} aplicadas. As demais continuam em memória.` : ''}`);
  else if (inDialog) details();
}

/** Janela com cada alteração e a diferença entre o cluster e o que está em memória. */
export async function details(message = '') {
  const dlg = $('#dlg');
  await refreshPending();
  if (!items.length) { if (dlg.open) dlg.close(); return; }
  const mine = here(), list = [...mine, ...items.filter((i) => !mine.includes(i))];
  const msg = h('div', { role: 'status' });
  const say = (text) => { msg.className = text ? 'error' : ''; msg.textContent = text; };
  const prod = list.some((i) => i.ctx.env === 'prod') && h('input', { type: 'checkbox' });
  const go = (chosen) => {
    if (prod && !prod.checked && chosen.some((i) => i.ctx.env === 'prod')) { say('Marque a confirmação de produção, embaixo, para aplicar.'); prod.focus(); return; }
    say(''); apply(chosen, true);
  };
  const card = (i) => {
    const diff = h('div.diff', null, h('div.empty', null, 'Carregando…'));
    api('pending/detail', { id: i.id }).then(({ before, after }) => diff.replaceChildren(...changes(before, after).map(([s, l]) => (s === '…'
      ? h('div.skip', null, `${l} linha${l === 1 ? ' igual' : 's iguais'}`) : h(s === '+' ? 'div.plus' : s === '-' ? 'div.minus' : 'div', null, `${s} ${l}`)))), (e) => diff.replaceChildren(h('div.error', null, e.message)));
    return h('section.change', null,
      h('div.chead', null, h('div', null, h('b', null, `${i.op === 'create' ? 'Criar' : 'Alterar'} ${i.kind} ${i.name}`), h('div.dim', null, i.ns ? `${i.ns} · ` : '', opts.short(i.ctx.name), ' ', opts.envTag(i.ctx.env))), h('span.grow'),
        h('button', { type: 'button', onclick: () => edit(i) }, 'Editar'), armed('Reverter', 'Confirmar: descartar', () => discard([i])), h('button.primary', { type: 'button', onclick: () => go([i]) }, 'Aplicar')),
      i.unchecked && h('p.note', null, 'O namespace também está em memória, então o cluster só vai conferir esta alteração ao aplicar.'),
      i.error && h('div.error', null, `A última tentativa falhou: ${i.error}`), diff);
  };
  dlg.replaceChildren(
    h('div.dhead', null, h('div', null, h('span.dim', null, 'Ainda não aplicadas no cluster'), h('h2', null, `${plural(items.length)} em memória`)), h('span.grow'), h('button', { type: 'button', ariaLabel: 'Fechar', onclick: () => { if (!busy) dlg.close(); } }, '✕')),
    h('div.dbody', null, list.map(card)), msg,
    h('div.dfoot', null, prod && h('label', null, prod, 'Confirmo aplicar em produção'), h('span.grow'), mine.length > 1 && h('button.primary', { type: 'button', onclick: () => go(mine) }, `Aplicar as ${mine.length} deste cluster`)));
  dlg.oninput = null; dlg.oncancel = (e) => { if (busy) e.preventDefault(); }; dlg.onkeydown = null;
  dlg.onclose = () => { if (!dlg.open) dlg.replaceChildren(); };
  if (!dlg.open) dlg.showModal();
  say(message);
}
async function edit(item) {
  try { await openPending({ item, env: opts.envTag(item.ctx.env), onDone: opts.onKept }); } catch (e) { toast(e.message); }
}
