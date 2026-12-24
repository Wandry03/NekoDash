"""STT híbrido ultrarrápido da Chrono: Groq Whisper (primário) + pywhispercpp aquecido (plano B)."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Callable

import requests

from error_log import log_error

GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
DEFAULT_WHISPER_DIR = Path.home() / ".local" / "share" / "nekodash-ai" / "whisper"
INITIAL_PROMPT = (
    "Olá Chrono, tudo bem? Chrono, acorde. Chrono, dormir. "
    "Abrir e fechar Spotify, tocar música, abrir e fechar Brave, YouTube, GitHub, Antigravity, "
    "trocar para modelo Claude, Sonnet, Hydrogen, Carbon, modo automático, português do Brasil."
)
NOISE_TAG_RE = re.compile(r"^[\[\(][^\]\)]{1,32}[\]\)]\.?$")

_warm_model = None
_warm_model_path = ""
_warm_lock = threading.Lock()


def _find_whisper_binary(configured: str) -> str:
    candidates = [
        configured.strip(),
        str(DEFAULT_WHISPER_DIR / "whisper-cli"),
        str(DEFAULT_WHISPER_DIR / "main"),
        shutil.which("whisper-cli") or "",
        shutil.which("whisper-cpp") or "",
    ]
    for path in candidates:
        if path and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return ""


def _find_whisper_model(configured: str) -> str:
    if configured.strip() and os.path.isfile(configured.strip()):
        return configured.strip()
    if DEFAULT_WHISPER_DIR.is_dir():
        preferred = [
            DEFAULT_WHISPER_DIR / "ggml-small-q5_1.bin",
            DEFAULT_WHISPER_DIR / "ggml-small-q5_0.bin",
            DEFAULT_WHISPER_DIR / "ggml-small.bin",
            DEFAULT_WHISPER_DIR / "ggml-base-q5_1.bin",
            DEFAULT_WHISPER_DIR / "ggml-base-q5_0.bin",
            DEFAULT_WHISPER_DIR / "ggml-tiny-q5_1.bin",
            DEFAULT_WHISPER_DIR / "ggml-base.bin",
        ]
        for p in preferred:
            if p.is_file():
                return str(p)
        for p in sorted(DEFAULT_WHISPER_DIR.glob("ggml-*.bin")):
            return str(p)
    return ""


def preload_local_whisper(
    config: dict[str, str],
    log_fn: Callable[[str], None] | None = None,
) -> bool:
    """Pré-carrega o modelo pywhispercpp na RAM do worker para STT em ~0,3 s.

    Só carrega se GROQ_API_KEY não estiver configurada (ou quando chamado sob demanda).
    Liberado automaticamente quando o worker encerra.
    """
    global _warm_model, _warm_model_path
    log = log_fn or (lambda _m: None)
    if (config.get("GROQ_API_KEY") or "").strip():
        return False
    model_path = _find_whisper_model(config.get("WHISPER_MODEL") or "")
    if not model_path:
        return False
    return _ensure_warm_model(model_path, log) is not None


def _ensure_warm_model(model_path: str, log: Callable[[str], None]):
    global _warm_model, _warm_model_path
    with _warm_lock:
        if _warm_model is not None and _warm_model_path == model_path:
            return _warm_model
        try:
            from pywhispercpp.model import Model

            threads = max(4, min(8, (os.cpu_count() or 6)))
            log(f"Carregando Whisper em RAM ({Path(model_path).name}, {threads} threads)…")
            _warm_model = Model(
                model_path,
                n_threads=threads,
                print_realtime=False,
                print_progress=False,
                redirect_whispercpp_logs_to=None,
            )
            _warm_model_path = model_path
            log("Whisper aquecido e pronto na RAM.")
            return _warm_model
        except Exception as exc:
            log(f"Não foi possível carregar pywhispercpp: {exc}")
            return None


def unload_local_whisper() -> None:
    global _warm_model, _warm_model_path
    with _warm_lock:
        _warm_model = None
        _warm_model_path = ""


def _transcribe_groq(wav_path: Path, api_key: str, model: str) -> str:
    headers = {"Authorization": f"Bearer {api_key}"}
    data = {
        "model": model or "whisper-large-v3-turbo",
        "language": "pt",
        "prompt": INITIAL_PROMPT,
        "response_format": "json",
        "temperature": "0",
    }
    with wav_path.open("rb") as fh:
        files = {"file": ("audio.wav", fh, "audio/wav")}
        resp = requests.post(GROQ_URL, headers=headers, data=data, files=files, timeout=12)
    if resp.status_code != 200:
        raise RuntimeError(f"Groq HTTP {resp.status_code}: {resp.text[:160]}")
    payload = resp.json()
    return str(payload.get("text") or "").strip()


def _transcribe_whisper_cpp(wav_path: Path, bin_path: str, model_path: str) -> str:
    threads = max(4, min(8, (os.cpu_count() or 6)))
    cmd = [
        bin_path,
        "-m",
        model_path,
        "-f",
        str(wav_path),
        "-l",
        "pt",
        "-t",
        str(threads),
        "--prompt",
        INITIAL_PROMPT,
        "--no-timestamps",
        "--no-prints",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
    if res.returncode != 0:
        cmd_compat = [c for c in cmd if c != "--no-prints"]
        res = subprocess.run(cmd_compat, capture_output=True, text=True, timeout=45)
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip()[-180:] or "whisper.cpp falhou")

    lines = [
        ln.strip()
        for ln in res.stdout.splitlines()
        if ln.strip() and not ln.strip().startswith("[")
    ]
    return " ".join(lines).strip()


def _transcribe_warm_pywhisper(wav_path: Path, model_path: str, log: Callable[[str], None]) -> str:
    model = _ensure_warm_model(model_path, log)
    if model is None:
        raise RuntimeError("pywhispercpp indisponível.")
    with _warm_lock:
        segs = model.transcribe(
            str(wav_path),
            language="pt",
            initial_prompt=INITIAL_PROMPT,
            no_context=True,
            single_segment=False,
        )
    parts = [s.text.strip() for s in segs if getattr(s, "text", None) and s.text.strip()]
    text = " ".join(parts).strip()
    # Filtra alucinações clássicas de ruído vazio / tags [MÚSICA] do Whisper
    if not text or NOISE_TAG_RE.match(text):
        return ""
    if text.lower() in {
        "obrigado.", "obrigado", "obrigada.", "obrigada",
        "legendas pela comunidade amara.org", "...", "música", "[música]", "(música)",
    }:
        return ""
    return text


def transcribe_wav(
    wav_path: Path,
    config: dict[str, str],
    log_fn: Callable[[str], None] | None = None,
) -> tuple[str, str]:
    """Transcreve o WAV usando Groq Whisper (primário) ou Whisper aquecido local (plano B)."""
    log = log_fn or (lambda _m: None)
    groq_key = (config.get("GROQ_API_KEY") or "").strip()
    groq_model = (config.get("GROQ_STT_MODEL") or "whisper-large-v3-turbo").strip()
    groq_err = ""

    if groq_key:
        try:
            text = _transcribe_groq(wav_path, groq_key, groq_model)
            return text, "groq"
        except Exception as exc:
            groq_err = str(exc)
            log(f"Groq STT falhou ({groq_err}); acionando plano B whisper local.")
            log_error("STT_GROQ", "Groq Whisper falhou; usando plano B local", exc=exc)

    w_model = _find_whisper_model(config.get("WHISPER_MODEL") or "")
    if w_model:
        try:
            text = _transcribe_warm_pywhisper(wav_path, w_model, log)
            return text, "pywhispercpp"
        except Exception as exc:
            log(f"pywhispercpp falhou ({exc}); tentando whisper-cli.")

    w_bin = _find_whisper_binary(config.get("WHISPER_BIN") or "")
    if w_bin and w_model:
        text = _transcribe_whisper_cpp(wav_path, w_bin, w_model)
        return text, "whisper.cpp"

    if groq_err:
        raise RuntimeError(
            f"Groq falhou ({groq_err}) e whisper local não está instalado como plano B."
        )
    raise RuntimeError(
        "Configure GROQ_API_KEY em ~/.config/nekodash-ai/config.env ou instale o whisper com setup.sh."
    )
