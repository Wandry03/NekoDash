#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/.venv"
CONFIG_DIR="$HOME/.config/nekodash-ai"
CONFIG_FILE="$CONFIG_DIR/config.env"

echo "==> Configurando ambiente Python da Chrono em $VENV_DIR"

if ! python3 -m venv "$VENV_DIR" 2>/dev/null || [[ ! -x "$VENV_DIR/bin/pip" ]]; then
    echo "==> python3-venv ausente; criando .venv isolado via --without-pip + get-pip.py (sem sudo)..."
    rm -rf "$VENV_DIR"
    python3 -m venv --without-pip "$VENV_DIR"
    curl -fsSL https://bootstrap.pypa.io/get-pip.py | "$VENV_DIR/bin/python"
fi

"$VENV_DIR/bin/pip" install --upgrade pip --quiet
"$VENV_DIR/bin/pip" install -r "$SCRIPT_DIR/requirements.txt"

"$VENV_DIR/bin/python" -c "import sys; sys.path.insert(0, '$SCRIPT_DIR'); import memory; memory.ensure_dirs()"

echo ""
echo "==> Ambiente da Chrono pronto!"
echo "    Configuração : $CONFIG_FILE"
echo "    Memória      : $CONFIG_DIR/memory/profile.md"
echo ""
echo "Próximos passos recomendados:"
echo "  1. (STT rápido na nuvem) Crie uma chave gratuita em https://console.groq.com/keys"
echo "     e coloque em GROQ_API_KEY=... dentro de $CONFIG_FILE"
echo "  2. (Opcional - Plano B offline) Para instalar o whisper.cpp local (~57 MB), rode:"
echo "     bash \"$SCRIPT_DIR/setup.sh\" --with-whisper"

if [[ "${1:-}" == "--with-whisper" ]]; then
    WHISPER_DIR="$HOME/.local/share/nekodash-ai/whisper"
    mkdir -p "$WHISPER_DIR"
    echo ""
    echo "==> Instalando pywhispercpp e baixando modelo leve ggml-base-q5_1.bin (~57 MB)..."
    "$VENV_DIR/bin/pip" install --quiet pywhispercpp
    curl -L --fail --progress-bar \
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin" \
        -o "$WHISPER_DIR/ggml-base-q5_1.bin"
    echo "==> Plano B local (pywhispercpp + ggml-base-q5_1.bin) pronto!"
fi
