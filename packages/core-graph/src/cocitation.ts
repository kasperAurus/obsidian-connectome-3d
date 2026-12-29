/**
 * Co-citación bibliográfica / bibliographic coupling sobre el grafo de enlaces explícitos.
 * score(i,j) = |N(i) ∩ N(j)| / sqrt(|N(i)| * |N(j)|)  ∈ [0, 1]
 */

export function buildUndirectedNeighborSets(
  nodeCount: number,
  pairs: ReadonlyArray<{ source: number; target: number; hasExplicitLink?: boolean }>,
): Array<Set<number>> {
  const neighbors: Array<Set<number>> = Array.from({ length: nodeCount }, () => new Set<number>());
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    if (!p || p.source === p.target) continue;
    if (p.hasExplicitLink === false) continue;
    if (p.source < 0 || p.target < 0 || p.source >= nodeCount || p.target >= nodeCount) continue;
    neighbors[p.source]!.add(p.target);
    neighbors[p.target]!.add(p.source);
  }
  return neighbors;
}

export function cocitationScore(neighbors: ReadonlyArray<Set<number>>, i: number, j: number): number {
  if (i === j) return 0;
  const a = neighbors[i];
  const b = neighbors[j];
  if (!a || !b || a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  small.forEach((n) => {
    if (n !== i && n !== j && large.has(n)) shared++;
  });
  if (shared === 0) return 0;
  return Math.min(1, shared / Math.sqrt(a.size * b.size));
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom <= 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}
