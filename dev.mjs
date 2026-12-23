// npm run dev: reinicia o servidor quando o código muda, com a mesma chave, para a aba aberta continuar valendo.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
const child = spawn(process.execPath, ['--watch-path=server.mjs', '--watch-path=lib', 'server.mjs'], {
  cwd: import.meta.dirname, stdio: 'inherit', env: { ...process.env, KUBEPAINEL_KEY: randomBytes(24).toString('hex') },
});
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { if (s !== 'SIGINT') child.kill(s); }); // o Ctrl+C já chega aos dois
child.on('exit', (code) => process.exit(code ?? 1));
