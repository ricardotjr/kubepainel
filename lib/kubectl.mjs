// Acha o kubectl da máquina, instala o oficial quando não há nenhum e roda os comandos.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import './certs.mjs';

// Versão e checksums de https://dl.k8s.io/release/<versão>/bin/<arquivo>.sha256. Troque os dois juntos.
export const RELEASE = {
  base: 'https://dl.k8s.io/release', version: 'v1.38.0',
  files: {
    'darwin-arm64': ['darwin/arm64/kubectl', '6a684d35df8804a63611144380b918cbcc0874a316f0c41917fbb1c167b2b978'],
    'darwin-x64': ['darwin/amd64/kubectl', '6794699814a5bb1f461b8ce06b6c4edde128273810d683032be8a2a752496f68'],
    'linux-arm64': ['linux/arm64/kubectl', '221b7e17e75568a6b65f8c73e8c2db5392784c0083328b83e9c80e603817eee0'],
    'linux-x64': ['linux/amd64/kubectl', '1926169e7cc6b4db41157ea544fb523ef2bf610602d2685839e5628fea9c6cdd'],
    'win32-arm64': ['windows/arm64/kubectl.exe', '506ecf235394f623acaa617ca7fdde68c1b51ae6030fcbd61b149ec1ea57524f'],
    'win32-x64': ['windows/amd64/kubectl.exe', 'c3e0e4e867cb37aa0e84cb40d7a371701381d9d456798d5fa723dc3b440fbd63'],
  },
};
const WIN = process.platform === 'win32', NAME = WIN ? 'kubectl.exe' : 'kubectl';
/** Pasta do próprio usuário: instalar não pede senha de administrador nem mexe no que é do sistema. */
export const DIR = WIN ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'kubectl') : join(homedir(), '.local', 'bin');
const MANUAL = { darwin: 'brew install kubectl', linux: 'sudo snap install kubectl --classic', win32: 'winget install Kubernetes.kubectl' }[process.platform] ?? '';
const STALL_MS = 30_000, MAX_BYTES = 300_000_000;

const usable = (f) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
let found;
/** Caminho do kubectl em uso: o do PATH vem antes do instalado aqui. */
export function where() {
  if (!found || !usable(found)) {
    found = [...(process.env.PATH ?? '').split(delimiter).map((d) => d.trim().replace(/^"|"$/g, '')), DIR].filter(isAbsolute).map((d) => join(d, NAME)).find(usable);
  }
  return found;
}

const REASONS = {
  ENOTFOUND: 'não achei o endereço. A internet ou a VPN está funcionando?', EAI_AGAIN: 'não achei o endereço. A internet ou a VPN está funcionando?', ECONNREFUSED: 'a conexão foi recusada.',
  ECONNRESET: 'a conexão caiu.', UND_ERR_SOCKET: 'a conexão caiu.', UND_ERR_CONNECT_TIMEOUT: 'o servidor não respondeu.', ENOSPC: 'o disco está cheio.', EACCES: 'sem permissão para gravar na pasta.', EPERM: 'sem permissão para gravar na pasta.', EROFS: 'a pasta não aceita gravação.',
};
/** Baixa para um arquivo provisório, confere o checksum e só então põe no lugar. progress(recebidos, total). */
export async function install({ release = RELEASE, dir = DIR, progress = () => {}, stall = STALL_MS } = {}) {
  const target = release.files[`${process.platform}-${process.arch}`];
  if (!target) throw new Error(`Não há kubectl oficial para este sistema (${process.platform} ${process.arch}).`);
  const dest = join(dir, NAME), tmp = `${dest}.${randomBytes(6).toString('hex')}.tmp`;
  const clean = () => rmSync(tmp, { force: true });
  const quiet = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error('o download parou no meio.')), stall); };
  process.once('exit', clean); // fechar o painel no meio não deixa sobra
  try {
    if (existsSync(dest)) throw new Error(`já existe um arquivo em ${dest} que não pode ser executado. Remova-o.`);
    mkdirSync(dir, { recursive: true });
    alive();
    const r = await fetch(`${release.base}/${release.version}/bin/${target[0]}`, { signal: quiet.signal });
    if (!r.ok) throw new Error(`o servidor respondeu com erro ${r.status}.`);
    const total = Number(r.headers.get('content-length')) || 0, hash = createHash('sha256');
    let got = 0;
    await pipeline(r.body, async function* (source) {
      for await (const c of source) {
        alive(); got += c.length;
        if (got > MAX_BYTES) throw new Error('o arquivo é maior do que deveria.');
        hash.update(c); progress(got, total);
        yield c;
      }
    }, createWriteStream(tmp, { flags: 'wx', mode: 0o755 }), { signal: quiet.signal });
    if (hash.digest('hex') !== target[1]) throw new Error('o arquivo recebido não é o oficial (checksum diferente) e foi descartado.');
    if (!WIN) chmodSync(tmp, 0o755);
    for (let n = 1; ; n++) { // no Windows, o antivírus pode segurar o arquivo recém-gravado por instantes
      try { renameSync(tmp, dest); break; } catch (e) { if (!WIN || n > 8) throw e; await new Promise((ok) => setTimeout(ok, 500)); }
    }
    return dest;
  } catch (e) {
    const why = quiet.signal.aborted ? quiet.signal.reason : e, code = why.cause?.code ?? why.code;
    const cert = /CERT|SIGNED|ISSUER/.test(code) ? 'este computador não reconhece o certificado da conexão. Se a rede da empresa inspeciona o tráfego, peça ajuda ao suporte.' : undefined;
    throw new Error(`Não consegui instalar o kubectl: ${REASONS[code] ?? cert ?? why.cause?.message ?? why.message}`);
  } finally { clearTimeout(timer); clean(); process.off('exit', clean); }
}

let job = null; // a instalação em curso ou a última que falhou: { promise, got, total, error }
/** Resolve com o caminho do kubectl. Se faltar, instala; quem chamar durante a instalação espera a mesma. */
export function ready() {
  const path = where();
  if (path) return Promise.resolve(path);
  if (!job) {
    const j = job = { got: 0, total: 0, error: '' };
    console.log(`Não encontrei o kubectl. Instalando a versão ${RELEASE.version} em ${DIR}…`);
    j.promise = install({ progress: (got, total) => Object.assign(j, { got, total }) }).then((p) => { job = null; console.log(`kubectl instalado em ${p}`); return where(); }, (e) => {
      j.error = e.message; console.error(e.message);
      throw Object.assign(e, { status: 503 });
    });
    j.promise.catch(() => {});
  }
  return job.promise;
}
/** Tenta de novo depois de uma falha. */
export function retry() { if (job?.error) job = null; ready().catch(() => {}); return status(); }
export function status() {
  const path = where();
  if (path) return { ready: true, path };
  return { ready: false, version: RELEASE.version, from: new URL(RELEASE.base).host, to: join(DIR, NAME).replace(homedir(), WIN ? homedir() : '~'), manual: MANUAL, got: job?.got ?? 0, total: job?.total ?? 0, error: job?.error ?? '' };
}

const exec = promisify(execFile);
/** Roda kubectl com a entrada fechada (ou só com `input`): sem credencial ele falha na hora, em vez de esperar alguém digitar. */
export async function kubectl(args, { input, ...opts } = {}) {
  const p = exec(await ready(), args, { maxBuffer: 1 << 25, windowsHide: true, ...opts });
  p.child.stdin?.on('error', () => {}); // o kubectl pode sair antes de ler tudo
  p.child.stdin?.end(input);
  return p;
}
/** Deixa um kubectl rodando (proxy, port-forward). */
export const start = (args) => spawn(where() ?? NAME, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
