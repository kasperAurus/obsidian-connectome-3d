#!/usr/bin/env node
/**
 * Benchmark sintético Fase 3B: bundling cúbico, órbitas de hojas, orden de prioridad
 * y copia P0/P1. 100% determinista, sin datos personales.
 */
import { performance } from 'node:perf_hooks';
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadCore() {
  const outDir = path.join(root, 'tests/.tmp');
  fs.mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, 'phase3b-bench-core.mjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'packages/core-graph/src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
  });
  return import(pathToFileURL(outfile).href);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSynthetic(nodeCount, edgeCount, seed, NodeFlag, EdgeKindFlag) {
  const rng = mulberry32(seed);
  const clusterCount = Math.max(6, Math.round(Math.sqrt(nodeCount) / 2));
  const positions = new Float32Array(nodeCount * 3);
  const nodeFlags = new Uint8Array(nodeCount);
  const clusterL1 = new Uint32Array(nodeCount);
  const clusterL0 = new Uint32Array(nodeCount);
  const info = new Float32Array(nodeCount);
  info.fill(0.4);

  const leafTarget = Math.round(nodeCount * 0.45);
  for (let i = 0; i < nodeCount; i++) {
    const c = i % clusterCount;
    clusterL1[i] = c;
    clusterL0[i] = c * 2 + (i % 2);
    const ang = (c / clusterCount) * Math.PI * 2;
    const rad = 55 + (c % 3) * 8;
    positions[i * 3] = Math.cos(ang) * rad + (rng() - 0.5) * 18;
    positions[i * 3 + 1] = Math.sin(ang) * rad * 0.7 + (rng() - 0.5) * 14;
    positions[i * 3 + 2] = (rng() - 0.5) * 22;
    if (i < clusterCount) nodeFlags[i] = NodeFlag.HUB;
  }

  const edgeSources = new Uint32Array(edgeCount);
  const edgeTargets = new Uint32Array(edgeCount);
  const edgeWeights = new Float32Array(edgeCount);
  const edgeKindFlags = new Uint8Array(edgeCount);

  let e = 0;
  for (let c = 0; c < clusterCount && e < edgeCount; c++) {
    const u = c;
    const v = (c + 1) % clusterCount;
    edgeSources[e] = u;
    edgeTargets[e] = v;
    edgeWeights[e] = 0.82;
    edgeKindFlags[e] = EdgeKindFlag.EXPLICIT_LINK;
    e++;
  }

  let leavesMade = 0;
  for (let i = clusterCount; i < nodeCount && e < edgeCount && leavesMade < leafTarget; i++) {
    const hub = clusterL1[i];
    edgeSources[e] = hub;
    edgeTargets[e] = i;
    edgeWeights[e] = 0.18 + rng() * 0.16;
    edgeKindFlags[e] = EdgeKindFlag.EXPLICIT_LINK;
    e++;
    leavesMade++;
  }

  while (e < edgeCount) {
    const u = Math.floor(rng() * nodeCount);
    let v = Math.floor(rng() * nodeCount);
    if (v === u) v = (v + 1) % nodeCount;
    edgeSources[e] = u;
    edgeTargets[e] = v;
    const same = clusterL1[u] === clusterL1[v];
    edgeWeights[e] = same ? 0.35 + rng() * 0.4 : 0.22 + rng() * 0.35;
    edgeKindFlags[e] = EdgeKindFlag.EXPLICIT_LINK;
    e++;
  }

  return {
    nodeCount,
    edgeCount,
    positions,
    nodeFlags,
    clusterL1,
    clusterL0,
    info,
    edgeSources,
    edgeTargets,
    edgeWeights,
    edgeKindFlags,
    clusterCount,
    countL0: clusterCount * 2,
  };
}

function timeMs(fn) {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

function fmt(n) {
  return n.toFixed(2).padStart(8);
}

async function main() {
  const core = await loadCore();
  const {
    applyLeafOrbits: orbits,
    buildCsrAndMasses: buildCsr,
    computeEdgeDrawOrder: drawOrder,
    computeHierarchicalEdgeBundling: heb,
    computeRealDegrees: realDeg,
    copyEdgeP0P1: copyP,
    updateClusterCentroids: centroids,
    NodeFlag,
    EdgeKindFlag,
  } = core;

  const sizes = [
    { nodes: 4000, edges: 14400, seed: 4000, bundleLimit: 60, sortLimit: 25 },
    { nodes: 10000, edges: 35000, seed: 10000, bundleLimit: 180, sortLimit: 25 },
  ];

  const rows = [];
  let failed = false;

  for (const sz of sizes) {
    const g = generateSynthetic(sz.nodes, sz.edges, sz.seed, NodeFlag, EdgeKindFlag);
    const csr = buildCsr(
      g.nodeCount,
      g.edgeSources,
      g.edgeTargets,
      g.edgeWeights,
      g.edgeKindFlags,
      g.nodeFlags,
      g.info,
    );
    const centroidsL1 = new Float32Array(16 * 3);
    const centroidsL0 = new Float32Array(g.countL0 * 3);
    const { vaultCenter } = centroids(
      g.nodeCount,
      g.positions,
      g.nodeFlags,
      g.clusterL1,
      g.clusterL0,
      g.clusterCount,
      g.countL0,
      centroidsL1,
      centroidsL0,
    );
    const ctrl = new Float32Array(g.edgeCount * 3);
    const ctrl2 = new Float32Array(g.edgeCount * 3);

    heb(
      g.edgeCount,
      g.edgeSources,
      g.edgeTargets,
      g.edgeWeights,
      g.edgeKindFlags,
      g.positions,
      g.clusterL1,
      g.clusterL0,
      centroidsL1,
      centroidsL0,
      vaultCenter,
      ctrl,
      { edgeBundling: 0.68, outControlPoints2: ctrl2 },
    );
    const bundleMs = timeMs(() => {
      heb(
        g.edgeCount,
        g.edgeSources,
        g.edgeTargets,
        g.edgeWeights,
        g.edgeKindFlags,
        g.positions,
        g.clusterL1,
        g.clusterL0,
        centroidsL1,
        centroidsL0,
        vaultCenter,
        ctrl,
        { edgeBundling: 0.68, outControlPoints2: ctrl2 },
      );
    });

    const orbitMs = timeMs(() => {
      orbits({
        nodeCount: g.nodeCount,
        positions: g.positions,
        nodeFlags: g.nodeFlags,
        clusterL1: g.clusterL1,
        centroidsL1,
        csr: csr.full,
        edgeKindFlags: g.edgeKindFlags,
        leafOrbit: 0.8,
      });
    });

    const degrees = new Uint32Array(g.nodeCount);
    realDeg(g.nodeCount, csr.full, g.nodeFlags, g.edgeKindFlags, degrees);
    const priorityInput = {
      edgeCount: g.edgeCount,
      nodeCount: g.nodeCount,
      edgeSources: g.edgeSources,
      edgeTargets: g.edgeTargets,
      edgeWeights: g.edgeWeights,
      edgeKindFlags: g.edgeKindFlags,
      nodeFlags: g.nodeFlags,
      clusterL1: g.clusterL1,
      degrees,
    };
    drawOrder(priorityInput);
    let order;
    const sortMs = timeMs(() => {
      order = drawOrder(priorityInput);
    });

    const p0 = new Float32Array(g.edgeCount * 3);
    const p1 = new Float32Array(g.edgeCount * 3);
    const copyMs = timeMs(() => {
      copyP(order, g.edgeSources, g.edgeTargets, g.positions, p0, p1);
    });

    const bundleOrbit = bundleMs + orbitMs;
    const okBundle = bundleOrbit < sz.bundleLimit;
    const okSort = sz.nodes < 10000 || sortMs < sz.sortLimit;
    if (!okBundle || !okSort) failed = true;

    rows.push({
      nodes: sz.nodes,
      edges: sz.edges,
      bundleMs,
      orbitMs,
      bundleOrbit,
      sortMs,
      copyMs,
      okBundle,
      okSort,
    });
  }

  console.log('Fase 3B · benchmark sintético (determinista)');
  console.log(
    'nodes'.padStart(7),
    'edges'.padStart(7),
    'bundle'.padStart(8),
    'orbits'.padStart(8),
    'b+orb'.padStart(8),
    'sort'.padStart(8),
    'P0/P1'.padStart(8),
    'gate',
  );
  for (const r of rows) {
    const gate = r.okBundle && r.okSort ? 'PASS' : 'FAIL';
    console.log(
      String(r.nodes).padStart(7),
      String(r.edges).padStart(7),
      fmt(r.bundleMs),
      fmt(r.orbitMs),
      fmt(r.bundleOrbit),
      fmt(r.sortMs),
      fmt(r.copyMs),
      gate,
    );
  }
  console.log('targets: bundling+orbits < 60 ms (4k) / < 180 ms (10k); priority sort < 25 ms (10k)');
  if (failed) process.exitCode = 1;
}

await main();
