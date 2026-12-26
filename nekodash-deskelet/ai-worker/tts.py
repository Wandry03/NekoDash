"""TTS PT-BR da Chrono em streaming real (edge-tts -> GStreamer mpg123 -> paplay com lip-sync)."""

from __future__ import annotations

import asyncio
import re
import shutil
import subprocess
import threading
import time
from typing import Callable

from audio import TTS_CHUNK_BYTES, TTS_CHUNK_MS, TTS_RATE, compute_rms_norm

CODE_BLOCK_RE = re.compile(r"```.*?```", re.DOTALL)
INLINE_CODE_RE = re.compile(r"`([^`]+)`")
MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
URL_RE = re.compile(r"https?://\S+")
MARKDOWN_CHARS_RE = re.compile(r"[*_#~>|]+")
CHRONO_PRONOUNCE_RE = re.compile(r"\bchrono\b", re.IGNORECASE)
SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")


def clean_text_for_speech(text: str) -> str:
    """Limpa markdown e ajusta pronúncia PT-BR para uma leitura natural em voz alta."""
    s = CODE_BLOCK_RE.sub(" ", text or "")
    s = MD_LINK_RE.sub(r"\1", s)
    s = INLINE_CODE_RE.sub(r"\1", s)
    s = URL_RE.sub("", s)
    s = MARKDOWN_CHARS_RE.sub("", s)
    # Em PT-BR o edge-tts lê "Ch-" como "X-"; ajusta só no áudio mantendo "Chrono" na tela
    s = CHRONO_PRONOUNCE_RE.sub("Crôno", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def split_speech_chunks(text: str, max_len: int = 240) -> list[str]:
    """Divide textos mais longos em frases curtas para iniciar a fala mais rápido."""
    cleaned = clean_text_for_speech(text)
    if not cleaned:
        return []
    if len(cleaned) <= max_len:
        return [cleaned]

    sentences = SENTENCE_SPLIT_RE.split(cleaned)
    chunks: list[str] = []
    cur = ""
    for sent in sentences:
        sent = sent.strip()
        if not sent:
            continue
        if cur and len(cur) + 1 + len(sent) > max_len:
            chunks.append(cur)
            cur = sent
        else:
            cur = f"{cur} {sent}".strip() if cur else sent
    if cur:
        chunks.append(cur)
    return chunks


def _stream_chunk_edge_tts(
    text: str,
    voice: str,
    rate: str,
    pitch: str,
    on_rms: Callable[[float], None] | None,
    on_audio_start: Callable[[], None] | None,
    cancel_event: threading.Event | None,
) -> None:
    """Faz streaming direto de MP3 do edge-tts para GStreamer -> paplay sem esperar arquivo completo."""
    import edge_tts

    gst = shutil.which("gst-launch-1.0")
    paplay = shutil.which("paplay")
    if not gst or not paplay:
        raise RuntimeError("gst-launch-1.0 e paplay são necessários para reprodução.")

    dec = subprocess.Popen(
        [
            gst,
            "-q",
            "fdsrc",
            "!",
            "mpegaudioparse",
            "!",
            "mpg123audiodec",
            "!",
            "audioconvert",
            "!",
            "audioresample",
            "!",
            f"audio/x-raw,format=S16LE,rate={TTS_RATE},channels=1",
            "!",
            "fdsink",
            "fd=1",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    player = subprocess.Popen(
        [
            paplay,
            "--raw",
            f"--rate={TTS_RATE}",
            "--format=s16le",
            "--channels=1",
            "--latency-msec=45",
        ],
        stdin=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )

    audio_started = False

    def _play_pcm_loop() -> None:
        nonlocal audio_started
        assert dec.stdout is not None and player.stdin is not None
        chunk_sec = TTS_CHUNK_MS / 1000.0
        start_time = 0.0
        chunk_idx = 0
        prebuffer_chunks = 2
        try:
            while True:
                if cancel_event and cancel_event.is_set():
                    break
                pcm = dec.stdout.read(TTS_CHUNK_BYTES)
                if not pcm:
                    break
                if not audio_started:
                    audio_started = True
                    start_time = time.monotonic()
                    if on_audio_start:
                        on_audio_start()
                try:
                    player.stdin.write(pcm)
                    player.stdin.flush()
                except BrokenPipeError:
                    break
                if on_rms:
                    on_rms(compute_rms_norm(pcm, gain=4.0))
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
        finally:
            try:
                if player.stdin:
                    player.stdin.close()
            except Exception:
                pass
            if on_rms:
                on_rms(0.0)

    play_thread = threading.Thread(target=_play_pcm_loop, daemon=True)
    play_thread.start()

    async def _feed_mp3() -> None:
        assert dec.stdin is not None
        kwargs: dict[str, str] = {"voice": voice}
        if rate:
            kwargs["rate"] = rate
        if pitch:
            kwargs["pitch"] = pitch
        comm = edge_tts.Communicate(text, **kwargs)
        try:
            async for ch in comm.stream():
                if cancel_event and cancel_event.is_set():
                    break
                if ch.get("type") == "audio" and ch.get("data"):
                    try:
                        dec.stdin.write(ch["data"])
                        dec.stdin.flush()
                    except BrokenPipeError:
                        break
        finally:
            try:
                dec.stdin.close()
            except Exception:
                pass

    try:
        asyncio.run(_feed_mp3())
        play_thread.join(timeout=25.0)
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


def speak_text(
    text: str,
    voice: str = "pt-BR-ThalitaMultilingualNeural",
    rate: str = "+4%",
    pitch: str = "",
    on_rms: Callable[[float], None] | None = None,
    cancel_event: threading.Event | None = None,
    on_audio_start: Callable[[], None] | None = None,
) -> None:
    """Sintetiza e reproduz o texto em PT-BR com streaming real e lip-sync."""
    chunks = split_speech_chunks(text)
    if not chunks:
        if on_audio_start:
            on_audio_start()
        return

    try:
        import edge_tts  # noqa: F401
    except ImportError as exc:
        if on_audio_start:
            on_audio_start()
        raise RuntimeError(
            "Pacote 'edge-tts' não encontrado. Execute ai-worker/setup.sh para instalar."
        ) from exc

    notified = False

    def _first_start() -> None:
        nonlocal notified
        if not notified:
            notified = True
            if on_audio_start:
                on_audio_start()

    for chunk in chunks:
        if cancel_event and cancel_event.is_set():
            break
        _stream_chunk_edge_tts(
            chunk,
            voice=voice,
            rate=rate,
            pitch=pitch,
            on_rms=on_rms,
            on_audio_start=_first_start,
            cancel_event=cancel_event,
        )
    if not notified:
        _first_start()
