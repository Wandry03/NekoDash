"""Cliente do Antigravity CLI (`agy`) para o worker da Chrono."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Callable

MOOD_RE = re.compile(r"^\s*\[mood:([a-zA-Z_]+)\]\s*", re.IGNORECASE)
VALID_MOODS = {"neutral", "happy", "proud", "curious", "surprised", "alert"}

TOOL_LABELS = {
    "run_command": "Executando comando no PC…",
    "write_file": "Salvando arquivo…",
    "write_to_file": "Salvando arquivo…",
    "edit_file": "Atualizando arquivo…",
    "replace_file_content": "Atualizando arquivo…",
    "multi_replace_file_content": "Atualizando arquivo…",
    "read_file": "Lendo arquivo…",
    "view_file": "Lendo arquivo…",
    "list_dir": "Listando pasta…",
    "search_web": "Pesquisando na web…",
    "find_by_name": "Procurando arquivos…",
    "grep_search": "Buscando conteúdo…",
}


def find_agy_binary() -> str:
    candidates = [
        str(Path.home() / ".local" / "bin" / "agy"),
        shutil.which("agy") or "",
    ]
    for path in candidates:
        if path and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return ""


def parse_mood_and_text(raw_text: str) -> tuple[str, str]:
    """Extrai `[mood:...]` do início da resposta e retorna (mood, texto_limpo)."""
    text = (raw_text or "").strip()
    mood = "neutral"
    match = MOOD_RE.match(text)
    if match:
        candidate = match.group(1).lower()
        if candidate in VALID_MOODS:
            mood = candidate
        text = text[match.end() :].strip()
    return mood, text


def _extract_text_from_event(obj: dict) -> tuple[str, bool]:
    """Extrai texto incremental ou final de múltiplos formatos NDJSON do agy.

    Retorna `(texto, is_final)`.
    """
    etype = str(obj.get("type") or obj.get("event") or "").lower()

    if etype == "result":
        res = obj.get("result")
        if isinstance(res, dict):
            txt = res.get("response") or res.get("text") or res.get("output") or ""
            if isinstance(txt, str):
                return txt, True
        txt = obj.get("response") or obj.get("text") or ""
        if isinstance(txt, str):
            return txt, True
        return "", True

    if etype == "step_update" and isinstance(obj.get("step_update"), dict):
        su = obj["step_update"]
        if su.get("step_type") == "agent_response" and isinstance(su.get("text_delta"), str):
            return su["text_delta"], False
        return "", False

    if etype in {"delta", "text", "text_delta", "content_block_delta", "assistant_delta"}:
        delta = obj.get("delta")
        if isinstance(delta, dict):
            txt = delta.get("text") or delta.get("content") or ""
            return (txt if isinstance(txt, str) else ""), False
        if isinstance(delta, str):
            return delta, False
        txt = obj.get("text") or obj.get("content") or ""
        return (txt if isinstance(txt, str) else ""), False

    if etype in {"message", "assistant"}:
        role = str(obj.get("role") or "assistant").lower()
        if role != "assistant":
            return "", False
        content = obj.get("content") or obj.get("text") or ""
        if isinstance(content, str):
            return content, False
        if isinstance(content, list):
            parts = []
            for item in content:
                if isinstance(item, dict) and isinstance(item.get("text"), str):
                    parts.append(item["text"])
            return "".join(parts), False

    return "", False


def _extract_tool_action(obj: dict) -> str:
    """Detecta chamada de ferramenta nos eventos stream-json e retorna rótulo amigável."""
    etype = str(obj.get("type") or obj.get("event") or "").lower()
    if etype == "step_update" and isinstance(obj.get("step_update"), dict):
        su = obj["step_update"]
        st = str(su.get("step_type") or "").strip().lower()
        state = str(su.get("state") or "").upper()
        if state == "ACTIVE" and st and st not in {"user_input", "agent_response", "thinking", "thought"}:
            if st in TOOL_LABELS:
                return TOOL_LABELS[st]
            return f"Executando {st.replace('_', ' ')}…"
        return ""
    if etype in {"tool_use", "tool_call", "tool_start", "function_call"}:
        name = str(obj.get("name") or obj.get("tool") or obj.get("tool_name") or "").strip()
        if not name and isinstance(obj.get("tool_call"), dict):
            name = str(obj["tool_call"].get("name") or "").strip()
        if name in TOOL_LABELS:
            return TOOL_LABELS[name]
        if name:
            return f"Executando {name}…"
        return "Executando tarefa no PC…"
    return ""


def _extract_conversation_id(obj: dict) -> str:
    for key in ("conversation_id", "conversationId", "session_id", "sessionId"):
        val = obj.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    res = obj.get("result")
    if isinstance(res, dict):
        for key in ("conversation_id", "conversationId", "session_id"):
            val = res.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return ""


class AgyClient:
    """Gerencia a conversa com o `agy` (modo stream persistente ou por turno)."""

    def __init__(
        self,
        system_prompt_path: Path,
        model: str = "Claude Sonnet 5.5 (Low)",
        effort: str = "",
        mode: str = "auto",
        conversation_id: str = "",
        log_fn: Callable[[str], None] | None = None,
    ) -> None:
        self.binary = find_agy_binary()
        self.system_prompt_path = system_prompt_path
        self.model = model.strip()
        self.effort = effort.strip()
        self.mode = mode.strip().lower() or "auto"
        self.conversation_id = conversation_id.strip()
        self._log = log_fn or (lambda _msg: None)
        self._proc: subprocess.Popen[str] | None = None
        self._lock = threading.Lock()
        self._context_sent = False
        self._stream_broken = False
        self._warmed = False

    def prewarm(self, memory_context: str) -> None:
        """Pré-aquece apenas o processo local `agy` em background (0 tokens gastos)."""
        if not self.binary or self.mode == "turn":
            return
        with self._lock:
            if self._warmed and self._proc and self._proc.poll() is None:
                return
            t0 = time.monotonic()
            proc = self._ensure_stream_proc()
            if not proc or not proc.stdout:
                return
            try:
                # Lê apenas o evento inicial `init` (0 tokens consumidos na cota!)
                line = proc.stdout.readline()
                if line:
                    try:
                        obj = json.loads(line.strip())
                        cid = _extract_conversation_id(obj)
                        if cid:
                            self.conversation_id = cid
                    except json.JSONDecodeError:
                        pass
                self._warmed = True
                self._log(f"agy pronto em {time.monotonic() - t0:.2f}s (0 tokens, conv={self.conversation_id})")
            except Exception as exc:
                self._log(f"Prewarm do agy falhou ({exc}); seguirá sob demanda.")
                self.close()

    def is_available(self) -> bool:
        return bool(self.binary)

    def _build_full_prompt(self, user_text: str, memory_context: str, include_system: bool) -> str:
        if not include_system:
            return user_text
        try:
            sys_prompt = self.system_prompt_path.read_text(encoding="utf-8").strip()
        except OSError:
            sys_prompt = "Você é a Chrono, assistente pessoal de voz em português do Brasil."
        return (
            f"{sys_prompt}\n\n"
            f"{memory_context}\n\n"
            f"---\n"
            f"Mensagem do usuário (falada por voz): {user_text}"
        )

    def _base_flags(self) -> list[str]:
        cmd = [self.binary, "--no-server", "--mode", "auto"]
        if self.model:
            cmd += ["--model", self.model]
        if self.effort and "(" not in self.model:
            cmd += ["--effort", self.effort]
        if self.conversation_id:
            cmd += ["--conversation", self.conversation_id]
        return cmd

    def _ensure_stream_proc(self) -> subprocess.Popen[str] | None:
        if self._proc and self._proc.poll() is None:
            return self._proc
        if not self.binary or self._stream_broken:
            return None
        cmd = self._base_flags() + [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
        ]
        self._log(f"Iniciando agy stream: {' '.join(cmd)}")
        try:
            self._proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
                cwd=str(Path.home()),
            )
            self._context_sent = bool(self.conversation_id)
            return self._proc
        except OSError as exc:
            self._log(f"Falha ao iniciar agy stream: {exc}")
            self._stream_broken = True
            return None

    def ask(
        self,
        user_text: str,
        memory_context: str,
        on_action: Callable[[str], None] | None = None,
        on_delta: Callable[[str], None] | None = None,
        on_session: Callable[[str], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> tuple[str, str, list[str]]:
        """Envia uma pergunta ao `agy` e retorna `(mood, texto_final, acoes_executadas)`."""
        if not self.binary:
            raise RuntimeError("Binário 'agy' não encontrado em ~/.local/bin/agy ou no PATH.")

        with self._lock:
            use_stream = self.mode == "stream" or (self.mode == "auto" and not self._stream_broken)
            if use_stream:
                try:
                    return self._ask_stream(
                        user_text, memory_context, on_action, on_delta, on_session, cancel_event
                    )
                except Exception as exc:
                    self._log(f"Modo stream falhou ({exc}); usando modo por turno.")
                    self._stream_broken = True
                    self.close()
                    if self.mode == "stream":
                        raise

            return self._ask_single_turn(
                user_text, memory_context, on_action, on_delta, on_session, cancel_event
            )

    def _ask_stream(
        self,
        user_text: str,
        memory_context: str,
        on_action: Callable[[str], None] | None,
        on_delta: Callable[[str], None] | None,
        on_session: Callable[[str], None] | None,
        cancel_event: threading.Event | None,
    ) -> tuple[str, str, list[str]]:
        proc = self._ensure_stream_proc()
        if not proc or not proc.stdin or not proc.stdout:
            raise RuntimeError("Não foi possível abrir pipe do agy em modo stream.")

        prompt = self._build_full_prompt(user_text, memory_context, not self._context_sent)
        payload = json.dumps({"event": "user", "message": {"content": prompt}}, ensure_ascii=False)
        proc.stdin.write(payload + "\n")
        proc.stdin.flush()
        self._context_sent = True

        chunks: list[str] = []
        final_text = ""
        actions: list[str] = []

        while True:
            if cancel_event and cancel_event.is_set():
                self.close()
                return "neutral", "", actions

            line = proc.stdout.readline()
            if not line:
                stderr_tail = ""
                try:
                    if proc.stderr:
                        stderr_tail = proc.stderr.read(400).strip()
                except Exception:
                    pass
                raise RuntimeError(f"agy stream encerrou inesperadamente. {stderr_tail}")

            line = line.strip()
            if not line:
                continue

            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                chunks.append(line)
                continue

            if not isinstance(obj, dict):
                continue

            cid = _extract_conversation_id(obj)
            if cid and cid != self.conversation_id:
                self.conversation_id = cid
                if on_session:
                    on_session(cid)

            action = _extract_tool_action(obj)
            if action:
                actions.append(action)
                if on_action:
                    on_action(action)

            etype = str(obj.get("type") or obj.get("event") or "").lower()
            if etype == "error":
                msg = str(obj.get("message") or obj.get("error") or "Erro no agy")
                raise RuntimeError(msg)
            if etype == "result" and isinstance(obj.get("result"), dict):
                if str(obj["result"].get("status") or "").upper() == "ERROR":
                    raise RuntimeError(str(obj["result"].get("error") or "Erro retornado pelo agy"))

            txt, is_final = _extract_text_from_event(obj)
            if txt:
                if is_final:
                    final_text = txt
                else:
                    chunks.append(txt)
                    if on_delta:
                        on_delta(txt)

            if is_final:
                break

        raw = (final_text or "".join(chunks)).strip()
        mood, clean = parse_mood_and_text(raw)
        return mood, clean, actions

    def _ask_single_turn(
        self,
        user_text: str,
        memory_context: str,
        on_action: Callable[[str], None] | None,
        on_delta: Callable[[str], None] | None,
        on_session: Callable[[str], None] | None,
        cancel_event: threading.Event | None,
    ) -> tuple[str, str, list[str]]:
        include_sys = not bool(self.conversation_id)
        prompt = self._build_full_prompt(user_text, memory_context, include_sys)
        cmd = self._base_flags() + [
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
            f"--print={prompt}",
        ]
        self._log(f"Executando agy turno único (conv={self.conversation_id or 'nova'})")

        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            cwd=str(Path.home()),
        )
        self._proc = proc
        chunks: list[str] = []
        final_text = ""
        actions: list[str] = []

        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                if cancel_event and cancel_event.is_set():
                    proc.terminate()
                    return "neutral", "", actions
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    chunks.append(line)
                    continue
                if not isinstance(obj, dict):
                    continue

                cid = _extract_conversation_id(obj)
                if cid and cid != self.conversation_id:
                    self.conversation_id = cid
                    if on_session:
                        on_session(cid)

                action = _extract_tool_action(obj)
                if action:
                    actions.append(action)
                    if on_action:
                        on_action(action)

                etype = str(obj.get("type") or obj.get("event") or "").lower()
                if etype == "result" and isinstance(obj.get("result"), dict):
                    if str(obj["result"].get("status") or "").upper() == "ERROR":
                        raise RuntimeError(str(obj["result"].get("error") or "Erro retornado pelo agy"))

                txt, is_final = _extract_text_from_event(obj)
                if txt:
                    if is_final:
                        final_text = txt
                    else:
                        chunks.append(txt)
                        if on_delta:
                            on_delta(txt)

            proc.wait(timeout=10)
            if proc.returncode not in (0, None) and not final_text and not chunks:
                err = (proc.stderr.read() if proc.stderr else "").strip()
                raise RuntimeError(err[-260:] or f"agy retornou código {proc.returncode}")
        finally:
            self._proc = None

        raw = (final_text or "".join(chunks)).strip()
        mood, clean = parse_mood_and_text(raw)
        return mood, clean, actions

    def set_model(self, new_model: str) -> bool:
        """Troca dinamicamente o modelo do `agy` preservando o conversation_id."""
        target = (new_model or "").strip()
        if not target or target == self.model:
            return False
        with self._lock:
            if target == self.model:
                return False
            self._log(f"Trocando modelo agy: {self.model} -> {target} (conv={self.conversation_id or 'nova'})")
            self.close()
            self.model = target
            self._warmed = False
            return True

    def reset_session(self) -> None:
        with self._lock:
            self.close()
            self.conversation_id = ""
            self._context_sent = False
            self._warmed = False

    def close(self) -> None:
        proc = self._proc
        self._proc = None
        if not proc:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        time.sleep(0.05)
