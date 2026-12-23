// Redes de empresa costumam inspecionar as conexões e assinar tudo com um certificado próprio, instalado no sistema.
// O Node só confia na lista que traz embutida; aqui ele passa a aceitar também o que o sistema aceita, como o curl e o navegador.
import tls from 'node:tls';

// Esta variável, comum como atalho atrás de proxy de empresa, faria o painel aceitar qualquer certificado, e a chave de IA iria para quem estivesse no meio.
delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;

try {
  tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]);
} catch {} // Node antigo (antes do 22.19 ou do 24.5): segue só com a lista embutida
