# NekoDash

> Uma ilha dinâmica e interativa para Cinnamon — v1.0.0

Painel flutuante de informações e controles para **Linux Mint com Cinnamon**, com visual escuro fosco minimalista inspirado no [Caelestia Shell](https://github.com/caelestia-dots/shell), gráficos vetoriais nativos em Cairo, barra de progresso ondulada animada e mascote Bongo Cat animado em GIF.

## Capturas de tela

### Dashboard
![Dashboard do NekoDash](screenshots/dashboard.jpg)

### Mídia
![Página de Mídia do NekoDash](screenshots/midia.png)

### Desempenho
![Página de Desempenho do NekoDash](screenshots/desempenho.png)

## Recursos (v1.0.0)

- **Dashboard (`760 × 408 px`)** com grade simétrica e paleta obsidiana/grafite (`#0c0c0d` / `#181819` / `#d8d8dc`):
  - **Clima** atual configurável via `WEATHER_CONFIG` (padrão: São Paulo, SP; ícone outline Cairo + temperatura + condição via Open-Meteo).
  - **Sessão** com avatar circular (`~/.face`, `~/.face.icon`, AccountsService ou silhueta fallback), emblema Mint, badge de uptime, pill do desktop e tempo ligado em tempo real.
  - **Relógio vertical** (`HH` / `•••` / `MM`) atualizado automaticamente.
  - **Calendário mensal interativo** com navegação `<` / `>` in-place, dias adjacentes apagados e selo recortado no dia atual.
  - **Anéis de progresso segmentados** (CPU, RAM e disco `/`) com ícones Cairo — passar o mouse revela o percentual exato.
  - **Player de mídia vertical** com capa quadrada em moldura recortada de 12 lóbulos, arco de progresso ondulado animado enquanto toca, título/artista/álbum truncados, botões circulares/pill e **Bongo Cat animado (`assets/bongo-cat.gif`)**.
- **Mídia**: capa ampliada em moldura recortada, barra de progresso linear ondulada animada, tempos, controles amplos e Bongo Cat animado.
- **Desempenho**: 3 anéis grandes (`CPU`, `MEMÓRIA`, `DISCO · /`), sparkline de rede em tempo real e resumo de sistema/kernel.
- **Clima**: card principal com sensação térmica, umidade e vento + previsão de 5 dias.
- **Desempenho leve e fluido**:
  - Painel persistente registrado via `Main.layoutManager.addChrome()` (sem perda de cliques ao fechar/reabrir).
  - Abas persistentes e páginas criadas sob demanda (`show()` / `hide()`), sem destruir widgets ao navegar.
  - Hover leve via GPU (`opacity`), dirty-check em métricas/relógio/clima/mídia e cache de capa em `Cairo.ImageSurface`.
  - Timers e animações pausados automaticamente ao fechar o painel (0% de CPU em repouso).

## Estrutura do projeto

```text
NekoDash/
├── README.md
├── screenshots/
│   ├── dashboard.jpg
│   ├── midia.png
│   └── desempenho.png
├── nekodash-extension/
│   ├── extension.js
│   └── metadata.json
└── nekodash-deskelet/
    ├── assets/
    │   └── bongo-cat.gif
    ├── desklet.js
    └── metadata.json
```

- `nekodash-extension/extension.js`: registra `Super + Shift + D` e `Esc`, cria uma única instância persistente do painel via `addChrome`, gerencia foco, animação de abertura/fechamento e `onOpen()` / `onClose()`.
- `nekodash-deskelet/desklet.js`: implementa a interface, gráficos vetoriais Cairo, animação ondulada, reprodução de GIF via `GdkPixbuf.PixbufAnimation`, leitura de métricas, MPRIS, clima e cache em memória.
- `nekodash-deskelet/assets/bongo-cat.gif`: mascote animado (pode ser substituído por qualquer outro GIF mantendo o mesmo nome).

## Requisitos

- Linux Mint com Cinnamon (metadados declaram 5.4 a 6.8; testado em Cinnamon 6.6.9).
- `playerctl`, para descobrir e controlar players MPRIS.
- `curl`, para consultar o Open-Meteo e baixar capas `http(s)`.

```sh
sudo apt update
sudo apt install playerctl curl
```

## Instalação

```sh
git clone https://github.com/Wandry03/NekoDash.git
cd NekoDash
mkdir -p ~/.local/share/cinnamon/desklets ~/.local/share/cinnamon/extensions
cp -r nekodash-deskelet ~/.local/share/cinnamon/desklets/
cp -r nekodash-extension ~/.local/share/cinnamon/extensions/
```

Depois, em **Configurações do Sistema → Extensões → Gerenciar**, ative **NekoDash**. Para recarregar após atualizar arquivos, pressione **`Ctrl + Alt + Esc`**.

## Uso

| Ação | Como fazer |
| --- | --- |
| Abrir / fechar o painel | `Super + Shift + D` |
| Fechar com teclado | `Esc` |
| Fechar pelo painel | Botão `×` na barra de abas |
| Trocar de aba | Dashboard, Mídia, Desempenho ou Clima |
| Navegar no calendário | Setas `<` e `>` no card do calendário |
| Ver `%` no Dashboard | Passar o mouse sobre os anéis de CPU, RAM ou Disco |
| Controlar reprodução | Botões anterior, reproduzir/pausar e próxima |

## Dados e atualização

| Dado | Fonte | Atualização / cache |
| --- | --- | --- |
| CPU | `/proc/stat` | Amostrada localmente a cada 2,5 s |
| Memória | `/proc/meminfo` | Lida uma vez por ciclo (2,5 s) |
| Rede | `/proc/net/dev` | Taxa e sparkline (24 amostras) a cada 2,5 s |
| Armazenamento `/` | `df -Pk /` | Assíncrono; cache em memória por 5 min |
| Mídia | `playerctl` / MPRIS | Assíncrono (separador `@@MI@@`); cache de 4 s + interpolação local |
| Capa do álbum | `mpris:artUrl` | `file://` local ou `curl` para `/tmp`; pré-escalonada e cacheada em superfície Cairo |
| Clima e previsão | Open-Meteo | Assíncrono; cache de 30 min (retry em 30 s se a primeira falhar) |
| Relógio e uptime | Relógio local / `/proc/uptime` | Atualizados com dirty-check a cada 2,5 s |

## Personalização rápida

- **Mascote GIF**: substitua `nekodash-deskelet/assets/bongo-cat.gif` por qualquer GIF animado (a proporção e o tempo dos quadros são respeitados automaticamente).
- **Cidade/coordenadas**: edite o objeto `WEATHER_CONFIG` no topo de `nekodash-deskelet/desklet.js` (`city`, `latitude`, `longitude` e `timezone`).
- **Atalho**: altere `HOTKEY` em `nekodash-extension/extension.js`.

## Compatibilidade e licença

Os `metadata.json` declaram compatibilidade com Cinnamon 5.4 a 6.8 (a validação efetiva foi realizada em Cinnamon 6.6.9). O Caelestia Shell serve apenas como referência visual; nenhum arquivo ou asset GPL foi copiado.

Este repositório ainda não define uma licença própria. Adicione um arquivo `LICENSE` antes de redistribuir a terceiros.

## Referências

- [Caelestia Shell](https://github.com/caelestia-dots/shell)
- [API Open-Meteo](https://open-meteo.com/en/docs)
