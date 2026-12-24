"""Ações rápidas e confiáveis no PC (Spotify, músicas, Brave/abas/sites, Antigravity, apps e volume)."""

from __future__ import annotations

import glob
import os
import re
import shutil
import subprocess
import time
import unicodedata
import urllib.parse
from pathlib import Path

import requests

from error_log import log_error
from spotify_library import find_saved_playlist, load_saved_playlists, resolve_spotify_media

DEFAULT_SPOTIFY_PLAYLIST = "spotify:playlist:37i9dQZF1DWWQRwui0ExPn"

KNOWN_SITES: list[tuple[tuple[str, ...], str, str]] = [
    (("youtube", "you tube", "iutube"), "https://www.youtube.com", "YouTube"),
    (("github", "git hub"), "https://github.com", "GitHub"),
    (("whatsapp", "whats app", "zap"), "https://web.whatsapp.com", "WhatsApp Web"),
    (("gmail", "e mail", "email"), "https://mail.google.com", "Gmail"),
    (("chatgpt", "chat gpt"), "https://chatgpt.com", "ChatGPT"),
    (("twitch",), "https://www.twitch.tv", "Twitch"),
    (("instagram", "insta"), "https://www.instagram.com", "Instagram"),
    (("reddit",), "https://www.reddit.com", "Reddit"),
    (("netflix",), "https://www.netflix.com", "Netflix"),
    (("prime video", "amazon prime"), "https://www.primevideo.com", "Prime Video"),
    (("mercado livre",), "https://www.mercadolivre.com.br", "Mercado Livre"),
    (("google drive", "drive"), "https://drive.google.com", "Google Drive"),
    (("google docs",), "https://docs.google.com", "Google Docs"),
    (("discord",), "https://discord.com/app", "Discord"),
    (("wikipedia", "wikipédia"), "https://pt.wikipedia.org", "Wikipedia"),
    (("google",), "https://www.google.com", "Google"),
]

DOMAIN_RE = re.compile(r"\b([a-z0-9-]+\.(?:com(?:\.br)?|org|net|io|dev|app|gov\.br|edu\.br|tv|gg|me))\b", re.IGNORECASE)


def _norm(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    plain = "".join(c for c in nfkd if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9\s\.]", " ", plain).strip()


def _gui_env() -> dict[str, str]:
    env = dict(os.environ)
    env.setdefault("DISPLAY", ":0")
    return env


def _launch_detached(cmd: list[str], label: str) -> tuple[bool, str]:
    """Lança um app GUI totalmente desacoplado para não fechar quando o turno terminar."""
    try:
        subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            env=_gui_env(),
        )
        return True, ""
    except Exception as exc:
        log_error("PC_ACTION", f"Falha ao abrir {label}", exc=exc, details=" ".join(cmd))
        return False, str(exc)


def _find_browser_bin() -> str:
    for b in ("brave-browser", "brave", "google-chrome", "chromium", "firefox"):
        p = shutil.which(b)
        if p:
            return p
    return ""


def _open_in_brave(url: str = "", label: str = "Brave") -> tuple[str, str, str]:
    browser = _find_browser_bin()
    if not browser:
        log_error("BROWSER", "Nenhum navegador encontrado (brave-browser/firefox)")
        return "alert", "Não encontrei o Brave ou outro navegador instalado.", "Erro ao abrir navegador"

    if url:
        cmd = [browser, "--new-tab", url] if "brave" in browser or "chrom" in browser else [browser, "--new-tab", url]
        ok, err = _launch_detached(cmd, label)
        if ok:
            return "proud", f"Prontinho! Abri {label} numa nova aba do Brave.", f"Abrindo {label} no Brave…"
        return "alert", f"Não consegui abrir {label} no Brave: {err}", f"Erro ao abrir {label}"

    ok, err = _launch_detached([browser, "--new-tab"], "Brave")
    if ok:
        return "proud", "Prontinho! Abri uma nova aba no Brave pra você.", "Abrindo aba no Brave…"
    return "alert", f"Não consegui abrir o Brave agora: {err}", "Erro ao abrir Brave"


def _find_antigravity_binary() -> str:
    direct = shutil.which("antigravity") or shutil.which("antigravity-app")
    if direct:
        return direct
    home = Path.home()
    candidates = [
        home / "Downloads" / "Antigravity-x64" / "antigravity-app",
        home / ".local" / "bin" / "antigravity-app",
        home / "Applications" / "Antigravity-x64" / "antigravity-app",
    ]
    for p in candidates:
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    for match in sorted(glob.glob(str(home / "Downloads" / "Antigravity*" / "antigravity-app"))):
        if os.path.isfile(match) and os.access(match, os.X_OK):
            return match
    return ""


def open_antigravity() -> tuple[str, str, str]:
    """Abre ou traz para frente o aplicativo desktop Antigravity."""
    # Se já estiver rodando, tenta trazer janela para frente via wmctrl
    try:
        running = subprocess.run(["pgrep", "-f", "antigravity-app"], capture_output=True, timeout=2).returncode == 0
    except Exception:
        running = False

    if running and shutil.which("wmctrl"):
        res = subprocess.run(["wmctrl", "-a", "Antigravity"], capture_output=True, timeout=2, env=_gui_env())
        if res.returncode == 0:
            return "proud", "O Antigravity já estava aberto — trouxe ele pra frente pra você!", "Focando Antigravity…"

    binary = _find_antigravity_binary()
    if not binary:
        log_error("ANTIGRAVITY", "Executável antigravity-app não encontrado")
        return "alert", "Não encontrei o executável do Antigravity no computador.", "Antigravity não encontrado"

    ok, err = _launch_detached([binary], "Antigravity")
    if ok:
        return "proud", "Prontinho! Já abri o Antigravity pra você.", "Abrindo Antigravity…"
    return "alert", f"Não consegui abrir o Antigravity: {err}", "Erro ao abrir Antigravity"


def _spotify_is_running() -> bool:
    try:
        if subprocess.run(["pgrep", "-x", "spotify"], capture_output=True, timeout=2).returncode == 0:
            return True
        return subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, timeout=2).returncode == 0
    except Exception:
        return False


def _wait_spotify_mpris(timeout_sec: float = 12.0) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            res = subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, text=True, timeout=2)
            if res.returncode == 0:
                return True
        except Exception:
            pass
        time.sleep(0.45)
    return False


def _spotify_dbus_open_uri(uri: str) -> bool:
    """Chama MPRIS OpenUri direto no Spotify via D-Bus (inicia música mesmo estando em Stopped!)."""
    if not uri or not shutil.which("dbus-send"):
        return False
    try:
        res = subprocess.run(
            [
                "dbus-send",
                "--print-reply",
                "--dest=org.mpris.MediaPlayer2.spotify",
                "/org/mpris/MediaPlayer2",
                "org.mpris.MediaPlayer2.Player.OpenUri",
                f"string:{uri}",
            ],
            capture_output=True,
            text=True,
            timeout=4,
            env=_gui_env(),
        )
        if res.returncode == 0:
            return True
        log_error("SPOTIFY", f"D-Bus OpenUri falhou para {uri}", details=res.stderr)
    except Exception as exc:
        log_error("SPOTIFY", f"Exceção no D-Bus OpenUri ({uri})", exc=exc)
    return False


def _spotify_ensure_playing() -> bool:
    """Garante que o Spotify realmente entrou em estado Playing após OpenUri."""
    if not shutil.which("playerctl"):
        return True
    time.sleep(0.65)
    try:
        res = subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, text=True, timeout=2)
        st = (res.stdout or "").strip().lower()
        if st == "playing":
            return True
        if st == "paused":
            subprocess.run(["playerctl", "-p", "spotify", "play"], capture_output=True, timeout=2)
            time.sleep(0.35)
            res2 = subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, text=True, timeout=2)
            return (res2.stdout or "").strip().lower() == "playing"
    except Exception:
        pass
    return True


def _find_youtube_first_video(query: str) -> str:
    try:
        headers = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"}
        r = requests.get(
            "https://www.youtube.com/results",
            params={"search_query": query},
            headers=headers,
            timeout=5,
        )
        m = re.search(r'"videoId":"([A-Za-z0-9_-]{11})"', r.text)
        if m:
            return f"https://www.youtube.com/watch?v={m.group(1)}"
    except Exception as exc:
        log_error("YOUTUBE", f"Busca YouTube falhou para '{query}'", exc=exc)
    return "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(query)


def open_spotify(
    search_query: str = "",
    auto_play: bool = False,
    default_uri: str = "",
    explicit_playlist: bool = False,
) -> tuple[str, str]:
    """Abre o Spotify desacoplado e inicia reprodução direta via MPRIS / D-Bus OpenUri (nunca só busca!)."""
    spotify_bin = shutil.which("spotify")
    use_flatpak = False
    if not spotify_bin:
        try:
            if subprocess.run(["flatpak", "info", "com.spotify.Client"], capture_output=True, timeout=3).returncode == 0:
                use_flatpak = True
        except Exception:
            pass

    if not spotify_bin and not use_flatpak:
        log_error("SPOTIFY", "Spotify não encontrado (/usr/bin/spotify ou Flatpak)")
        return "alert", "Não encontrei o Spotify instalado no computador."

    already_open = _spotify_is_running()
    if not already_open:
        cmd = ["flatpak", "run", "com.spotify.Client"] if use_flatpak else [spotify_bin]
        ok, err = _launch_detached(cmd, "Spotify")
        if not ok:
            return "alert", f"Não consegui abrir o Spotify agora: {err}"

    if not auto_play and not search_query:
        return "proud", "Prontinho! Já abri o Spotify pra você."

    mpris_ready = _wait_spotify_mpris(12.0 if not already_open else 2.5)
    if not mpris_ready:
        log_error("SPOTIFY", "Spotify abriu mas MPRIS não respondeu a tempo")
        return "alert", "Abri o Spotify, mas ele demorou pra responder. Tenta pedir pra tocar de novo em alguns segundos."

    # Caso 1: pediu uma playlist, música ou artista específico -> SEMPRE dar play direto!
    if search_query:
        uri, display, kind = resolve_spotify_media(search_query, explicit_playlist=explicit_playlist)
        if uri and _spotify_dbus_open_uri(uri):
            _spotify_ensure_playing()
            if kind == "playlist":
                return "proud", f"Prontinho! Coloquei sua playlist {display} pra tocar no Spotify."
            return "proud", f"Prontinho! Coloquei {display} pra tocar no Spotify."

        # Nunca abre busca vazia fingindo que tocou!
        log_error(
            "SPOTIFY",
            f"Não foi possível resolver URI tocável para '{search_query}' (explicit_playlist={explicit_playlist})",
        )
        if explicit_playlist:
            saved = load_saved_playlists()
            if saved:
                sample = ", ".join(p["name"] for p in saved[:5])
                return (
                    "alert",
                    f"Não encontrei uma playlist salva chamada {search_query}. Algumas das suas playlists são {sample}. Qual delas você quer que eu toque?",
                )
            return "alert", f"Não encontrei a playlist {search_query} salva no seu Spotify."
        return (
            "alert",
            f"Não consegui localizar {search_query} para dar play direto no Spotify agora. Se for uma playlist sua, me diz o nome dela que eu toco direto!",
        )

    # Caso 2: pediu para tocar música genérica ("coloca uma música")
    status = ""
    try:
        res = subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, text=True, timeout=2)
        status = (res.stdout or "").strip().lower()
    except Exception:
        pass

    if status == "playing":
        return "happy", "O Spotify já está tocando!"

    if status == "paused":
        res = subprocess.run(["playerctl", "-p", "spotify", "play"], capture_output=True, text=True, timeout=3)
        if res.returncode == 0:
            return "proud", "Prontinho! Dei play na sua música no Spotify."

    # Spotify recém-aberto fica em "Stopped" sem faixa carregada -> OpenUri toca na hora!
    fallback_uri = (default_uri or os.environ.get("SPOTIFY_DEFAULT_URI") or DEFAULT_SPOTIFY_PLAYLIST).strip()
    if _spotify_dbus_open_uri(fallback_uri):
        _spotify_ensure_playing()
        return "proud", "Prontinho! Coloquei uma playlist pra tocar no Spotify."

    log_error("SPOTIFY", f"Não foi possível iniciar reprodução (status={status!r})")
    return "alert", "Abri o Spotify, mas não consegui dar play automático agora."


def _playerctl_cmd(args: list[str], success_msg: str) -> tuple[str, str]:
    if not shutil.which("playerctl"):
        log_error("MEDIA", "playerctl não instalado")
        return "alert", "O playerctl não está instalado para controlar a música."
    try:
        res = subprocess.run(["playerctl"] + args, capture_output=True, text=True, timeout=3)
        if res.returncode == 0:
            return "proud", success_msg
        log_error("MEDIA", f"playerctl {' '.join(args)} falhou", details=res.stderr)
        return "alert", "Não encontrei nenhum player de música ativo agora."
    except Exception as exc:
        log_error("MEDIA", f"Erro no playerctl {' '.join(args)}", exc=exc)
        return "alert", "Deu um probleminha ao controlar a música."


def _volume_adjust(delta: str, msg: str) -> tuple[str, str]:
    if not shutil.which("pactl"):
        log_error("VOLUME", "pactl não encontrado")
        return "alert", "Não encontrei o controle de volume do sistema."
    try:
        res = subprocess.run(
            ["pactl", "set-sink-volume", "@DEFAULT_SINK@", delta],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if res.returncode == 0:
            return "proud", msg
        log_error("VOLUME", f"pactl {delta} falhou", details=res.stderr)
        return "alert", "Não consegui ajustar o volume agora."
    except Exception as exc:
        log_error("VOLUME", "Erro ao ajustar volume", exc=exc)
        return "alert", "Deu erro ao tentar mudar o volume."


APP_CATALOG: list[tuple[tuple[str, ...], list[str], str]] = [
    (("terminal",), ["gnome-terminal"], "Terminal"),
    (("arquivos", "gerenciador de arquivos", "nemo", "pastas"), ["nemo"], "Arquivos"),
    (("calculadora",), ["gnome-calculator"], "Calculadora"),
    (("vscode", "vs code", "visual studio"), ["code"], "VS Code"),
]

# Catálogo de fechamento seguro: (palavras-chave, wm_class, pkill_exact, rótulo)
CLOSE_APP_CATALOG: list[tuple[tuple[str, ...], str, str, str]] = [
    (("spotify", "espotifai"), "spotify", "spotify", "Spotify"),
    (("brave", "navegador", "browser"), "brave-browser", "brave", "Brave"),
    (("antigravity", "anti gravity", "antigravidade", "antigravit"), "antigravity-app", "antigravity-app", "Antigravity"),
    (("vscode", "vs code", "visual studio"), "vscode", "code", "VS Code"),
    (("firefox",), "firefox", "firefox", "Firefox"),
    (("calculadora",), "gnome-calculator", "gnome-calculator", "Calculadora"),
    (("terminal",), "gnome-terminal", "gnome-terminal-server", "Terminal"),
    (("arquivos", "gerenciador de arquivos", "nemo", "pastas"), "nemo.nemo", "", "Arquivos"),
    (("discord",), "discord", "Discord", "Discord"),
]


def close_application(wm_class_match: str, pkill_exact: str, label: str) -> tuple[str, str, str]:
    """Fecha um aplicativo de forma limpa (wmctrl -ic por WM_CLASS + pkill -TERM se persistir)."""
    closed_any = False
    wm_target = wm_class_match.lower()

    if shutil.which("wmctrl"):
        try:
            res = subprocess.run(["wmctrl", "-lx"], capture_output=True, text=True, timeout=3, env=_gui_env())
            if res.returncode == 0:
                for line in res.stdout.splitlines():
                    parts = line.split(None, 4)
                    if len(parts) < 3:
                        continue
                    win_id = parts[0]
                    wclass = parts[2].lower()
                    # Nunca fecha o desktop do Nemo
                    if "nemo-desktop" in wclass:
                        continue
                    if wm_target in wclass:
                        r2 = subprocess.run(["wmctrl", "-ic", win_id], capture_output=True, timeout=2, env=_gui_env())
                        if r2.returncode == 0:
                            closed_any = True
        except Exception as exc:
            log_error("CLOSE_APP", f"Falha no wmctrl ao fechar {label}", exc=exc)

    if closed_any:
        time.sleep(0.55)

    # Se ainda houver processo vivo (ex: Spotify indo pra bandeja ou Brave sem janela), encerra via SIGTERM
    if pkill_exact:
        try:
            still_alive = subprocess.run(["pgrep", "-x", pkill_exact], capture_output=True, timeout=2).returncode == 0
            if still_alive:
                subprocess.run(["pkill", "-TERM", "-x", pkill_exact], capture_output=True, timeout=3)
                closed_any = True
        except Exception as exc:
            log_error("CLOSE_APP", f"Falha no pkill ao fechar {label}", exc=exc)

    if closed_any:
        return "proud", f"Prontinho! Fechei o {label} pra você.", f"Fechando {label}…"

    return "happy", f"O {label} já estava fechado!", f"{label} não estava aberto"


def _extract_music_query(text_orig: str) -> tuple[str, bool]:
    """Extrai `(termo, pediu_playlist_explicitamente)` de comandos naturais de música em PT-BR."""
    explicit_playlist = bool(re.search(r"\bplaylists?\b", text_orig, re.IGNORECASE))
    patterns = [
        r"(?:quero\s+ouvir|ouvir|d[aá]\s+play\s+(?:em|na|no)?|dar\s+play\s+(?:em|na|no)?|reproduz(?:a|ir)?|toca|toque|tocar|coloca|coloque|colocar|bota|bote|botar|ponha|p[õo]e)\s+(?:a\s+minha\s+playlist\s+|minha\s+playlist\s+|a\s+playlist\s+|playlist\s+|a\s+m[uú]sica\s+|o\s+som\s+|um\s+som\s+|a[ií]\s+)?(?:chamada\s+|de\s+|do\s+|da\s+|o\s+|a\s+|um\s+|uma\s+)?(.+)",
    ]
    for pat in patterns:
        m = re.search(pat, text_orig, re.IGNORECASE)
        if m:
            cand = m.group(1).strip(" .,!?\"'")
            cand = re.sub(
                r"\b(no\s+spotify|pelo\s+spotify|do\s+spotify|no\s+espotifai|no\s+youtube|no\s+brave|no\s+navegador|pra\s+mim|pra\s+gente|pra\s+tocar|para\s+tocar|por\s+favor|por\s+gentileza|a[ií]|agora|que\s+eu\s+salvei|salva)\b",
                "",
                cand,
                flags=re.IGNORECASE,
            ).strip(" .,!?\"'")
            cand = re.sub(r"^(?:a\s+minha\s+playlist|minha\s+playlist|a\s+playlist|playlist)\s+", "", cand, flags=re.IGNORECASE).strip(" .,!?\"'")
            low2 = _norm(cand)
            if low2 and low2 not in {
                "uma musica", "musica", "um som", "som", "algo", "alguma coisa",
                "alguma musica", "ele", "ela", "spotify", "play", "pra tocar", "playlist", "minha playlist",
            }:
                return cand, explicit_playlist
    return "", explicit_playlist


def _extract_search_query(text_orig: str) -> str:
    m = re.search(
        r"(?:pesquisa|pesquise|pesquisar|busca|busque|buscar|procura|procure|procurar)\s+(?:sobre\s+|por\s+)?(.+)",
        text_orig,
        re.IGNORECASE,
    )
    if not m:
        return ""
    q = m.group(1).strip(" .,!?")
    q = re.sub(
        r"\b(no\s+google|no\s+brave|no\s+navegador|no\s+youtube|na\s+internet|pra\s+mim|por\s+favor)\b",
        "",
        q,
        flags=re.IGNORECASE,
    ).strip(" .,!?")
    return q


def try_handle_local_action(user_text: str, config: dict[str, str] | None = None) -> tuple[str, str, str] | None:
    """Resolve ações rápidas de apps, Brave (abas/sites), Antigravity e Spotify localmente (0 tokens)."""
    norm = _norm(user_text)
    if not norm:
        return None
    cfg = config or {}
    default_sp = cfg.get("SPOTIFY_DEFAULT_URI", DEFAULT_SPOTIFY_PLAYLIST)

    wants_open = bool(re.search(r"\b(abre|abrir|abra|inicia|iniciar|executa|executar|entra|entrar|acessa|acessar)\b", norm))
    wants_close = bool(re.search(r"\b(fecha|feche|fechar|encerra|encerre|encerrar|finaliza|finalizar|mata|matar)\b", norm))
    wants_browser = any(w in norm for w in ("navegador", "brave", "aba", "site"))

    # 0. Fechar aplicativos (Spotify, Brave, Antigravity, VS Code, Terminal, Arquivos, Calculadora...)
    if wants_close and not any(w in norm for w in ("chrono", "crono", "nekodash", "painel")):
        for keywords, wm_cls, pkill_name, label in CLOSE_APP_CATALOG:
            if any(k in norm for k in keywords):
                return close_application(wm_cls, pkill_name, label)

    # 1. Antigravity
    if any(w in norm for w in ("antigravity", "anti gravity", "antigravidade", "antigravit", "antigrav")) and (
        wants_open or "foca" in norm or "mostra" in norm
    ):
        return open_antigravity()

    # 2. Spotify no navegador explicitamente ("abre spotify no navegador / brave")
    if ("spotify" in norm or "espotifai" in norm) and wants_browser:
        return _open_in_brave("https://open.spotify.com", "Spotify Web")

    # 3. Pesquisar no YouTube / Google / Brave
    search_q = _extract_search_query(user_text)
    if search_q and (wants_browser or "youtube" in norm or "google" in norm):
        if "youtube" in norm:
            url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(search_q)
            return _open_in_brave(url, f"pesquisa '{search_q}' no YouTube")
        url = "https://www.google.com/search?q=" + urllib.parse.quote_plus(search_q)
        return _open_in_brave(url, f"pesquisa '{search_q}' no Google")

    # 4. Tocar música no YouTube SOMENTE se o usuário citar YouTube explicitamente
    if "youtube" in norm and re.search(r"\b(toca|toque|tocar|coloca|colocar|bota)\b", norm):
        mq, _ = _extract_music_query(user_text)
        if mq:
            url = _find_youtube_first_video(mq)
            return _open_in_brave(url, f"{mq} no YouTube")
        return _open_in_brave("https://www.youtube.com", "YouTube")

    # 4b. Listar playlists salvas do Spotify ("quais playlists eu tenho", "minhas playlists")
    if "playlist" in norm and re.search(r"\b(quais|lista|listar|mostra|mostrar|ver|tenho|salvas|minhas)\b", norm) and not re.search(
        r"\b(toca|toque|tocar|coloca|coloque|colocar|bota|ponha|poe|ouvir|play|reproduz)\b", norm
    ):
        saved = load_saved_playlists(force_refresh=True)
        if not saved:
            return "alert", "Não encontrei nenhuma playlist salva no cache local do Spotify ainda.", "Lendo playlists do Spotify…"
        names = [p["name"] for p in saved]
        preview = ", ".join(names[:8])
        extra = f" e mais {len(names) - 8}" if len(names) > 8 else ""
        return (
            "happy",
            f"Achei {len(names)} playlists salvas no seu Spotify! Entre elas: {preview}{extra}. É só me dizer 'toca playlist' e o nome que eu coloco direto!",
            f"{len(names)} playlists encontradas no Spotify",
        )

    # 5. Abrir sites / domínios / abas no Brave
    if wants_open or wants_browser:
        # Domínio explícito (ex: "abre globo.com", "abre o site tabnews.com.br")
        dm = DOMAIN_RE.search(user_text)
        if dm:
            domain = dm.group(1).lower()
            return _open_in_brave("https://" + domain, domain)

        # Sites conhecidos (ex: "abre o youtube", "abre o github no brave", "abre o whatsapp")
        for keywords, url, label in KNOWN_SITES:
            if any(k in norm for k in keywords):
                return _open_in_brave(url, label)

        # Nova aba / abrir Brave
        if any(w in norm for w in ("brave", "navegador", "nova aba", "outra aba")):
            return _open_in_brave("", "Brave")

    # 6. Spotify desktop (player PADRÃO para qualquer pedido de tocar música ou playlist!)
    wants_spotify = "spotify" in norm or "espotifai" in norm
    wants_play = bool(re.search(r"\b(toca|toque|tocar|coloca|coloque|colocar|bota|bote|botar|ponha|poe|play|ouvir|reproduz|reproduza|musica|som|playlist)\b", norm))

    if wants_spotify and (wants_open or wants_play):
        query, is_pl = _extract_music_query(user_text)
        mood, reply = open_spotify(search_query=query, auto_play=wants_play, default_uri=default_sp, explicit_playlist=is_pl)
        action = f"Spotify: {query}" if query else ("Tocando no Spotify…" if wants_play else "Abrindo Spotify…")
        return mood, reply, action

    # Padrão permanente: qualquer pedido para tocar algo (sem citar YouTube/nota/arquivo/modelo) vai direto pro Spotify!
    if re.search(r"\b(toca|toque|tocar|coloca|coloque|colocar|bota|bote|botar|ponha|poe|quero ouvir|da play|dar play|reproduz|reproduza)\b", norm) and not any(
        w in norm for w in ("nota", "arquivo", "lembrete", "texto", "pasta", "modelo", "claude", "cloud", "hydrogen", "carbon", "neon", "youtube", "alarme", "timer")
    ):
        query, is_pl = _extract_music_query(user_text)
        if query:
            mood, reply = open_spotify(search_query=query, auto_play=True, default_uri=default_sp, explicit_playlist=is_pl)
            kind_lbl = f"playlist '{query}'" if is_pl else f"'{query}'"
            return mood, reply, f"Tocando {kind_lbl} no Spotify…"
        if "musica" in norm or "som" in norm or "playlist" in norm:
            mood, reply = open_spotify(search_query="", auto_play=True, default_uri=default_sp)
            return mood, reply, "Tocando música no Spotify…"

    # 7. Controles rápidos de reprodução
    if re.search(r"\b(pausa|pause|pausar|para a musica|parar a musica)\b", norm):
        mood, reply = _playerctl_cmd(["pause"], "Pausei a música pra você.")
        return mood, reply, "Pausando música…"

    if re.search(r"\b(continua a musica|continuar musica|retoma|despausa|da play|dar play)\b", norm):
        mood, reply = _playerctl_cmd(["play"], "Voltando a tocar!")
        return mood, reply, "Retomando reprodução…"

    if re.search(r"\b(proxima musica|pula a musica|pular musica|avanca a musica|muda de musica)\b", norm):
        mood, reply = _playerctl_cmd(["next"], "Pulei pra próxima faixa!")
        return mood, reply, "Avançando faixa…"

    if re.search(r"\b(musica anterior|volta a musica|voltar musica)\b", norm):
        mood, reply = _playerctl_cmd(["previous"], "Voltei pra música anterior.")
        return mood, reply, "Voltando faixa…"

    # 8. Volume rápido
    if re.search(r"\b(aumenta|aumentar|sobe|subir)\b.*\bvolume\b", norm):
        mood, reply = _volume_adjust("+10%", "Aumentei um pouco o volume.")
        return mood, reply, "Aumentando volume (+10%)…"

    if re.search(r"\b(abaixa|abaixar|baixa|baixar|diminui|diminuir)\b.*\bvolume\b", norm):
        mood, reply = _volume_adjust("-10%", "Abaixei um pouco o volume.")
        return mood, reply, "Abaixando volume (-10%)…"

    # 9. Outros apps desktop conhecidos
    if wants_open:
        for keywords, cmd, label in APP_CATALOG:
            if any(k in norm for k in keywords):
                if not shutil.which(cmd[0]):
                    log_error("PC_ACTION", f"Executável {cmd[0]} não encontrado")
                    return "alert", f"Não encontrei o {label} instalado aqui.", f"Procurando {label}…"
                ok, err = _launch_detached(cmd, label)
                if ok:
                    return "proud", f"Prontinho! Já abri o {label} pra você.", f"Abrindo {label}…"
                return "alert", f"Não consegui abrir o {label}: {err}", f"Erro ao abrir {label}"

    return None
