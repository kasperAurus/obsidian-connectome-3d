import { NodeFlag, type GraphDataset } from '@core-graph';
import type { DataAdapter } from 'obsidian';

const MAGIC_0 = 0x43; // 'C'
const MAGIC_1 = 0x33; // '3'
const MAGIC_2 = 0x44; // 'D'
const MAGIC_3 = 0x31; // '1'

interface BinaryLayoutMeta {
  schemaVersion: number;
  datasetId: string;
  updatedAt: number;
  nodeIds: string[];
  pinnedNodeIds: string[];
  clusterIds: string[];
}

export interface DecodedBinaryLayout {
  meta: BinaryLayoutMeta;
  positions: Float32Array;
  clusterCentroids: Float32Array;
}

/**
 * Serializa posiciones y centroides en formato binario compacto (`C3D1`)
 * listo para `vault.adapter.writeBinary()` sin inflar `data.json`.
 * Cero APIs de Node.js (usa solo `ArrayBuffer`, `DataView`, `TextEncoder`/`TextDecoder`).
 */
export function encodeBinaryLayout(dataset: GraphDataset): ArrayBuffer {
  const { schemaVersion, datasetId, nodes, clusters, buffers } = dataset;
  const pinnedNodeIds: string[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node && ((buffers.nodeFlags[i] ?? 0) & NodeFlag.PINNED) !== 0) {
      pinnedNodeIds.push(node.id);
    }
  }

  const meta: BinaryLayoutMeta = {
    schemaVersion,
    datasetId,
    updatedAt: Date.now(),
    nodeIds: nodes.map((n) => n.id),
    pinnedNodeIds,
    clusterIds: clusters.map((c) => c.id),
  };

  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const alignedMetaLen = (metaBytes.byteLength + 3) & ~3;

  const posCount = buffers.nodePositions.length;
  const centCount = buffers.clusterCentroids.length;

  const totalBytes =
    4 + // magic
    4 + // metaByteLen
    alignedMetaLen +
    4 + // posCount
    posCount * 4 +
    4 + // centCount
    centCount * 4;

  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  const u8 = new Uint8Array(out);

  let offset = 0;
  u8[offset++] = MAGIC_0;
  u8[offset++] = MAGIC_1;
  u8[offset++] = MAGIC_2;
  u8[offset++] = MAGIC_3;

  view.setUint32(offset, metaBytes.byteLength, true);
  offset += 4;

  u8.set(metaBytes, offset);
  offset += alignedMetaLen;

  view.setUint32(offset, posCount, true);
  offset += 4;
  new Float32Array(out, offset, posCount).set(buffers.nodePositions);
  offset += posCount * 4;

  view.setUint32(offset, centCount, true);
  offset += 4;
  new Float32Array(out, offset, centCount).set(buffers.clusterCentroids);

  return out;
}

export function decodeBinaryLayout(buffer: ArrayBuffer): DecodedBinaryLayout | null {
  if (buffer.byteLength < 16) return null;
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  if (
    u8[0] !== MAGIC_0 ||
    u8[1] !== MAGIC_1 ||
    u8[2] !== MAGIC_2 ||
    u8[3] !== MAGIC_3
  ) {
    return null;
  }

  let offset = 4;
  const metaLen = view.getUint32(offset, true);
  offset += 4;
  const alignedMetaLen = (metaLen + 3) & ~3;
  if (offset + alignedMetaLen + 8 > buffer.byteLength) return null;

  let meta: BinaryLayoutMeta;
  try {
    const json = new TextDecoder().decode(u8.subarray(offset, offset + metaLen));
    meta = JSON.parse(json) as BinaryLayoutMeta;
  } catch {
    return null;
  }
  offset += alignedMetaLen;

  const posCount = view.getUint32(offset, true);
  offset += 4;
  if (offset + posCount * 4 + 4 > buffer.byteLength) return null;
  const positions = new Float32Array(buffer.slice(offset, offset + posCount * 4));
  offset += posCount * 4;

  const centCount = view.getUint32(offset, true);
  offset += 4;
  if (offset + centCount * 4 > buffer.byteLength) return null;
  const clusterCentroids = new Float32Array(buffer.slice(offset, offset + centCount * 4));

  return { meta, positions, clusterCentroids };
}

/**
 * Aplica un snapshot binario al `dataset` emparejando por `node.id` (seguro si se crearon o borraron notas).
 * Devuelve `true` si al menos el 50% de los nodos actuales recuperaron su posición previa.
 */
export function applyBinaryLayoutToDataset(
  dataset: GraphDataset,
  decoded: DecodedBinaryLayout,
): boolean {
  if (decoded.meta.datasetId !== dataset.datasetId) return false;
  const { nodes, buffers } = dataset;
  const { nodeIds, pinnedNodeIds } = decoded.meta;
  if (decoded.positions.length !== nodeIds.length * 3) return false;

  const indexById = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n) indexById.set(n.id, i);
  }

  const pinnedSet = new Set(pinnedNodeIds);
  let matched = 0;
  for (let i = 0; i < nodeIds.length; i++) {
    const id = nodeIds[i];
    if (id === undefined) continue;
    const dstIdx = indexById.get(id);
    if (dstIdx === undefined) continue;

    buffers.nodePositions[dstIdx * 3] = decoded.positions[i * 3] ?? 0;
    buffers.nodePositions[dstIdx * 3 + 1] = decoded.positions[i * 3 + 1] ?? 0;
    buffers.nodePositions[dstIdx * 3 + 2] = decoded.positions[i * 3 + 2] ?? 0;
    if (pinnedSet.has(id)) {
      buffers.nodeFlags[dstIdx] = buffers.nodeFlags[dstIdx]! | NodeFlag.PINNED;
      const node = nodes[dstIdx];
      if (node) node.isPinned = true;
    }
    matched++;
  }

  const centCopyLen = Math.min(buffers.clusterCentroids.length, decoded.clusterCentroids.length);
  buffers.clusterCentroids.set(decoded.clusterCentroids.subarray(0, centCopyLen));

  return matched >= Math.max(1, Math.floor(nodes.length * 0.5));
}

export async function saveBinaryLayoutCache(
  adapter: DataAdapter,
  cachePath: string,
  dataset: GraphDataset,
): Promise<void> {
  const data = encodeBinaryLayout(dataset);
  await adapter.writeBinary(cachePath, data);
}

export async function loadBinaryLayoutCache(
  adapter: DataAdapter,
  cachePath: string,
): Promise<DecodedBinaryLayout | null> {
  if (!(await adapter.exists(cachePath))) return null;
  const raw = await adapter.readBinary(cachePath);
  return decodeBinaryLayout(raw);
}
