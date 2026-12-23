import test from 'node:test';
import assert from 'node:assert/strict';
import { changelog, parseCommit } from '../.github/changelog.mjs';

const c = (subject, body = '', extra = {}) => ({ hash: 'abcdef1234', date: '2026-01-02T10:00:00-03:00', subject, body, files: ['lib/a.mjs', 'public/b.js', 'public/c.js'], ...extra });

test('commits viram seções com detalhes, partes e links', () => {
  const commits = [c('feat(logs): filtra por campo', '- aceita JSON\n- aceita\n  chave=valor'), c('fix: corrige a lista', 'Primeira linha\nquebrada.\n\nCo-Authored-By: X <x@y.z>'), c('mexe em algo')].map((x) => parseCommit(x));
  const md = changelog({ version: '1.2.0', previous: 'v1.1.0', repo: 'eu/app', commits, files: [['lib/a.mjs', 10, 2]] });
  assert.match(md, /## Novidades\n\n- \*\*Logs: filtra por campo\*\* \(\[`abcdef1`\]\(https:\/\/github\.com\/eu\/app\/commit\/abcdef1234\)\)\n {2}- aceita JSON\n {2}- aceita chave=valor\n {2}- _Partes: servidor, tela_\n/);
  assert.match(md, /## Correções\n\n- \*\*Corrige a lista\*\* .*\n {2}- Primeira linha quebrada\.\n {2}- _Partes/);
  assert.match(md, /## Outras mudanças\n\n- \*\*Mexe em algo\*\*/);
  assert.match(md, /Mudanças desde a v1\.1\.0\./); assert.match(md, /\*\*3 mudanças\*\* em 02\/01\/2026/);
  assert.match(md, /compare\/v1\.1\.0\.\.\.v1\.2\.0/); assert.match(md, /download\/v1\.2\.0\/kubepainel_1\.2\.0_amd64\.deb/);
  assert.doesNotMatch(md, /Co-Authored|x@y\.z/);
});
test('mudança que quebra compatibilidade vem primeiro e uma vez só', () => {
  const md = changelog({ version: '2.0.0', commits: [c('feat: comum'), c('feat!: troca a porta')].map((x) => parseCommit(x)) });
  assert.ok(md.indexOf('Exige atenção') < md.indexOf('## Novidades')); assert.equal(md.split('Troca a porta').length, 2);
});
test('texto do commit não vira HTML nem notifica pessoas', () => {
  const md = changelog({ version: '1.0.0', commits: [parseCommit(c('fix: usa <nome> e @fulano', '- `<ok>` fica'))] });
  assert.match(md, /Usa &lt;nome> e @<!-- -->fulano/); assert.match(md, /- `<ok>` fica/);
});
test('detalhes guardados completam commit sem descrição', () => {
  const x = parseCommit(c('fix: a'), { abcdef1: { tipo: 'sec', itens: ['um', 'dois'] } });
  assert.equal(x.type, 'sec'); assert.equal(x.body, '- um\n- dois');
});
test('changelog enorme é cortado no limite do GitHub', () => {
  const md = changelog({ version: '1.0.0', repo: 'eu/app', commits: Array.from({ length: 900 }, () => parseCommit(c('feat: x', `- ${'y'.repeat(200)}`))) });
  assert.ok(md.length < 125_000); assert.match(md, /Texto cortado/); assert.match(md, /commits da v1\.0\.0/);
});
