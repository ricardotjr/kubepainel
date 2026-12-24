// Pasta e gravação do que o painel guarda em disco: o cadastro dos agentes de IA, o cofre das chaves e as conversas.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const DIR = process.env.KUBEPAINEL_CONFIG || (process.platform === 'win32'
  ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Kubepainel')
  : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kubepainel'));

/** Conteúdo do arquivo, ou undefined se ele não existe. `fix` completa o aviso de arquivo com problema. */
export function readJSON(file, valid, fix) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return undefined; throw fail(`Não consegui ler ${file}: ${e.message}`, 500); }
  try { const data = JSON.parse(text); if (valid(data)) return data; } catch { /* cai no aviso */ }
  throw fail(`O arquivo ${file} está com problema. ${fix}`, 500);
}
/** Só o usuário deste computador lê. Troca de uma vez: uma queda no meio não deixa o arquivo pela metade. */
export function writeJSON(file, data) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) { rmSync(tmp, { force: true }); throw fail(`Não consegui gravar ${file}: ${e.message}`, 500); }
}
