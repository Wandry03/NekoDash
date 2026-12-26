"""Roteamento inteligente de modelos + monitor de cota (0 tokens via `agy usage`)."""

from __future__ import annotations

import re
import subprocess
import threading
import time
import unicodedata
from dataclasses import dataclass
from typing import Callable

from agy_client import find_agy_binary
from error_log import log_error

QUOTA_TTL_SEC = 600  # Atualiza cota no máximo a cada 10 min

COMPLEX_PHRASES = (
    "pensa bem",
    "analisa",
    "analise",
    "explica detalhado",
    "em detalhes",
    "passo a passo",
    "compara",
    "compare",
    "tabela comparativa",
    "planeja",
    "planeje",
    "arquiteta",
    "investiga",
    "depura",
    "debug",
    "refatora",
    "otimiza",
    "cria um script",
    "criar um script",
    "escreve um codigo",
    "escreva um codigo",
    "escreve um programa",
    "corrigir bug",
    "corrige o erro",
    "erro no codigo",
    "pesquisa sobre",
    "pesquise sobre",
    "resumo completo",
)

COMPLEX_KEYWORDS = {
    "python", "javascript", "typescript", "bash", "sql", "docker", "regex",
    "algoritmo", "arquitetura", "benchmark", "diagnostico", "script",
}

GEMINI_WEEKLY_RE = re.compile(r"Gemini Models\s+Weekly Limit Remaining\s+(\d+)%", re.IGNORECASE)
GEMINI_5H_RE = re.compile(r"Gemini Models\s+Five Hour Limit Remaining\s+(\d+)%", re.IGNORECASE)
CLAUDE_WEEKLY_RE = re.compile(r"Claude and GPT models\s+Weekly Limit Remaining\s+(\d+)%", re.IGNORECASE)
CLAUDE_5H_RE = re.compile(r"Claude and GPT models\s+Five Hour Limit Remaining\s+(\d+)%", re.IGNORECASE)


def _norm(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    plain = "".join(c for c in nfkd if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9\s\?]", " ", plain).strip()


@dataclass
class QuotaSnapshot:
    gemini_5h: int = 100
    gemini_weekly: int = 100
    claude_5h: int = 100
    claude_weekly: int = 100
    fetched_at: float = 0.0
    valid: bool = False

    @property
    def gemini_min(self) -> int:
        return min(self.gemini_5h, self.gemini_weekly)

    @property
    def claude_min(self) -> int:
        return min(self.claude_5h, self.claude_weekly)


def classify_complexity(user_text: str) -> str:
    """Classifica o pedido em 'simple' ou 'complex' sem gastar tokens."""
    norm = _norm(user_text)
    if not norm:
        return "simple"
    for phrase in COMPLEX_PHRASES:
        if phrase in norm:
            return "complex"
    words = norm.replace("?", " ").split()
    if len(words) >= 26 or user_text.count("?") >= 2:
        return "complex"
    if any(w in COMPLEX_KEYWORDS for w in words):
        return "complex"
    return "simple"


def parse_model_switch_command(user_text: str) -> tuple[str, str] | None:
    """Detecta pedidos de voz para trocar o modelo da IA manualmente ou voltar ao automático.

    Retorna `(modo_ou_modelo, rotulo_falado)` onde modo_ou_modelo é `'auto'` ou o nome completo
    do modelo do `agy`, ou `None` se a frase não for uma troca de modelo.
    """
    norm = _norm(user_text).replace("?", " ")
    if not norm:
        return None

    wants_switch = bool(
        re.search(
            r"\b(troca|troque|trocar|muda|mude|mudar|coloca|coloque|colocar|usa|use|usar|ativa|ative|ativar|volta|volte|voltar|passa|passe|passar|define|definir|altera|alterar|bota)\b",
            norm,
        )
    )
    mentions_model = any(
        w in norm
        for w in (
            "modelo", "ia", "claude", "cloud", "claudio", "claud", "sonnet", "sonet",
            "opus", "hydrogen", "hidrogenio", "hidrogen", "helium", "helio",
            "carbon", "carbono", "neon", "automatico", "roteamento",
        )
    )
    if not (wants_switch and mentions_model):
        return None

    if any(w in norm for w in ("automatico", "automatica", "roteamento", "padrao")):
        return "auto", "o modo automático"

    if any(w in norm for w in ("opus",)):
        return "Claude Opus 5.5 (Low)", "o Claude Opus"
    if any(w in norm for w in ("claude", "cloud", "claudio", "claud", "sonnet", "sonet")):
        return "Claude Sonnet 5.5 (Low)", "o Claude Sonnet"
    if any(w in norm for w in ("carbon", "carbono")):
        return "Gemini Carbon (Low)", "o Gemini Carbon"
    if any(w in norm for w in ("neon",)):
        return "Gemini Neon (Low)", "o Gemini Neon"
    if any(w in norm for w in ("helium", "helio", "mais leve", "economico", "menor")):
        return "Gemini Helium (Low)", "o Gemini Helium"
    if any(w in norm for w in ("hydrogen", "hidrogenio", "hidrogen")):
        return "Gemini Hydrogen (Low)", "o Gemini Hydrogen"
    return None


def short_model_name(model: str) -> str:
    m = (model or "").strip()
    low = m.lower()
    if "hydrogen" in low:
        return "Hydrogen"
    if "helium" in low:
        return "Helium"
    if "carbon" in low:
        return "Carbon"
    if "neon" in low:
        return "Neon"
    if "sonnet" in low:
        return "Sonnet 5.5"
    if "opus" in low:
        return "Opus 5.5"
    return m[:16] or "Auto"


class ModelRouter:
    """Seleciona o melhor modelo conforme complexidade e saldo real de cota."""

    def __init__(self, config: dict[str, str], log_fn: Callable[[str], None] | None = None) -> None:
        self.config = config
        self._log = log_fn or (lambda _m: None)
        self.enabled = (config.get("AGY_SMART_ROUTING") or "1").strip().lower() not in {"0", "false", "no", "off"}
        self.default_model = (config.get("AGY_MODEL") or "Claude Sonnet 5.5 (Low)").strip()
        self.fast_model = (config.get("AGY_MODEL_FAST") or "Gemini Helium (Low)").strip()
        self.smart_model = (config.get("AGY_MODEL_SMART") or self.default_model or "Claude Sonnet 5.5 (Low)").strip()
        self.smart_fallback = (config.get("AGY_MODEL_SMART_FALLBACK") or "Gemini Carbon (Low)").strip()
        try:
            self.low_threshold = max(5, min(60, int(config.get("AGY_QUOTA_LOW_THRESHOLD") or "25")))
        except ValueError:
            self.low_threshold = 25

        self._quota = QuotaSnapshot()
        self._lock = threading.Lock()
        self._refreshing = False
        self.manual_model: str = ""  # Se preenchido, fixa este modelo até o usuário voltar ao automático

    def set_manual_model(self, model_name: str) -> None:
        self.manual_model = (model_name or "").strip()

    def set_auto_mode(self) -> None:
        self.manual_model = ""
        self.enabled = True

    def current_quota(self) -> QuotaSnapshot:
        with self._lock:
            return QuotaSnapshot(
                gemini_5h=self._quota.gemini_5h,
                gemini_weekly=self._quota.gemini_weekly,
                claude_5h=self._quota.claude_5h,
                claude_weekly=self._quota.claude_weekly,
                fetched_at=self._quota.fetched_at,
                valid=self._quota.valid,
            )

    def refresh_quota_async(self, force: bool = False) -> None:
        with self._lock:
            if self._refreshing:
                return
            if not force and self._quota.valid and (time.monotonic() - self._quota.fetched_at) < QUOTA_TTL_SEC:
                return
            self._refreshing = True

        def _worker() -> None:
            try:
                self.refresh_quota_sync()
            finally:
                with self._lock:
                    self._refreshing = False

        threading.Thread(target=_worker, daemon=True).start()

    def refresh_quota_sync(self) -> QuotaSnapshot:
        binary = find_agy_binary()
        if not binary:
            return self.current_quota()
        try:
            res = subprocess.run([binary, "usage"], capture_output=True, text=True, timeout=22)
            text = (res.stdout or "") + "\n" + (res.stderr or "")
            g_w = GEMINI_WEEKLY_RE.search(text)
            g_5 = GEMINI_5H_RE.search(text)
            c_w = CLAUDE_WEEKLY_RE.search(text)
            c_5 = CLAUDE_5H_RE.search(text)
            if g_w or g_5 or c_w or c_5:
                snap = QuotaSnapshot(
                    gemini_5h=int(g_5.group(1)) if g_5 else 100,
                    gemini_weekly=int(g_w.group(1)) if g_w else 100,
                    claude_5h=int(c_5.group(1)) if c_5 else 100,
                    claude_weekly=int(c_w.group(1)) if c_w else 100,
                    fetched_at=time.monotonic(),
                    valid=True,
                )
                with self._lock:
                    self._quota = snap
                self._log(
                    f"Cota atualizada: Gemini(5h={snap.gemini_5h}%, sem={snap.gemini_weekly}%) | "
                    f"Claude(5h={snap.claude_5h}%, sem={snap.claude_weekly}%)"
                )
                return snap
        except Exception as exc:
            log_error("QUOTA", "Falha ao consultar cota via agy usage", exc=exc)
        return self.current_quota()

    def choose_model(self, user_text: str) -> tuple[str, str, QuotaSnapshot]:
        """Retorna `(modelo_escolhido, motivo_curto, quota_snapshot)`."""
        # Atualiza cota em background se estiver expirada (nunca bloqueia a fala!)
        self.refresh_quota_async(force=False)
        q = self.current_quota()

        if self.manual_model:
            return self.manual_model, "manual", q

        if not self.enabled:
            return self.default_model, "fixo", q

        complexity = classify_complexity(user_text)
        g_low = q.valid and q.gemini_min < self.low_threshold
        c_low = q.valid and q.claude_min < self.low_threshold
        claude_is_default = "claude" in self.default_model.lower()

        if claude_is_default:
            # Claude como padrão enquanto a cota Claude estiver saudável
            if not c_low:
                return self.default_model, ("tarefa complexa" if complexity == "complex" else "padrão"), q
            # Cota Claude baixa -> desvia automaticamente para Gemini (Carbon para complexas, Helium para rápidas)
            if complexity == "complex" and not g_low:
                return self.smart_fallback, "economia Claude", q
            return self.fast_model, ("modo economia" if g_low else "economia Claude"), q

        # Caso o usuário tenha configurado um modelo Gemini como padrão
        c_ok = not c_low
        if complexity == "complex":
            if c_ok and "claude" in self.smart_model.lower():
                return self.smart_model, "tarefa complexa", q
            if not g_low:
                return self.smart_fallback, "tarefa complexa", q
            return self.fast_model, "modo economia", q

        if g_low and c_ok and "claude" in self.smart_model.lower():
            return self.smart_model, "economia Gemini", q
        if g_low:
            return self.fast_model, "modo economia", q
        return self.fast_model, "rápido", q
