# NekoDash + Chrono AI

> **Ilha dinâmica minimalista com a Chrono — sua assistente pessoal por voz integrada diretamente ao desktop Linux Mint (Cinnamon).** — **v1.1.0**

![Cinnamon](https://img.shields.io/badge/Cinnamon-5.4%20%E2%80%93%206.8-d8d8dc?style=flat-square&labelColor=181819)
![Versão](https://img.shields.io/badge/vers%C3%A3o-1.1.0-d8d8dc?style=flat-square&labelColor=181819)
![Licença](https://img.shields.io/badge/licen%C3%A7a-MIT-d8d8dc?style=flat-square&labelColor=181819)

O **NekoDash** transforma o seu Linux Mint em um painel flutuante rápido e elegante — combinando **dashboard de sistema**, **player de mídia**, **telemetria em tempo real** e a **Chrono**, uma assistente pessoal por voz que age diretamente no seu computador para agilizar o seu fluxo de trabalho, tudo com estética escura fosca monocromática inspirada no [Caelestia Shell](https://github.com/caelestia-dots/shell), gráficos vetoriais em Cairo, mascote Bongo Cat e avatar PNGTuber reativo à voz.

---

## Conheça a Chrono

A **Chrono** é a sua assistente pessoal de voz sob demanda dentro do NekoDash. Em vez de ser apenas um chat de texto, ela **executa ações diretamente no seu PC** enquanto conversa com você em português natural — abrindo e fechando aplicativos, tocando suas músicas e playlists salvas no Spotify, abrindo sites e abas no Brave, salvando notas, ajustando volume e resolvendo tarefas rápidas sem tirar o seu foco.

### O que você pode pedir por voz

| Categoria | Exemplos do que dizer | O que a Chrono faz |
| --- | --- | --- |
| **Spotify & Playlists** | *"Toca playlist Rock"*, *"Quais playlists eu tenho?"*, *"Toca Evidências"* | Lê automaticamente suas playlists salvas (públicas e privadas) e dá **play direto** no Spotify (sem abrir tela de busca). |
| **Controle de Mídia & Som** | *"Pausa a música"*, *"Próxima faixa"*, *"Aumenta o volume"* | Controla reprodução via `playerctl` e volume do sistema via `pactl` (0 tokens). |
| **Apps do Computador** | *"Abre o Antigravity"*, *"Abre o VS Code"*, *"Fecha o Spotify"*, *"Fecha o Brave"* | Lança apps GUI desacoplados ou encerra janelas/processos com segurança (`wmctrl` + `pkill`). |
| **Navegação no Brave** | *"Abre o YouTube"*, *"Abre uma nova aba no Brave"*, *"Pesquisa sobre Python no Google"* | Abre sites, domínios diretos, abas novas ou pesquisas direto no Brave. |
| **Troca de Modelo IA** | *"Troca pro Helium"*, *"Usa o Claude"*, *"Volta pro modo automático"* | Alterna o modelo ativo em tempo real sem perder a memória da conversa. |
| **Acordar & Dormir** | *"Chrono, acorde"* / *"Chrono, dormir"* | Abre o NekoDash direto na aba da Chrono ou encerra tudo suavemente (com botão liga/desliga no painel). |
| **Notas & Memória** | *"Anota aí que..."*, *"Me chama de..."*, *"Qual o último erro?"* | Cria arquivos em `~/Notas`, atualiza sua memória local e consulta o log de erros. |

---

## Capturas de tela

### Dashboard
![Dashboard do NekoDash](screenshots/dashboard.jpg)

### Mídia
![Página de Mídia do NekoDash](screenshots/midia.png)

### Desempenho
![Página de Desempenho do NekoDash](screenshots/desempenho.png)

### Chrono (Assistente Pessoal por Voz)
![Página da Chrono no NekoDash](screenshots/chrono.png)

### Expressões do Avatar (PNGTuber · 14 sprites RGBA)
![Sprites de expressão da Chrono](screenshots/chrono-sprites.png)

---

## Destaques da v1.1.0

- **Arquitetura leve e sob demanda (0 MB em repouso):**
  - A Chrono só inicia quando você abre a aba dela (ou chama *"Chrono, acorde"*).
  - **Graceful Drain:** se você fechar o painel enquanto ela estiver executando uma tarefa, ela conclui primeiro e só depois desliga para liberar a RAM.
- **Avatar PNGTuber + Cairo (~2,58 MB de RAM):**
  - 14 sprites `220 × 220 px` RGBA com *lip-sync* sincronizado ao áudio (`rms`), respiração, piscar natural, animação ociosa (*fidget* + brilhos), balãozinho de 3 pontinhos ao pensar, arco orbital no medalhão, teclado holográfico animado ao trabalhar (`working_1` ↔ `working_2`) e emoções dinâmicas (`happy`, `proud`, `curious`, `surprised`, `alert`).
- **Conversa contínua e fluida em PT-BR:**
  - Captura via `pw-record`/`parecord` com detector híbrido `webrtcvad`, transcrição via **Groq Whisper** (nuvem) com **plano B offline (`pywhispercpp` `small`)**, e fala neural **`edge-tts` em streaming real** (GStreamer → `paplay`).
- **Roteamento inteligente de modelos (`agy`) com indicador ao vivo:**
  - Padrão em **`Claude Sonnet 5.5 (Low)`**, monitorando a cota real em segundo plano (`agy usage`, 0 tokens) e alternando automaticamente para **`Gemini Helium (Low)`** (tarefas rápidas / economia) ou **`Gemini Carbon (Low)`** (tarefas complexas) quando necessário — tudo configurável no `config.env` e exibido ao vivo no topo da aba.
- **Spotify direto com acesso às suas playlists salvas:**
  - `spotify_library.py` lê suas playlists sincronizadas direto do cache local do Spotify (sem chave de API e inclusive playlists privadas) e inicia reprodução real via D-Bus MPRIS `OpenUri`.
- **Memória persistente & log de erros:**
  - Perfil e histórico salvos localmente em `~/.config/nekodash-ai/memory/` (`profile.md` e `history_summary.md`), saudação automática no 1º uso após ligar o PC e diagnóstico detalhado em `~/.cache/nekodash-ai/errors.log`.

---

## Recursos do Painel

- **Dashboard (`760 × 408 px`):** clima atual via Open-Meteo, card de sessão com avatar e uptime, relógio vertical, calendário mensal interativo (`<` / `>`), anéis de CPU/RAM/Disco com tooltip de `%` ao passar o mouse e player de mídia vertical com moldura recortada de 12 lóbulos + Bongo Cat.
- **Mídia:** capa ampliada em moldura recortada, barra de progresso ondulada animada em Cairo, tempos, controles completos e Bongo Cat animado.
- **Desempenho:** 3 anéis grandes (`CPU`, `MEMÓRIA`, `DISCO · /`), gráfico sparkline de rede em tempo real e resumo de sistema/kernel.
- **Chrono:** layout editorial monocromático Caelestia, medalhão do avatar + equalizador de 19 barras, badge do modelo ativo, toggle `Acordar`, botão vetorial de nova sessão, chat limpo e campo de texto unificado.

---

## Estrutura do projeto

```text
NekoDash/
├── README.md
├── ASSISTENTE_IA.md
├── LICENSE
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
    │   ├── stt.py                # Groq Whisper + fallback offline pywhispercpp
    │   ├── tts.py                # edge-tts PT-BR em streaming via GStreamer/paplay
    │   ├── spotify_library.py    # Leitura local de playlists salvas + URI tocável
    │   ├── pc_actions.py         # Ações locais (Spotify, Brave, apps, volume, mídia)
    │   ├── memory.py             # Memória persistente (profile.md / history_summary.md)
    │   ├── error_log.py          # Log estruturado em ~/.cache/nekodash-ai/errors.log
    │   ├── system_prompt.md      # Personalidade, emoções e regras de segurança
    │   ├── requirements.txt
    │   └── setup.sh
    ├── desklet.js
    └── metadata.json
```

---

## Requisitos

- Linux Mint com Cinnamon (compatível com 5.4 a 6.8; validado em Cinnamon 6.6.9).
- `playerctl`, `curl`, `wmctrl`, `python3`, PipeWire/PulseAudio (`pw-record`/`parecord`, `paplay`, `pactl`) e GStreamer (`gst-launch-1.0` com `mpg123audiodec`).
- Antigravity CLI (`agy`) autenticado para o motor conversacional da Chrono.

```sh
sudo apt update
sudo apt install playerctl curl wmctrl
```

## Instalação

```sh
git clone https://github.com/Wandry03/NekoDash.git
cd NekoDash
mkdir -p ~/.local/share/cinnamon/desklets ~/.local/share/cinnamon/extensions
ln -s "$PWD/nekodash-deskelet" ~/.local/share/cinnamon/desklets/nekodash-deskelet
ln -s "$PWD/nekodash-extension" ~/.local/share/cinnamon/extensions/nekodash-extension
```

Para preparar o ambiente isolado da **Chrono** (sem precisar de `sudo`, já baixando o modelo Vosk PT-BR para o comando *"Chrono, acorde"*):

```sh
bash nekodash-deskelet/ai-worker/setup.sh
# Opcional: incluir fallback offline de STT (pywhispercpp):
bash nekodash-deskelet/ai-worker/setup.sh --with-whisper
```

Depois, em **Configurações do Sistema → Extensões → Gerenciar**, ative **NekoDash**. Para recarregar após qualquer atualização, pressione **`Ctrl + Alt + Esc`**.

---

## Atalhos & Uso

| Ação | Como fazer |
| --- | --- |
| Abrir / fechar o painel | `Super + Shift + D` |
| Acordar a Chrono por voz *(com `Acordar` ligado)* | Falar **"Chrono, acorde"** |
| Fechar a Chrono por voz *(com `Acordar` ligado)* | Falar **"Chrono, dormir"** |
| Fechar com teclado | `Esc` |
| Pausar / retomar microfone na aba Chrono | Botão **Pausar / Ouvir** ou tecla `Espaço` |
| Trocar de aba | `Dashboard`, `Mídia`, `Desempenho` ou `Chrono` |
| Navegar no calendário | Setas `<` e `>` no card do calendário |
| Ver `%` no Dashboard | Passar o mouse sobre os anéis de CPU, RAM ou Disco |

## Personalização rápida

- **Configuração da Chrono:** `~/.config/nekodash-ai/config.env` (`GROQ_API_KEY`, `TTS_VOICE`, `TTS_RATE`, `TTS_PITCH`, `AGY_MODEL`, `AGY_MODEL_FAST`, `AGY_MODEL_SMART`, `AGY_QUOTA_LOW_THRESHOLD`, `MIC_SILENCE_SEC`).
- **Memória da Chrono:** `~/.config/nekodash-ai/memory/profile.md` e `history_summary.md`.
- **Log de erros:** `~/.cache/nekodash-ai/errors.log`.
- **Sprites do avatar:** substitua os 14 PNGs `220 × 220` em `nekodash-deskelet/assets/ai-avatar/` mantendo os mesmos nomes.
- **Mascote GIF (Mídia):** substitua `nekodash-deskelet/assets/bongo-cat.gif`.
- **Cidade/coordenadas:** edite `WEATHER_CONFIG` no topo de `nekodash-deskelet/desklet.js`.
- **Atalho:** altere `HOTKEY` em `nekodash-extension/extension.js`.

## Especificação & Roadmap

Veja a arquitetura completa e os próximos passos (incluindo **Etapa 6 — Personalidades Alternáveis** e **Fase 2 — Jarvis em celular dedicado**) em [ASSISTENTE_IA.md](ASSISTENTE_IA.md).

## Autor, compatibilidade e licença

- **Autor:** Wandry Nunes ([Wandry03](https://github.com/Wandry03))
- **Compatibilidade:** compatível com Cinnamon 5.4 a 6.8 (validado em Cinnamon 6.6.9). O Caelestia Shell serve apenas como referência visual; nenhum arquivo ou asset GPL foi copiado.
- **Licença:** distribuído sob a licença **MIT** — veja [LICENSE](LICENSE).

## Referências

- [Caelestia Shell](https://github.com/caelestia-dots/shell)
- [API Open-Meteo](https://open-meteo.com/en/docs)
