/**
 * Lizenzen der Drittsoftware und mitgelieferten Daten. Stand 19.12.2026, abgelesen aus `node_modules/<paket>/package.json`
 * (Feld `license`) und aus `Cargo.toml` der Crates in der Version laut `Cargo.lock`. Nur Bestandteile der ausgelieferten App;
 * Werkzeuge der Entwicklung (Vite, TypeScript, Playwright, Vitest, gotham-dev) fehlen bewusst. Bei neuen Abhängigkeiten
 * hier ergänzen.
 */
export interface LicenseEntry { name: string; version: string; license: string; url: string }

/** Oberfläche (npm) */
export const UI_LICENSES: readonly LicenseEntry[] = [
  { name: 'React, React DOM', version: '19.3.1', license: 'MIT', url: 'https://react.dev/' },
  { name: 'MapLibre GL JS', version: '6.22.0', license: 'BSD-3-Clause', url: 'https://maplibre.org/' },
  { name: 'deck.gl (core, layers, aggregation-layers, mapbox)', version: '9.4.2', license: 'MIT', url: 'https://deck.gl' },
  { name: 'Apache ECharts', version: '6.1.0', license: 'Apache-2.0', url: 'https://echarts.apache.org' },
  { name: 'sigma.js', version: '4.1.2', license: 'MIT', url: 'https://www.sigmajs.org' },
  { name: 'graphology (mit layout, forceatlas2, communities-louvain, shortest-path)', version: '0.26.0', license: 'MIT', url: 'https://github.com/graphology/graphology' },
  { name: 'TanStack Table', version: '9.3.1', license: 'MIT', url: 'https://tanstack.com/table' },
  { name: 'TanStack Virtual', version: '3.15.3', license: 'MIT', url: 'https://tanstack.com/virtual' },
  { name: 'Zustand', version: '5.1.0', license: 'MIT', url: 'https://github.com/pmndrs/zustand' },
  { name: 'Lucide Icons (lucide-react)', version: '1.94.0', license: 'ISC', url: 'https://lucide.dev' },
  { name: 'Turf.js', version: '7.5.1', license: 'MIT', url: 'https://github.com/Turfjs/turf' },
  { name: 'supercluster', version: '9.1.0', license: 'ISC', url: 'https://github.com/mapbox/supercluster' },
  { name: 'topojson-client', version: '3.1.0', license: 'ISC', url: 'https://github.com/topojson/topojson-client' },
  { name: 'world-atlas (Natural Earth)', version: '2.0.2', license: 'ISC', url: 'https://github.com/topojson/world-atlas' },
  { name: 'hls.js', version: '1.7.5', license: 'Apache-2.0', url: 'https://github.com/video-dev/hls.js' },
  { name: 'PDF.js (pdfjs-dist)', version: '6.5.438', license: 'Apache-2.0', url: 'https://mozilla.github.io/pdf.js/' },
  { name: 'Tesseract.js', version: '7.0.0', license: 'Apache-2.0', url: 'https://github.com/naptha/tesseract.js' },
  { name: '@tesseract.js-data deu, eng', version: '1.0.0', license: 'MIT', url: 'https://github.com/naptha/tessdata' },
  { name: 'Mammoth', version: '1.13.1', license: 'BSD-2-Clause', url: 'https://github.com/mwilliamson/mammoth.js' },
  { name: 'JSZip', version: '3.10.2', license: 'MIT OR GPL-3.0-or-later', url: 'https://github.com/Stuk/jszip' },
  { name: 'ONNX Runtime Web', version: '1.31.1', license: 'MIT', url: 'https://github.com/Microsoft/onnxruntime' },
  { name: 'marked', version: '18.4.2', license: 'MIT', url: 'https://marked.js.org' },
  { name: 'DOMPurify', version: '3.5.1', license: 'MPL-2.0 OR Apache-2.0', url: 'https://github.com/cure53/DOMPurify' },
  { name: 'Anthropic TypeScript SDK', version: '1.22.0', license: 'Apache-2.0', url: 'https://github.com/anthropics/anthropic-sdk-typescript' },
  { name: 'Tauri API (@tauri-apps/api)', version: '2.13.0', license: 'Apache-2.0 OR MIT', url: 'https://tauri.app' },
];

/** Schriften und Modelle, die mit der App ausgeliefert werden */
export const ASSET_LICENSES: readonly LicenseEntry[] = [
  { name: 'Inter (Schrift, @fontsource-variable/inter)', version: '5.3.2', license: 'OFL-1.1', url: 'https://fontsource.org/fonts/inter' },
  { name: 'IBM Plex Mono (Schrift, @fontsource/ibm-plex-mono)', version: '5.3.2', license: 'OFL-1.1', url: 'https://fontsource.org/fonts/ibm-plex-mono' },
  { name: 'YOLOX-S (Erkennungsmodell, Megvii, angepasste Maße)', version: '0.1.1rc0', license: 'Apache-2.0', url: 'https://github.com/Megvii-BaseDetection/YOLOX' },
  { name: 'Tesseract-Kern und Sprachdaten (OCR)', version: '7.0.0', license: 'Apache-2.0', url: 'https://github.com/tesseract-ocr/tesseract' },
];

/** Desktop-Hülle und lokaler Kern (Rust) */
export const CORE_LICENSES: readonly LicenseEntry[] = [
  { name: 'Tauri (mit single-instance, window-state, notification)', version: '2.13.1', license: 'Apache-2.0 OR MIT', url: 'https://tauri.app' },
  { name: 'SQLite (über rusqlite 0.44, libsqlite3-sys 0.41)', version: '–', license: 'Public Domain (SQLite), MIT (rusqlite)', url: 'https://sqlite.org/copyright.html' },
  { name: 'reqwest', version: '0.13.5', license: 'MIT OR Apache-2.0', url: 'https://github.com/seanmonstar/reqwest' },
  { name: 'rustls', version: '0.23.49', license: 'Apache-2.0 OR ISC OR MIT', url: 'https://github.com/rustls/rustls' },
  { name: 'ring', version: '0.17.14', license: 'Apache-2.0 AND ISC', url: 'https://github.com/briansmith/ring' },
  { name: 'tokio, tokio-util', version: '1.54.2', license: 'MIT', url: 'https://tokio.rs' },
  { name: 'serde, serde_json', version: '1.0.230', license: 'MIT OR Apache-2.0', url: 'https://serde.rs' },
  { name: 'keyring (Windows-Anmeldespeicher)', version: '4.2.0', license: 'MIT OR Apache-2.0', url: 'https://github.com/open-source-cooperative/keyring-rs' },
  { name: 'argon2, chacha20poly1305 (Verschlüsselung der Sicherungen)', version: '0.6.0 / 0.11.0', license: 'MIT OR Apache-2.0', url: 'https://github.com/RustCrypto' },
  { name: 'sha1, sha2', version: '0.11', license: 'MIT OR Apache-2.0', url: 'https://github.com/RustCrypto/hashes' },
  { name: 'zip', version: '9.9.0', license: 'MIT', url: 'https://github.com/zip-rs/zip2' },
  { name: 'regex', version: '1.13.2', license: 'MIT OR Apache-2.0', url: 'https://github.com/rust-lang/regex' },
  { name: 'url', version: '2.5.9', license: 'MIT OR Apache-2.0', url: 'https://github.com/servo/rust-url' },
  { name: 'chrono', version: '0.4.46', license: 'MIT OR Apache-2.0', url: 'https://github.com/chronotope/chrono' },
  { name: 'encoding_rs', version: '0.8.44', license: '(Apache-2.0 OR MIT) AND BSD-3-Clause', url: 'https://github.com/hsivonen/encoding_rs' },
  { name: 'unicode-normalization', version: '0.1.26', license: '(MIT OR Apache-2.0) AND Unicode-3.0', url: 'https://github.com/unicode-rs/unicode-normalization' },
  { name: 'uuid, hex, strsim, dirs, getrandom, parking_lot, base64, bytes, futures-util, open', version: '–', license: 'MIT OR Apache-2.0, MIT', url: 'https://crates.io' },
  { name: 'webview2-com, windows', version: '0.39.1 / 0.62.2', license: 'MIT, MIT OR Apache-2.0', url: 'https://github.com/microsoft/windows-rs' },
];

/** Mitgelieferte Daten außerhalb der Quellen: Pflichtangaben stehen wörtlich so in der App */
export const BUNDLED_DATA: readonly { name: string; attribution: string; license: string; url: string }[] = [
  { name: 'GeoNames (Ortsverzeichnis)', attribution: 'Ortsdaten: GeoNames (CC BY 4.0), bearbeitet', license: 'CC BY 4.0', url: 'https://www.geonames.org/' },
  { name: 'Natural Earth (Umrisse der lokalen Grundkarte)', attribution: 'Natural Earth (gemeinfrei)', license: 'Public Domain', url: 'https://www.naturalearthdata.com/' },
];
