// Gera dist/Kubepainel-<versão>-windows-x64.zip. Precisa do .NET SDK; o runner do GitHub já traz.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const NODE = 'v24.14.0', base = `node-${NODE}-win-x64`;
const SHA = '313fa40c0d7b18575821de8cb17483031fe07d95de5994f6f435f3b345f85c66'; // de https://nodejs.org/dist/v24.14.0/SHASUMS256.txt
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
// O tar do Windows e o do macOS (bsdtar) leem e gravam zip; o do Git Bash e o do Linux, não.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
if (process.platform === 'linux') { console.error('Gere o app do Windows no Windows ou no macOS.'); process.exit(1); }

const zip = join(ROOT, '.cache', `${base}.zip`);
if (!existsSync(zip)) {
  console.log(`Baixando ${base}.zip de nodejs.org…`);
  const r = await fetch(`https://nodejs.org/dist/${NODE}/${base}.zip`);
  if (!r.ok) throw new Error(`nodejs.org respondeu ${r.status}`);
  mkdirSync(join(ROOT, '.cache'), { recursive: true });
  writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
}
if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== SHA) throw new Error(`Checksum não confere: ${zip}. Apague o arquivo e tente de novo.`);

const tmp = mkdtempSync(join(tmpdir(), 'kubepainel-win-'));
try {
  const app = join(tmp, 'Kubepainel'), out = join(tmp, 'out');
  mkdirSync(join(app, 'server'), { recursive: true });
  // Cópia do projeto em pasta temporária: o dotnet cria bin/ e obj/ ao lado do .csproj.
  cpSync(join(ROOT, 'windows'), join(tmp, 'src'), { recursive: true, filter: (p) => !/[\\/](bin|obj)$/.test(p) });
  execFileSync('dotnet', ['build', join(tmp, 'src', 'Kubepainel.csproj'), '-c', 'Release', '-o', out, `-p:Version=${version}`, '--nologo'], { stdio: 'inherit' });
  for (const f of readdirSync(out)) if (/\.(exe|dll|config)$/i.test(f)) cpSync(join(out, f), join(app, f));
  if (!existsSync(join(app, 'WebView2Loader.dll'))) cpSync(join(out, 'runtimes', 'win-x64', 'native', 'WebView2Loader.dll'), join(app, 'WebView2Loader.dll'));
  execFileSync(TAR, ['-xf', zip, '-C', tmp, `${base}/node.exe`, `${base}/LICENSE`]);
  cpSync(join(tmp, base, 'node.exe'), join(app, 'node.exe'));
  cpSync(join(tmp, base, 'LICENSE'), join(app, 'LICENSE.node.txt'));
  for (const f of ['server.mjs', 'package.json', 'lib', 'public']) cpSync(join(ROOT, f), join(app, 'server', f), { recursive: true, filter: (p) => !p.endsWith('.DS_Store') });

  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  rmSync(join(ROOT, 'dist', 'windows'), { recursive: true, force: true });
  cpSync(app, join(ROOT, 'dist', 'windows', 'Kubepainel'), { recursive: true });
  const name = `Kubepainel-${version}-windows-x64.zip`, file = join(ROOT, 'dist', name);
  rmSync(file, { force: true });
  execFileSync(TAR, ['-a', '-cf', file, '-C', tmp, 'Kubepainel']);
  console.log(`Pronto: dist/${name} (${Math.round(statSync(file).size / 1e6)} MB)`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
