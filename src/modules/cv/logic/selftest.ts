/**
 * WebGPU kann je nach Grafiktreiber ohne Fehlermeldung falsche Werte liefern. Deshalb rechnet das Modell nach dem Laden
 * einmal ein festes Muster, dessen Ausgabe auf der CPU (WASM) bestimmt wurde.
 */
export const SELFTEST_SIZE = 256;
const VALUES = 114_240; // 1344 Rasterpunkte x 85
const SAMPLES = 32;
const TOLERANCE = 0.05;

export function selftestInput(): Float32Array {
  const n = SELFTEST_SIZE * SELFTEST_SIZE, out = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) {
      const x = i % SELFTEST_SIZE, y = (i - x) / SELFTEST_SIZE;
      out[c * n + i] = Math.round(127 + 90 * Math.sin(x * 0.11 + c) * Math.cos(y * 0.07) + ((x >> 5) + (y >> 5)) % 2 * 30);
    }
  }
  return out;
}

export function selftestSamples(output: Float32Array): number[] {
  if (output.length !== VALUES) throw new Error(`Selbsttest: ${output.length} statt ${VALUES} Werte`);
  // Nur Koordinaten (Spalten 0–3): Objektwerte liegen hier nahe 0 und würden eine Null-Ausgabe nicht entlarven.
  return Array.from({ length: SAMPLES }, (_, i) => output[i * 42 * 85 + (i % 4)]);
}

const EXPECTED: readonly number[] = [
  2.0222, 0.94633, 1.5327, 2.0545, 1.9758, -0.49718, 0.8219, 1.4609,
  0.97129, 0.23849, 2.1343, 1.9966, 2.1471, -0.023228, 2.1588, 2.5536,
  2.0028, 0.13981, 1.304, 2.4775, 1.981, 1.0414, 1.3946, 0.43109,
  0.27825, 1.1046, 1.982, 1.7704, 0.24576, 0.91968, 1.993, 2.0682,
];

/** Größte Abweichung vom CPU-Ergebnis, große Werte relativ bewertet. NaN zählt als unendlich. */
export function selftestDeviation(output: Float32Array, expected = EXPECTED): number {
  return Math.max(...selftestSamples(output).map((v, i) => {
    const d = Math.abs(v - expected[i]) / Math.max(1, Math.abs(expected[i]));
    return Number.isFinite(d) ? d : Infinity;
  }));
}

export const selftestPassed = (output: Float32Array) => selftestDeviation(output) <= TOLERANCE;
