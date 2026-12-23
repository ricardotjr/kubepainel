// Janela de criação (formulário ou YAML) e de edição de manifestos.
import { $, api, h, post } from './ui.js';
import { META, formFor, manifest, resolve, shape } from './forms.js';
import { toYAML } from './yaml.js';

const SUGGEST = {
  configmaps: 'v1', secrets: 'v1', services: 'v1', serviceaccounts: 'v1', deployments: 'apps/v1', storageclasses: 'storage.k8s.io/v1', ingressclasses: 'networking.k8s.io/v1',
  roles: 'rbac.authorization.k8s.io/v1', clusterroles: 'rbac.authorization.k8s.io/v1',
};
const CLUSTER_WIDE = new Set(['storageclasses', 'ingressclasses', 'clusterroles']);
let uid = 0;

/** Janela comum: protege o que foi digitado, valida no cluster e guarda em memória. Nunca grava no cluster. */
function dialog({ ctx, env, title, send, onDone }) {
  const dlg = $('#dlg'), body = h('div.dbody'), msg = h('div', { role: 'status' });
  let dirty = false, asked = null, askedAt = 0, busy = false;
  const say = (text, cls = 'error') => { msg.className = text ? cls : ''; msg.textContent = text; };
  /** Descartar algo pede um segundo clique. */
  const twice = (key, needed, text, run) => {
    if (needed && asked !== key) { asked = key; askedAt = Date.now(); say(text, 'note'); return; }
    if (needed && Date.now() - askedAt < 600) return; // um duplo clique não confirma
    asked = null; say(''); run();
  };
  const close = () => { if (!busy) twice('close', dirty, 'O que você digitou será perdido. Feche de novo para confirmar.', () => dlg.close()); };
  const check = h('button', { type: 'button', onclick: () => run(true) }, 'Validar');
  const go = h('button.primary', { type: 'button', onclick: () => run(false) }, 'Guardar alteração');
  async function run(validate) {
    if (busy) return;
    asked = null; say('');
    let request;
    try { request = send(validate); } catch (e) { say(e.message); return; }
    if (!request) return; // o navegador já apontou o campo com problema
    busy = true; check.disabled = go.disabled = true; body.inert = true;
    say('Validando no cluster…', 'note');
    try {
      const r = await request;
      if (validate) say(r.unchecked ? 'O namespace ainda está em memória. O cluster só vai conferir isto ao aplicar.' : 'O cluster aceitou. Nada foi gravado.', 'note okc');
      else { dirty = false; dlg.close(); onDone(r); }
    } catch (e) { say(e.message); }
    busy = false; check.disabled = go.disabled = false; body.inert = false;
  }
  dlg.replaceChildren(
    h('div.dhead', null, h('div', null, h('span.dim', null, 'Cluster: ', h('b', null, ctx.name), ' ', env), h('h2', null, title)), h('span.grow'), h('button', { type: 'button', ariaLabel: 'Fechar', onclick: close }, '✕')),
    body, msg,
    h('div.dfoot', null, h('span.dim', null, 'Só vai para o cluster quando você aplicar.'), h('span.grow'), check, go));
  dlg.oninput = () => { dirty = true; asked = null; };
  dlg.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) close(); } };
  dlg.oncancel = (e) => e.preventDefault();
  dlg.onclose = () => { if (!dlg.open) dlg.replaceChildren(); }; // não deixa senhas na página; o evento atrasa e a janela pode já ter reaberto
  if (!dlg.open) dlg.showModal();
  return { body, say, twice, touch: () => { dirty = true; } };
}
const yamlBox = (value) => h('textarea.yaml', { value, spellcheck: false, ariaLabel: 'YAML', autocapitalize: 'off' });

// ---------- editar ----------
export async function openEdit({ ctx, env, kind, ref, onDone }) {
  const { yaml, secretKeys } = await api('manifest', ref);
  yamlDialog({ ctx, env, op: 'replace', kind: kind.kind, ref, yaml, secretKeys, onDone });
}
/** Retoma uma alteração que já está em memória. */
export async function openPending({ item, env, onDone }) {
  const { yaml } = await api('pending/source', { id: item.id });
  const ref = { ctx: item.ctx.id, gv: item.gv, resource: item.resource, ns: item.ns, name: item.name };
  yamlDialog({ ctx: item.ctx, env, op: item.op, kind: item.kind, ref, yaml, replaces: item.id, secretKeys: item.op === 'replace' && item.gv === 'v1' && item.resource === 'secrets' ? [] : null, onDone });
}
function yamlDialog({ ctx, env, op, kind, ref, yaml, replaces, secretKeys, onDone }) {
  const box = yamlBox(yaml);
  const d = dialog({ ctx, env, title: `Editar ${kind} ${ref.name}`, onDone,
    send: (validate) => post('pending/add', { ...ref, op, kind, yaml: box.value, replaces, validate }) });
  if (replaces) d.body.append(h('p.note', null, 'Continuando a alteração que está em memória.'));
  if (secretKeys) d.body.append(h('p.note', null, 'Deixe "*** oculto ***" nas chaves que não vão mudar. Para trocar ou incluir um valor, escreva-o normalmente em um bloco stringData, por exemplo:', h('pre', null, `stringData:\n  ${secretKeys[0] ?? 'SENHA'}: "valor novo"`)));
  if (/argocd\.argoproj\.io\/tracking-id/.test(yaml)) d.body.append(h('p.note', null, 'Este componente é gerenciado pelo Argo CD, que pode desfazer a sua edição. Para valer de vez, mude também na origem (Git).'));
  d.body.append(box);
  box.focus(); box.setSelectionRange(0, 0); box.scrollTop = 0;
}

// ---------- campos: cada um devolve { el, get } ----------
function control(f, ctxLists) {
  let el;
  if (f.options) el = h('select', null, f.options.map((o) => (Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', { value: o }, o))));
  else if (f.type === 'area') el = h('textarea', { rows: 3, spellcheck: false });
  else el = h('input', { type: f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text', autocomplete: f.type === 'password' ? 'new-password' : 'off', spellcheck: false });
  if (f.min !== undefined) el.min = f.min;
  if (f.max !== undefined) el.max = f.max;
  if (f.step) el.step = f.step;
  if (f.ph) el.placeholder = f.ph;
  if (f.def !== undefined) el.value = f.def;
  if (f.suggest) el.setAttribute('list', ctxLists(f.suggest));
  return el;
}
/** Linhas com + e ✕. */
function rowsField(f, lists) {
  const box = h('div.rows'), rows = [];
  const add = (focus) => {
    const cells = f.cols.map((c) => [c, control(c, lists)]);
    for (const [c, el] of cells) el.ariaLabel = c.ph ?? c.k;
    const row = { cells };
    row.el = h('div.rowx', null, cells.map(([, el]) => el), h('button', { type: 'button', ariaLabel: 'Tirar linha', onclick: () => { rows.splice(rows.indexOf(row), 1); row.el.remove(); box.dispatchEvent(new Event('input', { bubbles: true })); } }, '✕'));
    rows.push(row); box.append(row.el);
    if (focus) cells[0][1].focus();
  };
  for (let i = 0; i < (f.start ?? 0); i++) add();
  return {
    el: h('div', null, box, h('button.add', { type: 'button', onclick: () => add(true) }, '+ Adicionar')),
    get: () => rows.map((r) => Object.fromEntries(r.cells.map(([c, el]) => [c.k, el.value]))),
    check: () => {
      if (f.req && !rows.length) add();
      rows.forEach((r, i) => {
        const filled = r.cells.some(([c, el]) => !c.options && el.value.trim());
        for (const [c, el] of r.cells) el.required = !!c.req && (filled || (f.req && i === 0));
      });
    },
  };
}
function curated(fields, lists) {
  const made = fields.map((f) => {
    const c = f.type === 'rows' ? rowsField(f, lists) : (() => { const el = control(f, lists); el.required = !!f.req; return { el, get: () => el.value }; })();
    const label = h('span', null, f.label, f.req && h('span.req', { title: 'obrigatório' }, ' *'));
    const inner = f.type === 'rows' ? h('div.field', { role: 'group', ariaLabel: f.label }, label, c.el) : h('label.field', null, label, c.el);
    return { f, ...c, wrap: h('fieldset.f', null, inner, f.hint && h('small.dim', null, f.hint)) };
  });
  const get = () => Object.fromEntries(made.map((m) => [m.f.k, m.get()]));
  const refresh = () => { const v = get(); for (const m of made) if (m.f.when) m.wrap.hidden = m.wrap.disabled = !m.f.when(v); };
  const groups = [...new Set(made.map((m) => m.f.group).filter(Boolean))];
  /** Campos soltos do grupo e, abaixo, os conjuntos com título próprio. */
  const inside = (list) => {
    const subs = [...new Set(list.map((m) => m.f.sub?.[0]).filter(Boolean))];
    return [h('div.fields2', null, list.filter((m) => !m.f.sub).map((m) => m.wrap)), ...subs.map((t) => {
      const own = list.filter((m) => m.f.sub?.[0] === t);
      return h('div.sub', { role: 'group', ariaLabel: t }, h('b', null, t), h('small.dim', null, own[0].f.sub[1]), h('div.fields2', null, own.map((m) => m.wrap)));
    })];
  };
  const el = h('div', { oninput: refresh, onchange: refresh }, h('div.fields2', null, made.filter((m) => !m.f.group).map((m) => m.wrap)),
    groups.map((g) => h('details.section', { open: true }, h('summary', null, g), inside(made.filter((m) => m.f.group === g)))));
  refresh();
  return { el, get, check: () => made.forEach((m) => { if (!m.wrap.disabled) m.check?.(); }) };
}

// ---------- campos a partir do esquema do cluster ----------
const readJSON = (text, name) => {
  let big = false, v;
  try { v = JSON.parse(text, (_, x) => { if (Number.isInteger(x) && !Number.isSafeInteger(x)) big = true; return x; }); } catch { throw new Error(`O campo ${name} precisa ser um JSON válido.`); }
  if (big) throw new Error(`O campo ${name} tem um número grande demais para o formulário. Preencha pela aba YAML.`);
  return v;
};
/** Inteiro exato: além de 2^53 o Number arredondaria. */
const whole = (v) => (Number.isSafeInteger(Number(v)) || !/^-?\d+$/.test(v) ? Number(v) : BigInt(v));
const empty = (v) => v === undefined || v === '';
function schemaField(name, raw, req, defs, lists) {
  const s = resolve(raw, defs), kind = shape(s);
  const title = () => [name, req && h('span.req', { title: 'obrigatório' }, ' *')];
  const hint = s.description && h('small.dim', { title: s.description }, s.description.length > 150 ? `${s.description.slice(0, 150)}…` : s.description);
  const ph = s.default !== undefined && typeof s.default !== 'object' ? `padrão: ${s.default}` : s.format === 'byte' ? 'em base64' : '';
  const simple = (f, get) => { const el = control({ ph, ...f }, lists); return { el: h('fieldset.f', null, h('label.field', null, h('span', null, title()), el), hint), get: () => (el.value === '' ? undefined : get(el.value)) }; };
  if (kind === 'object') {
    let inner = null;
    const slot = h('div.nest');
    const open = () => { if (!inner) { inner = schemaObject(s, defs, lists); slot.append(inner.el); } };
    const el = h('details.obj', { ontoggle: () => { if (el.open) open(); } }, h('summary', null, title()), hint, slot);
    if (req) { open(); el.open = true; }
    return { el, get: () => { const v = inner?.get(); return v && Object.keys(v).length ? v : req ? {} : undefined; } };
  }
  if (kind === 'enum') return simple({ options: [['', ph || '—'], ...s.enum.map((e) => [String(e), String(e)])] }, (v) => s.enum.find((e) => String(e) === v));
  if (kind === 'boolean') return simple({ options: [['', ph || '—'], ['true', 'sim'], ['false', 'não']] }, (v) => v === 'true');
  if (kind === 'integer' || kind === 'number') return simple({ type: 'number', step: kind === 'number' ? 'any' : undefined }, whole);
  if (kind === 'intOr') return simple({}, (v) => (/^-?\d+$/.test(v) ? whole(v) : v));
  if (kind === 'string') return simple(/^(data|value|script|content|body)$/i.test(name) ? { type: 'area' } : {}, String);
  if (kind === 'map') {
    const r = rowsField({ cols: [{ k: 'k', ph: 'nome' }, { k: 'v', ph: 'valor' }] }, lists);
    return { el: h('fieldset.f', null, h('div.field', null, h('span', null, title()), r.el), hint), get: () => { const l = r.get().filter((x) => x.k.trim()); return l.length ? Object.fromEntries(l.map((x) => [x.k.trim(), x.v])) : undefined; } };
  }
  if (kind === 'array') {
    const item = resolve(s.items ?? {}, defs), type = shape(item);
    if (['string', 'integer', 'number', 'intOr', 'enum'].includes(type)) {
      return simple({ type: 'area', ph: 'um por linha' }, (v) => { const l = v.split('\n').map((x) => x.trim()).filter(Boolean); return l.length ? l.map((x) => ((type === 'integer' || type === 'number' || (type === 'intOr' && /^\d+$/.test(x))) ? whole(x) : x)) : undefined; });
    }
    if (type === 'object') {
      const list = [], box = h('div');
      const add = () => {
        const o = schemaObject(item, defs, lists), row = { ...o };
        row.box = h('div.nest.card', null, o.el, h('button', { type: 'button', onclick: () => { list.splice(list.indexOf(row), 1); row.box.remove(); box.dispatchEvent(new Event('input', { bubbles: true })); } }, 'Tirar'));
        list.push(row); box.append(row.box);
      };
      return { el: h('fieldset.f', null, h('div.field', null, h('span', null, title()), box, h('button.add', { type: 'button', onclick: add }, '+ Adicionar')), hint), get: () => (list.length ? list.map((r) => r.get()) : undefined) };
    }
  }
  return simple({ type: 'area', ph: 'em JSON' }, (v) => readJSON(v, name));
}
function schemaObject(s, defs, lists, skip = []) {
  const req = new Set(s.required ?? []);
  const names = Object.keys(s.properties ?? {}).filter((n) => !skip.includes(n)).sort((a, b) => req.has(b) - req.has(a) || a.localeCompare(b));
  const made = names.map((n) => [n, schemaField(n, s.properties[n], req.has(n), defs, lists)]);
  return { el: h('div.fields2', null, made.map(([, m]) => m.el)), get: () => Object.fromEntries(made.map(([n, m]) => [n, m.get()]).filter(([, v]) => !empty(v))) };
}

// ---------- criar ----------
/** Cria um componente do tipo `k` no namespace `ns`, os que estão selecionados na tela. */
export function openCreate({ ctx, env, ns, kind: k, onDone }) {
  let form = null, mode = 'form', yamlTouched = false, seq = 0;
  const lists = new Map(), listBox = h('div');
  const name = h('input', { type: 'text', required: true, maxLength: 253, autocomplete: 'off', spellcheck: false, placeholder: 'minha-app' });
  const nsField = h('fieldset.f', { hidden: !k.namespaced }, h('label.field', null, h('span', null, 'Namespace'), h('input', { type: 'text', value: ns, readOnly: true })), h('small.dim', null, 'É o selecionado no topo da tela.'));
  const nameField = h('fieldset.f', null, h('label.field', null, h('span', null, 'Nome', h('span.req', null, ' *')), name));
  const slot = h('div'), box = yamlBox(''), meta = curated(META, () => '');
  const metaBox = h('details.section', null, h('summary', null, 'Labels e annotations'), meta.el);
  box.oninput = () => { yamlTouched = true; };
  const el = h('form.create', { onsubmit: (e) => e.preventDefault() },
    h('div.fields2.head', null, nameField, nsField), slot, metaBox);
  // Um campo com problema dentro de um grupo fechado precisa aparecer.
  el.addEventListener('invalid', (e) => { for (let d = e.target.closest('details'); d; d = d.parentElement.closest('details')) d.open = true; }, true);
  const tabs = h('div.tabs', null, h('button.on', { type: 'button', onclick: () => show('form') }, 'Formulário'), h('button', { type: 'button', onclick: () => show('yaml') }, 'YAML'));

  const fill = (dl, items) => dl.replaceChildren(...items.map((n) => h('option', { value: n })));
  const loadList = (key) => {
    const dl = lists.get(key), at = CLUSTER_WIDE.has(key) ? '' : ns;
    api('list', { ctx: ctx.id, gv: SUGGEST[key], resource: key, ns: at }).then((r) => fill(dl, r.rows.map((x) => x.name)), () => {}); // só sugestões
  };
  const useList = (key) => {
    if (!lists.has(key)) { const dl = h('datalist', { id: `dl-${key}-${++uid}` }); lists.set(key, dl); listBox.append(dl); loadList(key); }
    return lists.get(key).id;
  };
  const build = () => manifest(k, { name: name.value.trim(), ns, values: { ...(form?.body ? {} : form?.get()), ...meta.get() }, body: form?.body?.() });

  async function draw() {
    const mine = ++seq;
    form = null; yamlTouched = false;
    const own = formFor(k);
    if (own) { form = curated(own.fields, useList); slot.replaceChildren(form.el); return; }
    slot.replaceChildren(h('div.empty', null, 'Buscando os campos no cluster…'));
    try {
      const { root, defs } = await api('schema', { ctx: ctx.id, gv: k.gv, kind: k.kind });
      if (mine !== seq) return;
      const o = schemaObject(resolve(defs[root], defs), defs, useList, ['apiVersion', 'kind', 'metadata', 'status']);
      form = { ...o, body: o.get };
      slot.replaceChildren(o.el);
      const spec = [...o.el.children].find((x) => x.tagName === 'DETAILS' && x.firstChild.textContent.startsWith('spec'));
      if (spec) spec.open = true;
    } catch (e) {
      if (mine !== seq) return;
      slot.replaceChildren(h('div.empty', null, `Não consegui montar o formulário: ${e.message} Preencha pela aba YAML.`));
    }
  }
  function show(to) {
    if (to === mode) return;
    const swap = () => {
      if (to === 'yaml') { try { box.value = toYAML(build()); } catch (e) { d.say(e.message); return; } }
      yamlTouched = false; mode = to;
      [...tabs.children].forEach((b, i) => b.classList.toggle('on', (i === 1) === (to === 'yaml')));
      nameField.hidden = nameField.disabled = to === 'yaml'; slot.hidden = metaBox.hidden = to === 'yaml'; box.hidden = to !== 'yaml';
    };
    d.twice('form', to === 'form' && yamlTouched, 'Voltar ao formulário descarta o que você mudou no YAML. Clique de novo para confirmar.', swap);
  }
  const d = dialog({ ctx, env, title: `Criar ${k.kind}`, onDone,
    send: (validate) => {
      let yaml = box.value;
      if (mode === 'form') {
        form?.check?.(); meta.check();
        if (!el.reportValidity()) return null;
        if (!form) throw new Error('Preencha pela aba YAML.');
        yaml = toYAML(build());
      }
      return post('pending/add', { ctx: ctx.id, op: 'create', gv: k.gv, resource: k.resource, kind: k.kind, yaml, ns: k.namespaced ? ns : '', validate });
    } });
  box.hidden = true;
  d.body.append(tabs, el, box, listBox);
  draw();
  name.focus();
}
