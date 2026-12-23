// Changelog da release, a partir dos commits desde a última tag.
// Prévia no terminal: npm run --silent changelog -- 1.0.0
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Tipo do commit -> seção, na ordem em que aparecem. */
const SECTIONS = [
  ['Segurança', ['sec', 'security']], ['Novidades', ['feat']], ['Correções', ['fix', 'revert']], ['Desempenho', ['perf']],
  ['Apps e publicação', ['build', 'ci']], ['Documentação', ['docs']], ['Ajustes internos', ['refactor', 'test', 'style', 'chore']], ['Outras mudanças', []],
];
/** Início do caminho -> parte do projeto. O primeiro que casar vale. */
const PARTS = [['public/', 'tela'], ['lib/', 'servidor'], ['server.mjs', 'servidor'], ['macos/', 'app do macOS'], ['linux/', 'app do Ubuntu'],
  ['windows/', 'app do Windows'], ['.github/', 'publicação'], ['test/', 'testes'], ['README', 'documentação']];
const FILES = (v) => [
  ['Mac com chip Apple (M1 ou mais novo)', `Kubepainel-${v}-mac-apple-silicon.zip`], ['Mac com Intel', `Kubepainel-${v}-mac-intel.zip`],
  ['Windows 10 e 11 (x64)', `Kubepainel-${v}-windows-x64.zip`], ['Ubuntu 22.04 ou mais novo (amd64)', `kubepainel_${v}_amd64.deb`],
];
const LIMIT = 120_000; // o GitHub aceita até 125 mil caracteres

/** Separa "tipo(escopo)!: título" e o corpo, sem as linhas de crédito. */
export function parseCommit({ hash, date, subject, body = '', files = [] }, details = {}) {
  const m = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(subject);
  const extra = details[Object.keys(details).find((k) => hash.startsWith(k))] ?? {};
  const text = body.split('\n').filter((l) => !/^(co-authored-by|signed-off-by|reviewed-by):/i.test(l)).join('\n').trim();
  return {
    hash, date, type: extra.tipo ?? m?.[1].toLowerCase() ?? '', scope: m?.[2] ?? '', title: m?.[4] ?? subject,
    breaking: !!m?.[3] || /^BREAKING CHANGE:/m.test(text), body: text || (extra.itens ?? []).map((i) => `- ${i}`).join('\n'),
    parts: [...new Set(files.map((f) => PARTS.find(([p]) => f.startsWith(p))?.[1]).filter(Boolean))],
  };
}

/** Texto de commit como Markdown: "<x>" não some e "@x" não notifica ninguém. Trechos entre crases ficam como estão. */
const safe = (s) => s.split(/(`[^`]*`)/).map((p, i) => (i % 2 ? p : p.replace(/</g, '&lt;').replace(/@(?=\w)/g, '@<!-- -->'))).join('');
const day = (iso) => iso.slice(0, 10).split('-').reverse().join('/');
const many = (n, one, more) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : more}`;

/** Corpo do commit em tópicos: cada item ou parágrafo é um, e linhas quebradas voltam a ser uma só. */
function topics(body) {
  const out = [];
  let open = false;
  for (const line of body.split('\n')) {
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (!line.trim()) open = false;
    else if (item || !open) { out.push(item ? item[1] : line.trim()); open = true; } else out[out.length - 1] += ` ${line.trim()}`;
  }
  return out;
}

function entry(c, url) {
  const link = url ? `[\`${c.hash.slice(0, 7)}\`](${url}/commit/${c.hash})` : `\`${c.hash.slice(0, 7)}\``;
  const text = `${c.scope ? `${c.scope}: ` : ''}${c.title}`, title = text[0].toUpperCase() + text.slice(1);
  return [`- **${safe(title)}** (${link})`, ...topics(c.body).map((t) => `  - ${safe(t)}`), ...(c.parts.length ? [`  - _Partes: ${c.parts.join(', ')}_`] : [])].join('\n');
}

export function changelog({ version, previous = '', repo = '', commits, files = [] }) {
  const url = repo && `https://github.com/${repo}`, tag = `v${version}`, out = [];
  const known = new Set(SECTIONS.flatMap(([, t]) => t));
  const groups = SECTIONS.map(([name, types]) => [name, commits.filter((c) => (types.length ? types.includes(c.type) : !known.has(c.type)))]).filter(([, l]) => l.length);

  out.push('## Baixar', '', '| Sistema | Arquivo |', '| --- | --- |', ...FILES(version).map(([os, f]) => `| ${os} | ${url ? `[${f}](${url}/releases/download/${tag}/${f})` : f} |`), '',
    'Se a máquina não tiver o `kubectl`, o app instala sozinho. Os apps não são assinados, então o sistema avisa na primeira abertura:', '',
    '- **Mac:** depois de copiar para Aplicativos, rode `xattr -dr com.apple.quarantine /Applications/Kubepainel.app`.',
    '- **Windows:** extraia o zip inteiro, abra `Kubepainel.exe` e escolha **Mais informações > Executar assim mesmo**.',
    `- **Ubuntu:** \`sudo apt install ./${FILES(version)[3][1]}\`.`, '', 'O `SHA256SUMS.txt` serve para conferir os downloads.', '');

  const dates = commits.map((c) => c.date).sort(), sum = (i) => files.reduce((n, f) => n + f[i], 0);
  out.push('## Resumo', '', previous ? `Mudanças desde a ${previous}.` : 'Primeira versão publicada.', '');
  if (commits.length) {
    out.push(`- **${many(commits.length, 'mudança', 'mudanças')}** ${day(dates[0]) === day(dates.at(-1)) ? `em ${day(dates[0])}` : `de ${day(dates[0])} a ${day(dates.at(-1))}`}: ${groups.map(([n, l]) => `${n.toLowerCase()} (${l.length})`).join(', ')}`,
      `- **${many(files.length, 'arquivo alterado', 'arquivos alterados')}**, com ${many(sum(1), 'linha incluída', 'linhas incluídas')} e ${many(sum(2), 'removida', 'removidas')}`, '');
  }
  const breaking = commits.filter((c) => c.breaking);
  if (breaking.length) out.push('## Exige atenção ao atualizar', '', ...breaking.map((c) => entry(c, url)), '');
  for (const [name, list] of groups) {
    const rest = list.filter((c) => !c.breaking);
    if (rest.length) out.push(`## ${name}`, '', ...rest.map((c) => entry(c, url)), '');
  }
  const end = url ? `**Todas as mudanças no código:** ${previous ? `[${previous}...${tag}](${url}/compare/${previous}...${tag})` : `[commits da ${tag}](${url}/commits/${tag})`}\n` : '';
  const table = files.length ? `<details><summary>Arquivos alterados (${files.length})</summary>\n\n| Arquivo | + | − |\n| --- | ---: | ---: |\n${files.map(([f, a, d]) => `| \`${f.replaceAll('|', '\\|')}\` | ${a} | ${d} |`).join('\n')}\n\n</details>\n` : '';
  const text = `${out.join('\n')}\n`;
  if (text.length + end.length > LIMIT) return `${text.slice(0, text.lastIndexOf('\n', LIMIT - end.length - 60))}\n\n_Texto cortado pelo limite do GitHub._\n\n${end}`;
  return `${text}${text.length + table.length + end.length > LIMIT ? '' : `${table}\n`}${end}`;
}

// ---------- git ----------
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const attempt = (fn) => { try { return fn().trim(); } catch { return ''; } };

export function fromGit(version, repo) {
  const previous = attempt(() => git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD'));
  const details = JSON.parse(readFileSync(join(import.meta.dirname, 'changelog-detalhes.json'), 'utf8'));
  const commits = git('log', '--reverse', '--no-merges', '--format=%H%x1f%cI%x1f%s%x1f%b%x1e', previous ? `${previous}..HEAD` : 'HEAD').split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [hash, date, subject, body] = r.split('\x1f');
    return parseCommit({ hash, date, subject, body, files: git('diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', hash).split('\0').filter(Boolean) }, details);
  });
  const base = previous || git('hash-object', '-t', 'tree', '--stdin').trim(); // árvore vazia: conta tudo como novo
  const files = git('diff', '--numstat', '--no-renames', '-z', base, 'HEAD').split('\0').filter(Boolean).map((l) => { const [a, d, f] = l.split('\t'); return [f, Number(a) || 0, Number(d) || 0]; });
  return changelog({ version, previous, repo, commits, files });
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const version = (process.argv[2] ?? JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).version).replace(/^v/, '');
  const repo = process.env.GITHUB_REPOSITORY || /github\.com[:/]+([^/]+\/[^/]+?)(?:\.git)?$/.exec(attempt(() => git('remote', 'get-url', 'origin')))?.[1] || '';
  process.stdout.write(fromGit(version, repo));
}
