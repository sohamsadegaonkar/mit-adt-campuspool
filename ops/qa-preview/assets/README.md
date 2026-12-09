# CampusPool synthetic QA map assets

These files are only for the separate QA preview. They do not alter the
production index, external map provider configuration, or application routing.

- `leaflet/`: exact Leaflet 1.9.4 distribution JavaScript, stylesheet and all
  distribution PNGs (standard/retina layers and marker imagery, marker shadow)
  taken from the existing local npm `leaflet-1.9.4.tgz` package. Archive SHA-256:
  `84c65a256e50657896f54c33bd857b6849ebe94c817803be818bf32a3dde0b77`.
  The upstream BSD-2-Clause terms are in `leaflet/LICENSE`. Upstream source:
  `https://registry.npmjs.org/leaflet/-/leaflet-1.9.4.tgz`. No download was
  needed to vendor these assets. The JS and CSS byte digests match the original
  index's existing SHA-256 SRI values. Keep the asset URLs under a single
  same-origin directory with `images/` below it, so Leaflet's CSS and runtime
  marker paths stay relative. Its optional DevTools source-map reference is
  likewise relative; the source map is not needed by the QA browser and is
  not included here.
- `tile.png`: independently generated 256 × 256 RGB PNG. This simple repeating
  schematic grid and label were drawn from programmatic lines and 5 × 7
  glyphs, without map data, coordinates, provider imagery, or a geographic
  projection. Serve the same file for every valid QA tile path. It is a
  synthetic surface for testing viewport movements, pins and controls, not a
  test of map-provider coverage, street labels, landmarks, routing or real
  coordinates.

Run `sha256sum -c SHA256SUMS` from this directory. The image build copies these
assets into the separate QA image; only explicitly allowlisted paths should
be exposed by the QA gateway.
