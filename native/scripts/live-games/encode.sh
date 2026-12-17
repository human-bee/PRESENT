#!/bin/zsh
# Run zsh encode.sh ocean trucks museum after the three recordings are finalized.
# Reuse a finished render when both its inputs are unchanged, and publish atomically.
set -eu
cd "$(dirname "$0")"
export PRESENT_BENCH_WORKSPACE="${PRESENT_BENCH_WORKSPACE:-$(cd ../.. && pwd)}"
if [[ $# == 0 ]];then set -- ocean trucks museum;fi
mkdir -p public
copy_finished(){
  local from="$1" to="$2"
  cp "$from" "$to.$$.part"
  mv -f "$to.$$.part" "$to"
}
for name in "$@";do
  case "$name" in ocean|trucks|museum) ;; *) echo "Unknown game $name" >&2;exit 1;;esac
  dir="bench/runs/$name"
  test -s "$dir/result.json" && test -s "$dir/raw.webm" || { echo "Need final files in $dir" >&2;exit 1; }
  node -e 'let d=require("./"+process.argv[1]+"/result.json");if(d.status!=="complete"||d.edition!==process.argv[2])throw new Error("Recording incomplete or edition mismatch")' "$dir" "$name"
  if [[ ! -s "$dir/run.mp4" || ! -s "$dir/video.json" || ! -s "$dir/voices.vtt" || "$dir/raw.webm" -nt "$dir/video.json" || "$dir/result.json" -nt "$dir/video.json" || "render.py" -nt "$dir/video.json" || "${FORCE_RENDER:-0}" = 1 ]]; then
     nice -n 14 python3 render.py "$dir"
  fi
  copy_finished "$dir/run.mp4" "public/$name.mp4"
  copy_finished "$dir/voices.vtt" "public/$name.vtt"
done
node report.mjs
