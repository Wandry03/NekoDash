"""Descoberta local de playlists salvas do Spotify (LevelDB) e resolução direta de URIs tocáveis."""

from __future__ import annotations

import difflib
import glob
import json
import os
import re
import struct
import time
import unicodedata
from pathlib import Path

import requests

from error_log import log_error

USER_AGENT = "NekoDashChrono/1.1 (https://github.com/Wandry03/NekoDash)"
CUSTOM_PLAYLISTS_PATH = Path.home() / ".config" / "nekodash-ai" / "spotify_playlists.json"

_PLAYLIST_CACHE_TTL_SEC = 45.0
_playlist_cache_at: float = 0.0
_playlist_cache: list[dict[str, str]] = []


def _norm_clean(text: str) -> str:
    """Normaliza texto removendo acentos, emojis e pontuação para comparação fuzzy."""
    nfkd = unicodedata.normalize("NFKD", text or "")
    plain = "".join(c for c in nfkd if not unicodedata.combining(c)).lower()
    plain = re.sub(r"[^a-z0-9\s]", " ", plain)
    return re.sub(r"\s+", " ", plain).strip()


def _read_varint(buf: bytes, idx: int) -> tuple[int, int]:
    val = 0
    shift = 0
    n = len(buf)
    while idx < n:
        b = buf[idx]
        idx += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, idx
        shift += 7
        if shift > 63:
            break
    return val, idx


def _snappy_decompress(src: bytes) -> bytes:
    """Descompressor Snappy puro em Python (sem dependências externas) para blocos .ldb do Spotify."""
    out = bytearray()
    n = len(src)
    if n == 0:
        return b""
    _, i = _read_varint(src, 0)
    while i < n:
        tag = src[i]
        i += 1
        t = tag & 0x03
        if t == 0:
            ln = tag >> 2
            if ln < 60:
                ln += 1
            else:
                extra = ln - 59
                if i + extra > n:
                    break
                ln = int.from_bytes(src[i : i + extra], "little") + 1
                i += extra
            out.extend(src[i : i + ln])
            i += ln
        else:
            if t == 1:
                if i >= n:
                    break
                ln = ((tag >> 2) & 0x07) + 4
                off = ((tag & 0xE0) << 3) | src[i]
                i += 1
            elif t == 2:
                if i + 2 > n:
                    break
                ln = (tag >> 2) + 1
                off = int.from_bytes(src[i : i + 2], "little")
                i += 2
            else:
                if i + 4 > n:
                    break
                ln = (tag >> 2) + 1
                off = int.from_bytes(src[i : i + 4], "little")
                i += 4
            if off <= 0 or off > len(out):
                break
            for _ in range(ln):
                out.append(out[-off])
    return bytes(out)


def _parse_leveldb_sstable(path: str) -> list[bytes]:
    """Lê todos os blocos de dados de um arquivo .ldb (SSTable do LevelDB) descomprimindo Snappy."""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return []
    if len(data) < 48:
        return [data]
    magic = struct.unpack("<Q", data[-8:])[0]
    if magic != 0xDB4775248B80FB57:
        return [data]

    footer = data[-48:-8]
    _, pos = _read_varint(footer, 0)
    _, pos = _read_varint(footer, pos)
    idx_off, pos = _read_varint(footer, pos)
    idx_sz, _ = _read_varint(footer, pos)

    def _read_block(off: int, sz: int) -> bytes:
        if off < 0 or sz <= 0 or off + sz >= len(data):
            return b""
        raw = data[off : off + sz]
        ctype = data[off + sz]
        return _snappy_decompress(raw) if ctype == 1 else raw

    idx_block = _read_block(idx_off, idx_sz)
    if len(idx_block) < 4:
        return [data]

    num_restarts = struct.unpack("<I", idx_block[-4:])[0]
    end = len(idx_block) - 4 - num_restarts * 4
    if end <= 0:
        return [data]

    i = 0
    blocks: list[bytes] = []
    while i < end:
        _, i = _read_varint(idx_block, i)
        non_shared, i = _read_varint(idx_block, i)
        vlen, i = _read_varint(idx_block, i)
        i += non_shared
        if i + vlen > end:
            break
        val = idx_block[i : i + vlen]
        i += vlen
        boff, p2 = _read_varint(val, 0)
        bsz, _ = _read_varint(val, p2)
        try:
            blk = _read_block(boff, bsz)
            if blk:
                blocks.append(blk)
        except Exception:
            pass
    return blocks


def _extract_playlists_from_local_spotify() -> dict[str, str]:
    """Extrai TODAS as playlists salvas (públicas e privadas!) direto do cache LevelDB do Spotify."""
    playlists: dict[str, str] = {}
    cache_roots = glob.glob(os.path.expanduser("~/.cache/spotify/Users/*-user"))
    # Suporte também a Flatpak Spotify
    cache_roots += glob.glob(
        os.path.expanduser("~/.var/app/com.spotify.Client/cache/spotify/Users/*-user")
    )

    for ud in cache_roots:
        ldb_dir = os.path.join(ud, "primary.ldb")
        if not os.path.isdir(ldb_dir):
            continue
        blobs: list[bytes] = []
        for p in sorted(glob.glob(os.path.join(ldb_dir, "*.ldb"))):
            blobs.extend(_parse_leveldb_sstable(p))
        for p in sorted(glob.glob(os.path.join(ldb_dir, "*.log"))):
            try:
                blobs.append(Path(p).read_bytes())
            except OSError:
                pass

        for blob in blobs:
            for m in re.finditer(rb"!pl#slc#.spotify:playlist:([A-Za-z0-9]{22})", blob):
                pid = m.group(1).decode("ascii", "ignore")
                tail = blob[m.end() : m.end() + 420]
                for k in range(max(0, len(tail) - 4)):
                    if tail[k] == 0x1A:
                        f3_len, p1 = _read_varint(tail, k + 1)
                        if 2 <= f3_len <= 1200 and p1 < len(tail) and tail[p1] == 0x0A:
                            name_len, p2 = _read_varint(tail, p1 + 1)
                            if 1 <= name_len <= 140 and p2 + name_len <= len(tail):
                                try:
                                    name = tail[p2 : p2 + name_len].decode("utf-8").strip()
                                    if (
                                        name
                                        and all(ord(c) >= 32 for c in name)
                                        and not name.startswith("spotify:")
                                    ):
                                        playlists[pid] = name
                                        break
                                except UnicodeDecodeError:
                                    pass
    return playlists


def _load_custom_playlist_aliases() -> dict[str, str]:
    """Lê apelidos extras opcionais em ~/.config/nekodash-ai/spotify_playlists.json."""
    if not CUSTOM_PLAYLISTS_PATH.is_file():
        return {}
    try:
        data = json.loads(CUSTOM_PLAYLISTS_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {str(k).strip(): str(v).strip() for k, v in data.items() if k and v}
    except Exception as exc:
        log_error("SPOTIFY", "Falha ao ler spotify_playlists.json", exc=exc)
    return {}


def load_saved_playlists(force_refresh: bool = False) -> list[dict[str, str]]:
    """Retorna lista de playlists salvas: `[{'name': ..., 'uri': 'spotify:playlist:...', 'norm': ...}]`."""
    global _playlist_cache_at, _playlist_cache
    now = time.monotonic()
    if not force_refresh and _playlist_cache and (now - _playlist_cache_at) < _PLAYLIST_CACHE_TTL_SEC:
        return _playlist_cache

    items: list[dict[str, str]] = []
    seen_uris: set[str] = set()

    # 1. Apelidos manuais (prioridade máxima)
    for alias, raw_uri in _load_custom_playlist_aliases().items():
        uri = raw_uri
        m = re.search(r"playlist/([A-Za-z0-9]{22})", raw_uri)
        if m:
            uri = f"spotify:playlist:{m.group(1)}"
        items.append({"name": alias, "uri": uri, "norm": _norm_clean(alias)})
        seen_uris.add(uri)

    # 2. Playlists reais sincronizadas no Spotify Desktop local
    try:
        local = _extract_playlists_from_local_spotify()
    except Exception as exc:
        log_error("SPOTIFY", "Erro ao ler playlists locais do Spotify", exc=exc)
        local = {}

    for pid, name in local.items():
        uri = f"spotify:playlist:{pid}"
        if uri in seen_uris:
            continue
        items.append({"name": name, "uri": uri, "norm": _norm_clean(name)})
        seen_uris.add(uri)

    items.sort(key=lambda x: x["name"].lower())
    _playlist_cache = items
    _playlist_cache_at = now
    return items


def _score_playlist_match(q_norm: str, pl_norm: str) -> float:
    if not q_norm or not pl_norm:
        return 0.0
    if q_norm == pl_norm:
        return 1.0

    # Comparação sem espaços ajuda quando STT separa palavras compostas ("br zada" vs "brzada")
    q_nosp = q_norm.replace(" ", "")
    pl_nosp = pl_norm.replace(" ", "")
    if q_nosp == pl_nosp:
        return 0.99

    q_words = [w for w in q_norm.split() if len(w) >= 2]
    pl_words = [w for w in pl_norm.split() if len(w) >= 2]

    # Contenção exata de palavra/frase
    if q_norm in pl_norm:
        # Favorece nomes mais próximos em tamanho ("rock" -> "Rock" em vez de "Rock Clássico")
        ratio = len(q_norm) / max(len(pl_norm), 1)
        return 0.84 + 0.14 * ratio

    if pl_norm in q_norm and len(pl_norm) >= 4:
        return 0.86

    if len(q_nosp) >= 4 and q_nosp in pl_nosp:
        ratio = len(q_nosp) / max(len(pl_nosp), 1)
        return 0.80 + 0.14 * ratio

    # Sobreposição de tokens (ótimo para "sertanejo", "trap gospel", "anos 2000", "kimetsu")
    token_score = 0.0
    if q_words and pl_words:
        hits = 0.0
        for qw in q_words:
            best_w = max(difflib.SequenceMatcher(None, qw, pw).ratio() for pw in pl_words)
            if best_w >= 0.78:
                hits += best_w
        token_score = hits / len(q_words)
        # Bônus se todas as palavras do pedido aparecem na playlist
        if len(q_words) >= 2 and hits >= len(q_words) * 0.85:
            token_score = min(0.93, token_score * 0.92 + 0.06)

    seq_score = difflib.SequenceMatcher(None, q_norm, pl_norm).ratio()
    nosp_score = difflib.SequenceMatcher(None, q_nosp, pl_nosp).ratio()
    return max(token_score * 0.88, seq_score, nosp_score * 0.95)


def find_saved_playlist(
    query: str,
    min_score: float = 0.55,
    force_refresh: bool = False,
) -> tuple[str, str, float] | None:
    """Encontra a melhor playlist salva do usuário para `query`. Retorna `(uri, name, score)`."""
    q_norm = _norm_clean(query)
    if not q_norm:
        return None

    playlists = load_saved_playlists(force_refresh=force_refresh)
    best: tuple[str, str, float] | None = None
    for pl in playlists:
        sc = _score_playlist_match(q_norm, pl["norm"])
        if best is None or sc > best[2]:
            best = (pl["uri"], pl["name"], sc)

    if best and best[2] >= min_score:
        return best
    return None


def _lookup_wikidata_spotify_uri(query: str) -> tuple[str, str]:
    """Resolve música/álbum/artista para URI tocável do Spotify via Wikidata (pt + en, gratuito)."""
    headers = {"User-Agent": USER_AGENT}
    for lang in ("pt", "en"):
        try:
            r = requests.get(
                "https://www.wikidata.org/w/api.php",
                params={
                    "action": "wbsearchentities",
                    "search": query,
                    "language": lang,
                    "format": "json",
                    "limit": 6,
                },
                headers=headers,
                timeout=3.5,
            )
            if r.status_code != 200 or not r.text.lstrip().startswith("{"):
                continue
            search = r.json().get("search") or []
            ids = [e["id"] for e in search if e.get("id")]
            if not ids:
                continue
            r2 = requests.get(
                "https://www.wikidata.org/w/api.php",
                params={
                    "action": "wbgetentities",
                    "ids": "|".join(ids),
                    "props": "claims|labels",
                    "format": "json",
                },
                headers=headers,
                timeout=3.5,
            )
            if r2.status_code != 200 or not r2.text.lstrip().startswith("{"):
                continue
            entities = r2.json().get("entities") or {}
            # Prioridade: faixa exata (P2207) > álbum (P2205) > artista (P1902)
            for prop, kind in (("P2207", "track"), ("P2205", "album"), ("P1902", "artist")):
                for qid in ids:
                    ent = entities.get(qid) or {}
                    claims = ent.get("claims") or {}
                    if prop in claims:
                        val = (
                            claims[prop][0]
                            .get("mainsnak", {})
                            .get("datavalue", {})
                            .get("value")
                        )
                        if isinstance(val, str) and len(val) >= 15:
                            labels = ent.get("labels") or {}
                            lbl = (
                                (labels.get("pt") or labels.get("en") or {}).get("value")
                                or query
                            )
                            return f"spotify:{kind}:{val}", str(lbl)
        except Exception as exc:
            log_error("SPOTIFY", f"Lookup Wikidata ({lang}) falhou para '{query}'", exc=exc)
    return "", ""


def _resolve_candidates_via_music_apis(query: str) -> list[str]:
    """Normaliza um pedido falado em candidatos canônicos (título, álbum, artista) via Deezer/iTunes."""
    candidates: list[str] = [query]
    # 1. Deezer API (rápida, gratuita, excelente cobertura BR e internacional)
    try:
        r = requests.get(
            "https://api.deezer.com/search",
            params={"q": query, "limit": 2},
            timeout=3.5,
        )
        if r.status_code == 200 and r.text.lstrip().startswith("{"):
            data = r.json().get("data") or []
            if data:
                top = data[0]
                title = str(top.get("title_short") or top.get("title") or "").strip()
                album = str((top.get("album") or {}).get("title") or "").strip()
                artist = str((top.get("artist") or {}).get("name") or "").strip()
                for c in (title, album, artist):
                    if c:
                        candidates.append(c)
    except Exception as exc:
        log_error("SPOTIFY", f"Busca Deezer falhou para '{query}'", exc=exc)

    # 2. Fallback iTunes caso Deezer não tenha trazido resultados extras
    if len(candidates) == 1:
        try:
            r = requests.get(
                "https://itunes.apple.com/search",
                params={"term": query, "media": "music", "entity": "song", "limit": 1, "country": "BR"},
                timeout=3.5,
            )
            if r.status_code == 200 and r.text.lstrip().startswith("{"):
                results = r.json().get("results") or []
                if results:
                    top = results[0]
                    for key in ("trackName", "collectionName", "artistName"):
                        val = str(top.get(key) or "").strip()
                        if val:
                            candidates.append(val)
        except Exception as exc:
            log_error("SPOTIFY", f"Busca iTunes falhou para '{query}'", exc=exc)

    # Deduplica preservando ordem
    dedup: list[str] = []
    seen: set[str] = set()
    for c in candidates:
        k = _norm_clean(c)
        if k and k not in seen:
            seen.add(k)
            dedup.append(c)
    return dedup


def resolve_spotify_media(
    query: str,
    explicit_playlist: bool = False,
) -> tuple[str, str, str]:
    """Resolve `query` para `(uri, display_name, kind)` tocável diretamente no Spotify.

    Ordem:
      1. Playlists salvas do usuário (local LevelDB — públicas e privadas!)
      2. Música / álbum / artista real via Deezer + iTunes + Wikidata (pt/en)
      3. Fallback suave para playlist salva temática caso não ache URI externo
    """
    q = (query or "").strip()
    if not q:
        return "", "", ""

    # 1. Se pediu explicitamente uma playlist, busca primeiro (com tolerância maior) nas playlists salvas
    if explicit_playlist:
        hit = find_saved_playlist(q, min_score=0.52)
        if hit:
            return hit[0], hit[1], "playlist"
        # Re-lê do disco uma vez caso a playlist tenha acabado de ser criada/salva
        hit = find_saved_playlist(q, min_score=0.52, force_refresh=True)
        if hit:
            return hit[0], hit[1], "playlist"
        return "", "", ""

    # 1b. Mesmo sem falar a palavra "playlist", se bater forte com uma playlist salva (ex: "toca Rock", "toca Vibe Maluca", "toca João Gomes")
    strong_pl = find_saved_playlist(q, min_score=0.78)
    if strong_pl:
        return strong_pl[0], strong_pl[1], "playlist"

    # 2. Música / álbum / artista via Deezer + iTunes + Wikidata (pt + en)
    for cand in _resolve_candidates_via_music_apis(q):
        uri, label = _lookup_wikidata_spotify_uri(cand)
        if uri:
            kind = uri.split(":")[1] if ":" in uri else "track"
            display = label if kind == "track" else (f"{q} ({label})" if _norm_clean(label) not in _norm_clean(q) else label)
            return uri, display, kind

    # 3. Última tentativa: correspondência temática com alguma playlist salva do usuário (ex: "sertanejo", "academia")
    soft_pl = find_saved_playlist(q, min_score=0.50)
    if soft_pl:
        return soft_pl[0], soft_pl[1], "playlist"

    return "", "", ""
