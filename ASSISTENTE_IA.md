# Chrono (NekoDash AI) — Especificação do Assistente por Voz (Fase 1)

> **Chrono**: assistente de voz amigável, leve e sob demanda integrada à 4ª aba do **NekoDash** (substituindo a aba `Clima`, mantendo o card compacto de clima no `Dashboard`), alimentada pelo **Antigravity (`agy`)** da sua assinatura atual.

---

## 1. Visão Geral & Roadmap de Duas Fases

Este documento define a **Fase 1** de um ecossistema pessoal de assistentes:

| Fase | Onde roda | Perfil | Foco |
| --- | --- | --- | --- |
| **Fase 1 (atual)** | Aba **IA** no NekoDash (Linux Mint / Cinnamon, 5,6 GiB RAM) | Ultraleve, sob demanda, **0 MB em repouso** | Comandos rápidos no PC, dúvidas curtas, salvar notas/arquivos por voz |
| **Fase 2 (futura)** | Celular antigo dedicado (estilo "Jarvis") | Sempre ativo, mais recursos, avatar maior | Assistente contínuo, memória de longo prazo, automações avançadas |

> **Princípio de arquitetura:** Toda a lógica de voz, protocolo de estados e comunicação com o Antigravity fica isolada em um **worker desacoplado** (`ai-worker/`), facilitando reaproveitar o mesmo cérebro e contrato na Fase 2.

---

## 2. Objetivos & Regras Inegociáveis

1. **Identidade:** **Chrono**, tom descontraído e amigável, feita para bater papo leve e ajudar no dia a dia.
2. **100% conversável por voz (Entrada + Saída):** você fala pelo microfone e a Chrono responde em áudio PT-BR natural (`edge-tts`), com o avatar reagindo em tempo real.
3. **Usa o Antigravity que você já paga:** integração direta via CLI oficial `agy` (`/home/storm/.local/bin/agy`), sem chave de API cobrada à parte.
4. **Sob demanda (nunca ligada o tempo todo):**
   - Abrir o NekoDash no `Dashboard`, `Mídia` ou `Desempenho` **não** inicia a Chrono (0 MB de RAM extra, 0% de CPU).
   - A Chrono **só inicializa quando você entra na aba dela**.
5. **Entrada inteligente na aba:**
   - **Primeiro uso após ligar o PC** (detectado via `/proc/sys/kernel/random/boot_id`): a Chrono te cumprimenta de forma amigável (considerando horário + seu nome/preferências em `profile.md`) e logo em seguida abre o microfone automaticamente.
   - **Demais aberturas na mesma sessão do PC:** já inicia com o **microfone aberto**, com detecção automática de fim de fala (VAD).
6. **Desligamento gracioso (*Graceful Drain*):**
   - Se você fechar o NekoDash (ou sair da aba) enquanto ela estiver **ociosa**, ela desliga e libera toda a RAM.
   - Se você fechar enquanto ela estiver **processando, executando algo no PC ou falando**, ela **termina a tarefa e conclui a resposta** primeiro, e só depois encerra o processo e libera a memória.
   - Se você reabrir o painel enquanto ela ainda está terminando, a UI reconecta automaticamente na tarefa em andamento.
7. **Memória persistente leve:** lembra como você quer ser chamado, suas preferências e um resumo das últimas ações/conversas em arquivos locais (`~/.config/nekodash-ai/memory/`), reaproveitáveis na Fase 2.
8. **Ações práticas no PC (nível intermediário):** abrir aplicativos, ajustar volume/mídia, responder dúvidas rápidas, criar/salvar notas e arquivos no computador, consultar informações do sistema — pedindo confirmação por voz antes de qualquer ação destrutiva.

---

## 3. Layout da Aba IA no NekoDash (`760 × 408 px`)

A aba `Clima` é substituída na barra superior por `IA` (ou nome do assistente). O card de clima no `Dashboard` permanece intacto.

```text
┌────────────────────────────────────────────────────────────────────────┐
│  [Dashboard]       [Mídia]       [Desempenho]       [✦ IA]        [×]  │
├────────────────────────────────────────────────────────────────────────┤
│  ┌──────────────────────┐   ┌────────────────────────────────────────┐ │
│  │                      │   │  ● Ouvindo...          [Modelo] [Nova] │ │
│  │                      │   ├────────────────────────────────────────┤ │
│  │   [ Avatar Animado ] │   │                                        │ │
│  │   reage ao estado e  │   │  Você: "Salva uma nota lembrando de    │ │
│  │   ao volume da voz   │   │  pagar a internet amanhã"              │ │
│  │                      │   │                                        │ │
│  │   ▂▅▇▅▂  (ondas)     │   │  ⚙ Salvando em ~/Notas/lembretes.md    │ │
│  │                      │   │                                        │ │
│  │  ┌────────────────┐  │   │  IA: "Pronto! Salvei o lembrete de     │ │
│  │  │  🎤 Falar /    │  │   │  pagar a internet amanhã nas suas      │ │
│  │  │  Parar         │  │   │  notas."                               │ │
│  │  └────────────────┘  │   ├────────────────────────────────────────┤ │
│  │   Status: Pronto     │   │  [Campo opcional de texto...]   [Env]  │ │
│  └──────────────────────┘   └────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────┘
          252 px                                496 px
```

### 3.1. Sistema do Avatar Animado (PNGTuber + Animação Procedural em Cairo)

O avatar combina **14 a 16 sprites PNG leves (`220 × 220 px`)** com **animações procedurais em Cairo (~15–20 FPS)**, entregando expressividade alta com custo mínimo (**~3 MB de RAM total** e **~1,5–2% de CPU** apenas com a aba aberta; **0% fechado**).

#### Camadas de Animação
1. **Lip-sync em tempo real (fala batendo com a boca):**
   - O worker mede a amplitude (`rms`) do áudio TTS a cada ~60 ms (~16 FPS).
   - O avatar alterna instantaneamente entre `mouth_closed` → `mouth_half` → `mouth_open`, fechando nas pausas naturais entre frases, combinado a um leve *bounce* vertical/escala no Cairo.
2. **Vida contínua em espera (*idle*):**
   - **Respiração suave:** deslocamento senoidal contínuo de 2–3 px no eixo Y.
   - **Piscar natural:** intervalo aleatório entre 2,5 s e 5 s (~120 ms fechado, com chance ocasional de piscada dupla).
   - **Ações de espera (*fidgets*):** após alguns segundos ocioso, alterna para poses curtas de espera (olhando para o lado, expressão curiosa ou mexendo orelhas/cabelo).
3. **Estados de escuta, pensamento e trabalho:**
   - **Ouvindo (`listening`):** pose atenta + ondas de áudio em Cairo reagindo ao volume da **sua** voz no microfone.
   - **Pensando (`thinking`):** pose reflexiva + bolhinhas/partículas suaves em Cairo.
   - **Trabalhando no PC (`acting`):** loop entre `working_1` ↔ `working_2` (animação de digitação / "mão na massa") + indicador visual de progresso enquanto o `agy` executa comandos ou salva arquivos.
4. **Emoções dinâmicas controladas pela IA:**
   - A IA inicia cada resposta com uma tag invisível de humor: `[mood:neutral]`, `[mood:happy]`, `[mood:proud]`, `[mood:curious]`, `[mood:surprised]` ou `[mood:alert]`.
   - O worker **remove a tag antes de enviar para o TTS** e emite `{"event": "mood", "mood": "..."}` para o avatar exibir a expressão + micro-efeitos em Cairo (ex.: brilhinhos ✨ em `happy`/`proud`, interrogação em `curious`, alerta suave em `alert`).

#### Sprites Planejados (`assets/ai-avatar/` · `220 × 220 px` RGBA)

| Categoria | Arquivos | Uso |
| --- | --- | --- |
| **Base / Espera** | `idle.png`, `blink.png`, `idle_fidget.png` | Respiração, piscar natural e ação de espera |
| **Escuta / Pensando** | `listening.png`, `thinking.png` | Captando voz e aguardando resposta do `agy` |
| **Fala (Lip-sync)** | `talk_half.png`, `talk_open.png` | Alternam com `idle.png` (ou emoção ativa) conforme o `rms` do TTS |
| **Trabalhando** | `working_1.png`, `working_2.png` | Loop animado enquanto executa tarefas/salva arquivos no PC |
| **Emoções** | `happy.png`, `proud.png`, `curious.png`, `surprised.png`, `alert.png` | Expressões acionadas pela tag `[mood:...]` da própria IA |

*(14–16 sprites × ~194 KB em RGBA = **~2,7 a 3,1 MB na RAM**, pré-carregados sob demanda ao abrir a aba IA e facilmente substituíveis pelo usuário).*

### 3.2. Estados do Assistente

| Estado | Quando ocorre | Feedback visual / Avatar |
| --- | --- | --- |
| `offline` | Antes de abrir a aba IA ou após desligar | Desligado (nenhum processo rodando) |
| `booting` | Ao entrar na aba pela 1ª vez | Transição de "acordando" + status *"Iniciando…"* |
| `idle` | Pronto para ouvir | Respiração suave, piscar aleatório e *fidgets* de espera |
| `listening` | Microfone captando sua voz | Pose `listening` + ondas reativas ao nível do áudio (`rms`) |
| `transcribing` | Convertendo sua fala em texto | Pulso sutil + *"Entendendo…"* |
| `thinking` | `agy` gerando resposta | Pose `thinking` + partículas pensativas em Cairo |
| `acting` | `agy` executando ação no PC | Loop `working_1`/`working_2` + pill com resumo da ação (`⚙ Criando arquivo…`) |
| `speaking` | Reproduzindo resposta em voz | Lip-sync (`idle`/`talk_half`/`talk_open`) + emoção ativa (`[mood:...]`) + *bounce* suave |
| `draining` | Painel fechado com tarefa em curso | UI pausada no Cinnamon (0% CPU); worker finaliza tarefa/fala em background e encerra |
| `error` | Falha de rede, microfone ou cota | Pose `alert` + aviso curto em texto/voz |

---

## 4. Arquitetura Técnica

Para nunca travar o processo principal do `cinnamon` (single-threaded) e garantir liberação limpa de RAM, o sistema é dividido em duas camadas comunicando-se via **NDJSON sobre `stdin`/`stdout`**:

```mermaid
flowchart LR
    UI["NekoDash UI<br/>(desklet.js · St/Cairo)"]
    W["AI Worker<br/>(Python 3.12 · worker.py)"]
    MIC["Microfone<br/>(pw-record / parecord)"]
    STT["STT<br/>(Voz → Texto)"]
    AGY["Antigravity CLI<br/>(agy stream-json)"]
    TTS["TTS<br/>(Texto → Voz)"]
    SPK["Áudio<br/>(paplay)"]

    UI <-->|"NDJSON (Gio.Subprocess)"| W
    MIC --> W
    W --> STT --> W
    W <-->|"NDJSON stdin/stdout"| AGY
    W --> TTS --> SPK
```

### 4.1. Camada de UI (`nekodash-deskelet/` + `nekodash-extension/`)
- **`desklet.js`:**
  - Troca `"Clima"` por `"IA"` em `PAGES` (mantendo `_dashboardWeatherCard` e `_fetchWeather` no Dashboard).
  - Cria a página `_buildAiPage()` sob demanda na primeira visita.
  - Gerencia o subprocesso `python3 ai-worker/worker.py` via `Gio.Subprocess` com `STDIN_PIPE | STDOUT_PIPE`.
  - Lê eventos linha a linha de forma 100% assíncrona (`Gio.DataInputStream.read_line_async`) para atualizar avatar, ondas de áudio, transcrição e status.
  - Em `onClose()` (e ao trocar para outra aba, opcionalmente após grace period): pausa timers visuais e envia `{"cmd": "drain_and_shutdown"}` ao worker.
- **`extension.js`:**
  - Ajuste de foco de teclado apenas quando o campo de texto opcional estiver focado (ou uso de atalho de microfone sem roubar foco desnecessariamente).

### 4.2. Camada Worker (`nekodash-deskelet/ai-worker/worker.py`)
Processo Python isolado (usa Python 3.12 + `venv` dedicado dentro do projeto). Responsabilidades:
1. **Gerenciar o `agy`:**
   - Sobe `agy -p --input-format stream-json --output-format stream-json --model <modelo> --effort low` (com `--conversation <id>` para manter continuidade quando desejado).
   - Aplica um *system prompt* de assistente de voz: respostas diretas, naturais para ouvir em voz alta, sem blocos longos de markdown/código falados literalmente.
2. **Pipeline de Áudio (usando ferramentas nativas já presentes no sistema):**
   - **Captura:** `pw-record` ou `parecord` (já instalados no seu Mint) gravando PCM 16 kHz mono em memória/pipe + detecção automática de silêncio (VAD) para saber quando você terminou de falar (além de botão manual de parar/interromper).
   - **Reprodução:** `paplay` (já instalado) ou stream PCM direto no PipeWire/PulseAudio, calculando amplitude (`rms`) por chunk para animar o avatar falando.
3. **Graceful Drain:**
   - Mantém uma flag `busy` (`transcribing | thinking | acting | speaking`).
   - Ao receber `drain_and_shutdown`:
     - Se `not busy`: encerra `agy` e sai imediatamente (`exit 0`).
     - Se `busy`: marca `shutdown_pending = True`, conclui a ação no PC e termina a fala atual (podendo disparar `notify-send` ao concluir), fecha o `agy` e só então sai (`exit 0`).

### 4.3. Protocolo NDJSON (UI ↔ Worker)

**UI → Worker (`stdin`):**
```json
{"cmd": "start_listen"}
{"cmd": "stop_listen"}
{"cmd": "send_text", "text": "cria uma pasta projetos-ia"}
{"cmd": "cancel_turn"}
{"cmd": "new_session"}
{"cmd": "drain_and_shutdown"}
{"cmd": "cancel_drain"}
```

**Worker → UI (`stdout`):**
```json
{"event": "state", "state": "listening"}
{"event": "level", "source": "mic", "rms": 0.45}
{"event": "transcript", "role": "user", "text": "Qual a temperatura da minha CPU?"}
{"event": "action", "summary": "Consultando sensores do sistema"}
{"event": "mood", "mood": "happy"}
{"event": "delta", "role": "assistant", "text": "Sua CPU está em 52 graus."}
{"event": "level", "source": "tts", "rms": 0.68}
{"event": "session", "conversation_id": "abc-123"}
{"event": "done"}
{"event": "error", "message": "Microfone indisponível"}
```

---

## 5. Stack de Voz Definida (STT e TTS)

### Reconhecimento de Voz — STT (Você → Texto)
- **Primário (Nuvem gratuita — padrão):** **Groq Whisper** (`whisper-large-v3-turbo`), latência de ~0,4–0,8 s, excelente em PT-BR e apenas **~15 MB de RAM**.
- **Plano B (Fallback automático local):** **`whisper.cpp`** (`ggml-base-q5_0.bin`, ~57 MB em disco). Só é invocado automaticamente se o Groq falhar (sem chave, timeout, erro de rede ou limite atingido), transcreve em ~1–2 s no Ryzen 5 5500U e libera a RAM (~150–250 MB) logo ao terminar.

### Síntese de Voz — TTS (Chrono → Você)
- **Escolhido:** **`edge-tts`** (vozes neurais PT-BR gratuitas, sem chave de API, ~20 MB de RAM e máxima naturalidade/fluidez em português).
  - Voz principal sugerida: **`pt-BR-ThalitaMultilingualNeural`** (expressiva, jovem e natural) ou **`pt-BR-FranciscaNeural`** (suave e limpa) — selecionável na configuração.
- **Reprodução:** decodificação para PCM + `paplay` com medição de amplitude (`rms`) a cada ~60 ms para *lip-sync* preciso.

---

## 5.1. Sistema de Memória Persistente da Chrono

Manter uma única conversa eterna no `agy` deixaria as respostas lentas e gastaria mais cota. Em vez disso, usamos **memória local leve em Markdown** em `~/.config/nekodash-ai/memory/`:

| Arquivo | Tamanho | Papel |
| --- | --- | --- |
| `profile.md` | ~1–2 KB | Como você quer ser chamado, preferências pessoais, pastas padrão, apelidos e fatos duradouros |
| `history_summary.md` | ~2–4 KB | Resumo enxuto das últimas 15–20 interações/tarefas importantes (rotacionado automaticamente) |
| `~/.cache/nekodash-ai/last_boot_id` | 36 bytes | Guarda o `/proc/sys/kernel/random/boot_id` para saber se é o 1º uso após ligar o PC |

**Como funciona na prática:**
1. Ao iniciar uma sessão da Chrono, o worker injeta `profile.md` + as entradas mais recentes de `history_summary.md` no contexto inicial do `agy` (custa pouquíssimos tokens e mantém o chat rápido).
2. A Chrono tem instrução explícita no `system_prompt.md` para **atualizar `profile.md` sozinha** quando você disser coisas como *"me chama de X"*, *"salva que eu prefiro Y"* ou *"lembra que minha pasta de notas é Z"*.
3. Ao finalizar tarefas relevantes, registra uma linha curta em `history_summary.md` (ex.: `- 2026-12-23: salvou lembrete de pagar internet em ~/Notas/lembretes.md`).
4. **Reaproveitamento na Fase 2:** basta levar essa pasta `memory/` para o Jarvis no celular antigo que ele já te conhece desde o primeiro minuto.

---

## 6. Ciclo de Vida & Consumo de Recursos

```mermaid
stateDiagram-v2
    [*] --> Offline
    Offline --> Booting: Usuário abre a aba IA
    Booting --> Idle: Worker + agy prontos
    Idle --> Listening: Clique Mic / Auto-listen
    Listening --> Transcribing: Fim de fala (VAD ou clique)
    Transcribing --> Thinking: Texto enviado ao agy
    Thinking --> Acting: agy executa comando/arquivo
    Acting --> Thinking: Resultado da ferramenta
    Thinking --> Speaking: Resposta gerada (TTS)
    Speaking --> Idle: Áudio concluído (painel aberto)

    Idle --> Offline: Fechou painel / timeout inativo
    Transcribing --> Draining: Fechou painel
    Thinking --> Draining: Fechou painel
    Acting --> Draining: Fechou painel
    Speaking --> Draining: Fechou painel
    Draining --> Idle: Usuário reabriu a aba IA
    Draining --> Offline: Tarefa e fala concluídas
```

### Orçamento Estimado de Recursos (Ryzen 5 5500U · 5,6 GiB RAM)

| Cenário | RAM extra | CPU |
| --- | --- | --- |
| NekoDash fechado ou nas abas Dashboard / Mídia / Desempenho | **0 MB** | **0%** |
| Avatar animado PNGTuber (14–16 sprites `220×220` + efeitos Cairo) | **~3 MB** | 1,5–2% (só aberto) |
| Aba IA aberta em conversa ativa (avatar + `worker` + `agy` + `edge-tts`) | **~165–245 MB** | 2–5% (picos breves no STT local) |
| NekoDash fechado durante `draining` (terminando tarefa) | ~160–240 MB temporário | volta a **0%** e **0 MB** assim que termina |

---

## 7. Ações no PC & Regras de Segurança

Como o `agy` pode executar comandos e manipular arquivos no seu Linux Mint, definiremos **três níveis de autonomia** no prompt/configuração do assistente:

1. **Execução livre (automática):**
   - Ler informações (hora, clima, uso de CPU/RAM, arquivos de texto, pesquisar dúvidas).
   - Abrir aplicativos (`xdg-open`, navegador, terminal, editor, Spotify).
   - Controlar mídia/volume (`playerctl`, `pactl`).
   - Criar e salvar notas/arquivos em pastas seguras configuradas (ex.: `~/Notas`, `~/Documentos/NekoNotes`).
2. **Confirmação por voz obrigatória antes de agir:**
   - Apagar ou sobrescrever arquivos existentes fora da pasta de notas.
   - Instalar/remover pacotes ou rodar comandos com impacto no sistema.
   - Enviar mensagens, e-mails ou publicar algo externamente.
3. **Bloqueado por padrão no modo voz:**
   - Comandos destrutivos amplos (`rm -rf`, formatação, alterações em `/etc` ou `sudo` sem solicitação explícita no terminal).

### Diretrizes de Personalidade & Fala
- Respostas curtas e conversacionais (idealmente 1 a 3 frases), otimizadas para serem **ouvidas**, não lidas.
- Sem listas gigantes, tabelas ou blocos de código narrados em voz alta — quando gerar algo maior (ex.: um código ou lista longa), salva em arquivo ou exibe no painel e avisa por voz (*"Salvei o script na sua pasta de notas"*).
- Prefixo invisível de emoção no início de cada resposta (`[mood:neutral|happy|proud|curious|surprised|alert]`) para sincronizar a expressão do avatar automaticamente sem ser lido no áudio.

---

## 8. Estrutura de Arquivos Planejada

```text
NekoDash/
├── README.md
├── ASSISTENTE_IA.md              # Esta especificação
├── nekodash-extension/
│   ├── extension.js              # Ajuste de foco de teclado + lifecycle
│   └── metadata.json
└── nekodash-deskelet/
    ├── assets/
    │   ├── bongo-cat.gif
    │   └── ai-avatar/            # Sprites PNG 220×220 (idle, blink, fidget, talk, working, moods)
    ├── ai-worker/
    │   ├── worker.py             # Orquestrador NDJSON (mic + STT + agy + TTS + drain)
    │   ├── audio.py              # Captura (pw-record/parecord), VAD e playback (paplay)
    │   ├── stt.py                # Adaptador STT (whisper.cpp / Groq / Vosk)
    │   ├── tts.py                # Adaptador TTS (edge-tts / piper)
    │   ├── system_prompt.md      # Personalidade, regras de fala e limites de segurança
    │   └── requirements.txt
    ├── desklet.js                # Nova aba IA substituindo a aba Clima
    └── metadata.json
```

---

## 9. Plano de Implementação (Etapas)

> **Ordem recomendada:** construir primeiro a infraestrutura + voz + aba com um **avatar placeholder funcional** (já com *lip-sync*, respiração, piscar e estados funcionando), e na etapa seguinte criar e encaixar os **sprites finais da Chrono** em `assets/ai-avatar/` — assim validamos toda a conversa por voz e o consumo real de RAM antes de refinar a arte.

1. **Etapa 1 — Core do Worker + `agy` + Memória:** ✅ concluída (`worker.py`, `memory.py`, `agy_client.py`, `boot_id`, *graceful drain*).
2. **Etapa 2 — Pipeline de Voz (STT + TTS):** ✅ concluída (`audio.py` com WebRTC VAD + `pw-record`, `stt.py` Groq + `pywhispercpp` aquecido, `tts.py` `edge-tts` em streaming real com pronúncia `Crôno`).
3. **Etapa 3 — Aba Chrono + Motor de Animação no NekoDash:** ✅ concluída (`desklet.js` + `extension.js`).
4. **Etapa 4 — Design & Sprites Finais da Chrono:** gerar os 14 sprites `220×220 px` RGBA a partir da arte oficial da Chrono e instalar em `assets/ai-avatar/`.
5. **Etapa 5 — Polimento & Validação:** calibrar transições/alinhamento dos sprites, testar *graceful drain* e medir o consumo real de RAM.
6. **Etapa 6 (Futura) — Sistema de Personalidades Alternáveis:** permitir criar e alternar rapidamente entre diferentes personalidades da Chrono direto pela aba (ou por comando de voz).

---

## 9.1. Arquitetura Planejada para Personalidades Alternáveis (Etapa 6)

Para permitir trocar de personalidade a qualquer momento sem misturar estilos nem duplicar código, cada personalidade será um pacote leve em `~/.config/nekodash-ai/personalities/<id>/` (com perfis padrão incluídos no repositório):

```text
~/.config/nekodash-ai/
├── memory/
│   ├── profile.md                 # Compartilhado entre todas as personalidades (seu nome, preferências)
│   └── history_summary.md         # Compartilhado (histórico de tarefas no PC)
└── personalities/
    ├── chrono-amigavel/           # Padrão: descontraída e parceira de papo
    │   ├── personality.json       # nome, voz TTS, velocidade, pronúncia, modelo agy, saudação
    │   ├── prompt.md              # instruções de tom, humor e comportamento
    │   └── avatar/                # (opcional) sprites próprios; se omitido, herda o avatar padrão
    ├── jarvis-foco/               # Direto ao ponto, formal, zero enrolação
    │   ├── personality.json
    │   └── prompt.md
    └── dev-tutor/                 # Focado em programação, terminal e debugging
        ├── personality.json
        └── prompt.md
```

### Exemplo de `personality.json`
```json
{
  "id": "chrono-amigavel",
  "name": "Chrono",
  "badge": "Amigável",
  "tts_voice": "pt-BR-ThalitaMultilingualNeural",
  "tts_rate": "+6%",
  "tts_pronunciation": {"chrono": "Crôno"},
  "agy_model": "Gemini Hydrogen (Low)",
  "greeting_template": "{salutation}, {name}! Chrono na área. O que vamos fazer hoje?",
  "avatar_dir": ""
}
```

### Como funcionará na prática
- **Troca na UI:** um pill clicável no cabeçalho da aba Chrono (ao lado de `Nova`) abre um seletor compacto de personalidade — ou você simplesmente fala *"Chrono, entra no modo foco"*.
- **Troca instantânea:** o comando NDJSON `{"cmd": "set_personality", "id": "..."}` recarrega `prompt.md`, ajusta voz/velocidade do TTS e (se houver pasta `avatar/` própria) troca os sprites na hora, mantendo o seu `profile.md` intacto!
- **Portável para a Fase 2 (Jarvis no celular antigo):** basta copiar a mesma pasta `personalities/` + `memory/`.

---

## 10. Decisões Fechadas & Pendentes

- [x] **Nome e personalidade:** **Chrono**, tom descontraído e amigável.
- [x] **Estilo técnico do avatar:** PNGTuber (14–16 sprites leves `220×220`) + animação procedural em Cairo (*lip-sync*, respiração, piscar, *fidgets*, loop de trabalhando e emoções via `[mood:...]`).
- [x] **STT:** **Groq Whisper** (nuvem gratuita, rápido, ~15 MB RAM) com **fallback automático para `whisper.cpp` local**.
- [x] **TTS:** **`edge-tts`** PT-BR (mais natural e fluida, ~20 MB RAM — testar `ThalitaMultilingualNeural` vs `FranciscaNeural`).
- [x] **Acionamento do microfone:** abre automaticamente ao entrar na aba; no **1º uso após ligar o PC**, a Chrono cumprimenta de forma amigável antes de começar a ouvir.
- [x] **Autonomia no PC:** nível intermediário (ações seguras direto; confirmação por voz para ações destrutivas/sistema).
- [x] **Memória persistente:** arquivos locais `profile.md` + `history_summary.md` em `~/.config/nekodash-ai/memory/`.
- [ ] **Visual final dos sprites da Chrono:** definir aparência na Etapa 4 (ou antes, se preferir aprovar o conceito visual primeiro).
- [ ] **Chave gratuita da Groq (`GROQ_API_KEY`):** configurar em `~/.config/nekodash-ai/config.env` para ativar o STT primário na nuvem (sem ela, cai automaticamente no `whisper.cpp`).
