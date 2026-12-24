#!/usr/bin/env python3
"""Daemon ultraleve de wake-word da Chrono ("Chrono, acorde" / "Chrono, dormir").

Usa WebRTC VAD como portão (~0,3% CPU em silêncio) + Vosk small-pt em gramática
restrita (~80-110 MB RAM) e libera o microfone automaticamente enquanto a Chrono está ativa.
"""

from __future__ import annotations

import array
import json
import os
import re
import signal
import subprocess
import sys
import time
import unicodedata
import uuid
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from audio import FRAME_BYTES, SAMPLE_RATE, _clean_pcm_and_rms, _read_exact, _record_command
from error_log import log_error
from memory import CACHE_DIR, CONFIG_DIR, ensure_dirs

try:
    import webrtcvad  # type: ignore
except ImportError:
    webrtcvad = None

WAKE_ENABLED_PATH = CONFIG_DIR / "wake_enabled"
CMD_FILE_PATH = CACHE_DIR / "cmd.json"
_RUNTIME_BASE = Path(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}")
RUNTIME_DIR = (_RUNTIME_BASE / "nekodash-ai") if _RUNTIME_BASE.is_dir() else CACHE_DIR
ACTIVE_LOCK_PATH = RUNTIME_DIR / "chrono_active.lock"
PID_PATH = RUNTIME_DIR / "wake_daemon.pid"
LOG_PATH = CACHE_DIR / "wake.log"
VOSK_MODEL_DIR = Path.home() / ".local" / "share" / "nekodash-ai" / "vosk" / "vosk-model-small-pt-0.3"

# Variantes fonéticas comuns de "Chrono" no dicionário PT-BR do Vosk
CHRONO_TOKENS = {
    "chrono", "crono", "cronos", "trono", "cromo", "clono", "corono", "chono", "prono", "drono", "grono",
}
WAKE_TOKENS = {"acorde", "acorda", "acordar", "acordou", "acordando"}
def _boost_pcm(pcm_bytes: bytes, factor: float = 2.6) -> bytes:
    """Amplifica suavemente o PCM limpo (Boost=0) para melhorar detecção do Vosk."""
    s = array.array("h")
    s.frombytes(pcm_bytes)
    for i in range(len(s)):
        v = int(s[i] * factor)
        if v > 32767:
            v = 32767
        elif v < -32768:
            v = -32768
        s[i] = v
    return s.tobytes()


SLEEP_TOKENS = {"dormir", "durma", "dorme", "dormi", "descansar", "descanse", "desligar", "desliga"}

GRAMMAR_WORDS = [
    "crono", "trono", "cromo",
    "acorde", "acorda", "acordar",
    "dormir", "durma", "dorme", "pode", "vai", "descansar", "desligar",
    "ei", "oi", "olá",
    "[unk]",
]


def log_wake(msg: str) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        ts = time.strftime("%H:%M:%S")
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except OSError:
        pass


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in nfkd if not unicodedata.combining(c)).lower()


def match_wake_or_sleep(text: str) -> str:
    """Retorna 'wake', 'sleep' ou '' para uma transcrição curta."""
    clean = re.sub(r"[^a-z\s]", " ", _strip_accents(text))
    words = [w for w in clean.split() if w]
    if not words:
        return ""
    has_chrono = any(w in CHRONO_TOKENS or ("cron" in w and len(w) <= 8) for w in words)
    if not has_chrono:
        return ""
    if any(w in WAKE_TOKENS for w in words):
        return "wake"
    if any(w in SLEEP_TOKENS for w in words):
        return "sleep"
    return ""


def is_wake_enabled() -> bool:
    try:
        return WAKE_ENABLED_PATH.read_text(encoding="utf-8").strip() == "1"
    except OSError:
        return False


def _pid_matches(pid: int, expected_substr: str) -> bool:
    """Verifica se o PID está vivo E realmente pertence ao script esperado (imune a PID reaproveitado pós-boot)."""
    if pid <= 1:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:
        cmdline = Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\x00", b" ").decode(errors="ignore")
        return expected_substr in cmdline
    except OSError:
        return False


def is_chrono_active() -> bool:
    """Retorna True enquanto worker.py estiver vivo (evita disputar o microfone)."""
    try:
        raw = ACTIVE_LOCK_PATH.read_text(encoding="utf-8").strip()
        pid = int(raw)
        if _pid_matches(pid, "worker.py"):
            return True
        ACTIVE_LOCK_PATH.unlink(missing_ok=True)
    except Exception:
        pass
    return False


def send_nekodash_action(action: str) -> None:
    """Escreve atomicamente em ~/.cache/nekodash-ai/cmd.json com UUID único (imune a salto de relógio NTP)."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CACHE_DIR / ".cmd.json.tmp"
    payload = json.dumps(
        {"action": action, "id": uuid.uuid4().hex, "ts": time.time()},
        ensure_ascii=False,
    )
    tmp.write_text(payload + "\n", encoding="utf-8")
    os.replace(tmp, CMD_FILE_PATH)
    log_wake(f"Comando enviado ao NekoDash: {action}")


def acquire_single_instance() -> bool:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    try:
        old = int(PID_PATH.read_text(encoding="utf-8").strip())
        if old != os.getpid() and _pid_matches(old, "wake_daemon.py"):
            return False
    except Exception:
        pass
    PID_PATH.write_text(f"{os.getpid()}\n", encoding="utf-8")
    return True


def release_single_instance() -> None:
    try:
        if PID_PATH.exists() and PID_PATH.read_text(encoding="utf-8").strip() == str(os.getpid()):
            PID_PATH.unlink(missing_ok=True)
    except OSError:
        pass


def main() -> None:
    ensure_dirs()
    if not is_wake_enabled():
        log_wake("wake_enabled != 1; encerrando.")
        return
    if not acquire_single_instance():
        log_wake("Outra instância de wake_daemon já está ativa.")
        return

    running = True

    def _stop(_sig, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    if not VOSK_MODEL_DIR.is_dir():
        msg = f"Modelo Vosk não encontrado em {VOSK_MODEL_DIR}"
        log_wake(msg)
        log_error("WAKE", msg)
        release_single_instance()
        return

    try:
        from vosk import KaldiRecognizer, Model, SetLogLevel

        SetLogLevel(-1)
        model = Model(str(VOSK_MODEL_DIR))
        grammar_json = json.dumps(GRAMMAR_WORDS, ensure_ascii=False)
        log_wake("Vosk small-pt carregado. Aguardando 'Chrono, acorde' / 'Chrono, dormir'.")
    except Exception as exc:
        log_wake(f"Falha ao carregar Vosk: {exc}")
        log_error("WAKE", "Falha ao carregar modelo Vosk", exc=exc)
        release_single_instance()
        return

    vad = webrtcvad.Vad(3) if webrtcvad is not None else None
    cooldown_until = 0.0

    try:
        while running and is_wake_enabled():
            # Pausa totalmente o microfone enquanto a Chrono estiver aberta/ativa
            if is_chrono_active() or time.monotonic() < cooldown_until:
                time.sleep(0.35)
                continue

            cmd, header_bytes = _record_command()
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            rec = KaldiRecognizer(model, SAMPLE_RATE, grammar_json)

            pre_roll: list[bytes] = []
            pre_roll_max = 10  # 300 ms
            noise_samples: list[float] = []
            noise_floor = 0.02
            skip_pop = 5
            calib_end = skip_pop + 8
            frames = 0
            in_speech = False
            onset = 0
            silent = 0
            speech_frames = 0
            last_check = time.monotonic()

            try:
                assert proc.stdout is not None
                if header_bytes > 0:
                    _read_exact(proc.stdout, header_bytes)

                while running:
                    now = time.monotonic()
                    if now - last_check >= 0.45:
                        last_check = now
                        if not is_wake_enabled() or is_chrono_active():
                            break

                    raw_buf = _read_exact(proc.stdout, FRAME_BYTES)
                    if len(raw_buf) < FRAME_BYTES:
                        # PipeWire ainda inicializando no boot: aguarda 1s antes de tentar de novo
                        time.sleep(1.0)
                        break

                    frames += 1
                    clean_buf, ac_rms = _clean_pcm_and_rms(raw_buf)

                    if frames <= skip_pop:
                        continue
                    if frames <= calib_end:
                        noise_samples.append(ac_rms)
                        pre_roll.append(clean_buf)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)
                        if frames == calib_end and noise_samples:
                            s_ns = sorted(noise_samples)
                            noise_floor = max(0.006, s_ns[int(len(s_ns) * 0.75)])
                        continue

                    thresh = max(noise_floor * 2.1, noise_floor + 0.015)
                    vad_ok = True
                    if vad is not None:
                        try:
                            vad_ok = vad.is_speech(clean_buf, SAMPLE_RATE)
                        except Exception:
                            vad_ok = True
                    is_voice = (ac_rms >= thresh and vad_ok) or (ac_rms >= thresh * 1.8)

                    if not in_speech:
                        pre_roll.append(clean_buf)
                        if len(pre_roll) > pre_roll_max:
                            pre_roll.pop(0)
                        if is_voice:
                            onset += 1
                            if onset >= 2:  # 60 ms
                                in_speech = True
                                silent = 0
                                speech_frames = onset
                                rec = KaldiRecognizer(model, SAMPLE_RATE, grammar_json)
                                for b in pre_roll:
                                    rec.AcceptWaveform(_boost_pcm(b))
                                pre_roll.clear()
                        else:
                            onset = 0
                            if ac_rms < thresh:
                                noise_floor = noise_floor * 0.96 + max(0.006, ac_rms) * 0.04
                    else:
                        speech_frames += 1
                        done_seg = rec.AcceptWaveform(_boost_pcm(clean_buf))
                        if is_voice:
                            silent = 0
                        else:
                            silent += 1

                        # Checa partial a cada 4 frames (~120 ms) para acordar rápido
                        matched = ""
                        if done_seg:
                            res = json.loads(rec.Result() or "{}")
                            matched = match_wake_or_sleep(res.get("text", ""))
                        elif speech_frames % 4 == 0:
                            part = json.loads(rec.PartialResult() or "{}")
                            matched = match_wake_or_sleep(part.get("partial", ""))

                        if not matched and (silent >= 18 or speech_frames >= 110):
                            fin = json.loads(rec.FinalResult() or "{}")
                            matched = match_wake_or_sleep(fin.get("text", ""))
                            in_speech = False
                            onset = 0
                            silent = 0
                            speech_frames = 0

                        if matched:
                            log_wake(f"Detectado comando de voz: {matched}")
                            send_nekodash_action(matched)
                            cooldown_until = time.monotonic() + (3.5 if matched == "wake" else 2.0)
                            break
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=1.5)
                    except Exception:
                        proc.kill()
    finally:
        release_single_instance()
        log_wake("wake_daemon encerrado.")


if __name__ == "__main__":
    main()
