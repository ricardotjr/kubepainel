import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Roda kubectl com a entrada fechada (ou só com `input`): sem credencial ele falha na hora, em vez de esperar alguém digitar. */
export function kubectl(args, { input, ...opts } = {}) {
  const p = exec('kubectl', args, { maxBuffer: 1 << 25, windowsHide: true, ...opts });
  p.child.stdin?.on('error', () => {}); // o kubectl pode sair antes de ler tudo
  p.child.stdin?.end(input);
  return p;
}
