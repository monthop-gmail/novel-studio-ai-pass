#!/usr/bin/env bash
# ดาวน์โหลดฟอนต์ Sarabun (SIL Open Font License) สำหรับซับของ tools/assemble.py ลง .work/fonts
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .work/fonts
for w in Regular SemiBold Bold; do
  f=".work/fonts/Sarabun-$w.ttf"
  [ -s "$f" ] || curl -fsSL -o "$f" "https://github.com/google/fonts/raw/main/ofl/sarabun/Sarabun-$w.ttf"
done
ls .work/fonts
