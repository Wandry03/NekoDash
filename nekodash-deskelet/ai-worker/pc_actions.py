"""Ações rápidas e confiáveis no PC (Spotify, músicas, aplicativos e volume)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
import unicodedata
import urllib.parse

from error_log import log_error


def _norm(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    plain = "".join(c for c in nfkd if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9\s]", " ", plain).strip()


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


def _spotify_is_running() -> bool:
    try:
        res = subprocess.run(["pgrep", "-x", "spotify"], capture_output=True, timeout=2)
        if res.returncode == 0:
            return True
        res2 = subprocess.run(["playerctl", "-p", "spotify", "status"], capture_output=True, timeout=2)
        return res2.returncode == 0
    except Exception:
        return False


def _wait_spotify_mpris(timeout_sec: float = 9.0) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            res = subprocess.run(
                ["playerctl", "-p", "spotify", "status"],
                capture_output=True,
                text=True,
                timeout=2,
            )
            if res.returncode == 0:
                return True
        except Exception:
            pass
        time.sleep(0.45)
    return False


def open_spotify(search_query: str = "", auto_play: bool = False) -> tuple[str, str]:
    """Abre o Spotify desacoplado e opcionalmente toca ou busca uma música/artista."""
    spotify_bin = shutil.which("spotify")
    use_flatpak = False
    if not spotify_bin:
        # Fallback caso esteja em Flatpak
        try:
            fp = subprocess.run(["flatpak", "info", "com.spotify.Client"], capture_output=True, timeout=3)
            if fp.returncode == 0:
                use_flatpak = True
        except Exception:
            pass

    if not spotify_bin and not use_flatpak:
        log_error("SPOTIFY", "Spotify não encontrado (/usr/bin/spotify ou Flatpak)")
        return "alert", "Não encontrei o Spotify instalado no computador."

    already_open = _spotify_is_running()

    if search_query:
        uri = "spotify:search:" + urllib.parse.quote(search_query)
        cmd = (["flatpak", "run", "com.spotify.Client", uri] if use_flatpak else [spotify_bin, uri])
        ok, err = _launch_detached(cmd, "Spotify (busca)")
        if not ok:
            return "alert", f"Tentei abrir o Spotify, mas deu erro: {err}"
        if auto_play and _wait_spotify_mpris(7.0 if not already_open else 2.5):
            # Também garante reprodução se já houver fila ou música pronta
            subprocess.run(["playerctl", "-p", "spotify", "play"], capture_output=True, timeout=3)
        return "proud", f"Prontinho! Abri o Spotify pesquisando {search_query} pra você."

    if not already_open:
        cmd = ["flatpak", "run", "com.spotify.Client"] if use_flatpak else [spotify_bin]
        ok, err = _launch_detached(cmd, "Spotify")
        if not ok:
            return "alert", f"Não consegui abrir o Spotify agora: {err}"

    if auto_play:
        if _wait_spotify_mpris(9.0 if not already_open else 2.0):
            res = subprocess.run(
                ["playerctl", "-p", "spotify", "play"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if res.returncode == 0:
                return "proud", "Pronto! Abri o Spotify e coloquei a música pra tocar."
            log_error("SPOTIFY", "playerctl play falhou", details=res.stderr)
        else:
            log_error("SPOTIFY", "Spotify abriu mas MPRIS não respondeu em 9s")
        return "happy", "Abri o Spotify pra você! Assim que terminar de carregar, é só dar play."

    return "proud", "Prontinho! Já abri o Spotify pra você."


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
    (("brave", "navegador", "browser"), ["brave-browser"], "Brave"),
    (("firefox",), ["firefox"], "Firefox"),
    (("terminal",), ["gnome-terminal"], "Terminal"),
    (("arquivos", "gerenciador de arquivos", "nemo", "pastas"), ["nemo"], "Arquivos"),
    (("calculadora",), ["gnome-calculator"], "Calculadora"),
    (("vscode", "vs code", "visual studio"), ["code"], "VS Code"),
]


def _extract_music_query(text_orig: str, text_norm: str) -> str:
    """Extrai o nome da música/artista em frases como 'toca Leandro e Leonardo'."""
    patterns = [
        r"(?:toca|toque|tocar|coloca|coloque|colocar|bota|ponha|põe)\s+(?:a\s+m[uú]sica\s+|o\s+som\s+|a[ií]\s+)?(?:do\s+|da\s+|de\s+|o\s+|a\s+)?(.+)",
    ]
    for pat in patterns:
        m = re.search(pat, text_orig, re.IGNORECASE)
        if m:
            cand = m.group(1).strip(" .,!?")
            low = _norm(cand)
            # Remove caudas educadas e referências genéricas
            cand = re.sub(
                r"\b(no\s+spotify|pelo\s+spotify|pra\s+mim|pra\s+gente|por\s+favor|por\s+gentileza|a[ií]|agora)\b",
                "",
                cand,
                flags=re.IGNORECASE,
            ).strip(" .,!?")
            low2 = _norm(cand)
            if low2 and low2 not in {
                "uma musica", "musica", "um som", "som", "algo", "alguma coisa",
                "alguma musica", "ele", "ela", "spotify", "play",
            }:
                return cand
    return ""


def try_handle_local_action(user_text: str) -> tuple[str, str, str] | None:
    """Tenta resolver ações rápidas de mídia/apps localmente (0 tokens e 100% desacoplado).

    Retorna `(mood, resposta_falada, resumo_acao)` ou `None` para seguir ao `agy`.
    """
    norm = _norm(user_text)
    if not norm:
        return None

    # 1. Spotify (abrir e/ou tocar música)
    wants_spotify = "spotify" in norm or "espotifai" in norm
    wants_play = any(w in norm for w in ("toca", "toque", "tocar", "coloca", "colocar", "bota", "play", "musica", "som"))
    wants_open = any(w in norm for w in ("abre", "abrir", "abra", "inicia", "iniciar", "executa"))

    if wants_spotify and (wants_open or wants_play):
        query = _extract_music_query(user_text, norm)
        mood, reply = open_spotify(search_query=query, auto_play=wants_play)
        action = f"Abrindo Spotify{': ' + query if query else ''}…"
        return mood, reply, action

    # Pediu para tocar uma música/artista específico (ex: "toca Leandro e Leonardo")
    if re.search(r"\b(toca|toque|tocar|coloca|colocar|bota)\b", norm) and not any(
        w in norm for w in ("nota", "arquivo", "lembrete", "texto", "pasta")
    ):
        query = _extract_music_query(user_text, norm)
        if query:
            mood, reply = open_spotify(search_query=query, auto_play=True)
            return mood, reply, f"Buscando '{query}' no Spotify…"
        if "musica" in norm or "som" in norm:
            mood, reply = open_spotify(search_query="", auto_play=True)
            return mood, reply, "Tocando música no Spotify…"

    # 2. Controles rápidos de reprodução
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

    # 3. Volume rápido
    if re.search(r"\b(aumenta|aumentar|sobe|subir)\b.*\bvolume\b", norm):
        mood, reply = _volume_adjust("+10%", "Aumentei um pouco o volume.")
        return mood, reply, "Aumentando volume (+10%)…"

    if re.search(r"\b(abaixa|abaixar|baixa|baixar|diminui|diminuir)\b.*\bvolume\b", norm):
        mood, reply = _volume_adjust("-10%", "Abaixei um pouco o volume.")
        return mood, reply, "Abaixando volume (-10%)…"

    # 4. Abrir outros aplicativos conhecidos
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
