import test from 'node:test';
import assert from 'node:assert/strict';
import { brief, dossier, hideFields, namesSecret, redact } from '../public/brief.js';

const clean = (t) => redact(t).text;
test('credenciais de vários formatos não passam', () => {
  const secrets = {
    'password=hunter2': 'hunter2', 'DB_PASSWORD: "a b c d"': 'a b c d', '{"user":"ana","senha":"abc123","x":1}': 'abc123', '--api-key=zzz999': 'zzz999', 'token = q1w2e3': 'q1w2e3', "clientSecret: 'p@ss'": 'p@ss',
    'postgres://app:s3nh@/x@db.loja:5432/app': 's3nh@/x', 'redis://:segredo@cache:6379': 'segredo', 'Authorization: Bearer abc.def-ghi_jkl': 'abc.def-ghi_jkl', 'authorization: Basic dXNlcjpwYXNz': 'dXNlcjpwYXNz',
    'usando eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln agora': 'eyJzdWIiOiIxIn0', 'chave sk-proj-abcdefghijklmnop falhou': 'abcdefghijklmnop', 'AKIAIOSFODNN7EXAMPLE': 'IOSFODNN7', 'glpat-abcdefghij1234567890': 'abcdefghij',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----': 'MIIabc', '-----BEGIN PRIVATE KEY-----\nMIIsemfim': 'MIIsemfim', 'GET /cb?code=1&access_token=xyz987&b=2': 'xyz987', 'cookie: sid=abcdef': 'abcdef',
    'hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08': '9f86d081', 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXphYmNkZWZnaGlqa2w=': 'YWJjZGVm',
  };
  for (const [text, secret] of Object.entries(secrets)) { const r = redact(text); assert.ok(!r.text.includes(secret), `${text} → ${r.text}`); assert.ok(r.hidden > 0); }
});
test('credenciais em cabeçalhos, JSON escapado, YAML, XML e linhas de comando também não passam', () => {
  const pem = 'MIIEvQIBADANBgkqhkiG9w0BAQEF';
  for (const [text, secret] of [
    ['{\\"password\\":\\"hunter2\\",\\"ok\\":1}', 'hunter2'], ['body="{\\"token\\":\\"ab\\\\\\"cd9\\",\\"x\\":2}"', 'cd9'], ['Authorization: Token abc123def', 'abc123'], ['authorization=ApiKey abc123 fim', 'abc123'],
    ["curl -H 'Authorization: Token abc123' https://x/y", 'abc123'], ['{"authorization":"Token abc123","x":1}', 'abc123'], ['map[Authorization:[Token abc123] Cookie:[a=b; sid=zz9]]', 'zz9'],
    ['Cookie: theme=dark; connect.sid=s%3Aabc.def', 'abc.def'], ['set-cookie: a=1; Path=/; sess=qqq7', 'qqq7'], ['connect.sid=s%3Aabc.def', 'abc.def'], ['password: |\n  linha1\n  linha2\nok: 1', 'linha2'], ['| password: |\n|   linha1\n| ok: 1', 'linha1'],
    ['<password>x7y</password>', 'x7y'], ['<ns:senha tipo="a">x7y</ns:senha>', 'x7y'], ['password%3Dx7y&b=1', 'x7y'], ['password=ab,cd9', 'cd9'], ['senha=a)b9', 'b9'], ['ENCRYPTION_KEY=abc9', 'abc9'], ['APP_KEY=base64:abc9/+=', 'abc9'],
    ['curl -u user:pass9 https://x', 'pass9'], ['mysql -h db -uroot -pX9y db', 'X9y'], ['sshpass -p X9y ssh a', 'X9y'], ['https://hooks.slack.com/services/T0/B0/xyz9', 'xyz9'], ['chave wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY fim', 'wJalr'],
    ['ya29.a0AfH6SMBx-abcdefgh', 'a0AfH6'], ['abc8Q~abcdefghijklmnopqrstuvwxyz01234567', 'abcdefghij'], [`${pem}\nASCBKcwggSjAgEAAoIBAQ==\n-----END PRIVATE KEY-----\nfim`, 'MIIEv'], [`| ${pem}\n| -----END PRIVATE KEY-----`, 'MIIEv'],
    ['cpf 52998224725', '529982'], ['cpf 529982247-25', '529982'], ['cnpj 11222333000181', '112223'], ['cnpj 12.ABC.345/01DE-35', 'ABC'], ['"cnpj":"12345678000190"', '123456'], ['tel +55 11 98765-4321', '98765'], ['fone (11) 98765-4321', '98765'], ['de 2001:db8::1 para fe80::a1b2:3', 'db8'], ['nó ip-10-0-3-17.ec2.internal', '10-0-3-17'],
  ]) { const r = redact(text); assert.ok(!r.text.includes(secret) && r.hidden > 0, `${text} → ${r.text}`); }
  assert.equal(clean('| password: |\n|   linha1\n| ok: 1'), '| password: | [oculto]\n| ok: 1');
  assert.equal(clean('ip-10-0-3-17 é 10.0.3.17'), 'ip-[IP 1] é [IP 1]');
});
test('o mesmo segredo com valor entre aspas escapadas sai inteiro', () => assert.equal(clean('{"token":"ab\\"cd","ok":true}'), '{"token":[oculto],"ok":true}'));
test('dados pessoais saem', () => {
  assert.equal(clean('cliente ana.silva@loja.com.br cpf 123.456.789-09'), 'cliente [e-mail] cpf [documento]');
  assert.equal(clean('cnpj 12.345.678/0001-90, cartão 4111 1111 1111 1111'), 'cnpj [documento], cartão [cartão]');
});
test('um IP recebe sempre o mesmo número, e os locais ficam', () => {
  assert.equal(clean('10.0.0.5:5432 recusou 10.0.0.6; de novo 10.0.0.5. Escuta em 127.0.0.1 e 0.0.0.0'), '[IP 1]:5432 recusou [IP 2]; de novo [IP 1]. Escuta em 127.0.0.1 e 0.0.0.0');
  assert.equal(clean('dial tcp [2001:db8:0:0:0:0:0:1]:443 às 12:34:56'), 'dial tcp [[IP 1]]:443 às 12:34:56');
});
test('o que ajuda no diagnóstico continua', () => {
  for (const t of [
    'secret "db-credentials" not found', 'MountVolume.SetUp failed for volume "db-secret" : secret "db" not found', "couldn't find key PASSWORD in Secret loja/db", 'O pod usa o Secret db-token, que não existe.',
    'kube-prometheus-stack-prometheus-node-exporter-28374651-x7k2p', 'reg.loja/api:1.27.3 → reg.loja/api:1.27.4', 'image@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    '2026-03-10T12:00:00Z', 'exit code 137, limite de 512Mi', '/var/run/secrets/kubernetes.io/serviceaccount', 'pod 3f2504e0-4f89-11d3-9a0c-0305e82c3301', 'dial tcp: lookup db.loja.svc.cluster.local: no such host', 'versão 1.2.3',
    'std::string a::b dead::beef', 'às 12:34:56, em 20261223174500', 'id 12345678901', 'authorization failed for user x', 'mysql-0 restart -previous', '/var/lib/kubelet/pods/volumes/kubernetes-io', 'spec.containers{api}: Back-off restarting failed container', 'http://api.loja.svc:8080/health',
  ]) assert.deepEqual(redact(t), { text: t, hidden: 0 });
});
test('texto grande não trava', () => {
  const at = Date.now();
  redact(`${'a'.repeat(100_000)} ${'a:'.repeat(30_000)} ${'x.'.repeat(30_000)} ${'http://a'.repeat(10_000)} ${'1'.repeat(50_000)} ${'token'.repeat(10_000)}`);
  for (const s of [`password=${',a'.repeat(99_999)}`, `password=\\"${'\\'.repeat(99_999)}`, `password=\\"${'\\\\\\"a'.repeat(30_000)}`, 'cookie: '.repeat(30_000), '"authorization:'.repeat(20_000), 'mysql '.repeat(40_000), '<password '.repeat(30_000), 'a:'.repeat(99_999), '-----END X-----\n'.repeat(5000)]) redact(s);
  assert.ok(Date.now() - at < 3000, `${Date.now() - at} ms`);
});

const target = { kind: 'Deployment', gv: 'apps/v1', name: 'api', ns: 'loja' }, other = { kind: 'Service', gv: 'v1', name: 'web', ns: 'loja' };
const problem = (o = {}) => ({ id: 'p1', code: 'x', level: 'fora', title: 'Processo encerra com erro', cause: 'O processo sai com código 1.', evidence: ['7 reinícios'], next: [], since: '2026-03-10T11:40:00.000Z', target, container: 'api', pods: ['api-1'], affected: { pods: 2, total: 2 },
  suspects: [{ at: '2026-03-10T11:38:00Z', title: 'Deploy da revisão 3', detail: 'env DB_HOST', target }], keys: ['api'], excerpt: { pod: 'api-1', previous: true, lines: ['FATAL senha=abc'] }, ...o });
const item = (o) => ({ at: '2026-03-10T11:38:00Z', last: '2026-03-10T11:38:00Z', type: 'mudanca', title: 'Deploy da revisão 3', target, key: 'api', count: 1, ...o });
const data = (o = {}) => ({ at: '2026-03-10T12:00:00.000Z', problems: [problem(), problem({ id: 'p2', title: 'Service sem pod', target: other, keys: ['web'], excerpt: undefined, suspects: [], container: undefined })],
  timeline: [item(), item({ key: 'web', target: other, title: 'Seletor mudou' }), item({ type: 'normal', title: 'Imagem baixada', key: 'api' }), item({ title: 'Antiga demais', at: '2026-03-01T00:00:00Z', last: '2026-03-01T00:00:00Z' })], ...o });

test('um problema leva a evidência, o log, as mudanças e só a linha do tempo dele', () => {
  const t = brief(data(), data().problems[0], { ns: 'loja', env: 'prod' });
  for (const s of ['Ambiente: produção', 'Namespace: loja', 'Deployment loja/api, container api', '2 de 2', '7 reinícios', '| FATAL senha=abc', 'Mudou antes de começar', 'env DB_HOST', 'Imagem baixada', 'Service sem pod em Service loja/web']) assert.ok(t.includes(s), s);
  for (const s of ['Seletor mudou', 'Antiga demais']) assert.ok(!t.includes(s), s);
  assert.ok(!redact(t).text.includes('senha=abc'));
  const d = new Date('2026-03-10T11:40:00Z'), local = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
  assert.match(t, new RegExp(`Horários no fuso UTC[+-]\\d\\d:\\d\\d[\\s\\S]*Desde: 2026-03-\\d\\d ${local}`), 'horário igual ao da tela');
});
test('a análise da tela inteira leva todos os problemas, sem eventos de rotina', () => {
  const t = brief(data(), null, {});
  for (const s of ['Todos os namespaces', '2 problemas encontrados', '[1]', '[2]', 'Seletor mudou']) assert.ok(t.includes(s), s);
  assert.ok(!t.includes('Imagem baixada'));
  const many = brief(data({ problems: Array.from({ length: 50 }, (_, n) => problem({ id: `p${n}` })) }), null, {});
  assert.match(many, /mais 30 problemas mais leves/); assert.equal(many.match(/FATAL/g).length, 8);
});
test('a análise leva só as partes marcadas e diz o que não deu para ler', () => {
  const survey = { at: '2026-01-02T03:04:05Z', notes: ['Consumo: sem metrics-server.'], parts: [{ id: 'pods', title: 'Pods', text: 'pod-a' }, { id: 'log', title: 'Log', text: 'linha do log' }] };
  const text = dossier(survey, ['pods'], { target: 'Deployment loja/site', ns: 'loja', env: 'prod' });
  for (const kept of ['Alvo da análise: Deployment loja/site.', '- Consumo: sem metrics-server.', '===== Pods =====\npod-a', 'Ambiente: produção']) assert.ok(text.includes(kept), `${kept}\n${text}`);
  assert.ok(!text.includes('linha do log'));
});
test('a pergunta usa a mesma numeração de IPs do texto', () => {
  const ips = new Map(), text = redact('de 10.0.0.1 para 10.0.0.2', ips).text;
  assert.equal(text, 'de [IP 1] para [IP 2]');
  assert.equal(redact('e o 10.0.0.2?', ips).text, 'e o [IP 2]?');
});
test('campo com nome de credencial perde o valor; referência a Secret continua', () => {
  assert.deepEqual(hideFields({ name: 'DB_SENHA', value: 'x1' }), { name: 'DB_SENHA', value: '[oculto]' });
  assert.deepEqual(hideFields({ name: 'PORTA', value: '80' }), { name: 'PORTA', value: '80' });
  assert.deepEqual(hideFields({ name: 'API_TOKEN', valueFrom: { secretKeyRef: { name: 'app', key: 'token' } } }), { name: 'API_TOKEN', valueFrom: { secretKeyRef: { name: 'app', key: 'token' } } });
  assert.deepEqual(hideFields({ password: ['a', 'b'], dentro: { clientSecret: 'c' } }), { password: ['[oculto]', '[oculto]'], dentro: { clientSecret: '[oculto]' } });
  assert.ok(namesSecret('REDIS_PASSWORD')); assert.ok(!namesSecret('PORTA'));
  for (const line of ['automountServiceAccountToken: false', 'secretName: loja-tls', 'token: null']) assert.equal(clean(line), line);
});
