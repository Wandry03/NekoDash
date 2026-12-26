"""Memória persistente leve da Chrono e detecção de primeiro uso pós-boot."""

from __future__ import annotations

import datetime as _dt
import os
from pathlib import Path

CONFIG_DIR = Path.home() / ".config" / "nekodash-ai"
MEMORY_DIR = CONFIG_DIR / "memory"
CACHE_DIR = Path.home() / ".cache" / "nekodash-ai"

PROFILE_PATH = MEMORY_DIR / "profile.md"
HISTORY_PATH = MEMORY_DIR / "history_summary.md"
CONFIG_ENV_PATH = CONFIG_DIR / "config.env"
LAST_BOOT_PATH = CACHE_DIR / "last_boot_id"
SESSION_PATH = CACHE_DIR / "today_session.txt"

MAX_HISTORY_LINES = 20

DEFAULT_PROFILE = """# Perfil do Usuário (Memória da Chrono)

- Como chamar: (ainda não informado — pergunte naturalmente quando surgir a chance)
- Idioma: Português (BR)
- Pasta padrão de notas: ~/Notas
- Preferências: (a Chrono atualiza automaticamente conforme conversa)
"""

DEFAULT_HISTORY = """# Resumo Recente de Interações da Chrono
"""

DEFAULT_CONFIG_ENV = """# Configuração da Chrono (NekoDash AI)
# Preencha sua chave gratuita da Groq em https://console.groq.com/keys
# para STT ultrarrápido na nuvem (~15 MB RAM). Sem ela, usa whisper.cpp local como plano B.
GROQ_API_KEY=

# Modelo Groq Whisper (padrão: whisper-large-v3-turbo)
GROQ_STT_MODEL=whisper-large-v3-turbo

# Caminho opcional do binário e modelo whisper.cpp (Plano B local)
WHISPER_BIN=
WHISPER_MODEL=

# Voz edge-tts PT-BR:
# - pt-BR-ThalitaMultilingualNeural (expressiva, jovem e fluida)
# - pt-BR-FranciscaNeural (suave e limpa)
# - pt-BR-AntonioNeural (masculina)
TTS_VOICE=pt-BR-ThalitaMultilingualNeural
TTS_RATE=+4%
TTS_PITCH=

# Modelo padrão / roteamento inteligente da Chrono
AGY_SMART_ROUTING=1
AGY_MODEL_FAST=Gemini Hydrogen (Low)
AGY_MODEL_SMART=Claude Sonnet 5.5 (Low)
AGY_MODEL_SMART_FALLBACK=Gemini Carbon (Low)
AGY_QUOTA_LOW_THRESHOLD=25
AGY_MODEL=Gemini Hydrogen (Low)
AGY_EFFORT=

# Modo de chamada ao agy: auto (tenta stream persistente e faz fallback por turno), stream ou turn
AGY_MODE=auto

# Tempo de silêncio (em segundos) para encerrar sua fala automaticamente (padrão: 1.35)
MIC_SILENCE_SEC=1.35

# Auto-desligamento se ficar ociosa sem falar (em segundos; 0 = desabilita)
IDLE_TIMEOUT_SEC=240
"""


def ensure_dirs() -> None:
    """Garante a existência dos diretórios e arquivos padrão."""
    MEMORY_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if not PROFILE_PATH.exists():
        PROFILE_PATH.write_text(DEFAULT_PROFILE, encoding="utf-8")
    if not HISTORY_PATH.exists():
        HISTORY_PATH.write_text(DEFAULT_HISTORY, encoding="utf-8")
    if not CONFIG_ENV_PATH.exists():
        CONFIG_ENV_PATH.write_text(DEFAULT_CONFIG_ENV, encoding="utf-8")
        try:
            os.chmod(CONFIG_ENV_PATH, 0o600)
        except OSError:
            pass


def load_config_env() -> dict[str, str]:
    """Lê variáveis de ~/.config/nekodash-ai/config.env sem sobrescrever env já definidas."""
    ensure_dirs()
    values: dict[str, str] = {}
    try:
        for raw_line in CONFIG_ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key:
                values[key] = val
    except OSError:
        pass
    # Variáveis de ambiente explícitas têm precedência
    merged = dict(values)
    for k in list(values.keys()) + [
        "GROQ_API_KEY",
        "GROQ_STT_MODEL",
        "WHISPER_BIN",
        "WHISPER_MODEL",
        "TTS_VOICE",
        "TTS_RATE",
        "TTS_PITCH",
        "AGY_MODEL",
        "AGY_EFFORT",
        "AGY_MODE",
        "AGY_SMART_ROUTING",
        "AGY_MODEL_FAST",
        "AGY_MODEL_SMART",
        "AGY_MODEL_SMART_FALLBACK",
        "AGY_QUOTA_LOW_THRESHOLD",
        "SPOTIFY_DEFAULT_URI",
        "MIC_SILENCE_SEC",
        "IDLE_TIMEOUT_SEC",
    ]:
        if k in os.environ and os.environ[k] != "":
            merged[k] = os.environ[k]
    return merged


def current_boot_id() -> str:
    """Retorna o boot_id único do kernel Linux atual."""
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def is_first_use_since_boot() -> bool:
    """Retorna True se a Chrono ainda não cumprimentou neste boot."""
    ensure_dirs()
    boot = current_boot_id()
    if not boot:
        return False
    try:
        saved = LAST_BOOT_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        saved = ""
    return saved != boot


def mark_boot_greeted() -> None:
    """Registra que a saudação deste boot já foi realizada."""
    ensure_dirs()
    boot = current_boot_id()
    if boot:
        try:
            LAST_BOOT_PATH.write_text(boot + "\n", encoding="utf-8")
        except OSError:
            pass


def read_profile() -> str:
    ensure_dirs()
    try:
        return PROFILE_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def read_recent_history(max_lines: int = MAX_HISTORY_LINES) -> str:
    ensure_dirs()
    try:
        lines = HISTORY_PATH.read_text(encoding="utf-8").splitlines()
    except OSError:
        return ""
    bullet_lines = [ln for ln in lines if ln.strip().startswith("-")]
    if not bullet_lines:
        return "(sem histórico recente ainda)"
    return "\n".join(bullet_lines[-max_lines:])


def append_history(summary: str) -> None:
    """Adiciona uma linha curta no histórico recente mantendo o limite máximo."""
    summary = " ".join((summary or "").split()).strip()
    if not summary:
        return
    ensure_dirs()
    today = _dt.date.today().isoformat()
    try:
        lines = HISTORY_PATH.read_text(encoding="utf-8").splitlines()
    except OSError:
        lines = []
    bullets = [ln for ln in lines if ln.strip().startswith("-")]
    bullets.append(f"- {today}: {summary[:180]}")
    bullets = bullets[-MAX_HISTORY_LINES:]
    content = DEFAULT_HISTORY.rstrip() + "\n" + "\n".join(bullets) + "\n"
    try:
        HISTORY_PATH.write_text(content, encoding="utf-8")
    except OSError:
        pass


def extract_user_preferred_name() -> str:
    """Tenta extrair um nome salvo no profile.md para personalizar a saudação."""
    text = read_profile()
    for line in text.splitlines():
        low = line.lower().strip()
        if low.startswith("- como chamar:") or low.startswith("- nome:"):
            val = line.split(":", 1)[1].strip()
            if val and not val.startswith("(") and val.lower() not in {"nenhum", "não informado"}:
                return val.split()[0].strip(",.")
    return ""


def time_of_day_greeting() -> str:
    hour = _dt.datetime.now().hour
    if 5 <= hour < 12:
        return "Bom dia"
    if 12 <= hour < 18:
        return "Boa tarde"
    return "Boa noite"


def build_boot_greeting_text() -> str:
    """Gera a saudação amigável instantânea do primeiro uso após ligar o PC."""
    salutation = time_of_day_greeting()
    name = extract_user_preferred_name()
    if name:
        return f"{salutation}, {name}! Chrono na área. Em que posso te ajudar hoje?"
    return f"{salutation}! Eu sou a Chrono. Tudo pronto por aqui — pode falar o que precisar!"


def build_memory_context() -> str:
    """Retorna bloco compacto de contexto de memória para injetar na sessão do agy."""
    now_str = _dt.datetime.now().strftime("%Y-%m-%d %H:%M")
    profile = read_profile()
    history = read_recent_history()
    return (
        f"## Contexto Atual\n"
        f"- Data/hora local: {now_str}\n"
        f"- Usuário Linux: {os.environ.get('USER', 'usuario')}\n"
        f"- Home: {Path.home()}\n\n"
        f"## Memória do Usuário ({PROFILE_PATH})\n"
        f"{profile}\n\n"
        f"## Resumo Recente ({HISTORY_PATH})\n"
        f"{history}\n"
    )


def load_today_conversation_id() -> str:
    """Recupera o conversation_id usado hoje (sessão limpa a cada novo dia)."""
    ensure_dirs()
    today = _dt.date.today().isoformat()
    try:
        raw = SESSION_PATH.read_text(encoding="utf-8").strip()
        if "|" in raw:
            day, cid = raw.split("|", 1)
            if day == today and cid.strip():
                return cid.strip()
    except OSError:
        pass
    return ""


def save_today_conversation_id(conversation_id: str) -> None:
    ensure_dirs()
    if not conversation_id:
        return
    today = _dt.date.today().isoformat()
    try:
        SESSION_PATH.write_text(f"{today}|{conversation_id.strip()}\n", encoding="utf-8")
    except OSError:
        pass


def clear_today_conversation_id() -> None:
    try:
        SESSION_PATH.unlink(missing_ok=True)
    except OSError:
        pass
