import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, levelOf, parseFields, quote, term } from '../public/filter.js';

const entry = (text, extra = {}) => { const fields = parseFields(text); return { text, lower: text.toLowerCase(), fields, level: levelOf(text, fields), pod: 'api-1', container: 'app', ...extra }; };
const hit = (q, e) => compile(q).test(e);
const j = entry('{"level":"ERROR","http":{"status":503,"path":"/v1/users"},"msg":"falha ao salvar","dur":12.5}');

test('nível com nome estranho não derruba o filtro', () => {
  for (const l of ['constructor', '__proto__', 'toString']) { const e = entry(`{"level":"${l}","msg":"x"}`); assert.equal(typeof e.level, 'string', l); assert.equal(hit('level=error', e), false); }
});
test('campos JSON', () => {
  assert.equal(j.fields['http.status'], '503');
  for (const q of ['level=error', 'http.status>=500', 'status=503', 'status=500,503', 'path~^/v1', 'msg="falha ao salvar"', 'salvar', 'pod=api-1', 'dur<13', '-level=info', 'status!=200', 'status=*', 'foo!=1', 'level=error status>500 falha']) assert.ok(hit(q, j), q);
  for (const q of ['level=info', 'status<500', 'path!~users', '-salvar', 'foo=*', 'level=error status=200', 'foo>1']) assert.ok(!hit(q, j), q);
});
test('logfmt, klog e prefixo', () => {
  const l = entry('time=x level=warn msg="deu \\"ruim\\"" status=404');
  assert.equal(l.fields.msg, 'deu "ruim"');
  assert.ok(hit('level=warn status>=400', l));
  assert.equal(entry('E1223 10:00:00.1 1 a.go:1] "x" err="y"').level, 'error');
  assert.equal(entry('2026 INFO {"a":1}').fields.a, '1');
  assert.equal(entry('texto simples').fields, null);
  assert.equal(entry('{"level":50}').level, 'error');
  assert.ok(hit('level=error', entry('{"level":50}')));
});
test('regex ruim avisa, filtro incompleto não esconde nada', () => {
  assert.match(compile('a~[').error, /inválida/);
  assert.ok(hit('level=', j));
  assert.ok(hit('', j));
});
test('quote ida e volta', () => {
  for (const v of ['a b', 'a"b', 'a,b', 'a\\b', 'c:\\x y"']) {
    const e = entry(JSON.stringify({ k: v }));
    assert.ok(hit(`k=${quote(v)}`, e), v);
  }
});
test('campo com espaço ou símbolo no nome', () => {
  const e = entry(JSON.stringify({ 'clients cache size': 10, 'a:b"c': 'x y', '9z': 'ok' }));
  for (const [k, v] of Object.entries(e.fields)) {
    assert.ok(hit(term(k, '=', v), e), k);
    assert.ok(!hit(term(k, '!=', v), e), k);
  }
});
