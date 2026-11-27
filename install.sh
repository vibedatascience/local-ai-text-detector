#!/bin/bash
# aicheck installer for macOS. Run once:  bash install.sh
set -e
DIR="$HOME/.aicheck"
mkdir -p "$DIR"
cp "$(dirname "$0")/aicheck.py" "$DIR/aicheck.py"
PY=""
for c in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v $c >/dev/null && $c -c 'import sys; sys.exit(sys.version_info < (3,10))'; then PY=$c; break; fi
done
if [ -z "$PY" ]; then echo "Need Python 3.10+. Run: brew install python@3.12   then rerun this script."; exit 1; fi
echo "Using $($PY --version)"
$PY -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q --upgrade pip
"$DIR/venv/bin/pip" install -q -r "$(dirname "$0")/requirements.txt"
if [ -n "$HF_TOKEN" ]; then
  "$DIR/venv/bin/hf" auth login --token "$HF_TOKEN"
else
  echo "Paste your Hugging Face read token (huggingface.co/settings/tokens):"
  "$DIR/venv/bin/hf" auth login
fi
# Terminal command: aicheck [file...]
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\nexec "%s/venv/bin/python" "%s/aicheck.py" "$@"\n' "$DIR" "$DIR" > "$HOME/.local/bin/aicheck"
chmod +x "$HOME/.local/bin/aicheck"
# Double-click launcher on the Desktop
printf '#!/bin/sh\nexec "%s/venv/bin/python" "%s/aicheck.py"\n' "$DIR" "$DIR" > "$HOME/Desktop/AI Check.command"
chmod +x "$HOME/Desktop/AI Check.command"
echo "Downloading model weights (~1.4 GB, first run only)..."
"$DIR/venv/bin/python" -c "from transformers import AutoModelForSequenceClassification as M, AutoTokenizer as T; T.from_pretrained('FacebookAI/roberta-large'); M.from_pretrained('pangram/editlens_roberta-large')"
echo "Done. Double-click 'AI Check' on your Desktop, or run: ~/.local/bin/aicheck"
