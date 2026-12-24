# kubepainel

[![CI](https://github.com/ricardotjr/kubepainel/actions/workflows/ci.yml/badge.svg)](https://github.com/ricardotjr/kubepainel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ricardotjr/kubepainel)](https://github.com/ricardotjr/kubepainel/releases/latest)
[![Licença](https://img.shields.io/github/license/ricardotjr/kubepainel)](LICENSE)

Painel local para consultar, criar e editar recursos em clusters Kubernetes pelo navegador, para investigar incidentes neles e, se você quiser, pedir análises a agentes de IA. Usa os kubeconfigs de `~/.kube` e instala o `kubectl` se a máquina não tiver. Não tem dependências npm.

## Capturas de tela

### Lista de recursos e consumo por container
![Lista de Pods com barras de CPU e memória e painel de detalhe aberto na aba Consumo](docs/screenshots/pods-e-detalhe.png)

### Diagnóstico de incidentes e linha do tempo
![Tela Incidentes exibindo problema OOMKilled com evidências, trecho de log e mudanças anteriores](docs/screenshots/incidentes.png)

### Uso do cluster
![Tela Uso do cluster com resumo de CPU, memória, nós, control plane e consumo por nó](docs/screenshots/uso-cluster.png)

### Análise com agentes de IA
![Painel lateral do Chat com IA analisando um incidente com evidências e próximo passo](docs/screenshots/chat-ia.png)

## Gerar os apps

```bash
npm run build
```

Isso gera macOS e Ubuntu; o do Windows é à parte. Todos saem em `dist/`:

| Sistema | Arquivo | Só este |
| --- | --- | --- |
| macOS 14.5+ | `Kubepainel.app` | `npm run build:mac` |
| Ubuntu 22.04+ (amd64) | `kubepainel_<versão>_amd64.deb` | `npm run build:linux` |
| Windows 10 e 11 (x64) | `Kubepainel-<versão>-windows-x64.zip` | `npm run build:windows` |

O Node vai embutido em todos. O `kubectl` é instalado na primeira abertura, se a máquina não tiver. Depois de mudar o código, gere de novo.

O build do Mac precisa das ferramentas de linha de comando do Xcode. O do Ubuntu roda no Mac ou no Linux e baixa o Node oficial na primeira vez, conferindo o checksum. Para máquinas ARM: `npm run build:linux:arm64`.

| Para gerar | Rode em |
| --- | --- |
| macOS | Mac, ou GitHub ao rodar o fluxo de release (não precisa ter um Mac) |
| Ubuntu | Mac ou Linux |
| Windows | Mac ou Windows |

O build do Windows usa o [.NET SDK](https://dotnet.microsoft.com/download) 10. No Mac, se ele não estiver instalado, o script baixa o oficial para `.cache/` (cerca de 230 MB) e confere o checksum; nada é instalado no sistema. O build do macOS gera para o chip do Mac em que roda; o do GitHub gera para Apple e Intel.

### Publicar uma release

Nenhum push gera build. A publicação só começa quando alguém com acesso de escrita ao repositório a aciona:

1. Envie o código para a `main`.
2. No GitHub, abra **Actions > Release > Run workflow**, informe a versão (como `1.0.0`) e confirme.
3. O changelog aparece logo no resumo da execução. Os apps são testados, gerados e conferidos nos três sistemas; se algo não servir, cancele a execução e nada é publicado.
4. Se tudo passar, o fluxo cria a tag e a release com o changelog e os arquivos para download:

| Arquivo | Para |
| --- | --- |
| `Kubepainel-<versão>-mac-apple-silicon.zip` | Mac com chip M1 ou mais novo |
| `Kubepainel-<versão>-mac-intel.zip` | Mac com Intel |
| `kubepainel_<versão>_amd64.deb` | Ubuntu 22.04+ |
| `Kubepainel-<versão>-windows-x64.zip` | Windows 10 e 11 |
| `SHA256SUMS.txt` | conferir os arquivos baixados |

A versão informada vai dentro dos apps e precisa ser maior que a última; a do `package.json` só vale para os builds locais. Se algo falhar, nenhuma release é criada: veja o motivo na execução e use **Re-run failed jobs**, ou corrija o código e rode de novo.

### Changelog

Sai dos commits feitos desde a última release (`.github/changelog.mjs`). Para ver como vai ficar antes de publicar:

```bash
npm run --silent changelog -- 1.0.0
```

O começo do título do commit define a seção: `feat` (Novidades), `fix` (Correções), `sec` (Segurança), `perf` (Desempenho), `build` e `ci` (Apps e publicação), `docs`, `refactor`, `test` e `chore`. Um `!` antes dos dois-pontos, como em `feat!: …`, destaca a mudança em "Exige atenção ao atualizar". A descrição do commit vira os detalhes, então escreva nela o que mudou para quem usa, um tópico por linha com `- `.

Para detalhar um commit já enviado sem descrição, use `.github/changelog-detalhes.json`.

### macOS

Arraste `Kubepainel.app` para Aplicativos e abra com dois cliques.

- Fechar a janela mantém os port-forwards; clicar no ícone do Dock reabre. `Cmd+Q` encerra tudo.
- Erros do servidor ficam em `~/Library/Logs/Kubepainel.log`.
- O app vale para o tipo de processador em que foi gerado e não é assinado pela Apple. Baixado da internet (inclusive do GitHub), o macOS bloqueia a abertura. Se confia na origem, libere uma vez:

  ```bash
  xattr -dr com.apple.quarantine /Applications/Kubepainel.app
  ```

  Para distribuir sem esse passo é preciso uma conta paga de desenvolvedor da Apple, para assinar e notarizar o app no workflow.

### Ubuntu

```bash
sudo apt install --reinstall ./kubepainel_0.1.0_amd64.deb
```

O `--reinstall` garante a troca quando o pacote novo tem a mesma versão do instalado. Depois, abra "Kubepainel" pelo menu de aplicativos. Para remover: `sudo apt remove kubepainel`.

- Fechar a janela encerra tudo. Se houver port-forward aberto, o app pergunta se deve continuar em segundo plano; abrir de novo pelo menu traz a janela de volta.
- Atalhos: `Ctrl+R` recarrega, `Ctrl` com `+`, `-` e `0` ajusta o zoom, `Ctrl+Q` encerra.
- Erros do servidor ficam em `~/.cache/kubepainel/servidor.log`.

### Windows

Extraia o zip inteiro e abra `Kubepainel.exe`; ele precisa dos arquivos que estão ao lado.

- O app não é assinado, então o SmartScreen pode avisar na primeira vez: **Mais informações > Executar assim mesmo**.
- Usa o WebView2 da Microsoft, que já vem no Windows 11 e em quase todo Windows 10. Se faltar, o app oferece o download.
- Os kubeconfigs ficam em `%USERPROFILE%\.kube`.
- Fechar a janela com port-forward ou alteração pendente pergunta se deve continuar em segundo plano; abrir o app de novo traz a janela de volta.
- Erros do servidor ficam em `%LOCALAPPDATA%\Kubepainel\servidor.log`.

## Rodar pelo terminal

```bash
npm start
```

Abra o link que aparece no terminal. Ele traz uma chave, que muda a cada início; sem ela o painel não responde. Depois da primeira vez, http://127.0.0.1:7070 funciona no mesmo navegador até o painel reiniciar. Requer Node 22+. `Ctrl+C` encerra o painel e todos os port-forwards.

## kubectl

O painel usa o `kubectl` que já estiver na máquina. Se não encontrar nenhum, baixa o oficial de dl.k8s.io (cerca de 60 MB) ao abrir e mostra o andamento na tela. Não pede senha de administrador e não troca um `kubectl` existente.

| Sistema | Onde fica |
| --- | --- |
| macOS e Ubuntu | `~/.local/bin/kubectl` |
| Windows | `%LOCALAPPDATA%\Programs\kubectl\kubectl.exe` |

- Para usá-lo também no terminal, essa pasta precisa estar no PATH. O painel não mexe no PATH.
- Em redes de empresa que inspecionam as conexões (Netskope, Zscaler e parecidos), vale o certificado que a empresa instalou no sistema. Pelo terminal, isso pede Node 22.19+ ou 24.5+. O mesmo serve para os agentes de IA.
- Sem acesso a dl.k8s.io, a tela mostra o motivo e o comando para instalar por conta própria.
- Desinstalar o app não remove o `kubectl`. Para remover, apague o arquivo.
- Kubeconfigs que usam um programa de login (como `kubelogin`, `aws` ou `gke-gcloud-auth-plugin`) continuam precisando dele instalado.

## Contextos

O painel lê `~/.kube/config`, `~/.kube/*.yaml` e `~/.kube/configs/` (`.yml` ou `.yaml`). Copie um arquivo novo para lá e ele aparece ao abrir a lista de contextos. Para ler outras pastas, use `KUBEPAINEL_PATHS`.

A etiqueta (dev, pré-produção, produção) vem do nome do contexto; se ele não disser o ambiente, vale o nome do arquivo. Clusters de produção ganham uma faixa vermelha no topo.

No seletor de namespace, a estrela `☆` define o padrão daquele contexto. Essa escolha fica salva no navegador.

## Menu lateral

O botão `☰` (ou `Cmd+B` no Mac, `Ctrl+B` no Ubuntu) recolhe o menu inteiro; nesse modo, o tipo de recurso é escolhido no topo. Cada grupo também recolhe ao clicar no título. As escolhas ficam salvas.

O menu mostra os tipos nativos do Kubernetes, em grupos que começam fechados: Workloads, Rede, Configuração, Armazenamento, Cluster, Permissões (RBAC) e Sistema.

Os tipos criados por CRD (do seu projeto ou de produtos como Kong e Calico) não ocupam o menu. Abra **CustomResourceDefinition**, clique na CRD e em "Ver …" para listar os recursos dela. Eles também aparecem na busca do menu.

O `?` ao lado de cada componente explica o que ele é e para que serve. Os textos ficam em `public/help.js`.

## Consumo de CPU e memória

Os números vêm do **metrics-server** do cluster, os mesmos do `kubectl top`. Ele mede só CPU e memória, a cada 15 segundos ou mais, e não guarda histórico: o que aparece é o momento.

- **Listas de Pod e de Node:** colunas CPU e Memória, com a barra do quanto já foi usado do limite. Fica vermelha a partir de 90%. Clique no título da coluna para ordenar.
- **Aba Consumo**, ao abrir um pod, um workload, um Service ou um nó: uso de cada container contra o request e o limite, e avisos como memória perto do limite, falta de limite ou request folgado demais.
- **Uso do cluster**, no menu: vale para o cluster inteiro, seja qual for o namespace escolhido, e atualiza a cada 30 segundos.
  - total de CPU e memória em uso e reservado (a soma dos requests, que decide se cabe mais um pod);
  - control plane: uso de `kube-apiserver`, `etcd`, `kube-scheduler` e `kube-controller-manager`;
  - cada nó, com estado, uso, reserva e pods;
  - os pods que mais usam e o total por namespace.

As porcentagens dos nós são sobre o valor alocável, como no `kubectl top node`.

Limites:

- Sem metrics-server, ou sem permissão em `metrics.k8s.io`, a tela diz o motivo e mostra só o que foi reservado.
- Ver os nós e o total exige permissão para listar nós e pods do cluster inteiro.
- Em serviços gerenciados, como AKS, EKS e GKE, o control plane fica com o provedor e não aparece.

## Incidentes

**Incidentes**, no alto do menu, responde o que está quebrado no namespace selecionado, qual a causa provável e o que mudou antes. Com "Todos os namespaces", analisa o cluster inteiro. Só lê: nada é instalado nem alterado.

**Problemas** vêm do mais grave ao mais leve: *Fora do ar* (ninguém atende), *Degradado* (parte falha) e *Atenção* (já voltou, ou é um risco). Cada um traz a evidência, o fim do log do container que caiu, o que mudou antes de começar e o próximo passo. O que ele reconhece:

- container que cai: falta de memória, erro da aplicação, comando inexistente ou verificação de saúde que falha;
- imagem que não baixa: tag inexistente, credencial ou registro fora de alcance;
- pod sem nó, sem volume, sem rede, sem o ConfigMap ou Secret que usa, ou que não fica pronto;
- deploy travado, cota esgotada e pod recusado por política;
- Service sem pod pronto, com seletor errado ou porta inexistente;
- Job e CronJob que falham, volume que não é criado, HPA sem métricas ou no máximo e nó com problema;
- container com memória ou CPU a partir de 90% do limite, quando o cluster tem metrics-server.

**Linha do tempo** junta deploys (com a diferença entre as versões), mudanças em ConfigMaps e Secrets, quedas e eventos. "Só isto na linha do tempo" mostra apenas o componente do problema e a configuração que ele usa.

Limites:

- A causa é provável, não certa. Confira a evidência.
- O cluster costuma guardar eventos por cerca de 1 hora e só o log da última queda. De cada ConfigMap ou Secret, conhece-se a criação e a última mudança.
- Não avisa ninguém nem vigia o cluster: analisa enquanto a tela está aberta, a cada 30 segundos (ou a cada minuto, com todos os namespaces).
- Variáveis e argumentos alterados aparecem só pelo nome. O trecho de log aparece como a aplicação o escreveu, então pode ter dado sensível.

As regras ficam em `lib/diagnose.mjs`. Para incluir uma, escreva também um exemplo em `test/incidents.test.mjs`.

## Chat com IA (opcional)

Um ou mais agentes de IA podem responder perguntas e analisar um incidente, um componente, um namespace ou o cluster. Sem nenhum agente ativo, o botão do chat e os botões **Analisar com IA** não aparecem, e nada é enviado. O botão do chat só continua na tela se ainda houver conversa guardada, para você poder ler ou excluir.

**Cadastrar:** clique em **Agentes de IA**, no alto da tela, e em **Adicionar agente**. Escolha o provedor, informe a chave da API, escolha os modelos e use **Testar**.

Um cadastro aceita até 20 modelos, todos com a mesma chave e o mesmo endereço. **Buscar modelos** lista os que a sua chave alcança: clique em cada um que quiser usar, e de novo para tirar. Se o seu não aparecer, digite o nome e clique em **Adicionar**.

| Grupo | Provedores |
| --- | --- |
| Mais usados | Claude (Anthropic), OpenAI (ChatGPT), Google Gemini |
| Da empresa | Azure OpenAI, LiteLLM, qualquer API compatível com a da OpenAI |
| Outros serviços | OpenRouter, Mistral, Groq, DeepSeek, xAI (Grok) |
| Neste computador | Ollama, LM Studio |

Na primeira chave, o painel pede para criar a **senha mestra** do cofre. Depois, pede essa senha uma vez a cada abertura do painel, quando uma chave for usada.

A chave é a da API, cobrada por uso. Assinaturas como ChatGPT Plus ou Claude Pro não servem.

**Conversar:**

1. Clique no botão redondo no canto de baixo da tela. O chat abre ao lado, e você continua usando o resto do painel. Para falar de um componente, abra-o e clique em **Analisar com IA**.
2. Escreva uma pergunta ou comece por um tipo de análise. Enter envia, Shift+Enter quebra a linha. A resposta olha o cluster todo; cite um ou mais namespaces para olhar só eles, como em "por que o namespace loja está lento?".
3. Na primeira pergunta, o painel lê o cluster e mostra o que seria enviado. A janela diz se ele leu o cluster todo ou só os namespaces citados, e permite trocar. Desmarque partes, edite o texto, marque outros modelos se quiser e envie.
4. Continue perguntando. As próximas perguntas usam os mesmos dados, sem abrir a janela de novo. Ela volta quando o painel lê o cluster outra vez, porque você citou outro namespace ou clicou em **Ler de novo**, e quando entra um agente de um endereço que ainda não recebeu os dados.

**Escolher o modelo:** as conversas novas começam com o Orquestrador, ou com o agente ativo se só houver um. Quem responde aparece embaixo do campo de texto.

- Clique nele para trocar, a qualquer momento da conversa. A lista traz primeiro os modelos cadastrados e depois os outros que cada chave alcança; se o seu não aparecer, digite o nome. O modelo novo recebe os mesmos dados e a conversa até ali.
- A troca vale só para aquela conversa. **Tornar padrão** faz as próximas começarem com o modelo escolhido. O botão também está em **Agentes de IA**, e ali vale o primeiro modelo do agente.
- **+ Comparar** manda a pergunta também a outro modelo, do mesmo agente ou de outro. Com duas ou mais respostas, um deles pode compará-las. **Expandir** mostra as respostas lado a lado.

**Orquestrador:** precisa de pelo menos 2 modelos para ficar ativo. Com isso, é ele que começa as conversas novas. Na lista do chat, aparece com o nome dos modelos entre os quais divide a pergunta.

1. Um modelo coordena: lê a pergunta e o começo de cada parte dos dados e divide o trabalho em até 4 tarefas.
2. Cada tarefa vai para um dos modelos, ao mesmo tempo, só com as partes dos dados de que ela precisa.
3. Quem coordena recebe as respostas, confere com os dados e escreve a resposta final. As tarefas ficam acima dela; clique em uma para ver quem fez e o que respondeu.

Escolher os modelos:

- Marque os modelos em **No Orquestrador**, na lista de **Agentes de IA** ou no cadastro do agente. O mínimo é de 2 modelos e o limite é de 4, somando todos os agentes, e a lista mostra quantos já foram marcados. Podem ser todos do mesmo agente.
- Se nenhum modelo de agente ativo estiver marcado, o painel sorteia até 4 entre eles e deixa as caixas marcadas. Acontece também quando você desmarca ou desativa todos. Com um só marcado não há sorteio: ele fica **Inativo**, a lista diz quantos faltam, e as conversas novas começam com o modelo padrão até você marcar outro. Só contam modelos de agentes ativos.
- **Ajustar** define quem coordena e no que cada modelo é bom, como "ler logs" ou "contas e consumo". Quem coordena já divide as tarefas e redige a resposta final, sem você precisar pedir; escolha para isso o modelo mais capaz. **Sortear** escolhe de novo.

Bom saber:

- São até 6 pedidos por pergunta, então custa mais e demora mais do que um modelo só. Vale para perguntas amplas; para as simples, quem coordena pode responder sozinho.
- Para começar as conversas com um modelo só, use **Tornar padrão** nele.
- Se um modelo falhar, a resposta sai com o que os outros fizeram, e a tarefa mostra o motivo. Depois de cancelar ou de um erro, **Tentar de novo** só refaz o que faltou.

**Tipos de análise:**

No cluster todo, ou em um namespace que você citar na pergunta:

| Tipo | O que responde |
| --- | --- |
| **O que está falhando** | |
| Pods com erro | quais caem, não iniciam ou não ficam prontos, e por quê |
| Falhas nas aplicações | os erros que se repetem no log das apps e o que causa cada um |
| Mudanças recentes | o que mudou em 7 dias e o que começou a falhar depois |
| Jobs e CronJobs | tarefas agendadas que falham, atrasam ou estão suspensas |
| **Infraestrutura** | |
| Nós e capacidade | nós com problema ou cheios, e se ainda cabe mais carga (só no cluster todo) |
| Rede e exposição | Services sem pod, Ingress quebrado e o que está aberto para fora |
| Volumes | discos sem uso, pedidos parados e risco de perder dados |
| **Revisão** | |
| Revisão geral | o que está falhando, o que é arriscado e o que melhorar |
| Consumo e tamanho | se requests, limits e réplicas combinam com o uso de CPU e memória |
| Segurança | privilégios, permissões na API, exposição na rede e credenciais fora de Secret |
| Confiabilidade | se aguenta queda de pod, manutenção de nó e troca de versão |
| O que não está em uso | candidatos a limpeza: apps em zero, discos, Services e Jobs antigos |

Em um componente aberto, aparecem as que valem para ele: Revisão geral, Consumo e tamanho, Segurança, Confiabilidade e **Erros no log**, que lê o log dos pods dele.

Na **pergunta livre**, o painel junta os dados de uso geral e mais os do assunto que você citar, como jobs, volumes, nós ou mudanças. Se a pergunta falar de log, erro ou falha, ele também lê o log das aplicações.

**Incidentes:** na tela Incidentes, use **Analisar com IA** em um problema, ou **Analisar tudo com IA** no alto da lista. A resposta abre no chat.

**Histórico:** as conversas ficam guardadas neste computador, criptografadas no cofre, e continuam lá depois de fechar o painel.

- **+ Nova** começa outra conversa. **Histórico** lista as anteriores, de todos os clusters; clique em uma para continuar.
- **Excluir** apaga uma conversa, e **Excluir todas** apaga o histórico. Os dois pedem confirmação, não têm volta e funcionam com o cofre trancado. O que já foi enviado ao provedor segue as regras dele.
- Com o cofre trancado, clique em **Abrir cofre** para ver a lista. Sem cofre, como em quem só usa agentes sem chave, a conversa vale até recarregar a página; **Guardar no cofre** cria um.
- Uma conversa pertence ao cluster em que começou. Se você trocar de contexto, ela avisa.

Limites:

- O consumo é o do momento, sem histórico. O log são as últimas 1.500 linhas de até 3 pods, resumidas nos erros que se repetem e no fim do log.
- Em **Falhas nas aplicações**, o painel lê até 12 aplicações, uma réplica de cada e 1.000 linhas: primeiro as que têm problema, depois as que mais usam CPU. O texto diz quantas ficaram de fora. No cluster todo, os namespaces do sistema não entram; para vê-los, cite o nome na pergunta.
- O painel não mede o quanto cada disco está cheio, e não lê rotas do Istio nem da Gateway API.
- **O que não está em uso** aponta candidatos, não uma lista para apagar: confirme com o dono antes. ConfigMaps e Secrets não entram.
- O que não pôde ser lido, por falta de permissão ou de metrics-server, aparece na janela e vai escrito no texto, para o agente não tratar como inexistente. **Ler de novo**, no mesmo aviso, tenta outra vez. Em **Consumo e tamanho**, a falta de medição aparece em destaque.
- Em **Consumo e tamanho**, o painel cruza uso, request e limit de cada workload antes de enviar, e manda as contas prontas: o que está perto do limite, o que já foi morto por falta de memória, o que falta e o que sobra. Cada lista traz os 15 casos de maior peso e conta o resto.
- Textos muito grandes são cortados, e o corte fica escrito. Em um cluster grande, cite o namespace para ter todos os detalhes dele.
- Com um nome de namespace que também é palavra comum, como `default`, a pergunta pode ser entendida como citação. **Ler o cluster todo**, na janela, desfaz isso.
- Quem não pode listar os namespaces precisa escrever a palavra antes do nome, como em "namespace loja".

O que sai do computador:

- Só o texto mostrado na janela, que você pode editar, e a sua pergunta. Em um incidente: o problema, a evidência, o consumo, o fim do log, a linha do tempo e os outros problemas. Em uma análise: as partes marcadas, como manifesto, pods, eventos, consumo, log, rede e permissões. Nas perguntas seguintes, vão de novo o texto e a conversa até ali. Um modelo que não respondeu uma pergunta recebe as respostas dos outros, com o nome de quem respondeu.
- Trocar de modelo no mesmo endereço não abre a conferência de novo. Em serviços que reúnem modelos de várias empresas, como OpenRouter e LiteLLM, a troca pode mandar os dados para outra empresa.
- No Orquestrador, os dados vão para os provedores de todos os modelos marcados, inclusive os que entraram por sorteio. A janela de conferência lista os endereços e, se surgir um novo no meio da conversa, ela abre de novo.
- Abrir a lista de modelos pergunta ao provedor quais a sua chave alcança. Nada do cluster vai nesse pedido.
- O nome do cluster não vai, mas alguns provedores, como o GKE, o colocam no nome dos nós. Nomes de namespaces, pods, serviços e nós vão, e também variáveis de ambiente e o conteúdo de um ConfigMap analisado, menos o que parecer credencial.
- Ao analisar um Secret, os valores são trocados por marcas antes de o texto ser montado. Se uma aplicação escreveu um segredo no log, ele depende da busca automática abaixo.
- Senhas, tokens, e-mails, telefones, CPF, CNPJ, cartões e IPs são trocados por marcas como `[oculto]`. A busca é automática e pode falhar: leia antes de enviar.
- Em produção, ou em um cluster cujo nome não diz o ambiente, é preciso confirmar o envio para fora.
- Para OpenAI, Azure e Gemini, o pedido vai com a opção de não guardar a conversa. O que cada provedor retém além disso depende do contrato da sua conta.
- O Claude Opus 5.6, sugerido para a Anthropic, exige retenção de 30 dias. Se a sua conta usa retenção zero, troque o modelo por `claude-opus-5-5`.
- Quando um modelo novo da Anthropic se recusa a responder, a própria API tenta outro modelo dela. O nome de quem respondeu aparece na resposta.

A IA não altera nada no cluster: ela só sugere comandos, e quem executa é você.

## Criar e editar

O botão `+`, no canto da lista, cria um componente do tipo que está aberto. Para criar outro, abra-o no menu. O destino é o namespace selecionado no topo; com "Todos os namespaces", o painel pede para escolher um antes. O botão não aparece em Eventos nem em tipos que o cluster não permite criar.

- **Formulário:** os tipos mais usados têm campos próprios. Os demais, inclusive os de CRD, têm os campos montados a partir do esquema do cluster, com as descrições originais.
- **Labels e annotations:** ficam em uma seção própria, em todos os tipos.
- **YAML:** mostra o que o formulário gerou e aceita ajustes ou um manifesto colado. Voltar ao formulário descarta o que foi mudado no YAML.
- **Validar:** pergunta ao cluster se ele aceitaria, sem gravar.

Criar nunca altera o que já existe: se o nome estiver em uso, o cluster recusa.

Para mudar um recurso, abra o **Manifesto** e clique em **Editar**. Se alguém o alterou enquanto você editava, nada é gravado.

### Alterações em memória

**Guardar alteração** não grava no cluster: confere se ele aceitaria e guarda em memória. Uma nota no topo mostra quantas estão pendentes, com três botões:

- **Detalhes:** o que vai mudar, linha a linha, comparando o cluster com a memória. Dali dá para aplicar, editar ou reverter uma por uma.
- **Reverter:** descarta da memória; pede um segundo clique. Não desfaz o que já foi aplicado.
- **Aplicar:** grava as do cluster que está na tela, na ordem em que foram guardadas, e para no primeiro erro. Em produção, abre os detalhes e pede uma confirmação.

Elas continuam lá ao recarregar a página ou trocar de contexto, mas se perdem ao encerrar o painel. Os apps e o `Ctrl+C` avisam antes.

### Secrets

Os valores aparecem ocultos. O 👁 de cada linha decodifica e mostra só aquele valor. Na edição eles continuam ocultos: deixe `*** oculto ***` no que não muda e escreva valores novos, sem base64, em `stringData`.

## Filtro de logs

Os termos se somam. Campos são lidos de logs em JSON ou `chave=valor`.

| Filtro | Significado |
| --- | --- |
| `level=error,warn` | um dos valores |
| `status>=500` | comparação numérica |
| `path~^/api` | expressão regular |
| `user.id=*` | o campo existe |
| `level!=info` | diferente |
| `pod=api-123` | só um pod (também `container=`) |
| `"tempo esgotado"` | texto em qualquer parte da linha |
| `-healthz` | esconde linhas com o texto |

O filtro age sobre as linhas já carregadas (até 20.000) e as que chegam. Para olhar mais para trás, aumente a quantidade inicial. A tela desenha as 2.000 últimas linhas que passam no filtro; "Baixar" salva todas as que passam.

## Segurança

- As consultas passam por um `kubectl proxy` que recusa POST, PUT, PATCH e DELETE. O painel só grava quando você clica em Aplicar (`kubectl create` ou `kubectl replace`), com as permissões do seu usuário; não existe rota que grave sem passar pela memória. Ele não apaga recursos.
- Atende somente em `127.0.0.1` e recusa pedidos vindos de outros sites.
- Só responde a quem abriu o link com a chave da execução atual. Outros usuários e programas do computador não conseguem consultar nem alterar nada pelo painel. Os apps cuidam da chave sozinhos.
- Antes de aplicar uma alteração ou religar um port-forward, confere se o contexto ainda aponta para o mesmo endereço. Ao aplicar, confere também se quem responde nele é o mesmo cluster, pelo identificador do namespace `kube-system`, quando seu usuário pode ler esse dado.
- O `kubectl` instalado pelo painel vem de dl.k8s.io e só vai para o lugar se o checksum for o que está fixado no código.
- Um port-forward aberto atende qualquer programa deste computador, como no `kubectl port-forward`. Encerre o que não estiver usando.
- Alterações em memória ficam só no processo do servidor, nunca em disco. Nos detalhes, valores de Secret aparecem ocultos.
- A tela Incidentes pede ao cluster só os metadados de ConfigMaps e Secrets, sem os valores. Quem usa `kubectl apply` deixa uma cópia do Secret em uma anotação; ela chega ao servidor do painel, na sua máquina, e é descartada sem ir para a tela.
- Chaves de IA ficam no cofre do kubepainel, `cofre.json`, na pasta do cadastro (`~/.config/kubepainel`; no Windows, `%APPDATA%\Kubepainel`). Só a senha mestra abre esse arquivo. Ela não é gravada: quem copiar a pasta, ou um backup dela, não lê as chaves. Esquecer a senha significa cadastrar as chaves de novo e perder as conversas com a IA.
- O cofre é nosso, e a criptografia é padrão: AES-256-GCM, com a senha passando por scrypt. Cada chave fica presa ao endereço do agente; mudar o endereço no arquivo não a leva para outro serviço.
- Depois de aberto, o cofre fica assim até você trancar ou fechar o painel, sem prazo para expirar. Fechar é encerrar o app ou o comando no terminal: fechar só a aba do navegador, ou a janela no Mac (o app continua no Dock até `Cmd+Q`), não tranca. As chaves abertas ficam só na memória.
- No `npm run dev`, o servidor reinicia a cada mudança no código, e o cofre continua aberto: o processo do comando guarda a chave dele na memória e a devolve ao servidor novo. `Ctrl+C` a esquece.
- As conversas com a IA ficam em `conversas`, na mesma pasta, um arquivo por conversa, criptografadas com a chave do cofre. Sem o cofre aberto, nada é gravado. O nome do arquivo não diz nada, mas a quantidade, o tamanho e a data deles aparecem para quem vê a pasta.
- As chaves não voltam para a tela, não aparecem em mensagens de erro e só vão para o endereço cadastrado; se ele mudar, a chave é pedida de novo.
- As análises só leem o cluster. O que vem dele segue para a IA marcado como dado, separado da sua pergunta, para um log ou uma anotação não se passar por instrução. Isso reduz o risco, não o elimina.
- As respostas da IA são mostradas como texto puro: nada nelas vira HTML, link ou comando.
- Valores de Secret não chegam à tela até você clicar no 👁 da linha. O Describe de um Secret mostra só as chaves e o tamanho. Anotações que repetem um valor, como as do `kubectl apply` e do kapp, também aparecem ocultas.
- Aplicar em produção, ou em um cluster cujo nome não diz o ambiente, pede uma confirmação a mais.
- Se o servidor for morto à força (`kill -9`), um `kubectl` de port-forward pode continuar aberto. Encerre-o pelo sistema.

## Configuração

| Variável | Uso |
| --- | --- |
| `PORT` | porta do painel (padrão 7070) |
| `KUBEPAINEL_PATHS` | outros caminhos de kubeconfig, separados por `:` (no Windows, `;`); aceita `*` |
| `KUBEPAINEL_CONFIG` | pasta do cadastro dos agentes de IA, do cofre e das conversas (padrão `~/.config/kubepainel`) |

## Desenvolvimento

Não há `npm install`: o projeto não tem dependências.

| Comando | O que faz |
| --- | --- |
| `npm start` | roda o painel e mostra o link para abrir |
| `npm run dev` | igual, e reinicia o servidor quando `server.mjs` ou `lib/` mudam, mantendo o link e o cofre aberto |
| `npm test` | roda os testes (precisa do `kubectl`, mas não de um cluster) |
| `npm run build` | gera o app do macOS e o pacote do Ubuntu amd64 |
| `npm run build:mac` | gera só `dist/Kubepainel.app` |
| `npm run build:linux` | gera só `dist/kubepainel_<versão>_amd64.deb` |
| `npm run build:linux:arm64` | gera `dist/kubepainel_<versão>_arm64.deb` |
| `npm run build:windows` | gera `dist/Kubepainel-<versão>-windows-x64.zip` |
| `npm run --silent changelog -- 1.0.0` | mostra o changelog da próxima release |

### Fazer uma mudança e gerar os apps

1. Rode `npm run dev` e abra o link do terminal. Mudanças em `public/` aparecem ao recarregar a página. Com `npm start`, mudanças em `server.mjs` ou `lib/` só valem depois de reiniciar; a tela avisa quando isso falta. O reinício do servidor encerra os port-forwards abertos e descarta as alterações em memória ainda não aplicadas; o cofre continua aberto.
2. Rode `npm test`.
3. Rode `npm run build` e instale o que saiu em `dist/`. No Mac, encerre o app aberto com `Cmd+Q` antes de substituir.

O app instalado usa a porta 47070, então pode ficar aberto junto com o `npm run dev`.

### Onde fica cada coisa

| Caminho | Conteúdo |
| --- | --- |
| `server.mjs` | rotas HTTP, validação e proteções |
| `lib/contexts.mjs` | leitura dos kubeconfigs e etiqueta de ambiente |
| `lib/cluster.mjs` | acesso à API do cluster pelo `kubectl proxy` |
| `lib/lanes.mjs` | limite de leituras ao mesmo tempo por cluster |
| `lib/logs.mjs` | logs ao vivo por pod ou workload |
| `lib/incidents.mjs`, `lib/events.mjs` | leitura do cluster para a tela Incidentes e formato dos eventos |
| `lib/diagnose.mjs`, `lib/timeline.mjs` | regras do diagnóstico e linha do tempo |
| `lib/survey.mjs` | leitura do cluster para as análises com IA |
| `lib/checks.mjs` | levantamentos prontos: pods com erro, jobs, volumes, nós, rede, mudanças e o que está sem uso |
| `lib/sizing.mjs` | contas de requests, limits e HPA contra o uso, por workload |
| `lib/ai.mjs`, `lib/prompts.mjs` | provedores de IA, formato de cada API e instruções dadas aos agentes |
| `lib/usage.mjs` | leitura do metrics-server e soma por nó, namespace e cluster |
| `lib/certs.mjs` | certificados aceitos nas conexões para fora |
| `lib/agents.mjs` | cadastro dos agentes de IA |
| `lib/vault.mjs` | cofre criptografado das chaves de IA |
| `lib/chats.mjs` | conversas com a IA, guardadas com a chave do cofre |
| `lib/config.mjs` | pasta e gravação dos arquivos do painel |
| `lib/forwards.mjs` | port-forwards |
| `lib/write.mjs` | criação, edição e ocultação de Secrets |
| `lib/pending.mjs` | alterações em memória: guardar, aplicar e reverter |
| `lib/kubectl.mjs` | procura, instalação e execução do kubectl |
| `lib/json.mjs` | JSON sem perder números grandes |
| `dev.mjs` | reinício automático do `npm run dev` |
| `public/app.js` | telas de contexto, lista e detalhe |
| `public/groups.js`, `public/help.js` | grupos e ajuda do menu lateral |
| `public/forms.js` | campos dos formulários e como viram manifesto |
| `public/editor.js` | janela de criação e edição |
| `public/pending.js`, `public/diff.js` | nota de alterações, detalhes e comparação |
| `public/setup.js` | tela de instalação do kubectl |
| `public/yaml.js` | geração de YAML (usada também pelo servidor) |
| `public/incidents.js` | tela Incidentes |
| `public/usageview.js` | colunas de consumo, aba Consumo e tela Uso do cluster |
| `public/usage.js` | contas do consumo e avisos (usadas também pelo servidor) |
| `public/chat.js`, `public/topics.js` | chat com IA, histórico e tipos de análise |
| `public/talk.js` | quem responde em cada conversa e o contexto que cada modelo recebe |
| `public/crew.js` | Orquestrador: reúne os modelos marcados, lê a divisão e prepara o texto de cada etapa |
| `public/ai.js`, `public/markdown.js` | cadastro dos agentes, conferência do envio e leitura do Markdown |
| `public/brief.js` | texto enviado à IA e ocultação de dados sensíveis |
| `public/logview.js`, `public/filter.js` | tela de logs e linguagem de filtro |
| `public/ui.js`, `public/style.css` | peças de interface e estilo |
| `macos/` | janela em Swift, ícone e build do `.app` |
| `linux/` | janela em Python/GTK e build do `.deb` |
| `windows/` | janela em C#/WebView2, ícone e build do `.zip` |
| `.github/workflows/` | testes, builds, changelog e publicação da release no GitHub |
| `test/` | testes |

Arquivos novos em `lib/` e `public/` entram nos apps sozinhos. Um arquivo novo na raiz precisa ser incluído em `macos/build.sh`, `linux/build.mjs` e `windows/build.mjs`.

Os apps levam um Node próprio, baixado de nodejs.org e conferido por checksum. Atualize quando sair versão de segurança: mude a versão e os checksums em `macos/build.sh`, `linux/build.mjs` e `windows/build.mjs`, e `node-version` no workflow. A versão do `kubectl` instalado e os checksums ficam em `lib/kubectl.mjs`; o workflow baixa e roda o de cada sistema antes de publicar. As actions do workflow são fixadas pelo hash do commit; ao atualizar, troque o hash e o comentário com a versão.

## Comunidade e licença

- [Guia de contribuição](CONTRIBUTING.md)
- [Código de conduta](CODE_OF_CONDUCT.md)
- [Política de segurança](SECURITY.md)
- [Declaração de acessibilidade](ACCESSIBILITY.md)
- Distribuído sob a licença [Apache-2.0](LICENSE).
