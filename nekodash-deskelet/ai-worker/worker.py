#!/usr/bin/env python3
"""Orquestrador NDJSON da Chrono — NekoDash v1.1.0 (Copyright (c) 2026 Wandry Nunes / Wandry03)."""

from __future__ import annotations

import json
import os
import queue
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from agy_client import AgyClient
from audio import record_utterance_wav
from error_log import ERROR_LOG_PATH, log_error
from memory import (
    CACHE_DIR,
    append_history,
    build_boot_greeting_text,
    build_memory_context,
    clear_today_conversation_id,
    ensure_dirs,
    extract_user_preferred_name,
    is_first_use_since_boot,
    load_config_env,
    load_today_conversation_id,
    mark_boot_greeted,
    save_today_conversation_id,
)
from model_router import ModelRouter, parse_model_switch_command, short_model_name
from stt import preload_local_whisper, transcribe_wav, unload_local_whisper
from pc_actions import try_handle_local_action
from tts import speak_text
from wake_daemon import (
    ACTIVE_LOCK_PATH,
    is_wake_enabled,
    match_wake_or_sleep,
    send_nekodash_action,
)

LOG_PATH = CACHE_DIR / "worker.log"
SYSTEM_PROMPT_PATH = WORKER_DIR / "system_prompt.md"

_stdout_lock = threading.Lock()


def emit(payload: dict) -> None:
    line = json.dumps(payload, ensure_ascii=False)
    with _stdout_lock:
        try:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            pass


def log_debug(msg: str) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        ts = time.strftime("%H:%M:%S")
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except OSError:
        pass


def desktop_notify(title: str, body: str) -> None:
    if not shutil.which("notify-send"):
        return
    try:
        subprocess.Popen(
            ["notify-send", "-a", "Chrono", title, body[:180]],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        pass


class ChronoWorker:
    def __init__(self) -> None:
        ensure_dirs()
        self.config = load_config_env()
        self.tts_voice = self.config.get("TTS_VOICE") or "pt-BR-ThalitaMultilingualNeural"
        self.tts_rate = self.config.get("TTS_RATE") or "+4%"
        self.tts_pitch = self.config.get("TTS_PITCH") or ""
        try:
            self.idle_timeout = int(self.config.get("IDLE_TIMEOUT_SEC") or "240")
        except ValueError:
            self.idle_timeout = 240
        try:
            self.silence_sec = max(0.8, min(3.5, float(self.config.get("MIC_SILENCE_SEC") or "1.35")))
        except ValueError:
            self.silence_sec = 1.35

        self.router = ModelRouter(self.config, log_fn=log_debug)
        self.agy = AgyClient(
            system_prompt_path=SYSTEM_PROMPT_PATH,
            model=self.router.default_model,
            effort=self.config.get("AGY_EFFORT", ""),
            mode=self.config.get("AGY_MODE", "auto"),
            conversation_id=load_today_conversation_id(),
            log_fn=log_debug,
        )

        self.cmd_queue: queue.Queue[dict] = queue.Queue()
        self.state = "booting"
        self.busy = False
        self.draining = False
        self.running = True
        self.hands_free = True  # Conversa contínua fluida por padrão
        self.last_activity = time.monotonic()

        self.stop_listen_event = threading.Event()
        self.cancel_turn_event = threading.Event()
        self.state_lock = threading.Lock()

    def set_state(self, new_state: str) -> None:
        with self.state_lock:
            self.state = new_state
        emit({"event": "state", "state": new_state})

    def _emit_rms(self, source: str, rms: float) -> None:
        emit({"event": "level", "source": source, "rms": round(rms, 3)})

    def _should_shutdown_now(self) -> bool:
        with self.state_lock:
            return self.draining and not self.busy

    def _emit_model_info(self, model: str, reason: str, quota=None) -> None:
        q = quota or self.router.current_quota()
        emit({
            "event": "model",
            "model": model,
            "short": short_model_name(model),
            "reason": reason,
            "gemini_pct": q.gemini_min if q.valid else -1,
            "claude_pct": q.claude_min if q.valid else -1,
        })

    def _start_background_prewarm(self) -> None:
        """Pré-aquece Whisper local + cota + processo agy em paralelo ao abrir a aba."""
        def _warm_stt() -> None:
            if not self._should_shutdown_now():
                preload_local_whisper(self.config, log_fn=log_debug)

        def _warm_quota() -> None:
            if not self._should_shutdown_now():
                q = self.router.refresh_quota_sync()
                self._emit_model_info(self.agy.model, "pronto", q)

        def _warm_agy() -> None:
            if not self._should_shutdown_now():
                self.agy.prewarm(build_memory_context())
                if self.agy.conversation_id:
                    save_today_conversation_id(self.agy.conversation_id)

        threading.Thread(target=_warm_stt, daemon=True).start()
        threading.Thread(target=_warm_quota, daemon=True).start()
        threading.Thread(target=_warm_agy, daemon=True).start()

    def _stdin_reader(self) -> None:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            cmd = str(msg.get("cmd") or "").strip().lower()
            self._handle_urgent_cmd(cmd, msg)
        self._handle_urgent_cmd("drain_and_shutdown", {"cmd": "drain_and_shutdown"})

    def _handle_urgent_cmd(self, cmd: str, msg: dict) -> None:
        if cmd == "stop_listen":
            # Usuário pausou o microfone manualmente
            self.hands_free = False
            self.stop_listen_event.set()
            return
        if cmd == "cancel_turn":
            self.cancel_turn_event.set()
            self.stop_listen_event.set()
            return
        if cmd == "drain_and_shutdown":
            with self.state_lock:
                self.draining = True
                is_busy = self.busy
            if not is_busy:
                self.hands_free = False
                self.cancel_turn_event.set()
                self.stop_listen_event.set()
                self.cmd_queue.put({"cmd": "_exit"})
            else:
                emit({"event": "state", "state": "draining"})
            return
        if cmd == "cancel_drain":
            with self.state_lock:
                self.draining = False
                cur = self.state
            self.hands_free = True
            emit({"event": "state", "state": cur})
            return
        if cmd == "start_listen":
            self.hands_free = True
        if cmd in ("send_text", "new_session"):
            with self.state_lock:
                listening_idle = self.state == "listening" and not self.busy
            if listening_idle:
                self.cancel_turn_event.set()
                self.stop_listen_event.set()
        self.cmd_queue.put(msg)

    def _speak(self, text: str, mood: str = "neutral", on_audio_start=None) -> None:
        if not text:
            return
        emit({"event": "mood", "mood": mood})
        try:
            def _started() -> None:
                self.set_state("speaking")
                if on_audio_start:
                    on_audio_start()

            speak_text(
                text,
                voice=self.tts_voice,
                rate=self.tts_rate,
                pitch=self.tts_pitch,
                on_rms=lambda r: self._emit_rms("tts", r),
                cancel_event=self.cancel_turn_event,
                on_audio_start=_started,
            )
        except Exception as exc:
            log_debug(f"TTS erro: {exc}")
            log_error("TTS", "Falha na síntese/reprodução de voz", exc=exc)
            if on_audio_start:
                on_audio_start()
            emit({"event": "error", "message": f"Voz indisponível: {exc}"})

    def _run_boot_greeting_if_needed(self) -> None:
        if not is_first_use_since_boot():
            return
        mark_boot_greeted()
        greeting = build_boot_greeting_text()
        with self.state_lock:
            self.busy = True
        try:
            shown = False
            def _show() -> None:
                nonlocal shown
                if not shown:
                    shown = True
                    emit({"event": "transcript", "role": "assistant", "text": greeting})
            self._speak(greeting, mood="happy", on_audio_start=_show)
            if not shown:
                _show()
        finally:
            with self.state_lock:
                self.busy = False

    def _handle_user_turn(self, user_text: str) -> None:
        user_text = (user_text or "").strip()
        if not user_text:
            return
        self.last_activity = time.monotonic()
        self.cancel_turn_event.clear()

        # Intercepta "Chrono, dormir" localmente (0 tokens gastos no agy!) quando função está ligada
        if is_wake_enabled() and match_wake_or_sleep(user_text) == "sleep":
            with self.state_lock:
                self.busy = True
                self.draining = True
            self.hands_free = False
            try:
                emit({"event": "transcript", "role": "user", "text": user_text})
                name = extract_user_preferred_name()
                bye = f"Beleza, {name}! Indo descansar, é só me chamar." if name else "Beleza! Indo descansar, é só me chamar."
                shown = False
                def _show_bye() -> None:
                    nonlocal shown
                    if not shown:
                        shown = True
                        emit({"event": "transcript", "role": "assistant", "text": bye})
                self._speak(bye, mood="happy", on_audio_start=_show_bye)
                if not shown:
                    _show_bye()
                send_nekodash_action("sleep")
            finally:
                with self.state_lock:
                    self.busy = False
                emit({"event": "done"})
            return

        # Troca de modelo por voz (0 tokens, atualiza o pill da UI imediatamente!)
        model_cmd = parse_model_switch_command(user_text)
        if model_cmd is not None:
            target_model, spoken_label = model_cmd
            with self.state_lock:
                self.busy = True
            try:
                emit({"event": "transcript", "role": "user", "text": user_text})
                if target_model == "auto":
                    self.router.set_auto_mode()
                    chosen, reason, quota = self.router.choose_model("oi")
                    self.agy.set_model(chosen)
                    self._emit_model_info(chosen, "auto", quota)
                    reply_text = "Fechado! Voltei para o roteamento automático de modelos."
                else:
                    self.router.set_manual_model(target_model)
                    self.agy.set_model(target_model)
                    self._emit_model_info(target_model, "manual")
                    reply_text = f"Prontinho! Troquei para {spoken_label}."
                log_debug(f"Troca de modelo por voz -> {target_model}")
                shown = False
                def _show_sw() -> None:
                    nonlocal shown
                    if not shown:
                        shown = True
                        emit({"event": "transcript", "role": "assistant", "text": reply_text})
                self._speak(reply_text, mood="proud", on_audio_start=_show_sw)
                if not shown:
                    _show_sw()
            finally:
                with self.state_lock:
                    self.busy = False
                emit({"event": "done"})
            return

        with self.state_lock:
            self.busy = True

        # Ações rápidas locais (Spotify, músicas, Brave/sites, Antigravity, volume — 0 tokens!)
        local_res = None
        try:
            local_res = try_handle_local_action(user_text, self.config)
        except Exception as exc:
            log_error("PC_ACTION", f"Erro ao executar ação local para: {user_text}", exc=exc)

        if local_res is not None:
            mood, reply_text, action_summary = local_res
            try:
                emit({"event": "transcript", "role": "user", "text": user_text})
                emit({"event": "model", "model": "Local", "short": "Local · 0 tok", "reason": "ação rápida", "gemini_pct": -1, "claude_pct": -1})
                self.set_state("acting")
                emit({"event": "action", "summary": action_summary})
                shown = False
                def _show_local() -> None:
                    nonlocal shown
                    if not shown:
                        shown = True
                        emit({"event": "transcript", "role": "assistant", "text": reply_text})
                self._speak(reply_text, mood=mood, on_audio_start=_show_local)
                if not shown:
                    _show_local()
                append_history(f"{user_text[:70]} -> {reply_text[:90]}")
            finally:
                with self.state_lock:
                    self.busy = False
                emit({"event": "done"})
            return

        actions_done: list[str] = []
        reply_text = ""
        mood = "neutral"

        try:
            emit({"event": "transcript", "role": "user", "text": user_text})
            selected_model, reason, quota = self.router.choose_model(user_text)
            self.agy.set_model(selected_model)
            self._emit_model_info(selected_model, reason, quota)
            log_debug(f"Roteador -> {selected_model} ({reason})")
            self.set_state("thinking")
            t0 = time.monotonic()

            def on_action(summary: str) -> None:
                actions_done.append(summary)
                self.set_state("acting")
                emit({"event": "action", "summary": summary})

            def on_session(cid: str) -> None:
                save_today_conversation_id(cid)
                emit({"event": "session", "conversation_id": cid})

            mood, reply_text, _ = self.agy.ask(
                user_text=user_text,
                memory_context=build_memory_context(),
                on_action=on_action,
                on_session=on_session,
                cancel_event=self.cancel_turn_event,
            )
            log_debug(f"agy respondeu em {time.monotonic() - t0:.2f}s (mood={mood})")

            if self.cancel_turn_event.is_set():
                return

            if not reply_text:
                reply_text = "Desculpa, não consegui montar uma resposta agora."
                mood = "alert"

            # Sincroniza a bolha de texto com o 1º instante em que a voz começa a falar
            shown = False
            def _show_reply() -> None:
                nonlocal shown
                if not shown:
                    shown = True
                    emit({"event": "transcript", "role": "assistant", "text": reply_text})

            self._speak(reply_text, mood=mood, on_audio_start=_show_reply)
            if not shown:
                _show_reply()

            if actions_done:
                append_history(f"{user_text[:70]} -> {reply_text[:90]}")

            with self.state_lock:
                was_draining = self.draining
            if was_draining and actions_done:
                desktop_notify("Chrono concluiu a tarefa", reply_text)

        except Exception as exc:
            log_debug(f"Erro no turno: {exc}")
            log_error("AGY", f"Falha ao processar turno: {user_text[:120]}", exc=exc)
            emit({"event": "mood", "mood": "alert"})
            emit({"event": "error", "message": str(exc)})
        finally:
            with self.state_lock:
                self.busy = False
            emit({"event": "done"})

    def _listen_and_respond(self) -> bool:
        """Ouve uma fala com detecção automática de silêncio e responde.

        Retorna True se houve fala processada, False caso contrário.
        """
        if self._should_shutdown_now():
            return False
        self.stop_listen_event.clear()
        self.cancel_turn_event.clear()
        self.set_state("listening")

        wav_path = None
        try:
            wav_path = record_utterance_wav(
                stop_event=self.stop_listen_event,
                cancel_event=self.cancel_turn_event,
                on_rms=lambda r: self._emit_rms("mic", r),
                silence_sec=self.silence_sec,
                max_wait_speech_sec=45.0,
                max_speech_sec=40.0,
            )
        except Exception as exc:
            log_debug(f"Microfone erro: {exc}")
            log_error("MIC", "Erro na captura do microfone", exc=exc)
            emit({"event": "error", "message": f"Erro no microfone: {exc}"})
            self.hands_free = False
            self.set_state("idle")
            return False

        if not wav_path or self.cancel_turn_event.is_set():
            if wav_path:
                wav_path.unlink(missing_ok=True)
            if not self._should_shutdown_now():
                self.set_state("idle")
            return False

        with self.state_lock:
            self.busy = True
        try:
            self.set_state("transcribing")
            t0 = time.monotonic()
            text, engine = transcribe_wav(wav_path, self.config, log_fn=log_debug)
            log_debug(f"STT ({engine}, {time.monotonic() - t0:.2f}s): {text}")
        except Exception as exc:
            log_debug(f"STT erro: {exc}")
            log_error("STT", "Erro na transcrição de voz", exc=exc)
            emit({"event": "mood", "mood": "alert"})
            emit({"event": "error", "message": str(exc)})
            with self.state_lock:
                self.busy = False
            if not self._should_shutdown_now():
                self.set_state("idle")
            return False
        finally:
            try:
                wav_path.unlink(missing_ok=True)
            except OSError:
                pass

        if not text.strip():
            with self.state_lock:
                self.busy = False
            if not self._should_shutdown_now():
                self.set_state("idle")
            return False

        self._handle_user_turn(text)
        return True

    def run(self) -> None:
        try:
            ACTIVE_LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
            ACTIVE_LOCK_PATH.write_text(f"{os.getpid()}\n", encoding="utf-8")
        except OSError:
            pass

        reader = threading.Thread(target=self._stdin_reader, daemon=True)
        reader.start()

        self.set_state("booting")
        emit({"event": "ready", "voice": self.tts_voice, "agy_ok": self.agy.is_available()})
        self._emit_model_info(self.agy.model, "pronto")

        # Pré-aquece Whisper local + agy em paralelo (zero atraso quando você terminar de falar!)
        self._start_background_prewarm()

        # Primeiro uso pós-boot: saudação amigável -> entra direto no modo conversa contínua
        self._run_boot_greeting_if_needed()

        while self.running:
            if self._should_shutdown_now():
                break

            # Processa comandos pendentes da UI antes de reabrir o microfone
            try:
                msg = self.cmd_queue.get_nowait()
            except queue.Empty:
                msg = None

            if msg is not None:
                cmd = str(msg.get("cmd") or "").strip().lower()
                if cmd == "_exit":
                    if self._should_shutdown_now():
                        break
                    continue
                if cmd == "start_listen":
                    self.hands_free = True
                    self.last_activity = time.monotonic()
                elif cmd == "send_text":
                    self._handle_user_turn(str(msg.get("text") or ""))
                    if self.hands_free and not self._should_shutdown_now():
                        time.sleep(0.30)
                    continue
                elif cmd == "new_session":
                    self.agy.reset_session()
                    clear_today_conversation_id()
                    self._start_background_prewarm()
                    emit({"event": "session", "conversation_id": ""})
                    emit({"event": "mood", "mood": "happy"})
                    self.set_state("idle")
                    continue

            if self._should_shutdown_now():
                break

            # Modo conversa fluida: volta a ouvir automaticamente após cada resposta
            if self.hands_free:
                spoke = self._listen_and_respond()
                if self._should_shutdown_now():
                    break
                if spoke and self.hands_free:
                    # Pequena pausa anti-eco antes de reabrir o microfone
                    time.sleep(0.32)
                    continue
                # Se não houve fala por 45s (timeout do VAD), verifica idle_timeout
                if self.idle_timeout > 0 and (time.monotonic() - self.last_activity) >= self.idle_timeout:
                    log_debug("Idle timeout atingido; encerrando para liberar RAM.")
                    emit({"event": "state", "state": "offline"})
                    break
                continue

            # Pausada manualmente: aguarda comando na fila
            if not self.busy and self.state != "idle":
                self.set_state("idle")

            if self.idle_timeout > 0 and (time.monotonic() - self.last_activity) >= self.idle_timeout:
                log_debug("Idle timeout atingido; encerrando para liberar RAM.")
                emit({"event": "state", "state": "offline"})
                break

            try:
                msg = self.cmd_queue.get(timeout=0.5)
                self.cmd_queue.put(msg)
            except queue.Empty:
                continue

        self.shutdown()

    def shutdown(self) -> None:
        self.running = False
        self.agy.close()
        unload_local_whisper()
        try:
            if ACTIVE_LOCK_PATH.exists() and ACTIVE_LOCK_PATH.read_text(encoding="utf-8").strip() == str(os.getpid()):
                ACTIVE_LOCK_PATH.unlink(missing_ok=True)
        except OSError:
            pass
        emit({"event": "state", "state": "offline"})
        log_debug("Chrono worker encerrado com limpeza.")


def main() -> None:
    worker = ChronoWorker()

    def _sig_handler(_signum, _frame):
        worker._handle_urgent_cmd("drain_and_shutdown", {"cmd": "drain_and_shutdown"})

    signal.signal(signal.SIGTERM, _sig_handler)
    signal.signal(signal.SIGINT, _sig_handler)
    worker.run()


if __name__ == "__main__":
    main()
