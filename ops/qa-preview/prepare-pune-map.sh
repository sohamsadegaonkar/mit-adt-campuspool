#!/bin/bash
# Build-time only, version-pinned public cartography. Never run in the QA server.
set -euo pipefail
d=$PWD
mkdir -p output
curl -fsSL --retry 2 --max-time 60 \
  https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Linux_x86_64.tar.gz -o pmtiles.tar.gz
echo '3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f  pmtiles.tar.gz' | sha256sum -c -
tar -xzf pmtiles.tar.gz pmtiles
# The daily upstream archive can expire. While the accepted synthetic preview
# still serves this extract, recover that exact immutable snapshot, not a newer
# map. This is a build-time fetch only. The final SHA-256 is the source of truth.
recover_pinned_extract() {
  local folder=$1 start end count status content_range
  local bytes=0 chunk=1048576
  local preview=https://campuspool-qa-synthetic.onrender.com/__qa/pune.pmtiles
  : > "$folder/recovered.pmtiles"
  for ((start=0;bytes==0||start<bytes;start+=chunk)); do
    end=$((start+chunk-1))
    if ((bytes>0 && end>=bytes)); then end=$((bytes-1)); fi
    count=$((end-start+1))
    # Separate cache keys by range and verify Content-Range, not just length.
    status=$(curl -fsS --retry 1 --retry-delay 1 --connect-timeout 8 --max-time 40 \
      -H "Range: bytes=$start-$end" -H 'If-Match: "pune-20261206-ad54a04c"' \
      -H 'Cache-Control: no-cache' --dump-header "$folder/range.headers" \
      --output "$folder/range.part" --write-out '%{http_code}' "$preview?slice=$start-$end") || return 1
    content_range=$(awk 'tolower($1)=="content-range:"{gsub(/\r/,""); $1=""; sub(/^ /,""); print}' "$folder/range.headers" | tail -1)
    if ((bytes==0)) && [[ $content_range =~ ^bytes\ 0-${end}/([1-9][0-9]{6,7})$ ]]; then
      bytes=$((10#${BASH_REMATCH[1]}))
      ((bytes>chunk && bytes<=30*1024*1024)) || return 1
    fi
    if [[ $status != 206 || $content_range != "bytes $start-$end/$bytes" || $(wc -c < "$folder/range.part") != "$count" ]]; then
      printf 'Pinned Pune range response mismatch for %s–%s (HTTP %s, %s bytes; %q)\n' "$start" "$end" "$status" "$(wc -c < "$folder/range.part")" "$content_range" >&2
      return 1
    fi
    cat "$folder/range.part" >> "$folder/recovered.pmtiles" || return 1
  done
  (cd "$folder" && echo 'ad54a04cb29630c8dc388eb6f1faddb0d83de68eeb1c6540a56f7f86b7b7fc96  recovered.pmtiles' | sha256sum -c -) || return 1
  mv "$folder/recovered.pmtiles" "$d/output/pune.pmtiles" || return 1
}
if ! timeout 120 ./pmtiles extract https://build.protomaps.com/20261206.pmtiles "$d/output/pune.pmtiles" \
  --bbox=73.565,18.288,74.230,18.782 --minzoom=8 --maxzoom=15; then
  printf '%s\n' 'Recovering the exact pinned Pune extract from the public synthetic preview.'
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  recover_pinned_extract "$scratch" || { printf '%s\n' 'Pinned Pune archive unavailable or checksum mismatch.' >&2; exit 1; }
fi
curl -fsSL --retry 2 --max-time 30 https://unpkg.com/protomaps-leaflet@5.0.0/dist/protomaps-leaflet.js -o output/protomaps-leaflet.js
curl -fsSL --retry 2 --max-time 30 https://unpkg.com/protomaps-leaflet@5.0.0/LICENSE -o output/protomaps-leaflet.LICENSE
(
  cd output
  sha256sum -c <<'SUMS'
ad54a04cb29630c8dc388eb6f1faddb0d83de68eeb1c6540a56f7f86b7b7fc96  pune.pmtiles
27fb11fe65c3ea04799dbad1de9ef451984a2f5f258cf372eccd960ddb2781e0  protomaps-leaflet.js
a2ada548aa25012e833b71364a402d6924f2afcf5f8f146e2989a377290ab3ad  protomaps-leaflet.LICENSE
SUMS
)
