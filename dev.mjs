// npm run dev: reinicia o servidor quando o código muda, com a mesma chave do link, para a aba aberta continuar valendo.
// Também devolve a chave do cofre ao servidor novo, para a senha não ser pedida a cada arquivo salvo. Ela passa por um canal
// entre os dois processos e fica só na memória: Ctrl+C aqui a esquece.
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync, statSync, watch } from 'node:fs';
import { join } from 'node:path';

const ROOT = import.meta.dirname, LIB = join(ROOT, 'lib');
const env = { ...process.env, KUBEPAINEL_KEY: randomBytes(24).toString('hex'), KUBEPAINEL_DEV: '1' };
let child = null, vault = null, again = false, timer;

function start() {
  again = false;
  const c = child = fork(join(ROOT, 'server.mjs'), { cwd: ROOT, env, execArgv: [] });
  c.on('message', (m) => {
    if (m?.cofre === 'pedir') { if (c.connected) c.send({ cofre: vault }, () => {}); } else if (m && 'cofre' in m) vault = m.cofre;
  });
  c.on('exit', (code, signal) => {
    child = null;
    if (again) return start();
    if (code === 0 || signal) process.exit(code ?? 1);
    console.log('O servidor parou com erro. Salve a correção para ele voltar, ou Ctrl+C para sair.');
  });
}

// O aviso do sistema pode vir sem mudança real, ou várias vezes para a mesma: o que decide é a data dos arquivos.
const stamp = () => { try { return ['server.mjs', ...readdirSync(LIB).map((f) => join('lib', f))].map((f) => `${f}:${statSync(join(ROOT, f)).mtimeMs}`).join(); } catch { return ''; } };
let last = stamp();
const check = () => {
  const now = stamp();
  if (!now || now === last) return; // vazio: um arquivo está sendo trocado, e outro aviso vem em seguida
  last = now; console.log('O código mudou. Reiniciando o servidor.');
  if (!child) return start();
  const c = child; again = true; c.kill();
  setTimeout(() => { if (child === c) c.kill('SIGKILL'); }, 3000).unref();
};
for (const dir of [ROOT, LIB]) watch(dir, () => { clearTimeout(timer); timer = setTimeout(check, 150); });

process.on('SIGINT', () => { if (!child) process.exit(130); }); // o Ctrl+C já chega aos dois, e o servidor pode pedir confirmação
for (const s of ['SIGTERM', 'SIGHUP']) process.on(s, () => { again = false; if (child) child.kill(s); else process.exit(1); });
start();
