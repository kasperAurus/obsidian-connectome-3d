/**
 * Deduplicación determinista en 2 capas:
 *  1. SHA-256 de contenido normalizado
 *  2. Contención / solapamiento a nivel de párrafo (compilaciones y variantes)
 */

import { contentSha256, sha256Hex, splitParagraphs } from './hash.mjs';

export function paragraphOverlap(paragraphsA, paragraphsB) {
  if (paragraphsA.length === 0 || paragraphsB.length === 0) {
    return { containmentAinB: 0, containmentBinA: 0, jaccard: 0, shared: 0 };
  }
  const setA = new Set(paragraphsA);
  const setB = new Set(paragraphsB);
  let shared = 0;
  for (const p of setA) if (setB.has(p)) shared++;
  const union = setA.size + setB.size - shared;
  return {
    containmentAinB: shared / setA.size,
    containmentBinA: shared / setB.size,
    jaccard: union > 0 ? shared / union : 0,
    shared,
  };
}

/**
 * @param {Array<{ id: string, path?: string, text: string }>} documents
 * @param {{ containmentThreshold?: number }} [options]
 */
export function deduplicateDocuments(documents, options = {}) {
  const threshold = options.containmentThreshold ?? 0.72;
  const registry = {
    schema_version: 2,
    generatedAt: new Date().toISOString(),
    layer1: [],
    layer2: [],
    kept: [],
    dropped: [],
  };

  const hashed = documents.map((doc, index) => {
    const paragraphs = splitParagraphs(doc.text);
    return {
      index,
      id: doc.id,
      path: doc.path ?? doc.id,
      text: doc.text,
      sha256: contentSha256(doc.text),
      paragraphs,
      wordCount: String(doc.text ?? '').split(/\s+/).filter(Boolean).length,
    };
  });

  const byHash = new Map();
  const survivors = [];

  for (const item of hashed) {
    const prev = byHash.get(item.sha256);
    if (prev) {
      registry.layer1.push({
        sha256: item.sha256,
        keptId: prev.id,
        droppedId: item.id,
        reason: 'exact_normalized_sha256',
      });
      registry.dropped.push({ id: item.id, reason: 'layer1_sha256', duplicateOf: prev.id });
    } else {
      byHash.set(item.sha256, item);
      survivors.push(item);
    }
  }

  const droppedLayer2 = new Set();
  for (let i = 0; i < survivors.length; i++) {
    const a = survivors[i];
    if (droppedLayer2.has(a.id)) continue;
    for (let j = i + 1; j < survivors.length; j++) {
      const b = survivors[j];
      if (droppedLayer2.has(b.id)) continue;
      const ov = paragraphOverlap(a.paragraphs, b.paragraphs);
      const contained =
        ov.containmentAinB >= threshold ||
        ov.containmentBinA >= threshold ||
        ov.jaccard >= threshold;
      if (!contained) continue;

      const keepA = a.wordCount >= b.wordCount;
      const kept = keepA ? a : b;
      const dropped = keepA ? b : a;
      droppedLayer2.add(dropped.id);
      registry.layer2.push({
        keptId: kept.id,
        droppedId: dropped.id,
        containmentAinB: Number(ov.containmentAinB.toFixed(4)),
        containmentBinA: Number(ov.containmentBinA.toFixed(4)),
        jaccard: Number(ov.jaccard.toFixed(4)),
        sharedParagraphs: ov.shared,
        reason: 'paragraph_containment',
      });
      registry.dropped.push({ id: dropped.id, reason: 'layer2_paragraph', duplicateOf: kept.id });
    }
  }

  for (const item of survivors) {
    if (!droppedLayer2.has(item.id)) {
      registry.kept.push({ id: item.id, path: item.path, sha256: item.sha256 });
    }
  }

  registry.registrySha256 = sha256Hex(JSON.stringify({ layer1: registry.layer1, layer2: registry.layer2, kept: registry.kept }));
  return registry;
}
