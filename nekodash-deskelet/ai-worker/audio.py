"""Captura de microfone com VAD híbrido (WebRTC + energia adaptativa) e reprodução com RMS."""

from __future__ import annotations

import array
import math
import os
import shutil
import subprocess
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Callable

try:
    import webrtcvad  # type: ignore
except ImportError:
    webrtcvad = None

SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # S16LE
FRAME_MS = 30  # 30 ms exatos (compatível com WebRTC VAD: 480 amostras = 960 bytes)
FRAME_BYTES = int(SAMPLE_RATE * SAMPLE_WIDTH * FRAME_MS / 1000)

TTS_RATE = 24000
TTS_CHUNK_MS = 60
TTS_CHUNK_BYTES = int(TTS_RATE * SAMPLE_WIDTH * TTS_CHUNK_MS / 1000)


def _clean_pcm_and_rms(pcm_bytes: bytes) -> tuple[bytes, float]:
    """Remove DC offset do frame S16LE e calcula AC-RMS (0.0 .. 1.0)."""
    usable = len(pcm_bytes) - (len(pcm_bytes) % 2)
    if usable <= 0:
        return b"", 0.0
    samples = array.array("h")
    samples.frombytes(pcm_bytes[:usable])
    n = len(samples)
    if n == 0:
        return b"", 0.0
    mean = sum(samples) / n
    mean_i = int(round(mean))
    acc = 0.0
    if abs(mean_i) > 20:
        cleaned = array.array("h", [0] * n)
        for i, s in enumerate(samples):
            v = s - mean_i
            if v > 32767:
                v = 32767
            elif v < -32768:
                v = -32768
            cleaned[i] = v
            acc += v * v
        out_bytes = cleaned.tobytes()
    else:
        for s in samples:
            d = s - mean
            acc += d * d
        out_bytes = pcm_bytes[:usable]
    ac_rms = math.sqrt(acc / n) / 32768.0
    return out_bytes, max(0.0, min(1.0, ac_rms))


def compute_rms_norm(pcm_bytes: bytes, gain: float = 4.5) -> float:
    """Calcula RMS normalizado (0.0 .. 1.0) de um buffer PCM S16LE sem depender de numpy."""
    _, ac_rms = _clean_pcm_and_rms(pcm_bytes)
    return max(0.0, min(1.0, ac_rms * gain))


def _record_command() -> tuple[list[str], int]:
    """Retorna `(comando, bytes_header_para_pular)`."""
    if shutil.which("pw-record"):
        return (
            [
                "pw-record",
                "--format=s16",
                f"--rate={SAMPLE_RATE}",
                f"--channels={CHANNELS}",
                "-",
            ],
            44,  # pw-record escreve cabeçalho WAV de 44 bytes no stdout
        )
    if shutil.which("parecord"):
        return (
            [
                "parecord",
                "--raw",
                "--format=s16le",
                f"--rate={SAMPLE_RATE}",
                f"--channels={CHANNELS}",
                "--latency-msec=30",
            ],
            0,
        )
    if shutil.which("arecord"):
        return (
            [
                "arecord",
                "-q",
                "-t",
                "raw",
                "-f",
                "S16_LE",
                "-r",
                str(SAMPLE_RATE),
                "-c",
                str(CHANNELS),
                "-",
            ],
            0,
        )
    raise RuntimeError("Nenhum gravador encontrado (pw-record, parecord ou arecord).")


def _read_exact(stream, size: int) -> bytes:
    buf = bytearray()
    while len(buf) < size:
        chunk = stream.read(size - len(buf))
        if not chunk:
            break
        buf.extend(chunk)
    return bytes(buf)


def record_utterance_wav(
    stop_event: threading.Event,
    cancel_event: threading.Event,
    on_rms: Callable[[float], None] | None = None,
    silence_sec: float = 0.68,
    max_wait_speech_sec: float = 45.0,
    max_speech_sec: float = 25.0,
) -> Path | None:
    """Grava uma fala com VAD híbrido (WebRTC + energia adaptativa) e fim automático rápido.

    Retorna o caminho de um WAV temporário ou None se nenhuma fala foi capturada.
    """
    cmd, header_bytes = _record_command()
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )

    vad = webrtcvad.Vad(3) if webrtcvad is not None else None

    chunks: list[bytes] = []
    pre_roll: list[bytes] = []
    pre_roll_max = 10  # 300 ms antes da fala para nunca cortar a 1ª sílaba

    noise_samples: list[float] = []
    noise_floor = 0.02
    speech_started = False
    onset_streak = 0
    speech_frames = 0
    silent_frames = 0
    total_frames = 0
    peak_speech_rms = 0.0

    skip_pop_frames = 5  # primeiros 150 ms descartados (clique de ativação do mic)
    calib_end_frame = skip_pop_frames + 8  # próximos 240 ms para medir o ruído ambiente real
    silence_limit_frames = max(8, int(silence_sec * 1000 / FRAME_MS))
    wait_limit_frames = max(40, int(max_wait_speech_sec * 1000 / FRAME_MS))
    max_speech_frames = max(40, int(max_speech_sec * 1000 / FRAME_MS))

    try:
        assert proc.stdout is not None
        if header_bytes > 0:
            _read_exact(proc.stdout, header_bytes)

        while True:
            if cancel_event.is_set() or stop_event.is_set():
                break

            raw_buf = _read_exact(proc.stdout, FRAME_BYTES)
            if len(raw_buf) < FRAME_BYTES:
                break

            total_frames += 1
            clean_buf, ac_rms = _clean_pcm_and_rms(raw_buf)

            # Ignora estalo inicial do hardware
            if total_frames <= skip_pop_frames:
                continue

            # Calibra piso de ruído ambiente real (sem teto artificial baixo!)
            if total_frames <= calib_end_frame:
                noise_samples.append(ac_rms)
                pre_roll.append(clean_buf)
                if len(pre_roll) > pre_roll_max:
                    pre_roll.pop(0)
                if total_frames == calib_end_frame and noise_samples:
                    sorted_ns = sorted(noise_samples)
                    # Usa percentil 75 do ambiente como referência estável
                    noise_floor = max(0.006, sorted_ns[int(len(sorted_ns) * 0.75)])
                if on_rms:
                    on_rms(0.0)
                continue

            # Energia acima do piso ambiente para animar a UI de forma limpa
            above = max(0.0, ac_rms - noise_floor * 1.15)
            ui_level = max(0.0, min(1.0, above * 7.5))
            if on_rms:
                on_rms(ui_level)

            # Decisão híbrida de voz: WebRTC VAD + margem sobre o ruído ambiente
            start_thresh = max(noise_floor * 2.15, noise_floor + 0.016)
            keep_thresh = max(noise_floor * 1.60, noise_floor + 0.010)
            if speech_started and peak_speech_rms > start_thresh * 1.4:
                # Limiar de manutenção acompanha parcialmente a força da fala atual
                keep_thresh = max(keep_thresh, noise_floor + (peak_speech_rms - noise_floor) * 0.16)

            vad_ok = True
            if vad is not None:
                try:
                    vad_ok = vad.is_speech(clean_buf, SAMPLE_RATE)
                except Exception:
                    vad_ok = True

            if not speech_started:
                is_voice = (ac_rms >= start_thresh and vad_ok) or (ac_rms >= start_thresh * 1.85)
                pre_roll.append(clean_buf)
                if len(pre_roll) > pre_roll_max:
                    pre_roll.pop(0)

                if is_voice:
                    onset_streak += 1
                    if onset_streak >= 3:  # 90 ms seguidos de voz real
                        speech_started = True
                        chunks.extend(pre_roll)
                        pre_roll.clear()
                        speech_frames = onset_streak
                        silent_frames = 0
                        peak_speech_rms = ac_rms
                else:
                    onset_streak = 0
                    # Adapta lentamente ao ruído estacionário do ambiente
                    if ac_rms < start_thresh:
                        noise_floor = noise_floor * 0.94 + max(0.006, ac_rms) * 0.06
                    if total_frames >= wait_limit_frames:
                        break
            else:
                chunks.append(clean_buf)
                speech_frames += 1
                if ac_rms > peak_speech_rms:
                    peak_speech_rms = peak_speech_rms * 0.7 + ac_rms * 0.3

                is_voice = (ac_rms >= keep_thresh and vad_ok) or (ac_rms >= start_thresh * 1.4)
                if is_voice:
                    silent_frames = 0
                else:
                    silent_frames += 1

                if silent_frames >= silence_limit_frames or speech_frames >= max_speech_frames:
                    break
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.5)
            except Exception:
                proc.kill()
        if on_rms:
            on_rms(0.0)

    if cancel_event.is_set() or not speech_started or speech_frames < 5:
        return None

    # Apara parte do silêncio final mantendo ~180 ms naturais para o Whisper não perder a última sílaba
    trim_tail = max(0, silent_frames - 6)
    if trim_tail > 0 and len(chunks) > trim_tail + 6:
        chunks = chunks[:-trim_tail]

    raw_pcm = b"".join(chunks)
    # Normalização suave de pico (alvo ~82% da escala) para compensar Boost=0 sem distorcer
    samples = array.array("h")
    samples.frombytes(raw_pcm[: len(raw_pcm) - (len(raw_pcm) % 2)])
    if samples:
        peak = max(abs(min(samples)), abs(max(samples)))
        if 400 < peak < 24000:
            gain = min(6.0, 26500.0 / float(peak))
            for i in range(len(samples)):
                v = int(samples[i] * gain)
                if v > 32767:
                    v = 32767
                elif v < -32768:
                    v = -32768
                samples[i] = v
            raw_pcm = samples.tobytes()

    fd, tmp_path = tempfile.mkstemp(prefix="chrono-mic-", suffix=".wav")
    os.close(fd)
    wav_path = Path(tmp_path)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(SAMPLE_WIDTH)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(raw_pcm)
    return wav_path


def play_mp3_with_rms(
    mp3_path: Path,
    on_rms: Callable[[float], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> None:
    """Decodifica MP3 com GStreamer e toca no paplay emitindo RMS sincronizado (~16 FPS)."""
    if not mp3_path.exists():
        return
    gst = shutil.which("gst-launch-1.0")
    paplay = shutil.which("paplay")
    if not gst or not paplay:
        raise RuntimeError("gst-launch-1.0 e paplay são necessários para reprodução com lip-sync.")

    dec_cmd = [
        gst,
        "-q",
        "filesrc",
        f"location={mp3_path}",
        "!",
        "decodebin",
        "!",
        "audioconvert",
        "!",
        "audioresample",
        "!",
        f"audio/x-raw,format=S16LE,rate={TTS_RATE},channels=1",
        "!",
        "fdsink",
        "fd=1",
    ]
    play_cmd = [
        paplay,
        "--raw",
        f"--rate={TTS_RATE}",
        "--format=s16le",
        "--channels=1",
        "--latency-msec=60",
    ]

    dec = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    player = subprocess.Popen(play_cmd, stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)

    chunk_sec = TTS_CHUNK_MS / 1000.0
    start_time = time.monotonic()
    chunk_idx = 0
    prebuffer_chunks = 2

    try:
        assert dec.stdout is not None and player.stdin is not None
        while True:
            if cancel_event and cancel_event.is_set():
                break
            chunk = dec.stdout.read(TTS_CHUNK_BYTES)
            if not chunk:
                break

            try:
                player.stdin.write(chunk)
                player.stdin.flush()
            except BrokenPipeError:
                break

            rms = compute_rms_norm(chunk, gain=4.0)
            if on_rms:
                on_rms(rms)

            chunk_idx += 1
            if chunk_idx > prebuffer_chunks:
                target = start_time + (chunk_idx - prebuffer_chunks) * chunk_sec
                sleep_for = target - time.monotonic()
                if sleep_for > 0:
                    if cancel_event:
                        if cancel_event.wait(sleep_for):
                            break
                    else:
                        time.sleep(sleep_for)

        try:
            if player.stdin:
                player.stdin.close()
        except Exception:
            pass

        if cancel_event and cancel_event.is_set():
            if player.poll() is None:
                player.terminate()
        else:
            try:
                player.wait(timeout=3.0)
            except Exception:
                player.terminate()
    finally:
        if dec.poll() is None:
            dec.terminate()
            try:
                dec.wait(timeout=1.0)
            except Exception:
                dec.kill()
        if player.poll() is None:
            player.terminate()
            try:
                player.wait(timeout=1.0)
            except Exception:
                player.kill()
        if on_rms:
            on_rms(0.0)
