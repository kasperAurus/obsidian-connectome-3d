/**
 * Shaders WebGL2 (GLSL 300 es) unificados v4 + v5:
 * - Fibras Bézier cuadráticas instanciadas (6 segmentos / 7 vértices) con HEB
 * - 4 Lentes Analíticas en GPU sin mover nodos (Temas, Recencia, Puentes, Densidad)
 * - Direccionalidad en foco (← Entrantes cian, → Salientes ámbar, ⇄ Bidireccionales violeta)
 * - Pulsos direccionales para Pathfinder A → B
 * - 5 estilos de esfera en vivo (Vidrio MatCap, Luz, Blanco, Anillo, Mate)
 * - Geometría híbrida: gl.POINTS con 3 capas LOD + Quads instanciados con depthWrite para hubs
 * - Niebla de profundidad 3D (Depth Fog) y respiración sinusoidal en GPU
 *
 * Máscaras sincronizadas con `types.ts`:
 *  NodeFlag: PINNED=1, HIDDEN=2, FOCUSED=4, NEIGHBOR=8, BRIDGE=16, SELECTED=32, HUB=64, FUTURE=128
 *  EdgeKindFlag: EXPLICIT=1, EMBED=2, SHARED_TAG=4, SEMANTIC=8, BIDIRECTIONAL=16, FUTURE_LINK=32
 */

export const EDGE_BEZIER_SEGMENTS = 24;
export const EDGE_BEZIER_VERTS = (EDGE_BEZIER_SEGMENTS + 1) * 2;
export const EDGE_BEZIER_SEGMENTS_MACRO = 16;
export const EDGE_BEZIER_VERTS_MACRO = (EDGE_BEZIER_SEGMENTS_MACRO + 1) * 2;
export const EDGE_BEZIER_SEGMENTS_LONG = 32;
export const EDGE_BEZIER_VERTS_LONG = (EDGE_BEZIER_SEGMENTS_LONG + 1) * 2;

const LENS_GLSL_FN = `
vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, vec3(lessThanEqual(c, vec3(0.04045))));
}

vec3 linearToSrgb(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  vec3 lo = 12.92 * x;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(x, vec3(0.0031308))));
}

vec3 linearSrgbToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinearSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 mixOklchShortest(vec3 lab0, vec3 lab1, float t) {
  float C0 = length(lab0.yz);
  float C1 = length(lab1.yz);
  float h0 = atan(lab0.z, lab0.y);
  float h1 = atan(lab1.z, lab1.y);
  float dh = h1 - h0;
  if (dh > 3.14159265) dh -= 6.2831853;
  if (dh < -3.14159265) dh += 6.2831853;
  float L = mix(lab0.x, lab1.x, t);
  float hueSpan = min(1.0, abs(dh) / 3.14159265);
  float C = mix(C0, C1, t) * (1.0 + 0.22 * hueSpan * sin(3.14159265 * t));
  float h = h0 + dh * t;
  return vec3(L, C * cos(h), C * sin(h));
}

vec3 mixLinearViaOklch(vec3 lin0, vec3 lin1, float t) {
  return max(vec3(0.0), oklabToLinearSrgb(mixOklchShortest(linearSrgbToOklab(lin0), linearSrgbToOklab(lin1), t)));
}

vec3 recencyColor(float r) {
  vec3 cold = srgbToLinear(vec3(0.24, 0.22, 0.72));
  vec3 mid  = srgbToLinear(vec3(0.18, 0.72, 0.86));
  vec3 warm = srgbToLinear(vec3(1.00, 0.64, 0.16));
  vec3 hot  = srgbToLinear(vec3(1.00, 0.96, 0.84));
  if (r < 0.45) return mixLinearViaOklch(cold, mid, r / 0.45);
  if (r < 0.82) return mixLinearViaOklch(mid, warm, (r - 0.45) / 0.37);
  return mixLinearViaOklch(warm, hot, (r - 0.82) / 0.18);
}

vec3 densityColor(float d) {
  vec3 seed = srgbToLinear(vec3(0.24, 0.56, 0.74));
  vec3 body = srgbToLinear(vec3(0.20, 0.84, 0.62));
  vec3 moc  = srgbToLinear(vec3(0.98, 0.78, 0.24));
  if (d < 0.5) return mixLinearViaOklch(seed, body, d * 2.0);
  return mixLinearViaOklch(body, moc, (d - 0.5) * 2.0);
}

vec3 bridgeColor(float b, vec3 topicCol) {
  vec3 dimCol = srgbToLinear(vec3(0.16, 0.20, 0.28));
  vec3 hiCol  = mixLinearViaOklch(topicCol, srgbToLinear(vec3(1.0, 0.88, 0.38)), 0.55);
  return mixLinearViaOklch(dimCol, hiCol, smoothstep(0.05, 0.65, b));
}

vec3 breathe(vec3 p, float t, float phase, float amp) {
  if (amp <= 0.0001) return p;
  float s = sin(t * 0.72 + phase) * amp;
  return p + vec3(s * 0.4, s, -s * 0.35);
}

float hubCentrality(float radius) {
  return clamp((radius - 0.52) / 1.10, 0.0, 1.0);
}

float hubWeightOf(float radius, float flags) {
  int fl = int(flags + 0.5);
  float c = hubCentrality(radius);
  float hub = ((fl & 64) != 0) ? 0.85 : 0.0;
  float bridge = ((fl & 16) != 0) ? 0.55 : 0.0;
  return max(c, max(hub, bridge));
}

float depthAttenT(float dist, float dRef, float atten) {
  return 1.0 - exp(-max(0.0, dist - dRef) * 0.0035 * atten);
}

vec3 applyDepthAtten(vec3 col, float depthT) {
  col *= (1.0 - 0.35 * depthT);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  return mix(vec3(luma), col, 1.0 - 0.30 * depthT);
}
`;

export const EDGE_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aTSide;  // x=t in [0..1], y=side in {-1, +1}
layout(location = 1) in vec3 aP0;
layout(location = 2) in vec3 aP1;
layout(location = 3) in vec3 aPc;
layout(location = 4) in vec4 aMeta;   // x=weight, y=srcCluster, z=dstCluster, w=edgeKindFlags | (relType << 8)
layout(location = 5) in vec4 aState;  // x=focus(-1=cull,0=dim,1=norm,2=focus,3=path), y=dirMode, z=srcRec, w=dstRec
layout(location = 6) in vec4 aLens;   // x=srcBridge, y=dstBridge, z=srcDens, w=dstDens
layout(location = 7) in vec3 aPc2;
layout(location = 8) in vec3 aFiber; // x=bundleDensity n^-0.6, y=fiberClass, z=hopSrc+hopDst*0.1

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec2 uViewportSize;
uniform float uTime;
uniform float uBreathAmp;
uniform float uCurvature;
uniform float uMinWeight;
uniform float uIdleBright;
uniform float uColorInt;
uniform float uOpacity;
uniform float uPulses;
uniform float uFogDensity;
uniform float uAdditiveMode;
uniform float uEdgeWidth;
uniform float uEdgeHierarchy;
uniform float uEdgeColorVar;
uniform float uEdgeDensity;
uniform float uHdrMode;
uniform float uCoreGradient;
uniform float uNoPastel;
uniform float uUseCubic;
uniform float uCamDist;
uniform float uEdgeThinning;
uniform float uDepthAtten;
uniform float uLinearOutput;
uniform vec4 uFrustum0;
uniform vec4 uFrustum1;
uniform vec4 uFrustum2;
uniform vec4 uFrustum3;
uniform vec4 uFrustum4;
uniform vec4 uFrustum5;
uniform int uLensMode;
uniform vec3 uClusterColor[16];
uniform vec3 uClusterOklab[16];
uniform vec3 uClusterCentroid[16];
uniform float uClusterVisible[16];

out vec3 vColor;
out vec3 vOklab;
out float vAlpha;
out float vT;
out float vSide;
out float vHalfCorePx;
out float vTotalHalfPx;
out float vTrunk;
out float vIsFuture;
out float vPulseDir;
out float vSeed;
out float vBridge;
out float vLeaf;
out float vFoc;
out float vHop;
out float vHopDir;

${LENS_GLSL_FN}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

bool outsidePlane(vec4 pl, vec3 a, vec3 b, vec3 c, vec3 d) {
  return (dot(pl.xyz, a) + pl.w) < 0.0
    && (dot(pl.xyz, b) + pl.w) < 0.0
    && (dot(pl.xyz, c) + pl.w) < 0.0
    && (dot(pl.xyz, d) + pl.w) < 0.0;
}

void cullRibbon() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vAlpha = 0.0;
  vColor = vec3(0.0);
  vOklab = vec3(0.0);
  vT = 0.0;
  vSide = 0.0;
  vHalfCorePx = 0.5;
  vTotalHalfPx = 1.5;
  vTrunk = 0.0;
  vIsFuture = 0.0;
  vPulseDir = 0.0;
  vSeed = 0.0;
  vBridge = 0.0;
  vLeaf = 0.0;
  vFoc = 0.0;
  vHop = 0.0;
  vHopDir = 1.0;
}

vec3 softClampOffset(vec3 v, float knee, float limit) {
  float len = length(v);
  if (len <= knee || limit <= knee + 0.0001) return v;
  float span = limit - knee;
  float excess = len - knee;
  float damped = knee + span * (excess / (excess + span));
  return v * (damped / len);
}

float softClampSigned(float val, float lo, float hi) {
  if (val > hi) {
    float span = max(0.05, (hi - lo) * 0.22);
    float ex = val - hi;
    return hi + span * (ex / (ex + span));
  }
  if (val < lo) {
    float span = max(0.05, (hi - lo) * 0.22);
    float ex = lo - val;
    return lo - span * (ex / (ex + span));
  }
  return val;
}

vec3 dampCubicControl(vec3 p0, vec3 p1, vec3 chordPt, vec3 rawCtrl, float curv, bool isSecond) {
  vec3 chordVec = p1 - p0;
  float chordLen = max(length(chordVec), 0.001);
  vec3 uDir = chordVec / chordLen;
  vec3 d = (rawCtrl - chordPt) * curv;
  float ax = dot(d, uDir);
  vec3 perp = d - uDir * ax;
  float knee = chordLen * 0.46;
  float limit = chordLen * 0.78;
  perp = softClampOffset(perp, knee, limit);
  float minAx = isSecond ? (-chordLen * 0.42) : (-chordLen * 0.22);
  float maxAx = isSecond ? (chordLen * 0.22) : (chordLen * 0.42);
  ax = softClampSigned(ax, minAx, maxAx);
  return chordPt + uDir * ax + perp;
}

vec3 evalCubic(vec3 p0, vec3 c1, vec3 c2, vec3 p1, float t) {
  float it = 1.0 - t;
  float it2 = it * it;
  float t2 = t * t;
  return it2 * it * p0 + 3.0 * it2 * t * c1 + 3.0 * it * t2 * c2 + t2 * t * p1;
}

float remapArcLength4(vec3 p0, vec3 c1, vec3 c2, vec3 p1, float t) {
  vec3 a = p0;
  vec3 b = evalCubic(p0, c1, c2, p1, 0.25);
  vec3 c = evalCubic(p0, c1, c2, p1, 0.50);
  vec3 d = evalCubic(p0, c1, c2, p1, 0.75);
  vec3 e = p1;
  float l0 = length(b - a);
  float l1 = length(c - b);
  float l2 = length(d - c);
  float l3 = length(e - d);
  float total = l0 + l1 + l2 + l3;
  if (total < 0.0001) return t;
  float target = clamp(t, 0.0, 1.0) * total;
  if (target <= l0) return 0.25 * (target / max(l0, 0.0001));
  target -= l0;
  if (target <= l1) return 0.25 + 0.25 * (target / max(l1, 0.0001));
  target -= l1;
  if (target <= l2) return 0.50 + 0.25 * (target / max(l2, 0.0001));
  target -= l2;
  return 0.75 + 0.25 * (target / max(l3, 0.0001));
}

void main() {
  int c0 = clamp(int(aMeta.y + 0.5), 0, 15);
  int c1 = clamp(int(aMeta.z + 0.5), 0, 15);
  float en = uClusterVisible[c0] * uClusterVisible[c1];
  float w = aMeta.x;
  int packed = int(aMeta.w + 0.5);
  int fl = packed & 255;
  int relType = (packed >> 8) & 15;
  bool isFut = (fl & 32) != 0;
  bool isLeafEdge = (packed & 65536) != 0;
  bool isTagRel = (relType == 8) || ((fl & 4) != 0 && relType == 0);
  float foc = aState.x;
  int dirMode = int(aState.y + 0.5);

  float wMin = uMinWeight;
  if (uCamDist > 190.0) {
    float thinT = smoothstep(190.0, 420.0, uCamDist);
    wMin = mix(uMinWeight, uMinWeight + 0.25 * uEdgeThinning, thinT);
  }
  bool keepPriority = foc >= 1.5;
  bool thinLeaf = (!isFut && isLeafEdge && !keepPriority && uCamDist > 190.0 && w < wMin);

  vec3 cA = aPc;
  vec3 cB = uUseCubic > 0.5 ? aPc2 : aPc;
  bool frustumOut =
    outsidePlane(uFrustum0, aP0, aP1, cA, cB) ||
    outsidePlane(uFrustum1, aP0, aP1, cA, cB) ||
    outsidePlane(uFrustum2, aP0, aP1, cA, cB) ||
    outsidePlane(uFrustum3, aP0, aP1, cA, cB) ||
    outsidePlane(uFrustum4, aP0, aP1, cA, cB) ||
    outsidePlane(uFrustum5, aP0, aP1, cA, cB);

  if (en < 0.5 || foc < -0.5 || (!isFut && w < uMinWeight && foc < 1.5) || thinLeaf || frustumOut) {
    cullRibbon();
    return;
  }

  float t = aTSide.x;
  float side = aTSide.y;

  vec3 p0 = breathe(aP0, uTime, aMeta.y * 0.9 + aP0.x * 0.02, uBreathAmp);
  vec3 p1 = breathe(aP1, uTime, aMeta.z * 0.9 + aP1.x * 0.02, uBreathAmp);
  float curv = clamp(uCurvature, 0.0, 2.6);
  vec3 pos;
  vec3 tang;
  if (uUseCubic > 0.5) {
    vec3 chord1 = p0 + (p1 - p0) / 3.0;
    vec3 chord2 = p0 + 2.0 * (p1 - p0) / 3.0;
    vec3 bezC1 = dampCubicControl(p0, p1, chord1, aPc, curv, false);
    vec3 bezC2 = dampCubicControl(p0, p1, chord2, aPc2, curv, true);
    if (curv > 1.15) t = remapArcLength4(p0, bezC1, bezC2, p1, t);
    float it = 1.0 - t;
    float it2 = it * it;
    float t2 = t * t;
    pos = it2 * it * p0 + 3.0 * it2 * t * bezC1 + 3.0 * it * t2 * bezC2 + t2 * t * p1;
    tang = 3.0 * it2 * (bezC1 - p0) + 6.0 * it * t * (bezC2 - bezC1) + 3.0 * t2 * (p1 - bezC2);
  } else {
    float it = 1.0 - t;
    vec3 mid = (p0 + p1) * 0.5;
    float chordLen = max(length(p1 - p0), 0.001);
    vec3 ctrl = mid + softClampOffset((aPc - mid) * curv, chordLen * 0.48, chordLen * 0.80);
    pos = it * it * p0 + 2.0 * it * t * ctrl + t * t * p1;
    tang = 2.0 * it * (ctrl - p0) + 2.0 * t * (p1 - ctrl);
  }
  float tangLen = length(tang);
  vec3 tangDir = tangLen > 0.0001 ? (tang / tangLen) : normalize(p1 - p0 + vec3(0.0001, 0.0, 0.0));

  vec4 clipPos = uViewProj * vec4(pos, 1.0);
  float stepSign = 1.0;
  vec4 clipNext = uViewProj * vec4(pos + tangDir * 0.25, 1.0);
  if (clipNext.w < 0.05) {
    clipNext = uViewProj * vec4(pos - tangDir * 0.25, 1.0);
    stepSign = -1.0;
  }

  vec2 ndc0 = clipPos.xy / max(0.05, abs(clipPos.w));
  vec2 ndc1 = clipNext.xy / max(0.05, abs(clipNext.w));
  vec2 screenDir = (ndc1 - ndc0) * uViewportSize * stepSign;
  float sLen = length(screenDir);
  vec2 perpPx;
  if (sLen > 0.0001) {
    perpPx = vec2(-screenDir.y, screenDir.x) / sLen;
  } else {
    vec4 clipA = uViewProj * vec4(p0, 1.0);
    vec4 clipB = uViewProj * vec4(p1, 1.0);
    vec2 chordNdc = clipB.xy / max(0.05, abs(clipB.w)) - clipA.xy / max(0.05, abs(clipA.w));
    vec2 chordPx = chordNdc * uViewportSize;
    float cLen = length(chordPx);
    if (cLen > 0.0001) {
      perpPx = vec2(-chordPx.y, chordPx.x) / cLen;
    } else {
      vec3 viewDir = normalize(uCamPos - pos);
      vec3 axis = cross(viewDir, vec3(0.0, 1.0, 0.0));
      if (dot(axis, axis) < 1e-8) axis = cross(viewDir, vec3(1.0, 0.0, 0.0));
      vec4 clipAxis = uViewProj * vec4(pos + normalize(axis) * 0.25, 1.0);
      vec2 axisNdc = clipAxis.xy / max(0.05, abs(clipAxis.w)) - ndc0;
      vec2 axisPx = axisNdc * uViewportSize;
      float aLen = length(axisPx);
      perpPx = aLen > 0.0001 ? vec2(-axisPx.y, axisPx.x) / aLen : vec2(1.0, 0.0);
    }
  }

  float camDist = length(pos - uCamPos);
  float fog = exp(-camDist * 0.0022 * uFogDensity);

  // Jerarquía orgánica de grosor (troncos estructurales vs capilares finos)
  float relScale = 0.88;
  if (relType == 5 || relType == 7) relScale = 1.38;      // continues / contradicts
  else if (relType == 1 || relType == 2 || relType == 9) relScale = 1.24; // parent / concepts / project
  else if (relType == 4 || relType == 3) relScale = 1.06; // sources / entities
  else if (isTagRel) relScale = 0.58;                     // #tag capilar delicado
  else if (isFut) relScale = 0.65;

  float hier = clamp(uEdgeHierarchy, 0.0, 1.0);
  float wNorm = clamp(w, 0.04, 1.0);
  float wCurve = pow(wNorm, mix(0.35, 2.35, hier));
  float endpointDens = 0.5 * (aLens.z + aLens.w);
  float bundleN = clamp(aFiber.x, 0.08, 1.0);
  float fiberClass = clamp(aFiber.y, 0.0, 1.0);
  bool isUFiber = fiberClass < 0.5 && c0 == c1 && !isFut;
  if (isUFiber) relScale *= 0.78;
  else if (fiberClass > 0.5) relScale *= 1.08;
  float trunkStrength = clamp(wCurve * relScale * (0.82 + 0.35 * endpointDens) * mix(0.72, 1.0, bundleN), 0.0, 1.5);

  // Taper axonal: fibras U más suaves; comisurales más tensas
  float taperAmt = isUFiber ? hier * 0.55 : hier * 0.85;
  float taper = mix(1.0, 0.66 + 0.34 * pow(abs(t * 2.0 - 1.0), isUFiber ? 1.15 : 1.5), taperAmt);
  float focusWidthBoost = foc > 2.5 ? 1.85 : (foc > 1.5 ? 1.48 : (foc < 0.5 ? 0.52 : 1.0));
  float distScale = mix(0.68, 1.12, fog);

  // Cobertura analítica sub-píxel de alta resolución:
  // Nunca encoger el triángulo rasterizado por debajo de 1.40 px de semiancho para eliminar
  // saltos/pixeleado diagonal; hilos más finos escalan su cobertura analíticamente.
  float corePx = mix(0.55, 2.75, clamp(trunkStrength, 0.0, 1.0)) * uEdgeWidth * taper * focusWidthBoost * distScale;
  float coverage = clamp(corePx / 1.10, 0.28, 1.0);
  float halfCorePx = clamp(max(corePx, 1.05) * 0.5, 0.52, 3.6);
  float totalHalfPx = max(1.45, halfCorePx + 1.05);

  vec2 offsetNdc = perpPx * (side * totalHalfPx * 2.0 / max(vec2(1.0), uViewportSize));
  clipPos.xy += offsetNdc * clipPos.w;
  gl_Position = clipPos;

  vec3 col0 = uClusterColor[c0];
  vec3 col1 = uClusterColor[c1];
  vec3 lab0 = uClusterOklab[c0];
  vec3 lab1 = uClusterOklab[c1];
  vec3 baseLab = mixOklchShortest(lab0, lab1, t);
  vec3 baseCol = max(vec3(0.0), oklabToLinearSrgb(baseLab));
  float lensAlphaScale = 1.0;

  if (uLensMode == 1) {
    baseCol = mixLinearViaOklch(recencyColor(aState.z), recencyColor(aState.w), t);
    baseLab = linearSrgbToOklab(baseCol);
  } else if (uLensMode == 2) {
    bool isCross = c0 != c1 && !isFut;
    baseCol = isCross ? max(vec3(0.0), oklabToLinearSrgb(mixOklchShortest(lab0, lab1, t))) * 1.25 : srgbToLinear(vec3(0.14, 0.18, 0.24));
    baseLab = linearSrgbToOklab(baseCol);
    lensAlphaScale = isCross ? 1.85 : 0.14;
  } else if (uLensMode == 3) {
    baseCol = mixLinearViaOklch(densityColor(aLens.z), densityColor(aLens.w), t);
    baseLab = linearSrgbToOklab(baseCol);
  }

  // Variación cromática sutil por fibra + gradiente radial núcleo -> hilos (cero notas pastel)
  float dCore0 = length(pos - uClusterCentroid[c0]);
  float dCore1 = length(pos - uClusterCentroid[c1]);
  float dCore = min(dCore0, dCore1);
  float centroidProx = exp(-(dCore * dCore) / (62.0 * 62.0));
  float hubProx = max(aLens.z * pow(1.0 - t, 1.75), aLens.w * pow(t, 1.75));
  float coreHeat = clamp(max(centroidProx, hubProx * 0.95), 0.0, 1.0);
  float gradAmt = clamp(uCoreGradient, 0.0, 1.0);

  float varAmt = clamp(uEdgeColorVar, 0.0, 1.0);
  if (dirMode == 0 && varAmt > 0.001) {
    float h = hash12(vec2(aP0.x * 0.17 + aP1.z * 0.13, w * 19.7 + aMeta.y));
    vec3 tintShift = mix(vec3(0.86, 0.93, 1.10), vec3(1.10, 0.96, 0.86), h);
    baseCol *= mix(vec3(1.0), tintShift, varAmt * 0.48);
  }
  if (dirMode == 0) {
    // Modo no-pastel: profundiza la croma pura sin mezclar blanco ni gris
    if (uNoPastel > 0.5) {
      vec3 disp = linearToSrgb(max(baseCol, vec3(0.0)));
      disp = pow(max(vec3(0.001), disp), vec3(mix(1.38, 0.92, coreHeat)));
      baseCol = srgbToLinear(disp);
    }
    // Gradiente radial desde núcleo (más intenso y levemente más brillante) hacia hilos exteriores (más sutiles y profundos)
    float radialLum = mix(1.0, mix(0.38, 1.48, pow(coreHeat, 0.78)), gradAmt);
    baseCol *= radialLum;
    if (isUFiber) {
      vec3 warm = mixLinearViaOklch(baseCol, srgbToLinear(vec3(0.96, 0.78, 0.52)), 0.10);
      baseCol = mix(baseCol, warm, 0.22);
    } else if (fiberClass > 0.5) {
      baseLab = mixOklchShortest(lab0, lab1, t);
      baseCol = max(vec3(0.0), oklabToLinearSrgb(baseLab)) * mix(1.0, 1.08, coreHeat);
    }
  }

  vPulseDir = 0.0;
  if (dirMode == 1) {
    baseCol = srgbToLinear(vec3(0.13, 0.83, 0.93));
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 2) {
    baseCol = srgbToLinear(vec3(0.96, 0.62, 0.07));
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 3) {
    baseCol = srgbToLinear(vec3(0.76, 0.52, 0.99));
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 4 || dirMode == 5) {
    baseCol = mixLinearViaOklch(srgbToLinear(vec3(0.18, 0.90, 1.0)), srgbToLinear(vec3(1.0, 0.82, 0.28)), dirMode == 4 ? t : (1.0 - t));
    vPulseDir = dirMode == 4 ? 2.0 : -2.0;
  } else if (dirMode == 6) {
    baseCol = srgbToLinear(vec3(0.14, 0.88, 0.96));
    if (uPulses > 0.5) vPulseDir = 1.5;
  } else if (dirMode == 7) {
    baseCol = srgbToLinear(vec3(0.98, 0.36, 0.48));
    if (uPulses > 0.5) vPulseDir = 1.5;
  } else if (dirMode == 8) {
    baseCol = srgbToLinear(vec3(0.98, 0.76, 0.20));
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 9) {
    baseCol = srgbToLinear(vec3(0.22, 0.86, 0.60));
    if (uPulses > 0.5) vPulseDir = 0.0;
  } else {
    float luma = dot(baseCol, vec3(0.2126, 0.7152, 0.0722));
    // En modo no-pastel conservar saturación profunda incluso en hilos delgados (nunca deslavar a gris/pastel)
    float satFloor = uNoPastel > 0.5 ? 0.72 : 0.26;
    float satMix = mix(satFloor, 1.0, smoothstep(0.08, 0.85, wNorm));
    baseCol = mix(vec3(luma), baseCol, satMix) * uColorInt;
    if (uPulses > 0.5 && foc > 1.5) vPulseDir = 1.0;
  }

  // Atenuación por densidad y anti-quemado en mezcla aditiva
  float densityFactor = mix(0.45, 1.0, clamp(uEdgeDensity, 0.0, 1.0)) * bundleN;
  float hierarchyAlpha = mix(1.0, 0.28 + 0.72 * clamp(trunkStrength, 0.0, 1.15), hier * 0.85);
  float tagSoften = (isTagRel && foc < 1.5) ? 0.54 : 1.0;

  float focusBoost = foc > 2.5 ? 2.55 : (foc > 1.5 ? 2.15 : (foc < 0.5 ? 0.09 : (0.52 + uIdleBright * 2.25)));
  float alphaBase = isFut
    ? (0.18 * (foc > 1.5 ? 2.6 : (foc < 0.5 ? 0.08 : 1.0)))
    : ((0.085 + wNorm * 0.30) * coverage * uOpacity * lensAlphaScale * hierarchyAlpha * densityFactor * tagSoften *
        (foc > 2.5 ? 3.2 : (foc > 1.5 ? 2.3 : (foc < 0.5 ? 0.06 : 1.0))));

  vec3 finalCol = baseCol * focusBoost;
  if (uAdditiveMode > 0.5) {
    if (uHdrMode > 0.5) {
      // En HDR RGBA16F preservamos la radiancia real para que el pase de Tone Mapping
      // comprima suavemente los núcleos de convergencia sin apagar hilos individuales ni lavar color.
      float widthComp = 1.0 / (0.85 + 0.22 * halfCorePx);
      alphaBase *= 0.72 * widthComp;
    } else {
      float maxC = max(finalCol.r, max(finalCol.g, finalCol.b));
      if (maxC > 0.001) {
        float mapped = min(0.76, maxC / (1.0 + maxC * 0.42));
        finalCol *= (mapped / maxC);
      }
      float widthComp = 1.0 / (0.80 + 0.30 * halfCorePx);
      alphaBase *= 0.52 * widthComp;
    }
  }

  float depthT = depthAttenT(camDist, uCamDist, uDepthAtten);
  vColor = applyDepthAtten(finalCol, depthT);
  if (uLinearOutput < 0.5) vColor = linearToSrgb(max(vColor, vec3(0.0)));
  vOklab = linearSrgbToOklab(max(finalCol, vec3(0.0)));
  vAlpha = clamp(alphaBase * mix(0.36, 1.0, fog), 0.0, 1.0);
  vT = t;
  vSide = side;
  vHalfCorePx = halfCorePx;
  vTotalHalfPx = totalHalfPx;
  vTrunk = clamp(trunkStrength, 0.0, 1.2);
  vIsFuture = isFut ? 1.0 : 0.0;
  vSeed = hash12(aP0.xy + aP1.zx);
  vBridge = max(aLens.x, aLens.y) > 0.35 ? 1.0 : 0.0;
  vLeaf = isLeafEdge ? 1.0 : 0.0;
  vFoc = foc;
  float hopS = floor(aFiber.z + 0.001);
  float hopD = floor((aFiber.z - hopS) * 10.0 + 0.5);
  vHop = min(hopS, hopD);
  vHopDir = hopS <= hopD ? 1.0 : -1.0;
}
`;

export const EDGE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec3 vColor;
in vec3 vOklab;
in float vAlpha;
in float vT;
in float vSide;
in float vHalfCorePx;
in float vTotalHalfPx;
in float vTrunk;
in float vIsFuture;
in float vPulseDir;
in float vSeed;
in float vBridge;
in float vLeaf;
in float vFoc;
in float vHop;
in float vHopDir;

uniform float uTime;
uniform float uSynapticPulse;
uniform float uSynapticPulseSpeed;
uniform float uCamDist;
uniform float uLinearOutput;
out vec4 fragColor;

vec3 oklabToLinearSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

void main() {
  if (vAlpha <= 0.002) discard;

  // Distancia exacta en píxeles físicos al eje central de la curva Bézier
  float distPx = abs(vSide) * vTotalHalfPx;
  float fw = max(fwidth(vSide) * vTotalHalfPx, 0.45);

  // AA analítico fwidth: el smoothstep sigue el footprint de píxel al orbitar
  float coreMask = 1.0 - smoothstep(max(0.0, vHalfCorePx - 0.50 * fw), vHalfCorePx + 0.50 * fw, distPx);
  float sheathSigma = max(0.95, vHalfCorePx * 1.65);
  float sheathMask = exp(-(distPx * distPx) / (sheathSigma * sheathSigma)) * 0.24;

  float edgeMask = clamp(coreMask + sheathMask, 0.0, 1.0);
  float energy = min(1.0, max(0.35, vHalfCorePx) / (max(0.35, vHalfCorePx) + 0.35 * fw));
  float spineGlow = exp(-(distPx * distPx) / max(0.18, vHalfCorePx * vHalfCorePx * 0.55));

  // Suavizado sutil en los extremos para salir limpio de cada esfera
  float endSoft = smoothstep(0.0, 0.03, vT) * smoothstep(1.0, 0.97, vT);
  float alpha = vAlpha * edgeMask * energy * mix(0.76, 1.0, endSoft);
  // Reconstruye el pigmento perceptual en el fragment (~14 MAD, sin SFU) y
  // reaplica la ganancia de sombreado ya acumulada en vColor.
  vec3 labRgb = max(vec3(0.0), oklabToLinearSrgb(vOklab));
  float shade = length(vColor) / max(1e-4, length(labRgb));
  vec3 baseLin = uLinearOutput > 0.5 ? labRgb * shade : vColor;
  vec3 col = baseLin * (0.90 + 0.34 * spineGlow * smoothstep(0.25, 1.0, vTrunk));
  if (vFoc < 0.5) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma), col, 0.28) * 0.62;
    alpha *= 0.72;
  }
  if (vTrunk > 0.72 && vBridge > 0.5) {
    float film = 0.5 + 0.5 * sin(vT * 18.0 + vSeed * 6.2831853);
    vec3 irid = vec3(0.92 + 0.08 * film, 0.96, 1.04 - 0.08 * film);
    col *= mix(vec3(1.0), irid, 0.16 * spineGlow);
  }

  if (vIsFuture > 0.5) {
    float dash = smoothstep(0.32, 0.50, fract(vT * 16.0));
    alpha *= (0.28 + 0.72 * dash);
  }

  if (abs(vPulseDir) > 0.5) {
    float speed = abs(vPulseDir) > 1.5 ? 0.85 : 0.55;
    float head = vPulseDir > 0.0 ? fract(uTime * speed) : (1.0 - fract(uTime * speed));
    float d = abs(vT - head);
    float spark = exp(-d * d * (abs(vPulseDir) > 1.5 ? 85.0 : 115.0));
    vec3 sparkCol = uLinearOutput > 0.5 ? vec3(0.38, 0.83, 1.0) : vec3(0.65, 0.92, 1.0);
    col += sparkCol * spark * (abs(vPulseDir) > 1.5 ? 1.45 : 0.95) * (0.5 + 0.5 * spineGlow);
    alpha = min(1.0, alpha + spark * 0.58 * edgeMask);
  } else if (uSynapticPulse > 0.0001 && vIsFuture < 0.5 && vFoc >= 0.5) {
    float wave = fract(uTime * uSynapticPulseSpeed * 0.6 - vHop * 0.14);
    float head = vHopDir > 0.0 ? wave : (1.0 - wave);
    float spark = exp(-(vT - head) * (vT - head) * 140.0);
    float amp = uSynapticPulse * (vLeaf > 0.5 ? 0.18 : 0.35 + 0.45 * vTrunk);
    amp *= mix(1.0, 0.55, smoothstep(190.0, 420.0, uCamDist));
    if (vFoc > 1.5) amp *= 2.2;
    if (vBridge > 0.5) amp *= 1.6;
    vec3 pulseHi = uLinearOutput > 0.5 ? vec3(0.52, 0.89, 1.0) : vec3(0.75, 0.95, 1.0);
    vec3 pulseCol = mix(vColor, pulseHi, 0.45);
    col += pulseCol * spark * amp;
  }

  if (alpha <= 0.002) discard;
  fragColor = vec4(col, alpha);
}
`;

export const POINTS_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aMeta;  // x=radius, y=clusterId, z=weightNorm, w=nodeFlags
layout(location = 2) in vec4 aState; // x=focus(0=dim,1=norm,2=neigh,3=sel,4=path), y=recency, z=bridge, w=density
layout(location = 3) in float aPi;

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uBreathAmp;
uniform float uViewportH;
uniform float uGlobalSize;
uniform float uHubScale;
uniform float uFogDensity;
uniform float uCoreGradient;
uniform float uNoPastel;
uniform float uHubHierarchy;
uniform float uCamDist;
uniform float uDepthAtten;
uniform float uLinearOutput;
uniform int uSphereStyle;
uniform int uLensMode;
uniform vec3 uClusterColor[16];
uniform vec3 uClusterCentroid[16];
uniform float uClusterVisible[16];

out vec3 vColor;
out float vFocus;
out float vLod;
out float vFlags;
out float vFog;
out float vCoreHeat;
out float vPointPx;
out float vNearFade;
out float vHubW;
out float vDepthT;
out float vPi;

${LENS_GLSL_FN}

void main() {
  int cid = clamp(int(aMeta.y + 0.5), 0, 15);
  int fl = int(aMeta.w + 0.5);
  bool isHidden = (fl & 2) != 0;
  if (isHidden || (uClusterVisible[cid] < 0.5 && aState.x < 1.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec3(0.0);
    vFocus = 0.0;
    vLod = 2.0;
    vFlags = 0.0;
    vFog = 0.0;
    vCoreHeat = 0.0;
    vPointPx = 0.0;
    vNearFade = 0.0;
    vHubW = 0.0;
    vDepthT = 0.0;
    vPi = 0.0;
    return;
  }

  bool isHub = (fl & 64) != 0;
  // En estilos Vidrio (0), Anillo (3), Mate (4), Agujero Negro (5) y Estelar (6), los hubs se dibujan en pasada instanciada ordenada back-to-front
  if (isHub && (uSphereStyle == 0 || uSphereStyle == 3 || uSphereStyle == 4 || uSphereStyle == 5 || uSphereStyle == 6)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vCoreHeat = 0.0;
    vPointPx = 0.0;
    vNearFade = 0.0;
    vHubW = 0.0;
    vDepthT = 0.0;
    vPi = 0.0;
    return;
  }

  vec3 pos = breathe(aPos, uTime, aMeta.y * 0.9 + aPos.x * 0.02, uBreathAmp);
  vec4 clip = uViewProj * vec4(pos, 1.0);
  if (clip.w <= 0.15) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vColor = vec3(0.0);
    vFocus = 0.0;
    vLod = 2.0;
    vFlags = 0.0;
    vFog = 0.0;
    vCoreHeat = 0.0;
    vPointPx = 0.0;
    vNearFade = 0.0;
    vHubW = 0.0;
    vDepthT = 0.0;
    vPi = 0.0;
    return;
  }
  gl_Position = clip;

  float dist = max(0.25, length(pos - uCamPos));
  vLod = dist < 125.0 ? 0.0 : (dist < 295.0 ? 1.0 : 2.0);
  vFog = exp(-dist * 0.0020 * uFogDensity);
  vNearFade = smoothstep(0.55, 3.8, clip.w);
  vHubW = hubWeightOf(aMeta.x, aMeta.w);
  vDepthT = depthAttenT(dist, uCamDist, uDepthAtten);

  float foc = aState.x;
  float rad = aMeta.x * uGlobalSize * (isHub ? uHubScale : 1.0);
  rad *= (1.0 + 0.22 * uHubHierarchy * vHubW);
  float focusScale = foc > 3.5 ? 1.48 : (foc > 2.5 ? 1.38 : (foc > 1.5 ? 1.15 : 1.0));
  float styleBoost = uSphereStyle == 5 ? 1.38 : (uSphereStyle == 6 ? 1.28 : 1.0);
  float px = (rad * focusScale * styleBoost * uViewportH * 0.92) / max(0.35, clip.w);
  float finalPx = clamp(px, (uSphereStyle == 5 || uSphereStyle == 6) ? 2.8 : 1.6, 54.0);
  gl_PointSize = finalPx;
  vPointPx = finalPx;

  vec3 col = uClusterColor[cid];
  if (uLensMode == 1) col = recencyColor(aState.y);
  else if (uLensMode == 2) col = bridgeColor(aState.z, col);
  else if (uLensMode == 3) col = densityColor(aState.w);
  if (foc > 3.5) col = srgbToLinear(vec3(0.35, 0.96, 1.0));

  float dCore = length(pos - uClusterCentroid[cid]);
  float coreHeat = clamp(max(exp(-(dCore * dCore) / (58.0 * 58.0)), aState.w * 0.92), 0.0, 1.0);
  if (uLensMode == 0 && foc <= 3.5) {
    if (uNoPastel > 0.5) {
      vec3 disp = linearToSrgb(max(col, vec3(0.0)));
      disp = pow(max(vec3(0.001), disp), vec3(mix(1.32, 0.90, coreHeat)));
      col = srgbToLinear(disp);
    }
    col *= mix(1.0, mix(0.48, 1.42, pow(coreHeat, 0.75)), clamp(uCoreGradient, 0.0, 1.0));
  }

  vColor = uLinearOutput > 0.5 ? col : linearToSrgb(max(col, vec3(0.0)));
  vFocus = (uLensMode == 2 && aState.z < 0.05 && foc < 1.5) ? 0.25 : foc;
  vFlags = aMeta.w;
  vCoreHeat = coreHeat;
  vPi = clamp(aPi, 0.0, 1.0);
}
`;

export const POINTS_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec3 vColor;
in float vFocus;
in float vLod;
in float vFlags;
in float vFog;
in float vCoreHeat;
in float vPointPx;
in float vNearFade;
in float vHubW;
in float vDepthT;
in float vPi;

uniform sampler2D uMatCap;
uniform int uSphereStyle;
uniform float uIdleBright;
uniform float uColorInt;
uniform float uOpacity;
uniform float uLodDebug;
uniform float uNoPastel;
uniform float uHubHierarchy;
uniform float uHoloGold;

out vec4 fragColor;

${LENS_GLSL_FN}

void main() {
  if (vNearFade <= 0.005) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  uv.y = -uv.y;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float pxR = 1.8 / max(2.8, vPointPx);
  float aa = 1.0 - smoothstep(min(0.86, max(0.68, 1.0 - pxR * 0.85)), 1.0, r);

  int fl = int(vFlags + 0.5);
  bool isPinned = (fl & 1) != 0;
  bool isBridge = (fl & 16) != 0;
  bool isHub = (fl & 64) != 0;
  bool isFuture = (fl & 128) != 0;

  vec3 baseCol = vColor * uColorInt;
  if (uLodDebug > 0.5) {
    baseCol = vLod < 0.5 ? vec3(0.22, 0.92, 0.52) : (vLod < 1.5 ? vec3(0.98, 0.78, 0.18) : vec3(0.96, 0.28, 0.36));
  }
  baseCol *= (1.0 + 0.35 * uHubHierarchy * vHubW * vHubW);
  if (uHoloGold > 0.5 && (isHub || isBridge)) {
    baseCol = mix(baseCol, baseCol * vec3(0.98, 0.76, 0.28) * 1.18, 0.28 * vHubW);
  }

  float bright = vFocus > 3.5 ? 2.65 : (vFocus > 2.5 ? 2.45 : (vFocus > 1.5 ? 1.75 : (vFocus < 0.5 ? 0.14 : (0.55 + uIdleBright * 1.45))));
  float alpha = (vFocus < 0.5 ? 0.15 : uOpacity) * aa * mix(0.35, 1.0, vFog) * vNearFade;

  float fres = pow(smoothstep(0.62, 0.98, r), 2.2);
  float fresAmt = fres * 0.55 * uHubHierarchy * (0.35 + 0.65 * vHubW);
  float filmAmt = fres * 0.42 * smoothstep(0.18, 0.72, vPi);
  float filmPhase = 6.2831853 * (0.18 + 0.82 * r + 0.35 * vPi);
  vec3 filmCol = 0.5 + 0.5 * cos(filmPhase + vec3(0.0, 2.094, 4.188));

  if (vLod > 1.5 && uLodDebug < 0.5 && uSphereStyle != 5 && uSphereStyle != 6) {
    vec3 c = uSphereStyle == 2 && vFocus < 1.5 ? vec3(0.94) : baseCol;
    c += c * fresAmt;
    c = mix(c, c * filmCol * 1.12, filmAmt);
    c = applyDepthAtten(c, vDepthT);
    fragColor = vec4(c * bright * (1.0 - r2 * 0.65) * mix(0.45, 1.0, vFog), alpha * (isFuture ? 0.55 : 0.92));
    return;
  }

  if (vLod > 0.5 && uSphereStyle != 3 && uSphereStyle != 5 && uSphereStyle != 6) {
    float core = exp(-r2 * 5.8);
    float rim = exp(-r2 * 2.4) * 0.26;
    vec3 c = (uSphereStyle == 2 && vFocus < 1.5 && !isPinned) ? vec3(0.96) : baseCol;
    vec3 coreCol = uNoPastel > 0.5
      ? mix(c * 1.25, c * 1.55 + vec3(0.12), vCoreHeat * 0.5)
      : mix(c, vec3(1.0), 0.42);
    vec3 shaded = (c * rim + coreCol * core) * bright * mix(0.45, 1.0, vFog);
    shaded += shaded * fresAmt;
    shaded = mix(shaded, shaded * filmCol * 1.10, filmAmt);
    shaded = applyDepthAtten(shaded, vDepthT);
    fragColor = vec4(shaded, alpha * clamp(core + rim, 0.0, 1.0) * (isFuture ? 0.55 : 0.96));
    return;
  }

  vec3 outCol = baseCol;
  float outAlpha = alpha;
  if (uSphereStyle == 0) {
    vec2 qOff = isFuture ? vec2(0.5, 0.5) : (isBridge ? vec2(0.0, 0.5) : vec2(0.5, 0.0));
    vec3 mc = texture(uMatCap, qOff + (gl_PointCoord * 0.48 + 0.01)).rgb;
    vec3 specCol = uNoPastel > 0.5 ? mix(baseCol * 1.35, vec3(1.0), 0.22) : mix(baseCol, vec3(1.0), 0.55);
    outCol = (baseCol * (mc.r * 0.85 + mc.b * 1.15) + specCol * mc.g * 0.72) * bright;
    outAlpha *= isFuture ? (0.35 + mc.b * 0.65) : (0.72 + mc.b * 0.28);
  } else if (uSphereStyle == 1) {
    // Núcleo estelar nítido + halo ceñido (en modo no-pastel el centro conserva pigmento profundo, cero blanco pastel)
    float core = exp(-r2 * 8.2);
    float halo = exp(-r2 * 3.1) * 0.30;
    vec3 coreTint = uNoPastel > 0.5
      ? mix(baseCol * 1.35, baseCol * 1.75 + vec3(0.16), vCoreHeat * 0.55)
      : mix(baseCol, vec3(1.0), 0.55);
    outCol = (baseCol * halo + coreTint * core) * bright * 1.18;
    outAlpha *= clamp(core + halo, 0.0, 1.0);
  } else if (uSphereStyle == 2) {
    vec3 starCol = (vFocus > 1.5 || isPinned) ? mix(vec3(1.0), baseCol, 0.68) : vec3(0.95, 0.97, 1.0);
    float core = exp(-r2 * 3.8);
    outCol = starCol * (0.45 + 0.95 * core) * bright;
    outAlpha *= (0.35 + 0.65 * core);
  } else if (uSphereStyle == 3) {
    float ring = exp(-pow((r - 0.72) / 0.16, 2.0));
    float innerDot = exp(-r2 * 14.0) * (isFuture ? 0.0 : 0.45);
    outCol = (baseCol * ring * 1.35 + vec3(0.95) * innerDot) * bright;
    outAlpha *= clamp(ring + innerDot + 0.08, 0.0, 1.0);
  } else if (uSphereStyle == 5) {
    // Agujero Negro con ancho analítico por píxel (cero parpadeo sub-píxel al orbitar o hacer zoom)
    float hSpan = max(0.11, pxR * 0.65);
    float horizon = 1.0 - smoothstep(0.60 - hSpan * 0.45, 0.60 + hSpan * 0.55, r);
    float ringSigma = max(0.095, pxR * 0.72);
    float photonRing = exp(-pow((r - 0.75) / ringSigma, 2.0));
    float outerLens = exp(-pow((r - 0.87) / max(0.13, pxR * 0.90), 2.0)) * 0.24;
    float rimPow = (photonRing * 1.42 + outerLens) * bright * (0.85 + 0.45 * vCoreHeat);
    rimPow *= (1.0 + 0.30 * uHubHierarchy * vHubW);
    outCol = mix(baseCol * rimPow, vec3(0.001, 0.001, 0.002), horizon);
    float ringAlpha = clamp((photonRing * 0.96 + outerLens) * aa, 0.0, 1.0);
    outAlpha = max(horizon * (isFuture ? 0.74 : 0.99), ringAlpha) * vNearFade;
    if (vFocus < 0.5) outAlpha *= 0.30;
  } else if (uSphereStyle == 6) {
    // Estelar Galáctico: núcleo puntual incandescente + fotosfera cuerpo negro + destello óptico de difracción
    float core = exp(-r2 * max(7.0, 16.5 - pxR * 10.0));
    float photo = exp(-r2 * 4.8) * 0.58;
    float dust = exp(-r2 * 1.8) * 0.16;
    float glintScale = smoothstep(0.32, 0.92, vCoreHeat + (vFocus > 1.5 ? 0.45 : 0.0)) * smoothstep(3.5, 9.0, vPointPx);
    float spW = max(7.0, 16.0 / (1.0 + pxR * 3.5));
    float glint = (exp(-abs(uv.y) * spW) * exp(-abs(uv.x) * 3.6) + exp(-abs(uv.x) * spW) * exp(-abs(uv.y) * 3.6)) * 0.42 * glintScale;
    vec3 starCore = mix(baseCol * 1.35, vec3(1.0, 0.96, 0.86), 0.76);
    vec3 starBody = baseCol * (photo + dust + glint * 0.85) + starCore * (core * 1.35 + glint * 0.45);
    outCol = starBody * bright * 1.15;
    outAlpha = clamp((core + photo + dust + glint) * aa, 0.0, 1.0) * (vFocus < 0.5 ? 0.18 : uOpacity) * vNearFade * (isFuture ? 0.62 : 1.0);
  } else {
    float nz = sqrt(max(0.0, 1.0 - r2));
    outCol = baseCol * (0.78 + 0.22 * nz) * bright * 0.88;
  }

  if (uSphereStyle == 5) {
    if (r > 0.66) outCol += outCol * fresAmt;
  } else {
    outCol += outCol * fresAmt;
  }
  outCol = mix(outCol, outCol * filmCol * 1.10, filmAmt * (uSphereStyle == 5 ? 0.35 : 1.0));
  outCol *= mix(0.45, 1.0, vFog);
  outCol = applyDepthAtten(outCol, vDepthT);
  if (vFocus < 0.5) {
    float lumaBg = dot(outCol, vec3(0.2126, 0.7152, 0.0722));
    outCol = mix(vec3(lumaBg), outCol, 0.26) * 0.70;
    outAlpha *= 0.78;
  }
  if (isPinned) {
    float pinRing = smoothstep(0.70, 0.84, r) * (1.0 - smoothstep(0.88, 0.99, r));
    outCol = mix(outCol, vec3(1.0, 0.84, 0.28) * 1.4, pinRing);
    outAlpha = max(outAlpha, pinRing * 0.95);
  }
  fragColor = vec4(outCol, clamp(outAlpha, 0.0, 1.0));
}
`;

export const HUB_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aPos;
layout(location = 2) in vec4 aMeta;  // x=radius, y=clusterId, z=auxFlags, w=nodeFlags
layout(location = 3) in vec4 aState; // x=focus, y=recency, z=bridge, w=density
layout(location = 4) in float aPi;

uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uBreathAmp;
uniform float uGlobalSize;
uniform float uHubScale;
uniform float uFogDensity;
uniform float uInjectPulse;
uniform float uHubHierarchy;
uniform float uCamDist;
uniform float uDepthAtten;
uniform float uLinearOutput;
uniform int uSphereStyle;
uniform int uLensMode;
uniform vec3 uClusterColor[16];
uniform float uClusterVisible[16];

out vec2 vUv;
out vec3 vColor;
out float vFocus;
out float vFlags;
out float vLod;
out float vFog;
out float vPulse;
out float vNearFade;
out float vHubW;
out float vDepthT;
out float vPi;

${LENS_GLSL_FN}

void main() {
  int cid = clamp(int(aMeta.y + 0.5), 0, 15);
  int fl = int(aMeta.w + 0.5);
  bool isHidden = (fl & 2) != 0;
  if (isHidden || (uClusterVisible[cid] < 0.5 && aState.x < 1.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vNearFade = 0.0;
    vHubW = 0.0;
    vDepthT = 0.0;
    vPi = 0.0;
    return;
  }

  vec3 worldPos = breathe(aPos, uTime, aMeta.y * 0.9 + aPos.x * 0.02, uBreathAmp);
  vec4 viewPos = uView * vec4(worldPos, 1.0);
  if (viewPos.z > -0.25) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vNearFade = 0.0;
    vHubW = 0.0;
    vDepthT = 0.0;
    vPi = 0.0;
    return;
  }

  float dist = max(0.25, length(worldPos - uCamPos));
  vLod = dist < 125.0 ? 0.0 : (dist < 295.0 ? 1.0 : 2.0);
  vFog = exp(-dist * 0.0018 * uFogDensity);
  vNearFade = smoothstep(0.65, 4.8, -viewPos.z);
  vHubW = hubWeightOf(aMeta.x, aMeta.w);
  vDepthT = depthAttenT(dist, uCamDist, uDepthAtten);

  int aux = int(aMeta.z + 0.5);
  float pulse = ((aux & 2) != 0) ? uInjectPulse : 0.0;

  float foc = aState.x;
  float focusScale = foc > 3.5 ? 1.42 : (foc > 2.5 ? 1.32 : (foc > 1.5 ? 1.12 : 1.0));
  float styleScale = uSphereStyle == 5 ? 1.28 : (uSphereStyle == 6 ? 1.85 : 1.0);
  float rad = aMeta.x * uGlobalSize * uHubScale * focusScale * styleScale * (0.95 + pulse * 0.55);
  rad *= (1.0 + 0.22 * uHubHierarchy * vHubW);

  viewPos.xy += aCorner * rad;
  gl_Position = uProj * viewPos;

  vec3 col = uClusterColor[cid];
  if (uLensMode == 1) col = recencyColor(aState.y);
  else if (uLensMode == 2) col = bridgeColor(aState.z, col);
  else if (uLensMode == 3) col = densityColor(aState.w);
  if (foc > 3.5) col = srgbToLinear(vec3(0.35, 0.96, 1.0));

  vUv = aCorner;
  vColor = uLinearOutput > 0.5 ? col : linearToSrgb(max(col, vec3(0.0)));
  vFocus = (uLensMode == 2 && aState.z < 0.05 && foc < 1.5) ? 0.25 : foc;
  vFlags = aMeta.w;
  vPulse = pulse;
  vPi = clamp(aPi, 0.0, 1.0);
}
`;

export const HUB_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in vec3 vColor;
in float vFocus;
in float vFlags;
in float vLod;
in float vFog;
in float vPulse;
in float vNearFade;
in float vHubW;
in float vDepthT;
in float vPi;

uniform sampler2D uMatCap;
uniform int uSphereStyle;
uniform float uIdleBright;
uniform float uColorInt;
uniform float uOpacity;
uniform float uLodDebug;
uniform float uHubHierarchy;
uniform float uHoloGold;

out vec4 fragColor;

${LENS_GLSL_FN}

void main() {
  if (vNearFade <= 0.005) discard;
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float fw = max(0.015, fwidth(r) * 1.35);
  float aa = 1.0 - smoothstep(max(0.75, 1.0 - fw), 1.0, r);
  int fl = int(vFlags + 0.5);
  bool isPinned = (fl & 1) != 0;
  bool isBridge = (fl & 16) != 0;
  bool isHub = (fl & 64) != 0;

  vec3 baseCol = vColor * uColorInt;
  if (uLodDebug > 0.5) {
    baseCol = vLod < 0.5 ? vec3(0.22, 0.92, 0.52) : (vLod < 1.5 ? vec3(0.98, 0.78, 0.18) : vec3(0.96, 0.28, 0.36));
  }
  baseCol *= (1.0 + 0.35 * uHubHierarchy * vHubW * vHubW);
  if (uHoloGold > 0.5 && (isHub || isBridge)) {
    baseCol = mix(baseCol, baseCol * vec3(0.98, 0.76, 0.28) * 1.18, 0.28 * vHubW);
  }

  float bright = vFocus > 3.5 ? 2.55 : (vFocus > 2.5 ? 2.35 : (vFocus > 1.5 ? 1.68 : (vFocus < 0.5 ? 0.18 : (0.58 + uIdleBright * 1.35))));
  vec3 outCol;
  float outAlpha = (vFocus < 0.5 ? 0.40 : max(0.86, uOpacity)) * aa * vNearFade;

  if (uSphereStyle == 0) {
    vec2 mUv = vec2((vUv.x * 0.5 + 0.5) * 0.48 + 0.01, (0.5 - vUv.y * 0.5) * 0.48 + 0.01);
    vec3 mc = texture(uMatCap, mUv).rgb;
    vec3 darkGlass = vec3(0.015, 0.02, 0.035) + baseCol * mc.r * 0.55;
    vec3 coreGlow = mix(baseCol, vec3(1.0), 0.45) * mc.g * 0.85;
    vec3 rimGlow = baseCol * mc.b * 1.38;
    outCol = darkGlass + (coreGlow + rimGlow) * bright;
  } else if (uSphereStyle == 3) {
    float ring = exp(-pow((r - 0.76) / max(0.13, fw), 2.0));
    float core = exp(-r2 * 8.0) * 0.5;
    outCol = vec3(0.01, 0.015, 0.025) + (baseCol * ring * 1.45 + mix(baseCol, vec3(1.0), 0.5) * core) * bright;
  } else if (uSphereStyle == 5) {
    // Super-Agujero Negro ordenado back-to-front (cero mordidas de Z-buffer ni parpadeo sub-píxel)
    float hSpan = max(0.09, fw * 0.85);
    float horizon = 1.0 - smoothstep(0.66 - hSpan * 0.45, 0.66 + hSpan * 0.55, r);
    float innerEinstein = exp(-pow((r - 0.70) / max(0.038, fw * 0.65), 2.0)) * 0.78;
    float photonRing = exp(-pow((r - 0.78) / max(0.075, fw * 0.85), 2.0)) * 1.58;
    float accretion = exp(-pow((r - 0.89) / max(0.11, fw * 1.05), 2.0)) * 0.34;
    float photonBoost = 1.0 + 0.30 * uHubHierarchy * vHubW;
    vec3 rimCol = baseCol * (innerEinstein + photonRing * photonBoost + accretion) * bright;
    outCol = mix(rimCol, vec3(0.001, 0.001, 0.002), horizon);
    outAlpha = max(horizon * 0.995, clamp((photonRing + accretion) * aa, 0.0, 1.0)) * vNearFade;
    if (vFocus < 0.5) outAlpha *= 0.35;
  } else if (uSphereStyle == 6) {
    // Estrella Gigante / Pulsar (estilo óptico JWST con 6 rayos de difracción y núcleo incandescente)
    float core = exp(-r2 * 30.0);
    float photo = exp(-r2 * 10.5) * 0.82;
    float nebula = exp(-r2 * 2.6) * 0.24;

    // Rayos de difracción principales rotados 15° + secundarios a 60° (espejo hexagonal JWST)
    vec2 p1 = vec2(vUv.x * 0.9659 - vUv.y * 0.2588, vUv.x * 0.2588 + vUv.y * 0.9659);
    float taper1 = smoothstep(0.98, 0.08, r);
    float rayH = exp(-abs(p1.y) * max(16.0, 34.0 / (1.0 + fw * 8.0))) * exp(-abs(p1.x) * 2.3) * taper1;
    float rayV = exp(-abs(p1.x) * max(16.0, 34.0 / (1.0 + fw * 8.0))) * exp(-abs(p1.y) * 2.3) * taper1;

    vec2 p2 = vec2(p1.x * 0.5 - p1.y * 0.8660, p1.x * 0.8660 + p1.y * 0.5);
    float rayD1 = exp(-abs(p2.y) * max(20.0, 42.0 / (1.0 + fw * 8.0))) * exp(-abs(p2.x) * 3.8) * 0.45 * taper1;
    float rayD2 = exp(-abs(p2.x) * max(20.0, 42.0 / (1.0 + fw * 8.0))) * exp(-abs(p2.y) * 3.8) * 0.36 * taper1;
    float spikes = rayH + rayV + rayD1 + rayD2;

    vec3 hotCore = mix(baseCol * 1.4, vec3(1.0, 0.97, 0.88), 0.82);
    vec3 spikeTint = mix(baseCol * 1.25, vec3(1.0, 0.95, 0.84), 0.38);
    outCol = (hotCore * core * 1.85 + baseCol * (photo * 1.15 + nebula) + spikeTint * spikes * 0.92) * bright;
    outAlpha = clamp((core + photo + nebula + spikes * 0.88) * aa, 0.0, 1.0) * (vFocus < 0.5 ? 0.24 : max(0.88, uOpacity)) * vNearFade;
  } else {
    float nz = sqrt(max(0.0, 1.0 - r2));
    outCol = baseCol * (0.68 + 0.32 * nz) * bright * 0.92;
  }

  if (vPulse > 0.01) {
    outCol += vec3(0.35, 0.92, 1.0) * vPulse * exp(-r2 * 2.4);
  }

  float fres = pow(smoothstep(0.62, 0.98, r), 2.2);
  float fresAmt = fres * 0.55 * uHubHierarchy * (0.35 + 0.65 * vHubW);
  if (uSphereStyle == 5) {
    if (r > 0.66) outCol += outCol * fresAmt;
  } else {
    outCol += outCol * fresAmt;
  }
  float filmAmt = fres * 0.38 * smoothstep(0.18, 0.72, vPi);
  float filmPhase = 6.2831853 * (0.16 + 0.84 * r + 0.32 * vPi);
  vec3 filmCol = 0.5 + 0.5 * cos(filmPhase + vec3(0.0, 2.094, 4.188));
  outCol = mix(outCol, outCol * filmCol * 1.10, filmAmt * (uSphereStyle == 5 ? 0.30 : 1.0));

  outCol *= mix(0.45, 1.0, vFog);
  outCol = applyDepthAtten(outCol, vDepthT);
  if (vFocus < 0.5) {
    float lumaBg = dot(outCol, vec3(0.2126, 0.7152, 0.0722));
    outCol = mix(vec3(lumaBg), outCol, 0.26) * 0.70;
    outAlpha *= 0.78;
  }
  if (isPinned) {
    float pinRing = smoothstep(0.76, 0.88, r) * (1.0 - smoothstep(0.92, 1.0, r));
    outCol = mix(outCol, vec3(1.0, 0.84, 0.28) * 1.4, pinRing);
  }
  fragColor = vec4(outCol, outAlpha);
}
`;

export const WIRE_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
uniform vec3 uCenter;
uniform float uRadius;
void main() {
  gl_Position = uViewProj * vec4(uCenter + aPos * uRadius, 1.0);
}
`;

export const WIRE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.040, 0.508, 0.960, 0.34);
}
`;

export const RING_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in float aAngle;
layout(location = 3) in float aAlpha;
uniform mat4 uViewProj;
uniform float uLinearOutput;
out vec3 vColor;
out float vAngle;
out float vAlpha;
void main() {
  vColor = aColor;
  vAngle = aAngle;
  vAlpha = aAlpha;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

export const RING_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec3 vColor;
in float vAngle;
in float vAlpha;
uniform float uLinearOutput;
out vec4 fragColor;
vec3 linearToSrgb(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  vec3 lo = 12.92 * x;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(x, vec3(0.0031308))));
}
void main() {
  float reticle = 0.75 + 0.25 * sin(vAngle * 24.0);
  float alpha = vAlpha * reticle;
  if (alpha <= 0.002) discard;
  vec3 col = uLinearOutput > 0.5 ? vColor : linearToSrgb(vColor);
  fragColor = vec4(col, alpha);
}
`;

export const BLOOM_BRIGHT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdrTex;
uniform float uBloomThreshold;
out vec4 fragColor;
void main() {
  vec3 hdr = max(vec3(0.0), texture(uHdrTex, vUv).rgb);
  float luma = dot(hdr, vec3(0.2126, 0.7152, 0.0722));
  float w = smoothstep(uBloomThreshold, uBloomThreshold + 0.25, luma);
  fragColor = vec4(hdr * w, 1.0);
}
`;

export const BLOOM_BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrcTex;
uniform vec2 uDirection;
out vec4 fragColor;
void main() {
  vec3 acc = texture(uSrcTex, vUv).rgb * 0.227027;
  acc += texture(uSrcTex, vUv + uDirection * 1.0).rgb * 0.1945946;
  acc += texture(uSrcTex, vUv - uDirection * 1.0).rgb * 0.1945946;
  acc += texture(uSrcTex, vUv + uDirection * 2.0).rgb * 0.1216216;
  acc += texture(uSrcTex, vUv - uDirection * 2.0).rgb * 0.1216216;
  acc += texture(uSrcTex, vUv + uDirection * 3.0).rgb * 0.054054;
  acc += texture(uSrcTex, vUv - uDirection * 3.0).rgb * 0.054054;
  acc += texture(uSrcTex, vUv + uDirection * 4.0).rgb * 0.016216;
  acc += texture(uSrcTex, vUv - uDirection * 4.0).rgb * 0.016216;
  fragColor = vec4(acc, 1.0);
}
`;

export const BLOOM_KARIS_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdrTex;
uniform vec2 uTexel;
uniform float uBloomThreshold;
out vec4 fragColor;

float lumaOf(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 karis(vec3 c) {
  return c / (1.0 + lumaOf(c));
}

void main() {
  vec2 t = uTexel;
  vec3 a = texture(uHdrTex, vUv + vec2(-2.0, -2.0) * t).rgb;
  vec3 b = texture(uHdrTex, vUv + vec2( 0.0, -2.0) * t).rgb;
  vec3 c = texture(uHdrTex, vUv + vec2( 2.0, -2.0) * t).rgb;
  vec3 d = texture(uHdrTex, vUv + vec2(-2.0,  0.0) * t).rgb;
  vec3 e = texture(uHdrTex, vUv).rgb;
  vec3 f = texture(uHdrTex, vUv + vec2( 2.0,  0.0) * t).rgb;
  vec3 g = texture(uHdrTex, vUv + vec2(-2.0,  2.0) * t).rgb;
  vec3 h = texture(uHdrTex, vUv + vec2( 0.0,  2.0) * t).rgb;
  vec3 i = texture(uHdrTex, vUv + vec2( 2.0,  2.0) * t).rgb;
  vec3 j = texture(uHdrTex, vUv + vec2(-1.0, -1.0) * t).rgb;
  vec3 k = texture(uHdrTex, vUv + vec2( 1.0, -1.0) * t).rgb;
  vec3 l = texture(uHdrTex, vUv + vec2(-1.0,  1.0) * t).rgb;
  vec3 m = texture(uHdrTex, vUv + vec2( 1.0,  1.0) * t).rgb;

  vec3 g0 = (karis(a) + karis(b) + karis(d) + karis(e)) * 0.25;
  vec3 g1 = (karis(b) + karis(c) + karis(e) + karis(f)) * 0.25;
  vec3 g2 = (karis(d) + karis(e) + karis(g) + karis(h)) * 0.25;
  vec3 g3 = (karis(e) + karis(f) + karis(h) + karis(i)) * 0.25;
  vec3 g4 = (karis(j) + karis(k) + karis(l) + karis(m)) * 0.25;
  vec3 acc = (g0 + g1 + g2 + g3) * 0.125 + g4 * 0.5;
  acc = acc / max(vec3(0.0001), vec3(1.0) - acc);

  float luma = lumaOf(acc);
  float w = smoothstep(uBloomThreshold, uBloomThreshold + 0.25, luma);
  fragColor = vec4(max(acc, vec3(0.0)) * w, 1.0);
}
`;

export const BLOOM_KAWASE_DOWN_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrcTex;
uniform vec2 uTexel;
out vec4 fragColor;
void main() {
  vec2 t = uTexel;
  vec3 acc = texture(uSrcTex, vUv).rgb * 4.0;
  acc += texture(uSrcTex, vUv + vec2(-1.0, -1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2( 1.0, -1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2(-1.0,  1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2( 1.0,  1.0) * t).rgb;
  fragColor = vec4(acc * 0.125, 1.0);
}
`;

export const BLOOM_KAWASE_UP_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrcTex;
uniform sampler2D uPrevTex;
uniform vec2 uTexel;
uniform float uRadius;
out vec4 fragColor;
void main() {
  vec2 t = uTexel * max(0.5, uRadius);
  vec3 acc = texture(uSrcTex, vUv + vec2(-1.0, -1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2( 1.0, -1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2(-1.0,  1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2( 1.0,  1.0) * t).rgb;
  acc += texture(uSrcTex, vUv + vec2(-2.0,  0.0) * t).rgb * 2.0;
  acc += texture(uSrcTex, vUv + vec2( 2.0,  0.0) * t).rgb * 2.0;
  acc += texture(uSrcTex, vUv + vec2( 0.0, -2.0) * t).rgb * 2.0;
  acc += texture(uSrcTex, vUv + vec2( 0.0,  2.0) * t).rgb * 2.0;
  acc *= 1.0 / 12.0;
  vec3 prev = texture(uPrevTex, vUv).rgb;
  fragColor = vec4(prev + acc, 1.0);
}
`;

export const TONEMAP_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  // Triángulo fullscreen sin VBO (gl_VertexID = 0, 1, 2)
  float x = (gl_VertexID == 1) ? 3.0 : -1.0;
  float y = (gl_VertexID == 2) ? 3.0 : -1.0;
  vUv = vec2(x, y) * 0.5 + 0.5;
  gl_Position = vec4(x, y, 0.0, 1.0);
}
`;

export const TONEMAP_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdrTex;
uniform sampler2D uBloomTex;
uniform float uCoreSoften;
uniform float uHdrGain;
uniform float uNoPastel;
uniform float uBloom;
uniform float uToneMapper;
uniform float uAmbientVoid;
out vec4 fragColor;

vec3 linearToSrgb(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  vec3 lo = 12.92 * x;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(x, vec3(0.0031308))));
}

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec3 peakToneMap(vec3 hdr, float gain, float coreSoften, float noPastel) {
  float peak = max(hdr.r, max(hdr.g, hdr.b));
  if (peak <= 0.0001) return hdr;
  float x = peak * gain;
  float soft = x / (1.0 + pow(x, 0.86) * max(0.05, coreSoften));
  float logDetail = log(1.0 + x * 0.55) / (log(1.0 + x * 0.55) + 1.55);
  float outPeak = clamp(mix(soft, logDetail, 0.32 * smoothstep(0.75, 5.5, x)), 0.0, 0.985);
  vec3 pureHue = hdr / peak;
  if (noPastel > 0.5) {
    pureHue = pow(max(vec3(0.0001), pureHue), vec3(1.16));
    float pMax = max(pureHue.r, max(pureHue.g, pureHue.b));
    if (pMax > 0.0001) pureHue /= pMax;
  }
  float pearl = noPastel > 0.5 ? 0.0 : smoothstep(3.2, 18.0, x) * 0.14;
  return mix(pureHue, vec3(1.0), pearl) * outPeak;
}

float agxContrast(float x) {
  float x2 = x * x;
  float x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

vec3 agxPunchy(vec3 hdr, float exposure) {
  vec3 c = max(hdr, vec3(0.0)) * exposure;
  vec3 inset = vec3(
    0.842479062253094 * c.r + 0.0784335999999992 * c.g + 0.0792237451477643 * c.b,
    0.0423282422610123 * c.r + 0.878468636469772 * c.g + 0.0791661274605434 * c.b,
    0.0423756549057051 * c.r + 0.0784336 * c.g + 0.879142973793104 * c.b
  );
  vec3 logv = clamp((log2(max(inset, vec3(1e-10))) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 mapped = vec3(agxContrast(logv.r), agxContrast(logv.g), agxContrast(logv.b));
  vec3 outc = vec3(
    1.19687900512017 * mapped.r - 0.0980208811401368 * mapped.g - 0.0990297440797205 * mapped.b,
    -0.0528968517574562 * mapped.r + 1.15190312990417 * mapped.g - 0.0989611768448433 * mapped.b,
    -0.0529716355144438 * mapped.r - 0.0980434501171241 * mapped.g + 1.15107367264116 * mapped.b
  );
  float luma = dot(outc, vec3(0.2126, 0.7152, 0.0722));
  return max(vec3(0.0), vec3(luma) + (outc - vec3(luma)) * 1.28);
}

void main() {
  vec3 hdr = max(vec3(0.0), texture(uHdrTex, vUv).rgb);
  if (uBloom > 0.0001) {
    hdr += max(vec3(0.0), texture(uBloomTex, vUv).rgb) * uBloom * 0.78;
  }

  vec3 mapped = uToneMapper > 0.5
    ? agxPunchy(hdr, uHdrGain)
    : peakToneMap(hdr, uHdrGain, uCoreSoften, uNoPastel);

  vec3 srgb = linearToSrgb(mapped);
  vec2 ndc = vUv * 2.0 - 1.0;
  float radial = length(ndc);
  float vignette = 1.0 - 0.08 * smoothstep(0.42, 1.18, radial);
  float voidCore = 1.0 - smoothstep(0.12, 1.18, radial);
  srgb += vec3(0.006, 0.011, 0.022) * uAmbientVoid * voidCore;
  srgb *= vignette;
  float n1 = ign(gl_FragCoord.xy);
  float n2 = ign(gl_FragCoord.xy + vec2(19.19, 47.47));
  float dither = (n1 + n2 - 1.0) * (0.5 / 255.0);
  float grain = (ign(gl_FragCoord.xy + vec2(7.13, 3.71)) - 0.5) * (1.6 / 255.0);
  srgb = clamp(srgb + vec3(dither + grain), 0.0, 1.0);
  fragColor = vec4(srgb, 1.0);
}
`;
