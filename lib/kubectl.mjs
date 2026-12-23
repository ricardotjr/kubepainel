import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Roda kubectl sem entrada: sem credencial ele falha na hora, em vez de esperar alguém digitar. */
export function kubectl(args, opts) {
  const p = exec('kubectl', args, { maxBuffer: 1 << 25, ...opts });
  p.child.stdin?.end();
  return p;
}
