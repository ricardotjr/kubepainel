// Janela de criação (formulário ou YAML) e de edição de manifestos.
import { $, api, h, post } from './ui.js';
import { apiGroup, customKinds, isCustom, keyOf, nativeGroups } from './groups.js';
import { formFor, manifest, resolve, shape } from './forms.js';
import { toYAML } from './yaml.js';

const SUGGEST = {
  configmaps: 'v1', secrets: 'v1', services: 'v1', serviceaccounts: 'v1', deployments: 'apps/v1', storageclasses: 'storage.k8s.io/v1', ingressclasses: 'networking.k8s.io/v1',
  roles: 'rbac.authorization.k8s.io/v1', clusterroles: 'rbac.authorization.k8s.io/v1',
};
const CLUSTER_WIDE = new Set(['storageclasses', 'ingressclasses', 'clusterroles']);
let uid = 0;

/** Janela comum: guarda contra perda do que foi digitado, valida e grava. */
function dialog({ ctx, env, title, action, send, onDone }) {
  const dlg = $('#dlg'), body = h('div.dbody'), msg = h('div', { role: 'status' });
  let dirty = false, asked = null, busy = false;
  const say = (text, cls = 'error') => { msg.className = text ? cls : ''; msg.textContent = text; };
  /** Descartar algo pede um segundo clique. */
  const twice = (key, needed, text, run) => {
    if (needed && asked !== key) { asked = key; say(text, 'note'); return; }
    asked = null; say(''); run();
  };
  const close = () => { if (!busy) twice('close', dirty, 'O que você digitou será perdido. Feche de novo para confirmar.', () => dlg.close()); };
  const sure = ctx.env === 'prod' && h('input', { type: 'checkbox' });
  const check = h('button', { type: 'button', onclick: () => run(true) }, 'Validar');
  const go = h('button.primary', { type: 'button', onclick: () => run(false) }, action);
  async function run(dryRun) {
    if (busy) return;
    asked = null; say('');
    if (!dryRun && sure && !sure.checked) { say('Este cluster é de produção. Marque a confirmação ao lado do botão.'); sure.focus(); return; }
    let request;
    try { request = send(dryRun); } catch (e) { say(e.message); return; }
    if (!request) return; // o navegador já apontou o campo com problema
    busy = true; check.disabled = go.disabled = true; body.inert = true;
    say(dryRun ? 'Validando no cluster…' : 'Enviando…', 'note');
    try {
      const r = await request;
      if (dryRun) say('O cluster aceitou. Nada foi gravado ainda.', 'note okc');
      else { dirty = false; dlg.close(); onDone(r); }
    } catch (e) { say(e.message); }
    busy = false; check.disabled = go.disabled = false; body.inert = false;
  }
  dlg.replaceChildren(
    h('div.dhead', null, h('div', null, h('span.dim', null, 'Cluster: ', h('b', null, ctx.name), ' ', env), h('h2', null, title)), h('span.grow'), h('button', { type: 'button', ariaLabel: 'Fechar', onclick: close }, '✕')),
    body, msg,
    h('div.dfoot', null, sure && h('label', null, sure, 'Confirmo a gravação em produção'), h('span.grow'), check, go));
  dlg.oninput = (e) => { if (e.target !== sure) { dirty = true; asked = null; } };
  dlg.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  dlg.oncancel = (e) => e.preventDefault();
  dlg.onclose = () => dlg.replaceChildren(); // não deixa senhas na página
  if (!dlg.open) dlg.showModal();
  return { body, say, twice, touch: () => { dirty = true; } };
}
const yamlBox = (value) => h('textarea.yaml', { value, spellcheck: false, ariaLabel: 'YAML', autocapitalize: 'off' });

// ---------- editar ----------
export async function openEdit({ ctx, env, kind, ref, onDone }) {
  const { yaml, secretKeys } = await api('manifest', ref);
  const box = yamlBox(yaml);
  const d = dialog({ ctx, env, title: `Editar ${kind.kind} ${ref.name}`, action: 'Salvar', onDone,
    send: (dryRun) => post('replace', { ...ref, kind: kind.kind, yaml: box.value, dryRun }) });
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
  const more = made.filter((m) => m.f.more);
  const el = h('div.fields2', { oninput: refresh, onchange: refresh }, made.filter((m) => !m.f.more).map((m) => m.wrap),
    more.length > 0 && h('details.moreopts', null, h('summary', null, 'Mais opções'), h('div.fields2', null, more.map((m) => m.wrap))));
  refresh();
  return { el, get, check: () => made.forEach((m) => { if (!m.wrap.disabled) m.check?.(); }) };
}

// ---------- campos a partir do esquema do cluster ----------
const readJSON = (text, name) => { try { return JSON.parse(text); } catch { throw new Error(`O campo ${name} precisa ser um JSON válido.`); } };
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
  if (kind === 'integer' || kind === 'number') return simple({ type: 'number', step: kind === 'number' ? 'any' : undefined }, Number);
  if (kind === 'intOr') return simple({}, (v) => (/^-?\d+$/.test(v) ? Number(v) : v));
  if (kind === 'string') return simple(/^(data|value|script|content|body)$/i.test(name) ? { type: 'area' } : {}, String);
  if (kind === 'map') {
    const r = rowsField({ cols: [{ k: 'k', ph: 'nome' }, { k: 'v', ph: 'valor' }] }, lists);
    return { el: h('fieldset.f', null, h('div.field', null, h('span', null, title()), r.el), hint), get: () => { const l = r.get().filter((x) => x.k.trim()); return l.length ? Object.fromEntries(l.map((x) => [x.k.trim(), x.v])) : undefined; } };
  }
  if (kind === 'array') {
    const item = resolve(s.items ?? {}, defs), type = shape(item);
    if (['string', 'integer', 'number', 'intOr', 'enum'].includes(type)) {
      return simple({ type: 'area', ph: 'um por linha' }, (v) => { const l = v.split('\n').map((x) => x.trim()).filter(Boolean); return l.length ? l.map((x) => ((type === 'integer' || type === 'number' || (type === 'intOr' && /^\d+$/.test(x))) ? Number(x) : x)) : undefined; });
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
export function openCreate({ ctx, env, ns, kinds, kind, namespaces, onDone }) {
  const can = kinds.filter((k) => k.create);
  let k = can.includes(kind) ? kind : null, form = null, mode = 'form', yamlTouched = false, seq = 0;
  const lists = new Map(), listBox = h('div');
  const opt = (x) => h('option', { value: `${keyOf(x)} ${x.gv}`, selected: x === k }, isCustom(x) ? `${x.kind} (${apiGroup(x)})` : x.kind);
  const custom = customKinds(can);
  const kindSel = h('select', { required: true }, h('option', { value: '' }, 'Escolha…'),
    nativeGroups(can).map((g) => h('optgroup', { label: g.title }, g.items.map(opt))),
    h('optgroup', { label: 'Definição e tipos de CRD' }, can.filter((x) => x.kind === 'CustomResourceDefinition').map(opt), custom.map(opt)));
  const name = h('input', { type: 'text', required: true, maxLength: 253, autocomplete: 'off', spellcheck: false, placeholder: 'minha-app' });
  const nsInput = h('input', { type: 'text', required: true, value: ns || ctx.namespace || 'default', autocomplete: 'off', spellcheck: false });
  nsInput.setAttribute('list', 'dl-ns');
  const nsField = h('fieldset.f', null, h('label.field', null, h('span', null, 'Namespace', h('span.req', null, ' *')), nsInput));
  const nameField = h('fieldset.f', null, h('label.field', null, h('span', null, 'Nome', h('span.req', null, ' *')), name));
  const slot = h('div'), box = yamlBox('');
  box.oninput = () => { yamlTouched = true; };
  const el = h('form.create', { onsubmit: (e) => e.preventDefault() },
    h('div.fields2.head', null, h('fieldset.f', null, h('label.field', null, h('span', null, 'Componente'), kindSel)), nsField, nameField), slot);
  // Um campo com problema dentro de "Mais opções" precisa aparecer.
  el.addEventListener('invalid', (e) => { for (let d = e.target.closest('details'); d; d = d.parentElement.closest('details')) d.open = true; }, true);
  const tabs = h('div.tabs', null, h('button.on', { type: 'button', onclick: () => show('form') }, 'Formulário'), h('button', { type: 'button', onclick: () => show('yaml') }, 'YAML'));

  const fill = (dl, items) => dl.replaceChildren(...items.map((n) => h('option', { value: n })));
  const loadList = (key) => {
    const dl = lists.get(key), at = CLUSTER_WIDE.has(key) ? '' : nsInput.value.trim();
    if (!at && !CLUSTER_WIDE.has(key)) return;
    api('list', { ctx: ctx.id, gv: SUGGEST[key], resource: key, ns: at }).then((r) => fill(dl, r.rows.map((x) => x.name)), () => {}); // só sugestões
  };
  const useList = (key) => {
    if (!lists.has(key)) { const dl = h('datalist', { id: `dl-${key}-${++uid}` }); lists.set(key, dl); listBox.append(dl); loadList(key); }
    return lists.get(key).id;
  };
  nsInput.onchange = () => { for (const key of lists.keys()) if (!CLUSTER_WIDE.has(key)) loadList(key); };
  const build = () => manifest(k, { name: name.value.trim(), ns: nsInput.value.trim(), values: form?.body ? {} : form?.get(), body: form?.body?.() });

  async function draw() {
    const mine = ++seq;
    form = null; yamlTouched = false;
    nsField.hidden = nsField.disabled = !!k && !k.namespaced;
    if (!k) { slot.replaceChildren(h('div.empty', null, 'Escolha o componente que você quer criar.')); return; }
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
      if (to === 'yaml') { try { box.value = k ? toYAML(build()) : ''; } catch (e) { d.say(e.message); return; } }
      yamlTouched = false; mode = to;
      [...tabs.children].forEach((b, i) => b.classList.toggle('on', (i === 1) === (to === 'yaml')));
      nameField.hidden = nameField.disabled = to === 'yaml'; slot.hidden = to === 'yaml'; box.hidden = to !== 'yaml';
      kindSel.disabled = to === 'yaml';
    };
    d.twice('form', to === 'form' && yamlTouched, 'Voltar ao formulário descarta o que você mudou no YAML. Clique de novo para confirmar.', swap);
  }
  kindSel.onchange = () => { k = can.find((x) => `${keyOf(x)} ${x.gv}` === kindSel.value) ?? null; draw(); };
  const d = dialog({ ctx, env, title: 'Criar componente', action: 'Criar', onDone,
    send: (dryRun) => {
      let yaml = box.value;
      if (mode === 'form') {
        form?.check?.();
        if (!el.reportValidity()) return null;
        if (!form) throw new Error('Preencha pela aba YAML.');
        yaml = toYAML(build());
      } else if (!nsInput.disabled && !nsInput.reportValidity()) return null;
      return post('create', { ctx: ctx.id, yaml, ns: nsInput.disabled ? '' : nsInput.value.trim(), dryRun });
    } });
  box.hidden = true;
  d.body.append(tabs, el, box, listBox, h('datalist', { id: 'dl-ns' }, namespaces.map((n) => h('option', { value: n }))));
  draw();
  (k ? name : kindSel).focus();
}
