"""Log estruturado de erros da Chrono em ~/.cache/nekodash-ai/errors.log."""

from __future__ import annotations

import datetime as _dt
import traceback
from pathlib import Path

CACHE_DIR = Path.home() / ".cache" / "nekodash-ai"
ERROR_LOG_PATH = CACHE_DIR / "errors.log"
MAX_LOG_BYTES = 512 * 1024  # 512 KB


def _rotate_if_needed() -> None:
    try:
        if ERROR_LOG_PATH.exists() and ERROR_LOG_PATH.stat().st_size > MAX_LOG_BYTES:
            backup = CACHE_DIR / "errors.log.old"
            ERROR_LOG_PATH.replace(backup)
    except OSError:
        pass


def log_error(component: str, message: str, exc: BaseException | None = None, details: str = "") -> None:
    """Registra qualquer erro em ~/.cache/nekodash-ai/errors.log com timestamp e contexto."""
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        _rotate_if_needed()
        ts = _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        comp = (component or "CORE").upper()
        clean_msg = " ".join(str(message or "").split())
        lines = [f"[{ts}] [{comp}] {clean_msg}"]
        if details:
            clean_det = " ".join(str(details).split())[:500]
            lines.append(f"  detalhes: {clean_det}")
        if exc is not None:
            tb = "".join(traceback.format_exception_only(type(exc), exc)).strip()
            lines.append(f"  exceção: {tb}")
        with ERROR_LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    except OSError:
        pass
