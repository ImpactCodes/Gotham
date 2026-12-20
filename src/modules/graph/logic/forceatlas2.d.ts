/** Einzelschritt von ForceAtlas2; das Paket liefert dafür keine Typen. Matrix: 10 Werte je Knoten, 3 je Kante. */
declare module 'graphology-layout-forceatlas2/iterate' {
  import type { ForceAtlas2Settings } from 'graphology-layout-forceatlas2';
  export default function iterate(settings: Required<ForceAtlas2Settings>, nodes: Float32Array, edges: Float32Array): object;
}
