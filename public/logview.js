import { $, api, h, key, store, toast } from './ui.js';
import { compile, getField, levelOf, parseFields, stripAnsi, term } from './filter.js';

const BUFFER = 20000; // linhas guardadas
const SHOWN = 2000; // linhas desenhadas

function clock(ts) {
  if (!ts) return '';
  const d = new Date(ts), t = d.toLocaleTimeString('pt-BR');
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${t}`;
}

export function logView(ref, root, { previous } = {}) {
  let entries = [], filter = compile(''), es, paused = false, pending = 0, total = 0, matched = 0, raw = store.get('logRaw', false), alive = true;
  const isPod = ref.resource === 'pods';
  const opt = (v, t) => h('option', { value: v }, t);

  const q = h('input.q', { type: 'search', placeholder: 'Filtro: level=error status>=500 path~users "texto livre"', ariaLabel: 'Filtrar logs', spellcheck: false, value: sessionStorage.getItem('kp:logQuery') ?? '' });
  const container = h('select', { ariaLabel: 'Container' }, opt('', 'Todos os containers'));
  const pod = h('select', { ariaLabel: 'Pod', hidden: isPod }, opt('', 'Todos os pods'));
  const tail = h('select', { ariaLabel: 'Quantidade inicial' }, opt(100, 'Últimas 100'), opt(500, 'Últimas 500'), opt(2000, 'Últimas 2.000'), opt(10000, 'Últimas 10.000'));
  const since = h('select', { ariaLabel: 'Período' }, opt('', 'Qualquer hora'), opt(300, 'Últimos 5 min'), opt(1800, 'Últimos 30 min'), opt(3600, 'Última 1 h'), opt(21600, 'Últimas 6 h'));
  tail.value = '500';
  const prev = h('input', { type: 'checkbox', checked: !!previous });
  const rawBox = h('input', { type: 'checkbox', checked: raw });
  const pause = h('button', { onclick: () => setPaused(!paused) }, 'Pausar');
  const log = h('div.log', { tabIndex: 0 });
  const fields = h('div.fields');
  const status = h('span'), notice = h('span.n'), ferr = h('div.error', { hidden: true });
  const help = h('div.tools', { hidden: true }, h('div', null,
    ...[['level=error,warn', 'um dos valores'], ['status>=500', 'comparação numérica'], ['path~^/api', 'expressão regular'], ['user.id=*', 'campo existe'], ['level!=info', 'diferente'], ['"tempo esgotado"', 'texto na linha'], ['-healthz', 'esconde quem contém']]
      .map(([a, b]) => h('div', null, h('span.mono', null, a), ` · ${b}`)),
    h('div.dim', null, 'Os termos se somam. Campos vêm de logs JSON ou chave=valor. pod e container também valem.')));

  root.append(
    h('div.tools', null, q, h('button', { onclick: () => { help.hidden = !help.hidden; } }, 'Ajuda')), help,
    h('div.tools', null, pod, container, tail, since, h('label', { title: 'Log do container antes do último restart' }, prev, 'Anterior'), h('label', { title: 'Mostrar a linha original' }, rawBox, 'Linha crua'),
      h('span.grow'), pause, h('button', { onclick: () => { entries = []; total = 0; redraw(); drawFields(); } }, 'Limpar'), h('button', { onclick: download }, 'Baixar')),
    ferr, h('div.logwrap', null, fields, log), h('div.status', null, status, notice));

  const passes = (e) => (!pod.value || e.pod === pod.value) && filter.test(e);
  const setStatus = () => {
    status.textContent = `${matched.toLocaleString('pt-BR')} de ${entries.length.toLocaleString('pt-BR')} linhas${paused && pending ? ` · ${pending.toLocaleString('pt-BR')} novas em espera` : ''}`;
  };
  function setPaused(v) {
    paused = v; pause.textContent = v ? 'Continuar' : 'Pausar'; pause.classList.toggle('on', v);
    if (!v) { pending = 0; redraw(); }
    setStatus();
  }
  function addTerm(term) {
    if (!q.value.includes(term)) q.value = `${q.value.trim()} ${term}`.trim();
    applyFilter();
  }
  function applyFilter() {
    sessionStorage.setItem('kp:logQuery', q.value); // some ao fechar a aba: o filtro pode ter um valor sensível vindo do log
    filter = compile(q.value);
    ferr.hidden = !filter.error; ferr.textContent = filter.error;
    redraw();
  }

  function line(e) {
    const f = e.fields;
    const msg = !raw && f && (f.msg ?? f.message ?? f.Message ?? f['@message']);
    const el = h(`div.ln${e.level ? `.lv-${e.level}` : ''}`, null,
      h('span.t', { title: e.ts }, e.time, ' '), !isPod && h('span.p', { title: `${e.pod} / ${e.container}` }, `${e.pod.split('-').slice(-1)[0]} `),
      h('span.m', null, msg || e.text));
    if (msg) {
      const rest = Object.entries(f).filter(([k]) => !/^(msg|message|@message|level|severity|ts|time|timestamp|@timestamp)$/i.test(k)).slice(0, 6);
      if (rest.length) el.append(h('span.t', null, `  ${rest.map(([k, v]) => `${k}=${v.length > 60 ? `${v.slice(0, 60)}…` : v}`).join(' ')}`));
    }
    el.onclick = () => {
      if (String(getSelection())) return; // está selecionando texto
      if (el.nextSibling?.classList.contains('exp')) return el.nextSibling.remove();
      const all = { ...(isPod ? {} : { pod: e.pod }), container: e.container, ...f };
      el.after(h('div.exp', null, h('div', null, h('span.t.dim', null, e.ts)),
        Object.entries(all).map(([k, v]) => h('div', null,
          h('button', { title: 'Mostrar só este valor', onclick: () => addTerm(term(k, '=', v)) }, '+'),
          h('button', { title: 'Esconder este valor', onclick: () => addTerm(term(k, '!=', v)) }, '−'),
          h('b', null, k), h('span', null, v))),
        h('div', null, h('span.dim', null, e.text))));
    };
    return el;
  }

  const bottom = () => { log.scrollTop = log.scrollHeight; };
  const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  function trim() { while (log.childElementCount > SHOWN) log.firstChild.remove(); }
  function redraw() {
    const ok = entries.filter(passes);
    matched = ok.length;
    log.replaceChildren(...ok.slice(-SHOWN).map(line));
    if (!ok.length) log.append(h('div.empty', null, entries.length ? 'Nenhuma linha passa no filtro.' : 'Esperando linhas de log…'));
    bottom(); setStatus();
  }

  function onLines(rows) {
    const add = rows.map(([ts, p, c, t]) => {
      const text = stripAnsi(t), f = parseFields(text);
      return { ts, time: clock(ts), pod: p, container: c, text, lower: text.toLowerCase(), fields: f, level: levelOf(text, f) };
    });
    // A carga inicial mistura vários pods; ordena enquanto as linhas são antigas.
    const last = entries.at(-1)?.ts ?? '';
    const disorder = add.some((e, i) => e.ts < (i ? add[i - 1].ts : last));
    entries.push(...add);
    if (disorder) entries.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    const over = entries.length > BUFFER;
    if (over) entries.splice(0, entries.length - BUFFER);
    if (paused) { pending += add.length; setStatus(); return; }
    if (disorder || over || !matched) {
      const stick = atBottom() || !matched, top = log.scrollTop;
      if (disorder || !matched) { redraw(); if (!stick) log.scrollTop = top; return; }
      matched = entries.filter(passes).length;
    }
    const ok = add.filter(passes);
    if (!over) matched += ok.length;
    if (ok.length) {
      const stick = atBottom();
      log.append(...ok.slice(-SHOWN).map(line));
      if (stick) { trim(); bottom(); } else if (log.childElementCount > SHOWN * 2) trim();
    }
    setStatus();
  }

  function drawFields() {
    const open = new Set([...fields.querySelectorAll('details[open]')].map((d) => d.dataset.k));
    const map = new Map();
    for (const e of entries.slice(-3000)) {
      for (const [k, v] of Object.entries({ level: e.level || undefined, ...e.fields })) {
        if (v === undefined) continue;
        if (!map.has(k)) map.set(k, new Map());
        const m = map.get(k);
        if (m.size < 500 || m.has(v)) m.set(v, (m.get(v) ?? 0) + 1);
      }
    }
    const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
    const list = [...map].map(([k, m]) => [k, m, sum(m)]).sort((a, b) => (b[0] === 'level') - (a[0] === 'level') || b[2] - a[2] || a[0].localeCompare(b[0])).slice(0, 60);
    fields.replaceChildren(h('div.dim', null, list.length ? 'Campos encontrados' : 'Nenhum campo ainda. Linhas em texto puro aceitam busca livre.'), ...list.map(([k, m]) => {
      const d = h('details', { open: open.has(k) }, h('summary', { title: k }, k),
        [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v, n]) => h('button', { title: `Filtrar ${k}=${v}`, onclick: () => addTerm(term(k, '=', v)) }, h('span', null, v || '(vazio)'), h('span.dim', null, String(n)))));
      d.dataset.k = k;
      return d;
    }));
  }

  function download() {
    const ok = entries.filter(passes);
    if (!ok.length) return toast('Não há linhas para baixar');
    const url = URL.createObjectURL(new Blob([ok.map((e) => `${e.ts} ${e.pod}/${e.container} ${e.text}\n`).join('')], { type: 'text/plain' }));
    h('a', { href: url, download: `${ref.name}.log` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  const fill = (sel, first, values) => {
    const v = sel.value;
    sel.replaceChildren(opt('', first), ...values.map((x) => opt(x, x)));
    sel.value = values.includes(v) ? v : '';
  };
  function connect() {
    es?.close();
    entries = []; total = 0; pending = 0; notice.textContent = '';
    redraw(); drawFields();
    const p = new URLSearchParams({ key: key(), ctx: ref.ctx, gv: ref.gv, resource: ref.resource, ns: ref.ns, name: ref.name, container: container.value, tail: tail.value, since: since.value, previous: prev.checked ? '1' : '' });
    const mine = es = new EventSource(`/api/logs?${p}`);
    const on = (ev, fn) => mine.addEventListener(ev, (m) => { if (alive && es === mine) fn(JSON.parse(m.data)); });
    on('lines', onLines);
    on('info', (i) => {
      if (!container.value) fill(container, 'Todos os containers', i.containers);
      const before = pod.value;
      fill(pod, `Todos os pods (${i.pods.length})`, i.pods);
      if (before !== pod.value) redraw();
      if (!i.pods.length) notice.textContent = 'Nenhum pod encontrado para este recurso.';
      else if (prev.checked && !i.streams) notice.textContent = 'Não há log anterior: nenhum container reiniciou.';
    });
    on('notice', (m) => { notice.textContent = m; notice.title = m; });
    on('fatal', (m) => { mine.close(); notice.textContent = m; notice.title = m; });
    // Sem reconexão automática: ela repetiria as linhas já mostradas.
    mine.onerror = () => { if (es === mine && mine.readyState !== EventSource.CLOSED) { mine.close(); notice.replaceChildren('Conexão perdida. ', h('button', { onclick: connect }, 'Reconectar')); } };
  }

  let deb;
  q.oninput = () => { clearTimeout(deb); deb = setTimeout(applyFilter, 150); };
  pod.onchange = redraw;
  for (const s of [container, tail, since, prev]) s.onchange = connect;
  rawBox.onchange = () => { raw = rawBox.checked; store.set('logRaw', raw); redraw(); };
  const ft = setInterval(() => { if (!paused && !fields.matches(':hover')) drawFields(); }, 2000);
  filter = compile(q.value);
  connect();
  return () => { alive = false; es?.close(); clearInterval(ft); clearTimeout(deb); };
}
