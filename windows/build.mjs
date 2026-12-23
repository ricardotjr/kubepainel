// Gera dist/Kubepainel-<versão>-windows-x64.zip. Roda no Windows ou no macOS.
// Usa o .NET SDK instalado; no macOS, se não houver, baixa o oficial para .cache, sem instalar nada no sistema.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../lib/certs.mjs';

const ROOT = join(import.meta.dirname, '..');
const NODE = 'v24.24.0', base = `node-${NODE}-win-x64`;
const SHA = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'; // de https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
// O tar do Windows e o do macOS (bsdtar) leem e gravam zip; o do Git Bash e o do Linux, não.
const TAR = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
if (process.platform === 'linux') { console.error('Gere o app do Windows no Windows ou no macOS.'); process.exit(1); }

const CACHE = join(ROOT, '.cache');
const SDK = '10.0.405';
const SDK_SHA = { // sha512 de https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json
  arm64: '4930fde3d05c805ea811953d18fdad639dc5b06d865a24a5cbfa19552ec136b5cd30795d73c9cac5df4ec7e3f8c9236df154d2edb3ee3adbee0156f674cf4543',
  x64: '7bfabbb3225bf94932bbc22e2bd736b4198c4411845de25e0f20c890acc018d3748932e243110a378d328e4fef46869e484d74078b180fbf596f5ded22db77e5',
};
/** { cmd, env } do dotnet a usar. */
async function dotnet() {
  const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
  try { execFileSync('dotnet', ['--version'], { stdio: 'ignore' }); return { cmd: 'dotnet', env }; } catch {}
  const sha = process.platform === 'darwin' && SDK_SHA[process.arch];
  if (!sha) throw new Error('Instale o .NET SDK 10: https://dotnet.microsoft.com/download');
  const dir = join(CACHE, `dotnet-${SDK}`), cmd = join(dir, 'dotnet');
  if (!existsSync(cmd)) {
    const name = `dotnet-sdk-${SDK}-osx-${process.arch}.tar.gz`, tmpDir = `${dir}.part`, file = join(CACHE, name);
    console.log(`Baixando ${name} da Microsoft (cerca de 230 MB)…`);
    const r = await fetch(`https://builds.dotnet.microsoft.com/dotnet/Sdk/${SDK}/${name}`);
    if (!r.ok) throw new Error(`A Microsoft respondeu ${r.status}`);
    const data = Buffer.from(await r.arrayBuffer());
    if (createHash('sha512').update(data).digest('hex') !== sha) throw new Error(`Checksum não confere: ${name}. Tente de novo.`);
    rmSync(tmpDir, { recursive: true, force: true });
    mkdirSync(tmpDir, { recursive: true });
    writeFileSync(file, data);
    execFileSync(TAR, ['-xzf', file, '-C', tmpDir]);
    rmSync(file);
    renameSync(tmpDir, dir); // só passa a valer depois de extrair tudo
  }
  return { cmd, env: { ...env, DOTNET_CLI_HOME: join(CACHE, 'dotnet-home'), NUGET_PACKAGES: join(CACHE, 'nuget'), DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false' } };
}

const zip = join(ROOT, '.cache', `${base}.zip`);
if (!existsSync(zip)) {
  console.log(`Baixando ${base}.zip de nodejs.org…`);
  const r = await fetch(`https://nodejs.org/dist/${NODE}/${base}.zip`);
  if (!r.ok) throw new Error(`nodejs.org respondeu ${r.status}`);
  mkdirSync(join(ROOT, '.cache'), { recursive: true });
  writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
}
if (createHash('sha256').update(readFileSync(zip)).digest('hex') !== SHA) throw new Error(`Checksum não confere: ${zip}. Apague o arquivo e tente de novo.`);

const net = await dotnet();
const tmp = mkdtempSync(join(tmpdir(), 'kubepainel-win-'));
try {
  const app = join(tmp, 'Kubepainel'), out = join(tmp, 'out');
  mkdirSync(join(app, 'server'), { recursive: true });
  // Cópia do projeto em pasta temporária: o dotnet cria bin/ e obj/ ao lado do .csproj.
  cpSync(join(ROOT, 'windows'), join(tmp, 'src'), { recursive: true, filter: (p) => !/[\\/](bin|obj)$/.test(p) });
  execFileSync(net.cmd, ['build', join(tmp, 'src', 'Kubepainel.csproj'), '-c', 'Release', '-o', out, `-p:Version=${version}`, '--nologo'], { stdio: 'inherit', env: net.env });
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
