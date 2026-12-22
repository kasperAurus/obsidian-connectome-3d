/**
 * Atlas MatCap 2×2 procedural compartido (256×256 px, 1 lectura de textura para 15K nodos).
 * Canales empaquetados: R = tint/difuso, G = núcleo luminiscente, B = Fresnel/borde especular.
 * Cuadrantes:
 *  (0, 0) Hub vidrio oscuro con borde Fresnel
 *  (1, 0) Soma normal luminiscente
 *  (0, 1) Nodo puente / bisagra
 *  (1, 1) Anillo de concepto futuro [[?]]
 */
export function buildMatCapAtlasCanvas(): HTMLCanvasElement {
  const size = 256;
  const half = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let qy = 0; qy < 2; qy++) {
    for (let qx = 0; qx < 2; qx++) {
      const mode = qy * 2 + qx;
      for (let y = 0; y < half; y++) {
        const ny = 1.0 - ((y + 0.5) / half) * 2.0;
        for (let x = 0; x < half; x++) {
          const nx = ((x + 0.5) / half) * 2.0 - 1.0;
          const r2 = nx * nx + ny * ny;
          const r = Math.sqrt(Math.min(1, r2));
          const nz = Math.sqrt(Math.max(0, 1.0 - Math.min(1, r2)));
          const fresnel = Math.pow(1.0 - nz, 2.75);
          const studio = Math.max(0, nx * -0.45 + ny * 0.62 + nz * 0.64);
          const rimSpec =
            Math.pow(Math.max(0, nx * 0.35 + ny * 0.72 + nz * 0.59), 10.0) * 0.55;

          let tint = 0;
          let core = 0;
          let rim = 0;

          if (mode === 0) {
            tint = 0.14 + studio * 0.24;
            core = Math.exp(-r2 * 5.8) * 0.68;
            rim = fresnel * 1.15 + rimSpec;
          } else if (mode === 1) {
            tint = 0.28 + studio * 0.34;
            core = Math.exp(-r2 * 3.8) * 0.78;
            rim = fresnel * 0.92 + rimSpec * 0.7;
          } else if (mode === 2) {
            tint = 0.30 + studio * 0.38;
            core = Math.exp(-r2 * 4.5) * 0.85;
            rim = Math.pow(1.0 - nz, 2.1) * 1.1 + rimSpec;
          } else {
            tint = 0.06;
            core = Math.exp(-Math.pow((r - 0.74) / 0.14, 2)) * 0.75;
            rim = fresnel * 0.95;
          }

          const px = ((qy * half + y) * size + (qx * half + x)) * 4;
          data[px] = Math.min(255, Math.round(tint * 255));
          data[px + 1] = Math.min(255, Math.round(core * 255));
          data[px + 2] = Math.min(255, Math.round(rim * 255));
          data[px + 3] = 255;
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Renderiza una vista previa coloreada del atlas MatCap 2×2 en un `<canvas>` de UI.
 */
export function renderMatCapPreview(
  atlasCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
): void {
  const srcCtx = atlasCanvas.getContext('2d');
  const dstCtx = targetCanvas.getContext('2d');
  if (!srcCtx || !dstCtx) return;

  const w = targetCanvas.width;
  const h = targetCanvas.height;
  const src = srcCtx.getImageData(0, 0, 256, 256).data;
  const out = dstCtx.createImageData(w, h);
  const qColors: [number, number, number][] = [
    [56, 189, 248],
    [168, 85, 247],
    [45, 212, 191],
    [125, 211, 252],
  ];

  for (let y = 0; y < h; y++) {
    const sy = Math.floor((y / h) * 256);
    const qy = y < h / 2 ? 0 : 1;
    for (let x = 0; x < w; x++) {
      const sx = Math.floor((x / w) * 256);
      const qx = x < w / 2 ? 0 : 1;
      const si = (sy * 256 + sx) * 4;
      const oi = (y * w + x) * 4;

      const tint = (src[si] ?? 0) / 255;
      const core = (src[si + 1] ?? 0) / 255;
      const rim = (src[si + 2] ?? 0) / 255;
      const col = qColors[qy * 2 + qx]!;

      const halfW = w * 0.5;
      const halfH = h * 0.5;
      const lx = ((x % halfW) / halfW) * 2 - 1;
      const ly = ((y % halfH) / halfH) * 2 - 1;
      const inside = lx * lx + ly * ly <= 0.96 ? 1 : 0;

      out.data[oi] = Math.min(255, Math.round((col[0] * (tint + rim * 0.95) + 220 * core * 0.55) * inside));
      out.data[oi + 1] = Math.min(255, Math.round((col[1] * (tint + rim * 0.95) + 235 * core * 0.55) * inside));
      out.data[oi + 2] = Math.min(255, Math.round((col[2] * (tint + rim * 0.95) + 255 * core * 0.65) * inside));
      out.data[oi + 3] = 255;
    }
  }

  dstCtx.putImageData(out, 0, 0);
}
