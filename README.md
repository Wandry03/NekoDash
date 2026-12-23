# NekoDash

> Uma ilha dinâmica e interativa com assistente de voz IA para Cinnamon — **v1.1.0**

Painel flutuante de informações, mídia, telemetria e **assistente de voz IA (Chrono)** para **Linux Mint com Cinnamon**, com visual escuro fosco minimalista inspirado no [Caelestia Shell](https://github.com/caelestia-dots/shell), gráficos vetoriais nativos em Cairo, barra de progresso ondulada animada, mascote Bongo Cat e avatar PNGTuber reativo à voz.

## Capturas de tela

### Dashboard
![Dashboard do NekoDash](screenshots/dashboard.jpg)

### Mídia
![Página de Mídia do NekoDash](screenshots/midia.png)

### Desempenho
![Página de Desempenho do NekoDash](screenshots/desempenho.png)

### Chrono (Assistente de Voz IA)
![Página da Chrono no NekoDash](screenshots/chrono.png)

### Expressões do Avatar (PNGTuber · 14 sprites RGBA)
![Sprites de expressão da Chrono](screenshots/chrono-sprites.png)

## Novidades da v1.1.0

- **Nova aba `Chrono` (Assistente de Voz IA sob demanda)** no lugar da antiga aba de Clima (o card de clima atual continua no `Dashboard`):
  - **Avatar PNGTuber + Cairo (~2,58 MB de RAM):** 14 sprites `220 × 220 px` RGBA com *lip-sync* sincronizado ao áudio (`rms`), respiração contínua, piscar natural aleatório, *fidgets* em espera, loop animado de trabalho (`working_1` ↔ `working_2` no teclado holográfico) e emoções dinâmicas controladas pela IA (`[mood:happy|proud|curious|surprised|alert]`).
  - **Conversa contínua por voz (PT-BR):** captura via `pw-record` / `parecord` com detector híbrido `webrtcvad`, STT híbrido (**Groq Whisper** na nuvem + **plano B local `pywhispercpp` `small`** com normalização de áudio) e saída de voz neural **`edge-tts` em streaming real** via GStreamer → `paplay`.
  - **Roteamento inteligente de modelos (`agy`) + indicador ao vivo:** alterna automaticamente conforme a complexidade da tarefa e o saldo real de cota (`agy usage`, 0 tokens) entre **`Gemini Hydrogen (Low)`** (rápido/econômico), **`Claude Sonnet 5.5 (Low)`** (tarefas complexas ou economia da cota Gemini) e **`Gemini Carbon (Low)`**, exibindo o modelo ativo em um pill no topo da aba (`✦ Hydrogen`, `✦ Sonnet 5.5`, `✦ Local · 0 tok`).
  - **Comandos de voz `"Chrono, acorde"` e `"Chrono, dormir"`:** daemon leve opcional (`wake_daemon.py` com `webrtcvad` + `Vosk` PT-BR) com **botão liga/desliga** no topo da aba Chrono — abre o NekoDash direto na aba da IA ou fecha tudo suavemente.
  - **Ações rápidas no PC (0 tokens):** abrir Spotify/apps desacoplados, buscar/tocar músicas, pausar/pular faixas e ajustar volume, além de tarefas gerais pelo Antigravity CLI (`agy`).
  - **Memória persistente & *Graceful Drain*:** salva seu perfil e histórico recente em `~/.config/nekodash-ai/memory/` (`profile.md` e `history_summary.md`), cumprimenta automaticamente no 1º uso após ligar o PC (`/proc/sys/kernel/random/boot_id`), só inicializa ao entrar na aba e, se o painel for fechado durante uma tarefa, termina primeiro antes de desligar e liberar a RAM (0 MB em repouso).
  - **Log de erros dedicado:** falhas de microfone, STT, TTS, `agy`, apps ou extensão são gravadas automaticamente em `~/.cache/nekodash-ai/errors.log`.

## Recursos gerais

- **Dashboard (`760 × 408 px`)** com grade simétrica e paleta obsidiana/grafite (`#0c0c0d` / `#181819` / `#d8d8dc`):
  - **Clima** atual configurável via `WEATHER_CONFIG` (padrão: São Paulo, SP; ícone outline Cairo + temperatura + condição via Open-Meteo).
  - **Sessão** com avatar circular (`~/.face`, `~/.face.icon`, AccountsService ou silhueta fallback), emblema Mint, badge de uptime, pill do desktop e tempo ligado em tempo real.
  - **Relógio vertical** (`HH` / `•••` / `MM`) atualizado automaticamente.
  - **Calendário mensal interativo** com navegação `<` / `>` in-place, dias adjacentes apagados e selo recortado no dia atual.
  - **Anéis de progresso segmentados** (CPU, RAM e disco `/`) com ícones Cairo — passar o mouse revela o percentual exato.
  - **Player de mídia vertical** com capa quadrada em moldura recortada de 12 lóbulos, arco de progresso ondulado animado enquanto toca, controles e **Bongo Cat animado (`assets/bongo-cat.gif`)**.
- **Mídia**: capa ampliada em moldura recortada, barra de progresso linear ondulada animada, tempos, controles amplos e Bongo Cat animado.
- **Desempenho**: 3 anéis grandes (`CPU`, `MEMÓRIA`, `DISCO · /`), sparkline de rede em tempo real e resumo de sistema/kernel.
- **Chrono**: avatar PNGTuber animado, ondas de voz reativas, pill do modelo ativo, botão `Acordar` (liga/desliga wake-word), transcrição rolável e campo de texto opcional.
- **Desempenho leve e fluido**:
  - Painel persistente registrado via `Main.layoutManager.addChrome()` (sem perda de cliques ao fechar/reabrir).
  - Abas persistentes e páginas criadas sob demanda (`show()` / `hide()`), sem destruir widgets ao navegar.
  - Timers e animações pausados automaticamente ao fechar o painel (0% de CPU em repouso).

## Estrutura do projeto

```text
NekoDash/
├── README.md
├── ASSISTENTE_IA.md
├── screenshots/
│   ├── dashboard.jpg
│   ├── midia.png
│   ├── desempenho.png
│   ├── chrono.png
│   └── chrono-sprites.png
├── nekodash-extension/
│   ├── extension.js
│   └── metadata.json
└── nekodash-deskelet/
    ├── assets/
    │   ├── bongo-cat.gif
    │   └── ai-avatar/            # 14 sprites PNG 220×220 RGBA da Chrono
    ├── ai-worker/
    │   ├── worker.py             # Orquestrador NDJSON + graceful drain
    │   ├── wake_daemon.py        # Daemon "Chrono, acorde / dormir" (Vosk + VAD)
    │   ├── model_router.py       # Roteamento inteligente + monitor de cota
    │   ├── agy_client.py         # Integração Antigravity CLI (stream-json)
    │   ├── audio.py              # Captura pw-record/parecord + WebRTC VAD + RMS
    │   ├── stt.py                # Groq Whisper + fallback local pywhispercpp
    │   ├── tts.py                # edge-tts PT-BR em streaming via GStreamer/paplay
    │   ├── pc_actions.py         # Ações rápidas locais (Spotify, mídia, volume, apps)
    │   ├── memory.py             # Memória persistente (profile.md / history_summary.md)
    │   ├── error_log.py          # Log estruturado em ~/.cache/nekodash-ai/errors.log
    │   ├── system_prompt.md      # Personalidade, emoções e regras de segurança
    │   ├── requirements.txt
    │   └── setup.sh
    ├── desklet.js
    └── metadata.json
```

## Requisitos

- Linux Mint com Cinnamon (compatível com 5.4 a 6.8; validado em Cinnamon 6.6.9).
- `playerctl`, `curl`, `python3`, PipeWire/PulseAudio (`pw-record`/`parecord`, `paplay`, `pactl`) e GStreamer (`gst-launch-1.0` com `mpg123audiodec`).
- Antigravity CLI (`agy`) autenticado para o cérebro da Chrono.

```sh
sudo apt update
sudo apt install playerctl curl
```

## Instalação

```sh
git clone https://github.com/Wandry03/NekoDash.git
cd NekoDash
mkdir -p ~/.local/share/cinnamon/desklets ~/.local/share/cinnamon/extensions
ln -s "$PWD/nekodash-deskelet" ~/.local/share/cinnamon/desklets/nekodash-deskelet
ln -s "$PWD/nekodash-extension" ~/.local/share/cinnamon/extensions/nekodash-extension
```

Para configurar o ambiente isolado da **Chrono** (sem precisar de `sudo`):

```sh
bash nekodash-deskelet/ai-worker/setup.sh
# Opcional: adicionar fallback offline de STT (pywhispercpp):
bash nekodash-deskelet/ai-worker/setup.sh --with-whisper
```

Depois, em **Configurações do Sistema → Extensões → Gerenciar**, ative **NekoDash**. Para recarregar após atualizar arquivos, pressione **`Ctrl + Alt + Esc`**.

## Uso

| Ação | Como fazer |
| --- | --- |
| Abrir / fechar o painel | `Super + Shift + D` |
| Acordar por voz *(com botão `Acordar` ligado)* | Falar **"Chrono, acorde"** |
| Fechar por voz *(com botão `Acordar` ligado)* | Falar **"Chrono, dormir"** |
| Fechar com teclado | `Esc` |
| Pausar / retomar microfone na aba Chrono | Botão **Pausar / Ouvir** ou tecla `Espaço` |
| Trocar de aba | Dashboard, Mídia, Desempenho ou Chrono |
| Navegar no calendário | Setas `<` e `>` no card do calendário |
| Ver `%` no Dashboard | Passar o mouse sobre os anéis de CPU, RAM ou Disco |

## Personalização rápida

- **Configuração da Chrono:** edite `~/.config/nekodash-ai/config.env` (`GROQ_API_KEY`, `TTS_VOICE`, `AGY_SMART_ROUTING`, `AGY_MODEL_FAST`, `AGY_MODEL_SMART`, `AGY_QUOTA_LOW_THRESHOLD`).
- **Memória da Chrono:** `~/.config/nekodash-ai/memory/profile.md` e `history_summary.md`.
- **Log de erros:** `~/.cache/nekodash-ai/errors.log`.
- **Sprites do avatar:** substitua os PNGs `220 × 220` em `nekodash-deskelet/assets/ai-avatar/` mantendo os mesmos nomes.
- **Mascote GIF (Mídia):** substitua `nekodash-deskelet/assets/bongo-cat.gif`.
- **Cidade/coordenadas:** edite `WEATHER_CONFIG` no topo de `nekodash-deskelet/desklet.js`.
- **Atalho:** altere `HOTKEY` em `nekodash-extension/extension.js`.

## Especificação & Roadmap

Veja o documento técnico completo da assistente (incluindo o planejamento da **Etapa 6 — Personalidades Alternáveis** e da **Fase 2 — Jarvis em celular dedicado**) em [ASSISTENTE_IA.md](ASSISTENTE_IA.md).

## Autor, compatibilidade e licença

- **Autor:** Wandry Nunes ([Wandry03](https://github.com/Wandry03))
- **Compatibilidade:** os `metadata.json` declaram compatibilidade com Cinnamon 5.4 a 6.8 (validação efetiva em Cinnamon 6.6.9). O Caelestia Shell serve apenas como referência visual; nenhum arquivo ou asset GPL foi copiado.
- **Licença:** distribuído sob a licença **MIT** — veja [LICENSE](LICENSE).

## Referências

- [Caelestia Shell](https://github.com/caelestia-dots/shell)
- [API Open-Meteo](https://open-meteo.com/en/docs)
