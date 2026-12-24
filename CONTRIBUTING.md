# Contribuindo com o Kubepainel

Contribuições são bem-vindas! Para manter o projeto estável e facilitar a revisão, siga este fluxo.

## Pré-requisitos

- **Node.js 22+** (o CI e os builds oficiais usam `24.24.0`)
- **`kubectl`** instalado no ambiente (necessário para `npm test`; não precisa de cluster ativo)
- **Sem `npm install`:** o projeto usa ESM puro e tem zero dependências externas

## Como enviar uma contribuição

1. Faça um **Fork** do repositório e clone na sua máquina.
2. Crie uma branch a partir da `main`:
   ```bash
   git checkout -b fix/descricao-curta
   ```
3. Rode o painel localmente para testar suas alterações:
   ```bash
   npm run dev
   ```
   (Ou `npm start` para rodar sem reinício automático.)
4. Rode a suíte de testes completa antes de commitar:
   ```bash
   npm test
   ```
   Se quiser validar também os pacotes desktop (opcional):
   - `npm run build` (gera macOS e Ubuntu `amd64`)
   - `npm run build:mac` / `npm run build:linux` / `npm run build:linux:arm64` / `npm run build:windows`
5. Escreva mensagens de commit seguindo o padrão usado pelo gerador de changelog (`.github/changelog.mjs`):
   - Prefixos aceitos: `feat`, `fix`, `sec`, `perf`, `build`, `ci`, `docs`, `refactor`, `test`, `chore`
   - Use `!` antes dos dois-pontos (ex.: `feat!: ...`) para mudanças que quebram compatibilidade
   - No corpo do commit, descreva o que mudou para quem usa em tópicos com `- `
6. Envie a branch para o seu fork e abra um **Pull Request** direcionado à branch `main`, preenchendo o checklist do template.

## Comunidade e segurança

- Ao participar deste projeto, você concorda em seguir o [Código de Conduta](CODE_OF_CONDUCT.md).
- **Não** abra issues ou PRs públicos para vulnerabilidades de segurança; siga as instruções de [SECURITY.md](SECURITY.md).
