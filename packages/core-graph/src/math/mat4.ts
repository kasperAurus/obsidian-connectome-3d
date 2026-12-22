/**
 * Álgebra matricial 4x4 sin asignaciones por frame (Zero-GC).
 */

export function mat4Create(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Perspective(
  out: Float32Array,
  fovyRad: number,
  aspect: number,
  near: number,
  far: number,
): Float32Array {
  const f = 1.0 / Math.tan(fovyRad * 0.5);
  out.fill(0);
  out[0] = f / Math.max(0.0001, aspect);
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

export function mat4LookAt(
  out: Float32Array,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  upX: number,
  upY: number,
  upZ: number,
): Float32Array {
  let zx = eyeX - targetX;
  let zy = eyeY - targetY;
  let zz = eyeZ - targetZ;
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;

  let xx = upY * zz - upZ * zy;
  let xy = upZ * zx - upX * zz;
  let xz = upX * zy - upY * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len;
  xy /= len;
  xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  out[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  out[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  out[15] = 1;
  return out;
}

export function mat4Multiply(
  out: Float32Array,
  a: Float32Array,
  b: Float32Array,
): Float32Array {
  const a0 = a[0]!, a1 = a[1]!, a2 = a[2]!, a3 = a[3]!;
  const a4 = a[4]!, a5 = a[5]!, a6 = a[6]!, a7 = a[7]!;
  const a8 = a[8]!, a9 = a[9]!, a10 = a[10]!, a11 = a[11]!;
  const a12 = a[12]!, a13 = a[13]!, a14 = a[14]!, a15 = a[15]!;

  for (let col = 0; col < 4; col++) {
    const off = col * 4;
    const b0 = b[off]!;
    const b1 = b[off + 1]!;
    const b2 = b[off + 2]!;
    const b3 = b[off + 3]!;
    out[off] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
    out[off + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
    out[off + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[off + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
  return out;
}

/**
 * Proyecta un punto 3D de mundo a coordenadas de pantalla CSS `[sx, sy, clipW, ndcZ]`.
 * Devuelve `false` si el punto está detrás del plano cercano o fuera del frustum Z.
 */
export function projectWorldToScreen(
  viewProj: Float32Array,
  x: number,
  y: number,
  z: number,
  viewWidth: number,
  viewHeight: number,
  out: Float32Array,
): boolean {
  const cx = viewProj[0]! * x + viewProj[4]! * y + viewProj[8]! * z + viewProj[12]!;
  const cy = viewProj[1]! * x + viewProj[5]! * y + viewProj[9]! * z + viewProj[13]!;
  const cz = viewProj[2]! * x + viewProj[6]! * y + viewProj[10]! * z + viewProj[14]!;
  const cw = viewProj[3]! * x + viewProj[7]! * y + viewProj[11]! * z + viewProj[15]!;

  if (cw <= 0.05) return false;
  const invW = 1.0 / cw;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;
  if (ndcZ < -1 || ndcZ > 1) return false;

  out[0] = (ndcX * 0.5 + 0.5) * viewWidth;
  out[1] = (0.5 - ndcY * 0.5) * viewHeight;
  out[2] = cw;
  if (out.length > 3) out[3] = ndcZ;
  return true;
}
