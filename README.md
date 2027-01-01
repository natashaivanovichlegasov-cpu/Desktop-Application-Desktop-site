# Wazzima Desktop

Ambiente de área de trabalho em **TypeScript / React** inspirado no repositório [WikiDesktop](https://github.com/natashaivanovichlegasov-cpu/WikiDesktop), contendo exclusivamente seus **aplicativos e recursos desktop** (sem funções wiki).

Conta com autenticação **Google Sign-In**, personalização individual persistida por usuário no **Firebase Firestore** (banco **`Don't play fool, Chronus`**) e **criptografia opcional no navegador (AES-256-GCM)**.

---

## Principais Funcionalidades

### Shell do Sistema Desktop
- **Gerenciador de Janelas**: arrastar, redimensionar, minimizar, maximizar, restaurar, organizar em cascata, foco por camada (`z-index`) e aviso de alterações não salvas ao fechar.
- **Área de Trabalho Personalizável**: ícones arrastáveis com salvamento de coordenadas, menu de contexto próprio (Shift + botão direito mantém o menu do navegador), papéis de parede e tema claro/escuro.
- **Barra de Tarefas e Menu Iniciar**: acesso rápido por categoria, lista de janelas abertas, ferramentas do sistema, exibição de conta conectada e botão para sair.
- **Busca Global (`Ctrl+K`)**: abertura instantânea de aplicativos e ações rápidas.
- **Atalhos Globais**:
  - `Ctrl+K` / `Cmd+K` — Busca global
  - `Ctrl+Shift+Esc` — Gerenciador de Tarefas
  - `` Ctrl+` `` / `` Cmd+` `` — Console do Sistema
  - `Esc` — Fecha menus e popups abertos
- **Favicon personalizado**: ícone próprio configurado para navegador e atalhos móveis.

---

### Login Google & Banco Firebase (`Don't play fool, Chronus`)
- **Conta individual por usuário**: cada conta Google possui seu próprio desktop isolado (tema, papel de parede, posição dos ícones, aparência, galeria local do Paint, notas, desenhos na nuvem e backups).
- **Persistência automática**: alterações de personalização da área de trabalho são sincronizadas automaticamente com o Firestore (`dont-play-fool-chronus`, exibido como **`Don't play fool, Chronus`**).
- **Regras de segurança estritas (`firestore.rules`)**: acesso restrito exclusivamente ao proprietário autenticado com e-mail verificado, validação de campos, limites de tamanho e proteção contra sobrescrita de `ownerId` e `createdAt`.
- **Sincronização manual e gerenciamento (`Chronus DB`)**:
  - Salvar e restaurar preferências do desktop.
  - Criar, listar e excluir **Notas** na nuvem.
  - Criar, restaurar e excluir **Backups** do workspace do usuário.
  - Visualizar e gerenciar **Desenhos do Paint** sincronizados na nuvem.

---

### Criptografia Opcional no Navegador (LGPD & Privacidade Zero-Knowledge)
- **Escolha no primeiro acesso**: ao entrar pela primeira vez com a conta Google, o usuário escolhe entre:
  - **Ativar criptografia com senha forte** (mínimo de **12 caracteres**, com **letras maiúsculas**, **minúsculas** e pelo menos **3 números**), cifrando todas as preferências, notas, desenhos e backups antes de enviá-los ao Firestore.
  - **Usar sem criptografia adicional**, com opção de ativar depois dentro do aplicativo **Chronus DB** (recriptografando os registros existentes).
- **Especificações técnicas**:
  - Cifragem autenticada **AES-256-GCM** com vetor de inicialização (IV) aleatório de 12 bytes por gravação.
  - Derivação de chave via **PBKDF2-HMAC-SHA256** (210.000 iterações) com salt aleatório de 16 bytes por usuário.
  - Chaves `CryptoKey` não exportáveis, mantidas **apenas em memória** durante a sessão e descartadas ao sair da conta.
- **Verificação de senha no login**:
  - Ao entrar novamente, o usuário deve digitar a senha de criptografia.
  - Se a senha estiver incorreta, o desbloqueio é recusado, arquivos protegidos não abrem e o sistema exibe um aviso claro de senha incorreta.
- **Alerta de senha irrecuperável e LGPD**:
  - Durante a criação da senha, o usuário é alertado de que **é impossível resgatar a senha original** em caso de perda ou esquecimento.
  - Nem mesmo o burocrata, administradores ou programadores têm acesso à senha ou ao conteúdo cifrado; conforme a **LGPD**, os dados são restritos exclusivamente ao usuário.

---

## Aplicativos Integrados (25)

### Sistema
- **Arquivos (`Navegador de Arquivos`)**: explorador unificado de aplicativos, categorias e recursos do desktop.
- **Aparência (`Personalização & Aparência`)**: temas claro/escuro, papéis de parede, dimensões, transparência e opções de acessibilidade.
- **Ger. Tarefas (`Gerenciador de Tarefas`)**: acompanhamento de janelas abertas, uso de memória JS, nós DOM e FPS em tempo real.
- **Console (`Console do Sistema`)**: terminal de comandos para abrir apps, alternar tema/papel de parede e inspecionar o estado do desktop.
- **Propriedades**: informações do sistema e dos atalhos da área de trabalho.
- **Chronus DB (`Banco Firebase`)**: gestão de sincronização, notas, backups, desenhos na nuvem e criptografia da conta.

### Escritório
- **Writer**: editor de documentos de texto com páginas, tabelas e exportação.
- **Calc**: planilhas com múltiplas abas, fórmulas e exportação CSV/XLS.
- **Impress**: editor de apresentações com slides, temas e transições.
- **Draw**: editor vetorial para diagramas, fluxogramas e ilustrações.
- **Math**: compositor de fórmulas e expressões matemáticas.

### Criação & Mídia
- **GIMP**: editor de imagem raster com camadas, filtros, pincéis e modos de mesclagem.
- **Paint**: editor de imagens em formato JSON com galeria isolada por usuário, sincronização criptografada na nuvem e exportação PNG, JPG e GIF.
- **Estúdio MIDI**: piano roll multipista, sintetizador Web Audio e exportação MIDI/WAV/MP3.
- **Alpha Player V1**: editor de vídeo multipista com timeline, LUTs, cenas e exportação MP4/WebM.
- **livrewww Studio**: estúdio de captura, cenas, áudio e gravação local em WebM.
- **Arena 3D**: cena interativa 3D renderizada com Three.js e áudio procedural.

### Engenharia & CAD
- **CAD Studio**: editor CAD 2D compatível com DXF e DWG (via LibreDWG WebAssembly).
- **CAD WAZ 3D**: modelagem paramétrica mecânica 3D com peças, materiais e exportação STL/GLB.
- **Editor VTF**: editor de texturas Valve Texture Format com compressão DXT e normal maps.
- **BSPSRC**: descompilador Source Engine BSP para Hammer VMF com visualização 2D.
- **Hammer Online**: editor Valve Hammer no navegador com 4 vistas (3D Three.js com cache incremental, navegação `WASD`/`QE`, normal maps `$bumpmap` e pré-visualização de luzes + 2D com 8 alças de redimensionamento), histórico Desfazer/Refazer (`Ctrl+Z`/`Ctrl+Y`), formas (`Bloco`, `Rampa`, `Cilindro`), **Make Hollow**, **Tie to Entity**, **Face Edit Sheet** (escala/shift/rotação/Fit e substituição em lote de texturas), **VisGroups** & outliner da cena, detecção de *leaks* e estatísticas de lightmap, leitura de `.vpk`, pasta de modelos `.mdl`, pasta raiz em tempo real e scripts `VBSP`/`VVIS`/`VRAD`.

### Utilitários
- **Bloco de Notas**: editor multi-abas com suporte a Markdown, busca regex e salvamento automático.
- **Calculadora**: modos padrão, científico, programador 64-bit, datas e conversores.
- **Dicionário**: consulta da Língua Portuguesa com integração online via proxy no servidor.

---

## Servidor Express & Rotas de API

O servidor (`server.ts`) serve o aplicativo React/Vite na porta `3000` com proteção Helmet (`serverSecurity.ts`) e disponibiliza:
- `GET /api/health` — verificação de disponibilidade do serviço.
- `GET /api/music` — listagem das faixas `.mp3` disponíveis em `public/music`.
- `GET /music/*.mp3` — reprodução estática segura de faixas de áudio (com bloqueio de *path traversal*, bytes nulos, dotfiles e extensões não-`.mp3`).
- `GET /api/dictionary?word=...` — consulta com cache e limite de taxa (`60 req/min` por IP) ao Dicionário Aberto para o aplicativo Dicionário.

---

## Estrutura Principal do Projeto

```text
├── public/                     # Recursos estáticos (favicon, músicas, WebAssembly)
├── src/
│   ├── assets/images/          # Papéis de parede e emblema do sistema
│   ├── components/             # Aplicativos desktop, shell, login e janelas
│   ├── lib/                    # Firebase, criptografia (cryptoBox), sanitização (docsCodec), galeria local e motores
│   ├── services/               # Sincronização Firestore com envelope criptografado
│   ├── types/                  # Tipagens TypeScript do desktop
│   ├── App.tsx                 # Shell principal, autenticação Google e gerenciamento de janelas
│   └── index.css               # Estilos globais Tailwind CSS v4 e variáveis de aparência
├── tests/
│   ├── unit/                   # Testes unitários e de segurança (Vitest)
│   └── e2e/                    # Testes HTTP/E2E de segurança (Playwright)
├── .lighthouserc.json          # Metas e configuração do Lighthouse CI
├── firebase-blueprint.json     # Esquema das coleções Firestore
├── firestore.rules             # Regras de segurança publicadas no Firebase
├── playwright.config.ts        # Configuração do Playwright
├── security_spec.md            # Especificação de segurança e invariantes do banco
├── server.ts                   # Servidor Express + Vite (dev) / arquivos estáticos (prod)
├── serverSecurity.ts           # Helmet, Permissions-Policy, rate limiter e validações de caminho/XML
├── vitest.config.ts            # Configuração do Vitest
└── walkthrough.md              # Resumo de segurança e verificação dos testes
```

---

## Segurança, Qualidade & Testes

- **Helmet (`serverSecurity.ts`)**: cabeçalhos HTTP de segurança (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` e `HSTS` em produção), compatíveis com pré-visualização em iframe e popup do Google Sign-In, além de limite de taxa (`60 req/min` por IP) em `/api/dictionary`.
- **Proteção contra conteúdo inseguro (Writer & Vite)**: `sanitizeDocHtml` remove scripts, tags perigosas, eventos inline e estilos inseguros tanto ao carregar documentos/revisões quanto antes de renderizá-los no editor, e aplica `rel="noopener noreferrer"` em links externos. O Vite bloqueia o acesso direto a `.env*`, regras `.rules`, `server.ts`, `serverSecurity.ts` e arquivos de configuração/teste.
- **Vitest (`vitest.config.ts`)**: **15 testes aprovados** (4 arquivos) cobrindo criptografia AES-256-GCM/PBKDF2 (12+ caracteres, maiúscula, minúscula, 3+ números, senha incorreta, adulteração de ciphertext), sanitização HTML, validação de URLs, confinamento de caminhos, cabeçalhos Helmet, rate limiting e isolamento da galeria por conta Google.
- **Playwright (`playwright.config.ts`)**: **4 testes HTTP aprovados** validando cabeçalhos Helmet, remoção de `X-Powered-By`, favicon, metadados, bloqueio de *path traversal* em `/music` e validação de entrada em `/api/dictionary`. O teste visual com navegador está pronto para execução em ambientes com Chromium instalado.
- **Lighthouse CI (`.lighthouserc.json`)**: auditoria automatizada de acessibilidade, boas práticas, SEO e desempenho (com `aria-label` nos controles de visibilidade de senha, `theme-color` e `robots` configurados).
- **Auditoria de dependências (`bun audit`)**: 612 pacotes verificados, **0 vulnerabilidades** conhecidas.
- **Relatório completo**: consulte [`walkthrough.md`](./walkthrough.md) e [`security_spec.md`](./security_spec.md).

---

## Scripts Disponíveis

```bash
npm run dev         # Inicia o servidor Express + Vite em desenvolvimento (porta 3000)
npm run build       # Gera o build de produção em dist/
npm run start       # Executa o servidor de produção
npm run lint        # Validação de tipos TypeScript (tsc --noEmit)
npm run test        # Executa testes unitários e de segurança (Vitest)
npm run test:watch  # Executa o Vitest em modo observação
npm run test:e2e    # Executa testes HTTP/E2E de segurança (Playwright)
npm run lhci        # Executa auditoria Lighthouse CI (.lighthouserc.json)
```
