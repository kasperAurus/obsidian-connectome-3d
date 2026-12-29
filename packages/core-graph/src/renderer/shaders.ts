/**
 * Shaders WebGL2 (GLSL 300 es) unificados v4 + v5:
 * - Fibras Bézier cuadráticas instanciadas (16 segmentos / 17 vértices) con HEB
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

export const EDGE_BEZIER_SEGMENTS = 16;
export const EDGE_BEZIER_VERTS = EDGE_BEZIER_SEGMENTS + 1;

const LENS_GLSL_FN = `
vec3 recencyColor(float r) {
  vec3 cold = vec3(0.24, 0.22, 0.72);
  vec3 mid  = vec3(0.18, 0.72, 0.86);
  vec3 warm = vec3(1.00, 0.64, 0.16);
  vec3 hot  = vec3(1.00, 0.96, 0.84);
  if (r < 0.45) return mix(cold, mid, r / 0.45);
  if (r < 0.82) return mix(mid, warm, (r - 0.45) / 0.37);
  return mix(warm, hot, (r - 0.82) / 0.18);
}

vec3 densityColor(float d) {
  vec3 seed = vec3(0.24, 0.56, 0.74);
  vec3 body = vec3(0.20, 0.84, 0.62);
  vec3 moc  = vec3(0.98, 0.78, 0.24);
  if (d < 0.5) return mix(seed, body, d * 2.0);
  return mix(body, moc, (d - 0.5) * 2.0);
}

vec3 bridgeColor(float b, vec3 topicCol) {
  vec3 dimCol = vec3(0.16, 0.20, 0.28);
  vec3 hiCol  = mix(topicCol, vec3(1.0, 0.88, 0.38), 0.55);
  return mix(dimCol, hiCol, smoothstep(0.05, 0.65, b));
}

vec3 breathe(vec3 p, float t, float phase, float amp) {
  if (amp <= 0.0001) return p;
  float s = sin(t * 0.72 + phase) * amp;
  return p + vec3(s * 0.4, s, -s * 0.35);
}

vec3 reinhardTone(vec3 c, float exposure) {
  vec3 x = max(c, vec3(0.0)) * max(exposure, 0.05);
  return x / (vec3(1.0) + x);
}

vec3 acesTone(vec3 x) {
  vec3 v = max(x, vec3(0.0));
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0.0, 1.0);
}

vec3 hdrMap(vec3 c, float exposure) {
  vec3 mapped = mix(reinhardTone(c, exposure), acesTone(c * exposure), 0.42);
  float energy = mapped.r + mapped.g + mapped.b;
  if (energy > 1.08) mapped *= 1.08 / energy;
  return mapped;
}

vec3 coreToThread(vec3 threadCol, float t) {
  float endpoint = max(1.0 - t, t);
  vec3 coreCol = mix(threadCol, vec3(1.0), 0.18) * 1.06;
  return mix(threadCol, coreCol, endpoint * 0.72);
}
`;

const HDR_GLSL_FN = `
vec3 reinhardTone(vec3 c, float exposure) {
  vec3 x = max(c, vec3(0.0)) * max(exposure, 0.05);
  return x / (vec3(1.0) + x);
}

vec3 acesTone(vec3 x) {
  vec3 v = max(x, vec3(0.0));
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0.0, 1.0);
}

vec3 hdrMap(vec3 c, float exposure) {
  vec3 mapped = mix(reinhardTone(c, exposure), acesTone(c * exposure), 0.42);
  float energy = mapped.r + mapped.g + mapped.b;
  if (energy > 1.08) mapped *= 1.08 / energy;
  return mapped;
}
`;

export const EDGE_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in float aT;
layout(location = 1) in vec3 aP0;
layout(location = 2) in vec3 aP1;
layout(location = 3) in vec3 aPc;
layout(location = 4) in vec4 aMeta;   // x=weight, y=srcCluster, z=dstCluster, w=edgeKindFlags
layout(location = 5) in vec4 aState;  // x=focus(0=dim,1=norm,2=focus,3=path), y=dirMode(0=norm,1=in,2=out,3=bi,4=pathFwd,5=pathRev), z=srcRec, w=dstRec
layout(location = 6) in vec4 aLens;   // x=srcBridge, y=dstBridge, z=srcDens, w=dstDens

uniform mat4 uViewProj;
uniform vec3 uCamPos;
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
uniform int uLensMode;
uniform int uVisualTheme;
uniform float uHdrExposure;
uniform vec3 uClusterColor[16];
uniform float uClusterVisible[16];

out vec3 vColor;
out float vAlpha;
out float vT;
out float vIsFuture;
out float vPulseDir;

${LENS_GLSL_FN}

void main() {
  int c0 = clamp(int(aMeta.y + 0.5), 0, 15);
  int c1 = clamp(int(aMeta.z + 0.5), 0, 15);
  float en = uClusterVisible[c0] * uClusterVisible[c1];
  float w = aMeta.x;
  int fl = int(aMeta.w + 0.5);
  bool isFut = (fl & 32) != 0;
  float foc = aState.x;
  int dirMode = int(aState.y + 0.5);

  if (en < 0.5 || (!isFut && w < uMinWeight && foc < 1.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    vColor = vec3(0.0);
    vT = 0.0;
    vIsFuture = 0.0;
    vPulseDir = 0.0;
    return;
  }

  vec3 p0 = breathe(aP0, uTime, aMeta.y * 0.9 + aP0.x * 0.02, uBreathAmp);
  vec3 p1 = breathe(aP1, uTime, aMeta.z * 0.9 + aP1.x * 0.02, uBreathAmp);
  vec3 mid = (p0 + p1) * 0.5;
  vec3 ctrl = mix(mid, aPc, clamp(uCurvature, 0.0, 1.4));

  float it = 1.0 - aT;
  vec3 pos = it * it * p0 + 2.0 * it * aT * ctrl + aT * aT * p1;

  gl_Position = uViewProj * vec4(pos, 1.0);
  float camDist = length(pos - uCamPos);
  float fog = exp(-camDist * 0.0022 * uFogDensity);

  vec3 col0 = uClusterColor[c0];
  vec3 col1 = uClusterColor[c1];
  vec3 baseCol = coreToThread(mix(col0, col1, aT), aT);
  float lensAlphaScale = 1.0;

  if (uLensMode == 1) {
    baseCol = mix(recencyColor(aState.z), recencyColor(aState.w), aT);
  } else if (uLensMode == 2) {
    bool isCross = c0 != c1 && !isFut;
    baseCol = isCross ? mix(col0, col1, aT) * 1.25 : vec3(0.14, 0.18, 0.24);
    lensAlphaScale = isCross ? 1.85 : 0.16;
  } else if (uLensMode == 3) {
    baseCol = mix(densityColor(aLens.z), densityColor(aLens.w), aT);
  } else if (uLensMode == 4) {
    baseCol = mix(col0, col1, aT);
  }

  vPulseDir = 0.0;
  if (dirMode == 1) {
    baseCol = vec3(0.13, 0.83, 0.93); // Entrante (cian)
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 2) {
    baseCol = vec3(0.96, 0.62, 0.07); // Saliente (ámbar)
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 3) {
    baseCol = vec3(0.76, 0.52, 0.99); // Bidireccional (violeta)
    if (uPulses > 0.5) vPulseDir = 1.0;
  } else if (dirMode == 4 || dirMode == 5) {
    baseCol = mix(vec3(0.18, 0.90, 1.0), vec3(1.0, 0.82, 0.28), dirMode == 4 ? aT : (1.0 - aT));
    vPulseDir = dirMode == 4 ? 2.0 : -2.0;
  } else {
    float luma = dot(baseCol, vec3(0.299, 0.587, 0.114));
    float satMix = mix(0.28, 1.0, smoothstep(0.08, 0.85, w));
    baseCol = mix(vec3(luma), baseCol, satMix) * uColorInt;
    if (uPulses > 0.5 && foc > 1.5) vPulseDir = 1.0;
  }

  float focusBoost = foc > 2.5 ? 2.65 : (foc > 1.5 ? 2.30 : (foc < 0.5 ? 0.10 : uIdleBright * 2.15));
  float alphaBase = isFut
    ? (0.16 * (foc > 1.5 ? 2.8 : (foc < 0.5 ? 0.10 : 1.0)))
    : ((0.06 + w * 0.24) * uOpacity * lensAlphaScale * (foc > 2.5 ? 3.8 : (foc > 1.5 ? 2.8 : (foc < 0.5 ? 0.07 : 1.0))));

  vec3 finalCol = baseCol * focusBoost;
  if (uVisualTheme == 3) {
    finalCol *= 1.08;
    alphaBase *= 1.12;
  }
  if (uAdditiveMode > 0.5) {
    float energy = finalCol.r + finalCol.g + finalCol.b;
    if (energy > 0.92) finalCol *= 0.92 / energy;
    alphaBase *= 0.60;
  }

  vColor = finalCol;
  vAlpha = clamp(alphaBase * mix(0.32, 1.0, fog), 0.0, 0.98);
  vT = aT;
  vIsFuture = isFut ? 1.0 : 0.0;
}
`;

export const EDGE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec3 vColor;
in float vAlpha;
in float vT;
in float vIsFuture;
in float vPulseDir;

uniform float uTime;
uniform float uHdrExposure;
out vec4 fragColor;

${HDR_GLSL_FN}

void main() {
  if (vAlpha <= 0.004) discard;
  float alpha = vAlpha;
  vec3 col = vColor;

  if (vIsFuture > 0.5) {
    float dash = smoothstep(0.32, 0.50, fract(vT * 16.0));
    alpha *= (0.28 + 0.72 * dash);
  }

  if (abs(vPulseDir) > 0.5) {
    float speed = abs(vPulseDir) > 1.5 ? 0.85 : 0.55;
    float head = vPulseDir > 0.0 ? fract(uTime * speed) : (1.0 - fract(uTime * speed));
    float d = abs(vT - head);
    float spark = exp(-d * d * (abs(vPulseDir) > 1.5 ? 85.0 : 115.0));
    col += vec3(0.65, 0.92, 1.0) * spark * (abs(vPulseDir) > 1.5 ? 1.55 : 1.05);
    alpha = min(1.0, alpha + spark * 0.65);
  }

  col = hdrMap(col, uHdrExposure);
  fragColor = vec4(col, alpha);
}
`;

export const POINTS_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aMeta;  // x=radius, y=clusterId, z=weightNorm, w=nodeFlags
layout(location = 2) in vec4 aState; // x=focus(0=dim,1=norm,2=neigh,3=sel,4=path), y=recency, z=bridge, w=density

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uBreathAmp;
uniform float uViewportH;
uniform float uGlobalSize;
uniform float uHubScale;
uniform float uFogDensity;
uniform int uSphereStyle;
uniform int uLensMode;
uniform int uVisualTheme;
uniform vec3 uClusterColor[16];
uniform float uClusterVisible[16];

out vec3 vColor;
out float vFocus;
out float vLod;
out float vFlags;
out float vFog;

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
    return;
  }

  bool isHub = (fl & 64) != 0;
  // En estilos Vidrio (0), Anillo (3) y Mate (4), los hubs se dibujan en pasada instanciada con depthWrite
  if (isHub && (uSphereStyle == 0 || uSphereStyle == 3 || uSphereStyle == 4)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec3 pos = breathe(aPos, uTime, aMeta.y * 0.9 + aPos.x * 0.02, uBreathAmp);
  vec4 clip = uViewProj * vec4(pos, 1.0);
  gl_Position = clip;

  float dist = max(0.25, length(pos - uCamPos));
  vLod = dist < 125.0 ? 0.0 : (dist < 295.0 ? 1.0 : 2.0);
  vFog = exp(-dist * 0.0020 * uFogDensity);

  float foc = aState.x;
  float rad = aMeta.x * uGlobalSize * (isHub ? uHubScale : 1.0);
  float focusScale = foc > 3.5 ? 1.48 : (foc > 2.5 ? 1.38 : (foc > 1.5 ? 1.15 : 1.0));
  float px = (rad * focusScale * uViewportH * 0.92) / max(0.3, clip.w);
  if (uVisualTheme == 3) px *= 1.22;
  gl_PointSize = clamp(px, 1.6, vLod > 1.5 ? 7.5 : 48.0);

  vec3 col = uClusterColor[cid];
  if (uLensMode == 1) col = recencyColor(aState.y);
  else if (uLensMode == 2) col = bridgeColor(aState.z, col);
  else if (uLensMode == 3) col = densityColor(aState.w);
  else if (uLensMode == 4) col = uClusterColor[cid];
  if (foc > 3.5) col = vec3(0.35, 0.96, 1.0);

  vColor = col;
  vFocus = (uLensMode == 2 && aState.z < 0.05 && foc < 1.5) ? 0.25 : foc;
  vFlags = aMeta.w;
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

uniform sampler2D uMatCap;
uniform int uSphereStyle;
uniform float uIdleBright;
uniform float uColorInt;
uniform float uOpacity;
uniform float uLodDebug;
uniform int uVisualTheme;
uniform float uHdrExposure;

out vec4 fragColor;

${HDR_GLSL_FN}

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  uv.y = -uv.y;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float aa = 1.0 - smoothstep(0.84, 1.0, r);

  int fl = int(vFlags + 0.5);
  bool isPinned = (fl & 1) != 0;
  bool isBridge = (fl & 16) != 0;
  bool isFuture = (fl & 128) != 0;

  vec3 baseCol = vColor * uColorInt;
  if (uLodDebug > 0.5) {
    baseCol = vLod < 0.5 ? vec3(0.22, 0.92, 0.52) : (vLod < 1.5 ? vec3(0.98, 0.78, 0.18) : vec3(0.96, 0.28, 0.36));
  }

  float bright = vFocus > 3.5 ? 2.65 : (vFocus > 2.5 ? 2.45 : (vFocus > 1.5 ? 1.75 : (vFocus < 0.5 ? 0.14 : (0.55 + uIdleBright * 1.45))));
  float alpha = (vFocus < 0.5 ? 0.15 : uOpacity) * aa * mix(0.35, 1.0, vFog);

  if (uVisualTheme == 3) {
    float core = 1.0 - smoothstep(0.34, 0.48, r);
    float halo = exp(-pow((r - 0.68) / 0.16, 2.0));
    vec3 darkCore = vec3(0.018, 0.020, 0.028);
    vec3 bhCol = mix(baseCol * halo * 1.35, darkCore, core);
    float bhAlpha = max(core * 0.96, halo * 0.88) * aa * mix(0.45, 1.0, vFog);
    if (isPinned) {
      float pinRing = smoothstep(0.70, 0.84, r) * (1.0 - smoothstep(0.88, 0.99, r));
      bhCol = mix(bhCol, vec3(1.0, 0.84, 0.28) * 1.4, pinRing);
      bhAlpha = max(bhAlpha, pinRing * 0.95);
    }
    fragColor = vec4(hdrMap(bhCol, uHdrExposure), clamp(bhAlpha, 0.0, 1.0));
    return;
  }

  if (vLod > 1.5 && uLodDebug < 0.5) {
    vec3 c = uSphereStyle == 2 && vFocus < 1.5 ? vec3(0.94) : baseCol;
    fragColor = vec4(hdrMap(c * bright * (1.0 - r2 * 0.65) * mix(0.45, 1.0, vFog), uHdrExposure), alpha * (isFuture ? 0.55 : 0.92));
    return;
  }

  if (vLod > 0.5 && uSphereStyle != 3) {
    float core = exp(-r2 * 2.6);
    vec3 c = (uSphereStyle == 2 && vFocus < 1.5 && !isPinned) ? vec3(0.96) : baseCol;
    fragColor = vec4(hdrMap(mix(c * 0.55, c + vec3(0.25), core) * bright * mix(0.45, 1.0, vFog), uHdrExposure), alpha * (isFuture ? 0.55 : 0.92));
    return;
  }

  vec3 outCol = baseCol;
  float outAlpha = alpha;
  if (uSphereStyle == 0) {
    vec2 qOff = isFuture ? vec2(0.5, 0.5) : (isBridge ? vec2(0.0, 0.5) : vec2(0.5, 0.0));
    vec3 mc = texture(uMatCap, qOff + (gl_PointCoord * 0.48 + 0.01)).rgb;
    outCol = (baseCol * (mc.r * 0.85 + mc.b * 1.15) + mix(baseCol, vec3(1.0), 0.55) * mc.g * 0.72) * bright;
    outAlpha *= isFuture ? (0.35 + mc.b * 0.65) : (0.72 + mc.b * 0.28);
  } else if (uSphereStyle == 1) {
    float core = exp(-r2 * 4.2);
    float halo = exp(-r2 * 1.5) * 0.55;
    outCol = (baseCol * halo + mix(baseCol, vec3(1.0), 0.62) * core) * bright * 1.15;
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
  } else {
    float nz = sqrt(max(0.0, 1.0 - r2));
    outCol = baseCol * (0.78 + 0.22 * nz) * bright * 0.88;
  }

  outCol *= mix(0.45, 1.0, vFog);
  if (uVisualTheme == 3) {
    float core = 1.0 - smoothstep(0.34, 0.48, r);
    float halo = exp(-pow((r - 0.68) / 0.16, 2.0));
    vec3 darkCore = vec3(0.018, 0.020, 0.028);
    outCol = mix(baseCol * halo * 1.35, darkCore, core);
    outAlpha = max(core * 0.96, halo * 0.88) * aa * mix(0.45, 1.0, vFog);
  }
  if (isPinned) {
    float pinRing = smoothstep(0.70, 0.84, r) * (1.0 - smoothstep(0.88, 0.99, r));
    outCol = mix(outCol, vec3(1.0, 0.84, 0.28) * 1.4, pinRing);
    outAlpha = max(outAlpha, pinRing * 0.95);
  }
  outCol = hdrMap(outCol, uHdrExposure);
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

uniform mat4 uView;
uniform mat4 uProj;
uniform vec3 uCamPos;
uniform float uTime;
uniform float uBreathAmp;
uniform float uGlobalSize;
uniform float uHubScale;
uniform float uFogDensity;
uniform float uInjectPulse;
uniform int uLensMode;
uniform int uVisualTheme;
uniform vec3 uClusterColor[16];
uniform float uClusterVisible[16];

out vec2 vUv;
out vec3 vColor;
out float vFocus;
out float vFlags;
out float vLod;
out float vFog;
out float vPulse;

${LENS_GLSL_FN}

void main() {
  int cid = clamp(int(aMeta.y + 0.5), 0, 15);
  int fl = int(aMeta.w + 0.5);
  bool isHidden = (fl & 2) != 0;
  if (isHidden || (uClusterVisible[cid] < 0.5 && aState.x < 1.5)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 worldPos = breathe(aPos, uTime, aMeta.y * 0.9 + aPos.x * 0.02, uBreathAmp);
  float dist = max(0.25, length(worldPos - uCamPos));
  vLod = dist < 125.0 ? 0.0 : (dist < 295.0 ? 1.0 : 2.0);
  vFog = exp(-dist * 0.0018 * uFogDensity);

  int aux = int(aMeta.z + 0.5);
  float pulse = ((aux & 2) != 0) ? uInjectPulse : 0.0;

  float foc = aState.x;
  float focusScale = foc > 3.5 ? 1.42 : (foc > 2.5 ? 1.32 : (foc > 1.5 ? 1.12 : 1.0));
  float rad = aMeta.x * uGlobalSize * uHubScale * focusScale * (0.95 + pulse * 0.55);
  if (uVisualTheme == 3) rad *= 1.16;

  vec4 viewPos = uView * vec4(worldPos, 1.0);
  viewPos.xy += aCorner * rad;
  gl_Position = uProj * viewPos;

  vec3 col = uClusterColor[cid];
  if (uLensMode == 1) col = recencyColor(aState.y);
  else if (uLensMode == 2) col = bridgeColor(aState.z, col);
  else if (uLensMode == 3) col = densityColor(aState.w);
  else if (uLensMode == 4) col = uClusterColor[cid];
  if (foc > 3.5) col = vec3(0.35, 0.96, 1.0);

  vUv = aCorner;
  vColor = col;
  vFocus = (uLensMode == 2 && aState.z < 0.05 && foc < 1.5) ? 0.25 : foc;
  vFlags = aMeta.w;
  vPulse = pulse;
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

uniform sampler2D uMatCap;
uniform int uSphereStyle;
uniform float uIdleBright;
uniform float uColorInt;
uniform float uOpacity;
uniform float uLodDebug;
uniform int uVisualTheme;
uniform float uHdrExposure;

out vec4 fragColor;

${HDR_GLSL_FN}

void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  float aa = 1.0 - smoothstep(0.88, 1.0, r);
  int fl = int(vFlags + 0.5);
  bool isPinned = (fl & 1) != 0;

  vec3 baseCol = vColor * uColorInt;
  if (uLodDebug > 0.5) {
    baseCol = vLod < 0.5 ? vec3(0.22, 0.92, 0.52) : (vLod < 1.5 ? vec3(0.98, 0.78, 0.18) : vec3(0.96, 0.28, 0.36));
  }

  float bright = vFocus > 3.5 ? 2.55 : (vFocus > 2.5 ? 2.35 : (vFocus > 1.5 ? 1.68 : (vFocus < 0.5 ? 0.18 : (0.58 + uIdleBright * 1.35))));
  vec3 outCol;
  float outAlpha = (vFocus < 0.5 ? 0.40 : max(0.86, uOpacity)) * aa;

  if (uSphereStyle == 0) {
    vec2 mUv = vec2((vUv.x * 0.5 + 0.5) * 0.48 + 0.01, (0.5 - vUv.y * 0.5) * 0.48 + 0.01);
    vec3 mc = texture(uMatCap, mUv).rgb;
    vec3 darkGlass = vec3(0.015, 0.02, 0.035) + baseCol * mc.r * 0.55;
    vec3 coreGlow = mix(baseCol, vec3(1.0), 0.45) * mc.g * 0.85;
    vec3 rimGlow = baseCol * mc.b * 1.38;
    outCol = darkGlass + (coreGlow + rimGlow) * bright;
  } else if (uSphereStyle == 3) {
    float ring = exp(-pow((r - 0.76) / 0.13, 2.0));
    float core = exp(-r2 * 8.0) * 0.5;
    outCol = vec3(0.01, 0.015, 0.025) + (baseCol * ring * 1.45 + mix(baseCol, vec3(1.0), 0.5) * core) * bright;
  } else {
    float nz = sqrt(max(0.0, 1.0 - r2));
    outCol = baseCol * (0.68 + 0.32 * nz) * bright * 0.92;
  }

  if (vPulse > 0.01) {
    outCol += vec3(0.35, 0.92, 1.0) * vPulse * exp(-r2 * 2.4);
  }

  outCol *= mix(0.45, 1.0, vFog);
  if (uVisualTheme == 3) {
    float core = 1.0 - smoothstep(0.38, 0.52, r);
    float halo = exp(-pow((r - 0.74) / 0.13, 2.0));
    vec3 darkCore = vec3(0.016, 0.018, 0.026);
    outCol = mix(baseCol * halo * 1.42, darkCore, core);
    outAlpha = max(core * 0.98, halo * 0.90) * aa;
  }
  if (isPinned) {
    float pinRing = smoothstep(0.76, 0.88, r) * (1.0 - smoothstep(0.92, 1.0, r));
    outCol = mix(outCol, vec3(1.0, 0.84, 0.28) * 1.4, pinRing);
  }
  outCol = hdrMap(outCol, uHdrExposure);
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
  fragColor = vec4(0.22, 0.74, 0.98, 0.34);
}
`;
