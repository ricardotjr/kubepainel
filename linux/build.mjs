// Gera dist/kubepainel_<versão>_<arch>.deb. Roda no macOS ou no Linux, só com Node e tar.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../lib/certs.mjs';

const ROOT = join(import.meta.dirname, '..');
const NODE = 'v24.24.0';
const TARGETS = { // checksums de https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
  amd64: { node: 'x64', sha: 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17' },
  arm64: { node: 'arm64', sha: '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31' },
};
const arch = process.argv[2] ?? 'amd64';
const target = TARGETS[arch];
if (!target) { console.error(`Use: node linux/build.mjs [${Object.keys(TARGETS).join('|')}]`); process.exit(1); }
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const base = `node-${NODE}-linux-${target.node}`;
const tarball = join(ROOT, '.cache', `${base}.tar.xz`);
if (!existsSync(tarball)) {
  console.log(`Baixando ${base}.tar.xz de nodejs.org…`);
  const r = await fetch(`https://nodejs.org/dist/${NODE}/${base}.tar.xz`);
  if (!r.ok) throw new Error(`nodejs.org respondeu ${r.status}`);
  mkdirSync(join(ROOT, '.cache'), { recursive: true });
  writeFileSync(tarball, Buffer.from(await r.arrayBuffer()));
}
if (createHash('sha256').update(readFileSync(tarball)).digest('hex') !== target.sha) {
  throw new Error(`Checksum não confere: ${tarball}. Apague o arquivo e tente de novo.`);
}

const env = { ...process.env, COPYFILE_DISABLE: '1' }; // sem arquivos ._* do macOS
const gnuTar = /GNU tar/.test(execFileSync('tar', ['--version']));
const asRoot = gnuTar ? ['--owner=root:0', '--group=root:0'] : ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root', '--no-xattrs', '--no-mac-metadata'];
const pack = (dir, out) => execFileSync('tar', [...asRoot, '--format', gnuTar ? 'gnu' : 'gnutar', '-cJf', out, '-C', dir, '.'], { env });

const tmp = mkdtempSync(join(tmpdir(), 'kubepainel-deb-'));
try {
  const data = join(tmp, 'data'), control = join(tmp, 'control'), src = join(tmp, 'node');
  const lib = join(data, 'usr/lib/kubepainel'), share = join(data, 'usr/share');
  for (const d of [join(lib, 'server'), join(data, 'usr/bin'), join(share, 'applications'), join(share, 'icons/hicolor/scalable/apps'), join(share, 'doc/kubepainel'), control, src]) mkdirSync(d, { recursive: true });
  execFileSync('tar', ['-xJf', tarball, '-C', src, '--strip-components', '1', `${base}/bin/node`, `${base}/LICENSE`]);

  cpSync(join(src, 'bin/node'), join(lib, 'node'));
  for (const f of ['server.mjs', 'package.json', 'lib', 'public']) {
    cpSync(join(ROOT, f), join(lib, 'server', f), { recursive: true, filter: (p) => !p.endsWith('.DS_Store') });
  }
  cpSync(join(ROOT, 'linux/kubepainel'), join(data, 'usr/bin/kubepainel'));
  cpSync(join(ROOT, 'public/icon.svg'), join(share, 'icons/hicolor/scalable/apps/kubepainel.svg'));
  cpSync(join(src, 'LICENSE'), join(share, 'doc/kubepainel/LICENSE.node'));
  writeFileSync(join(share, 'applications/kubepainel.desktop'), `[Desktop Entry]
Type=Application
Name=Kubepainel
Comment=Consulta clusters Kubernetes
Exec=kubepainel
Icon=kubepainel
Terminal=false
Categories=Development;
Keywords=kubernetes;k8s;kubectl;logs;
StartupWMClass=kubepainel
`);

  let bytes = 0;
  const executable = new Set([join(lib, 'node'), join(data, 'usr/bin/kubepainel')]);
  const walk = (p) => {
    const s = statSync(p);
    chmodSync(p, s.isDirectory() || executable.has(p) ? 0o755 : 0o644);
    if (s.isDirectory()) readdirSync(p).forEach((n) => walk(join(p, n))); else bytes += s.size;
  };
  walk(data);

  // Ubuntu 22.04 com atualizações já traz WebKitGTK acima de 2.44, exigido pelo CSS da interface.
  writeFileSync(join(control, 'control'), `Package: kubepainel
Version: ${version}
Architecture: ${arch}
Maintainer: kubepainel <kubepainel@localhost>
Installed-Size: ${Math.ceil(bytes / 1024)}
Depends: python3, python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 (>= 2.44), libc6 (>= 2.35), libstdc++6
Section: devel
Priority: optional
Description: Painel local para consultar clusters Kubernetes
 Mostra contextos, recursos, manifestos, eventos e logs ao vivo, e abre
 port-forwards. Usa os kubeconfigs de ~/.kube e instala o
 kubectl na pasta do usuário se a máquina não tiver.
`, { mode: 0o644 });
  chmodSync(control, 0o755);
  pack(control, join(tmp, 'control.tar.xz'));
  pack(data, join(tmp, 'data.tar.xz'));

  // .deb é um arquivo "ar" com três membros, nesta ordem.
  const member = (name, body) => {
    const head = `${name.padEnd(16)}${String(Math.floor(Date.now() / 1000)).padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(body.length).padEnd(10)}\`\n`;
    return Buffer.concat([Buffer.from(head, 'latin1'), body, Buffer.from(body.length % 2 ? '\n' : '')]);
  };
  const out = join(ROOT, 'dist', `kubepainel_${version}_${arch}.deb`);
  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  writeFileSync(out, Buffer.concat([
    Buffer.from('!<arch>\n'), member('debian-binary', Buffer.from('2.0\n')),
    ...['control.tar.xz', 'data.tar.xz'].map((n) => member(n, readFileSync(join(tmp, n)))),
  ]));
  console.log(`Pronto: dist/${out.split('/').pop()} (${Math.round(statSync(out).size / 1e6)} MB)`);
} finally { rmSync(tmp, { recursive: true, force: true }); }
