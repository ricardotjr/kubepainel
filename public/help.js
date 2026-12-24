// Ajuda do menu: [o que é, para que se usa].
import { apiGroup, isCustom } from './groups.js';

const HELP = {
  __proto__: null,
  // Workloads
  Pod: ['A menor unidade que roda no cluster: um ou mais containers que dividem rede e volumes.', 'Ver se a aplicação está de pé, ler logs e investigar reinícios e erros.'],
  Deployment: ['Mantém um número de pods iguais rodando e troca a versão deles aos poucos.', 'Publicar aplicações sem estado, como APIs e sites, com atualização e volta de versão.'],
  StatefulSet: ['Mantém pods com nome fixo, ordem de criação e disco próprio.', 'Rodar bancos de dados, filas e outros sistemas que guardam dados.'],
  DaemonSet: ['Garante uma cópia do pod em cada nó, ou nos nós escolhidos.', 'Rodar agentes de log, monitoramento, rede e segurança.'],
  ReplicaSet: ['Mantém a quantidade de cópias de um pod. Normalmente é criado pelo Deployment.', 'Ver as versões anteriores de um Deployment e quantos pods cada uma tem.'],
  Job: ['Roda uma tarefa até terminar com sucesso e tenta de novo se falhar.', 'Executar migrações de banco, cargas de dados e rotinas pontuais.'],
  CronJob: ['Cria Jobs em horários programados, no formato do cron.', 'Agendar backups, relatórios e limpezas.'],
  HorizontalPodAutoscaler: ['Aumenta ou reduz o número de pods conforme CPU, memória ou outra métrica.', 'Acompanhar a carga sem ajustar réplicas à mão.'],
  PodDisruptionBudget: ['Define quantos pods precisam continuar no ar durante manutenções planejadas.', 'Evitar queda da aplicação quando nós são esvaziados ou atualizados.'],
  ReplicationController: ['Versão antiga do ReplicaSet: mantém a quantidade de cópias de um pod.', 'Só em aplicações legadas. Nas novas, use Deployment.'],
  PodTemplate: ['Modelo de pod guardado para ser usado por controladores.', 'Uso raro e interno. O comum é definir o modelo dentro do Deployment.'],
  ControllerRevision: ['Guarda o histórico de versões de StatefulSets e DaemonSets.', 'Ver ou recuperar uma configuração anterior deles.'],
  // Rede
  Service: ['Dá nome e endereço fixos a um grupo de pods e distribui o tráfego entre eles.', 'Fazer uma aplicação chamar outra, ou expor uma porta para fora do cluster.'],
  Ingress: ['Regras de entrada HTTP e HTTPS que levam um domínio ou caminho até um Service.', 'Publicar aplicações com domínio e TLS.'],
  IngressClass: ['Diz qual controlador (NGINX, Kong, Traefik…) atende os Ingress.', 'Escolher quem trata o tráfego quando há mais de um controlador.'],
  NetworkPolicy: ['Regras de quem pode falar com quais pods, na entrada e na saída.', 'Isolar aplicações e limitar acessos dentro do cluster.'],
  EndpointSlice: ['Lista os IPs e portas dos pods que estão por trás de um Service.', 'Descobrir por que um Service não responde: lista vazia indica que nenhum pod foi encontrado.'],
  Endpoints: ['Formato antigo da lista de IPs por trás de um Service, substituído pelo EndpointSlice.', 'Conferir destinos de um Service em ferramentas mais antigas.'],
  IPAddress: ['Registra cada IP já reservado para um Service.', 'Investigar conflito ou falta de IPs de Service.'],
  ServiceCIDR: ['Define a faixa de IPs que os Services podem usar.', 'Consultar ou ampliar a faixa de IPs do cluster.'],
  // Configuração
  ConfigMap: ['Guarda configurações em texto, separadas da imagem da aplicação.', 'Passar variáveis de ambiente e arquivos de configuração que não são sigilosos.'],
  Secret: ['Guarda dados sensíveis. O conteúdo fica em base64, que não é criptografia.', 'Passar senhas, tokens e certificados às aplicações.'],
  ResourceQuota: ['Limita o total de CPU, memória e objetos de um namespace.', 'Impedir que um time ou projeto consuma o cluster inteiro.'],
  LimitRange: ['Define valores padrão, mínimos e máximos de CPU e memória por container ou pod.', 'Garantir limites mesmo quando a aplicação não os declara.'],
  // Armazenamento
  PersistentVolumeClaim: ['Pedido de disco feito por uma aplicação, com tamanho e tipo.', 'Guardar dados que precisam sobreviver ao reinício do pod.'],
  PersistentVolume: ['O disco de verdade que atende a um PersistentVolumeClaim.', 'Ver onde os dados estão e o que acontece com eles quando o pedido é apagado.'],
  StorageClass: ['Tipos de disco disponíveis e como são criados.', 'Escolher entre, por exemplo, disco rápido ou econômico.'],
  CSIDriver: ['Registra um driver de armazenamento instalado no cluster.', 'Conferir quais sistemas de disco o cluster suporta.'],
  CSINode: ['Mostra quais drivers de armazenamento funcionam em cada nó.', 'Investigar por que um volume não monta em certo nó.'],
  CSIStorageCapacity: ['Informa quanto espaço resta em cada região ou grupo de nós.', 'Entender por que um pod com disco não encontra onde rodar.'],
  VolumeAttachment: ['Registra em qual nó cada disco está conectado.', 'Investigar disco preso em um nó ou que não conecta.'],
  VolumeAttributesClass: ['Perfis de desempenho que podem ser trocados em um disco já existente.', 'Mudar IOPS ou velocidade sem recriar o volume.'],
  // Cluster
  Node: ['Uma máquina do cluster, física ou virtual, onde os pods rodam.', 'Ver capacidade, saúde e versão das máquinas.'],
  Namespace: ['Divisão do cluster que agrupa e separa recursos.', 'Organizar por time, aplicação ou ambiente, com permissões e cotas próprias.'],
  // Permissões
  ServiceAccount: ['Identidade usada pelos pods para acessar a API do Kubernetes.', 'Dar a uma aplicação só as permissões de que ela precisa.'],
  Role: ['Lista de ações permitidas dentro de um namespace.', 'Definir o que pode ser feito ali. Só vale depois de ligada a alguém por um RoleBinding.'],
  RoleBinding: ['Entrega as permissões de uma Role ou ClusterRole a alguém, em um namespace.', 'Dar acesso a usuários, grupos ou aplicações em um só namespace.'],
  ClusterRole: ['Lista de ações permitidas que pode valer no cluster todo.', 'Definir acesso a nós e outros recursos globais, ou reaproveitar as mesmas regras em vários namespaces.'],
  ClusterRoleBinding: ['Entrega as permissões de uma ClusterRole a alguém, no cluster inteiro.', 'Dar acesso global. É aqui que se confere quem é administrador do cluster.'],
  // Sistema
  APIService: ['Registra uma API extra atendida por outro serviço dentro do cluster.', 'Investigar quando uma API, como a de métricas, está fora do ar.'],
  CertificateSigningRequest: ['Pedido de assinatura de certificado feito ao cluster.', 'Aprovar ou conferir certificados de nós e usuários.'],
  ComponentStatus: ['Situação dos componentes centrais do cluster. Está obsoleto.', 'Só uma conferência rápida; pode não refletir o estado real.'],
  DeviceClass: ['Categoria de dispositivo, como um tipo de GPU.', 'Oferecer hardware especial para os pods pedirem.'],
  ResourceClaim: ['Pedido de um dispositivo, como uma GPU, feito para um pod.', 'Reservar hardware especial e ver quem está usando.'],
  ResourceClaimTemplate: ['Modelo que cria um ResourceClaim para cada pod.', 'Dar um dispositivo próprio a cada cópia da aplicação.'],
  ResourceSlice: ['Lista os dispositivos disponíveis em cada nó.', 'Ver quais GPUs e outros dispositivos o cluster tem.'],
  FlowSchema: ['Classifica os pedidos feitos à API do Kubernetes.', 'Definir quais pedidos têm prioridade quando a API está sobrecarregada.'],
  PriorityLevelConfiguration: ['Define quanto da API cada nível de prioridade pode usar.', 'Evitar que um cliente sobrecarregue a API do cluster.'],
  Lease: ['Registro curto e renovado que indica quem está ativo.', 'Ver qual réplica é a líder de um controlador e se os nós estão respondendo.'],
  MutatingWebhookConfiguration: ['Chama um serviço que pode alterar objetos antes de serem salvos.', 'Entender quem inclui sidecars, etiquetas ou valores padrão sozinho.'],
  ValidatingWebhookConfiguration: ['Chama um serviço que aceita ou recusa objetos antes de serem salvos.', 'Descobrir por que a criação de um recurso foi recusada.'],
  ValidatingAdmissionPolicy: ['Regras de validação avaliadas pelo próprio cluster, sem serviço externo.', 'Impor padrões, como exigir etiquetas ou limites.'],
  ValidatingAdmissionPolicyBinding: ['Define onde uma ValidatingAdmissionPolicy vale e o que acontece se for violada.', 'Ativar uma regra só em certos namespaces, ou apenas como aviso.'],
  MutatingAdmissionPolicy: ['Regras que alteram objetos antes de serem salvos, sem serviço externo.', 'Preencher valores padrão automaticamente.'],
  MutatingAdmissionPolicyBinding: ['Define onde uma MutatingAdmissionPolicy vale.', 'Ativar a alteração só em certos namespaces ou recursos.'],
  NodeMetrics: ['Uso atual de CPU e memória de cada nó.', 'Achar máquinas sobrecarregadas, como no "kubectl top nodes".'],
  PodMetrics: ['Uso atual de CPU e memória de cada pod.', 'Achar aplicações que consomem demais, como no "kubectl top pods".'],
  PriorityClass: ['Define a importância de um pod em relação aos outros.', 'Garantir que o essencial rode primeiro quando falta espaço no cluster.'],
  RuntimeClass: ['Escolhe o motor que executa os containers.', 'Rodar pods com mais isolamento (gVisor, Kata) ou com suporte a GPU.'],
  StorageVersion: ['Informa em que versão os objetos estão gravados no cluster.', 'Uso interno, em atualizações do Kubernetes.'],
  StorageVersionMigration: ['Regrava objetos antigos em uma versão mais nova da API.', 'Preparar o cluster antes de remover versões antigas.'],
  // Fora dos grupos
  CustomResourceDefinition: ['Cria um tipo novo de recurso no Kubernetes.', 'Ver os tipos do seu projeto e de produtos instalados, e abrir os recursos de cada um.'],
};

const EVENTS = ['Avisos recentes do cluster sobre o que aconteceu com cada recurso.', 'Começar uma investigação: falhas de imagem, falta de recursos, reinícios e agendamento.'];

const INCIDENTS = ['Diagnóstico do namespace selecionado: o que está quebrado, a causa provável e o que mudou antes.', 'Começar por aqui quando algo parou de funcionar. Só lê o cluster, não altera nada. Se quiser, peça a opinião de um ou mais agentes de IA.'];

const CLUSTER = ['CPU e memória que cada nó, o control plane e os pods estão usando agora, contra o que existe. Vale para o cluster inteiro.', 'Ver se falta máquina, qual nó está cheio e quem mais consome. Depende do metrics-server instalado no cluster.'];

const ANALYSES = ['Pede a um ou mais agentes de IA uma análise de um componente, de um namespace ou do cluster: segurança, consumo, confiabilidade, erros no log ou o que você perguntar.', 'Ter uma segunda opinião antes de mudar algo. Cite um namespace na pergunta para analisar só ele. Você vê e edita o texto antes de ele ser enviado.'];

/** { title, what, use } de um tipo ou de uma tela; sem tipo, a ajuda de Eventos. */
export function helpFor(k) {
  if (k === 'incidents!') return { title: 'Incidentes', what: INCIDENTS[0], use: INCIDENTS[1] };
  if (k === 'cluster!') return { title: 'Uso do cluster', what: CLUSTER[0], use: CLUSTER[1] };
  if (k === 'analyses!') return { title: 'Análises com IA', what: ANALYSES[0], use: ANALYSES[1] };
  if (!k || k === 'events!') return { title: 'Eventos', what: EVENTS[0], use: EVENTS[1] };
  if (isCustom(k)) return { title: k.kind, what: `Tipo criado por CRD, da API ${apiGroup(k)}.`, use: 'Depende do projeto ou produto que o instalou. A descrição dos campos fica no manifesto da CRD.' };
  const [what, use] = HELP[k.kind] ?? [`Tipo nativo do Kubernetes, da API ${k.gv}.`, 'Consulte a documentação oficial do Kubernetes.'];
  return { title: k.kind, what, use };
}
export const hasHelp = (k) => Object.hasOwn(HELP, k.kind);
