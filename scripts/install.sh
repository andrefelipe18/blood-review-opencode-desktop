#!/usr/bin/env bash
# Compila o motor e, no WSL, copia a tela para o OpenCode Desktop do Windows.
# O servidor usa esta pasta direto, pela lista `plugins` do opencode.json(c).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.blood/bin:$PATH"

if [ -z "${BLOOD_CC:-}" ] && ! command -v clang > /dev/null; then
  for v in 22 21 20 19 18 17 16; do
    if command -v "clang-$v" > /dev/null; then export BLOOD_CC="clang-$v"; break; fi
  done
fi

if [ "${1:-}" != "--gui" ]; then
  command -v blood > /dev/null || { echo "Falta o Blood: https://github.com/anomalyco/blood#get-started" >&2; exit 1; }
  mkdir -p "$root/bin"
  # Troca no fim: o arquivo em uso não pode ser sobrescrito.
  (cd "$root/engine" && blood build -o ../bin/blood-review.new && mv ../bin/blood-review.new ../bin/blood-review)
fi

if grep -qi microsoft /proc/version 2> /dev/null; then
  home="$(wslpath "$(cd /mnt/c && cmd.exe /c 'echo %USERPROFILE%' 2> /dev/null < /dev/null | tr -d '\r')")"
  dest="$home/.config/opencode/plugins/blood-review"
else
  dest=""
fi
dest="${REVIEW_GUI_DIR:-$dest}"

# Na mesma máquina, o Desktop usa a tela desta pasta. Uma cópia teria o mesmo id e impediria o plugin de carregar.
if [ -z "$dest" ]; then
  echo "Confira se a lista \"plugins\" do opencode.json(c) tem: \"$root\""
  exit 0
fi
mkdir -p "$dest/icons"
cp "$root/gui/plugin.toml" "$root/gui/init.ts" "$dest/"
cp "$root"/gui/icons/*.svg "$dest/icons/"

echo "Tela instalada em $dest"
echo "Confira se a lista \"plugins\" do opencode.json(c) do servidor tem: \"$root\""
