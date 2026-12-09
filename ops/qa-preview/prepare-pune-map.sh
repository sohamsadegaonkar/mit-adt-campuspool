#!/bin/bash
# Build-time only, version-pinned public cartography. Never run in the QA server.
set -euo pipefail
d=$PWD
mkdir -p output
curl -fsSL --retry 2 --max-time 60 \
  https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Linux_x86_64.tar.gz -o pmtiles.tar.gz
echo '3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f  pmtiles.tar.gz' | sha256sum -c -
tar -xzf pmtiles.tar.gz pmtiles
timeout 120 ./pmtiles extract https://build.protomaps.com/20261206.pmtiles "$d/output/pune.pmtiles" \
  --bbox=73.565,18.288,74.230,18.782 --minzoom=8 --maxzoom=15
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
