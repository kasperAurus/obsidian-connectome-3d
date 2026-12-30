# CHANGELOG — Fase 3: afinamientos visuales y técnicos

Registro auditable por etapas. \`main\` permanece estable hasta aprobar el merge.
Cada fase vive en su propia rama apilada y pasa la compuerta: \`npm test\` + \`npm run build\` en verde,
escaneo automático de privacidad (0 datos/metadata personal en el diff) y validación visual local.

## Fase 3A — Etiquetas semánticas TF-IDF, encuadre seguro y HUD

- **Commit base:** \`a7c5b650\` (PR #2, rama \`cursor/phase2-visual-hdr-themes-41c0\`)
- **Rama:** \`cursor/phase3a-semantic-labels-hud\`
- **Gasto Grok Build:** 0 (implementado localmente con scripts y toolchain del repo)

### Diagnóstico previo

- Los nombres \`L1..Lk\` se derivaban del campo \`domain\` dominante; el adaptador del índice maestro
  coloca ahí el \`registro\`, por lo que muchas comunidades repetían el mismo cubo genérico
  (p. ej. \`conversacion\`) y los acentos dependían del valor crudo (\`ficcion escenica\`, \`academico\`).
- La cámara arrancaba y se reiniciaba siempre en el origen a distancia fija 260, sin considerar
  la extensión real del grafo ni el espacio ocupado por el HUD superior y la barra inferior.
- La barra de migas de pan tenía \`max-width: calc(100vw - 340px)\`, \`flex-wrap: wrap\` y sin
  control de desbordamiento horizontal.

### Cambios

1. **Etiquetas semánticas TF-IDF** (\`packages/core-graph/src/simulation/semantic-labels.ts\`, nuevo)
   - TF-IDF por comunidad sobre \`concepts\` (peso mayor) y etiquetas semánticas (\`tema/\`, \`dom/\`,
     \`motivo/\`, frases libres tipo tema principal).
   - Se filtran prefijos estructurales (\`class\`, \`tipo\`, \`origen\`, \`anio\`, \`estado\`, \`registro\`/\`reg\`,
     \`fuente\`, \`fmt\`, \`temporal\`, \`escala\`, \`voz\`, \`tono\`), cubos genéricos y años.
   - Fallback a \`registro\` / clase / dominio normalizado solo si la comunidad no tiene términos semánticos.
   - Variantes con/sin diacríticos se agrupan por clave plegada; se muestra la forma acentuada original
     si existe, o se aplica \`SPANISH_ACCENT_MAP\` (\`restoreSpanishAccents\`).
   - Desambiguación global: si dos comunidades comparten texto, se añade un término secundario distintivo.
   - Texto tras \`L<n> · \` limitado a ~28 caracteres, cortando en límite de palabra.
   - Aplicado en el driver Worker y en el driver de respaldo (\`labelLeidenClusters\`).
   - \`GraphNode.concepts\` (nuevo campo opcional) y el adaptador del índice maestro lo conserva.
2. **Encuadre automático con márgenes seguros** (\`packages/core-graph/src/interaction/framing.ts\`, nuevo)
   - \`computeSafeFrame\`: esfera envolvente de todos los nodos visibles (ignora nodos futuros),
     distancia según FOV y aspecto, margen superior 14 %, inferior 10 %, lateral 4 %.
   - Desplaza el objetivo a lo largo del "arriba" de cámara para centrar el contenido en la banda libre.
   - Arranque en frío: encuadre al cargar el dataset y seguimiento mientras el layout se asienta,
     hasta que el usuario navega manualmente (puntero, rueda o teclado).
   - Botón de vista global (sandbox y plugin) usa el encuadre seguro en lugar de la distancia fija 260.
3. **Migas de pan y glassmorphism** (\`apps/sandbox/src/styles.css\`, \`apps/sandbox/src/main.ts\`)
   - Barra de migas alineada a la izquierda, \`flex-wrap: nowrap\`, \`overflow-x: auto\`, padding lateral
     12 px, hijos sin encoger; ancho máximo relativo al viewport.
   - Truncado central: con más de 4 pasos se muestran el primero, "…" y los 3 últimos (incluye el activo).
   - HUD superior, barra inferior de métricas y chips de comunidades: fondo oscuro translúcido,
     \`backdrop-filter: blur(12px) saturate(140%)\`, borde translúcido sutil y realce interior; HUD de 32 px.
   - En pantallas estrechas el grupo izquierdo del HUD puede encogerse sin salirse.

### Verificación

- \`npm test\`: 10/10 (fase 1) + 30/30 (TS, incluye 9 pruebas nuevas de Fase 3A) — 0 fallos.
- \`npm run build\`: typecheck de core, plugin y sandbox + builds en verde.
- Pruebas nuevas: etiquetas distintas con \`class\`/\`registro\` compartido, desambiguación por término
  secundario, fallback a registro normalizado, prioridad de concepts, conservación de concepts en el
  adaptador, restauración de acentos (\`ficcion escenica\`, \`academico\`) y preservación de acentos existentes,
  encuadre con margen superior (satélite superior bajo el límite seguro) e ignorado de nodos futuros.
- Verificación local con datos reales ejecutada fuera del repo (script temporal, no versionado).
- Escaneo de privacidad sobre \`git diff a7c5b650..HEAD\`: ver resultado en el reporte de la fase.

### Validación en vivo (Antigravity) — pendiente

| Métrica | Antes (a7c5b650) | Después (Fase 3A) |
| --- | --- | --- |
| FPS en reposo | pendiente | pendiente |
| FPS en movimiento | pendiente | pendiente |
| Q / ρ / R@10 / H | pendiente | pendiente |
| Campo periférico superior visible bajo el HUD | pendiente | pendiente |
| Migas sin recorte izquierdo | pendiente | pendiente |

## Fase 3B — Tractografía neuronal, órbitas de hojas y preparación 10k / 60 FPS

- **Commit base:** `1549e6f` (rama `cursor/phase3a-semantic-labels-hud`)
- **Rama:** `cursor/phase3b-tractography-orbits-df36`
- **Defaults visuales Fase 2 / 3A:** conservados; solo se añaden los controles de Fase 3B.

### Cambios

1. **Tractografía por splines de centroides** (`packages/core-graph/src/simulation/heb.ts`)
   - Buffer opcional `edgeControlPoints2` (`E * 3`) para el segundo punto de control cúbico.
   - Intra-L0: se conserva la cuadrática actual (`C1 = C2 = control`).
   - Mismo L1 / distinto L0: ruta `P0 → cL0(u) → cL0(v) → P3`.
   - Distinto L1: ruta `P0 → cL1(u) → M → cL1(v) → P3` con normal determinista y `h = 0.18 · |ΔcL1|`; se elimina el arqueo radial `hVoid` en modo cúbico.
   - Suavizado de Holten, ajuste cúbico por mínimos cuadrados y mezcla al cordón `s = edgeBundling · (1 − 0.35 · w)`.
   - `edgeBundling = 0` reproduce exactamente los puntos de control previos. `FUTURE_LINK` permanece con arco `+16 Y`.
   - Shader: atributo `location 7 in vec3 aPc2` y uniforme `uUseCubic`; con `uUseCubic = 0` el trazado es idéntico al cuadrático.
2. **Órbitas periféricas de hojas** (`packages/core-graph/src/simulation/leaf-orbits.ts`)
   - Se ejecutan una sola vez al pasar a `settled` (worker y fallback), antes del HEB final, y de nuevo tras actualizaciones incrementales asentadas.
   - Hojas = grado real 1–2 sin `HUB` / `PINNED` / `FUTURE`. Cáscaras de Fibonacci con sesgo exterior 0.35. Mezcla `leafOrbit` (default 0.80). Se guardan posiciones pre-órbita para reaplicar el slider.
3. **GPU 60 FPS / 10k**
   - Orden de prioridad de fibras (troncos primero, capilares de hoja al final); `edgeBudget` recorta la cola.
   - Aligerado Macro (`uCamDist > 190`) y descarte por frustum; LOD de cinta 8 segmentos en Macro y 16 en Meso/Micro.
   - `positionsRevision` evita recopiar P0/P1 si el layout no cambió.
4. **Controles:** sliders `Tractografía (bundling)` (0.68), `Órbitas de hojas` (0.80) y `Aligerado Macro` (0.70) en sandbox y plugin.

### Verificación

- `npm test`: 10/10 (fase 1) + 37/37 (TS, incluye 7 pruebas nuevas de Fase 3B) — 0 fallos.
- `npm run build`: typecheck de core, plugin y sandbox + builds en verde.
- `node benchmarks/phase3b-bench.mjs`:

| nodes | edges | bundle ms | orbits ms | bundle+orbits | sort ms | P0/P1 ms | gate |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 4000 | 14400 | 12.35 | 26.40 | 38.75 | 3.74 | 52.17 | PASS |
| 10000 | 35000 | 33.70 | 3.05 | 36.75 | 4.80 | 1.60 | PASS |

- Objetivos: bundling + órbitas `< 60 ms` (4k) y `< 180 ms` (10k); priority sort `< 25 ms` (10k).
- Privacidad: fixtures y benchmark 100 % sintéticos; escaneo del diff = 0 datos personales.

### Validación en vivo (Antigravity) — pendiente

| Métrica | Antes (1549e6f) | Después (Fase 3B) |
| --- | --- | --- |
| FPS en reposo | pendiente | pendiente |
| FPS en movimiento | pendiente | pendiente |
| Tractos inter-campo legibles | pendiente | pendiente |
| Hojas sin efecto erizo | pendiente | pendiente |

## Fase 3C — Estética holográfica sci-fi

- **Commit base:** `a8f03a46` (rama `cursor/phase3b-tractography-orbits-df36`)
- **Rama:** `cursor/phase3c-holographic-shaders-6f83`
- **Defaults Fase 2 / 3A / 3B y sliders rAF:** conservados. Con todos los controles 3C en `0` el render replica Fase 3B.

### Cambios

1. **Jerarquía gravitacional de hubs + rim Fresnel**
   - Centralidad `c = clamp((aMeta.x - 0.52) / 1.10, 0, 1)` y `hubW = max(c, isHub ? 0.85 : 0, BRIDGE ? 0.55 : 0)`.
   - Escala `× (1 + 0.22 · uHubHierarchy · hubW)` y luminancia `× (1 + 0.35 · uHubHierarchy · hubW²)` antes de la niebla.
   - Rim Fresnel holográfico; en Agujero solo fuera del horizonte (`r > 0.66`) y refuerzo del anillo de fotones sin aclarar el núcleo.
2. **Pulsos sinápticos GPU** (`uSynapticPulse`)
   - Fase por arista, cabeza viajera y amplitud atenuada en Macro. Se omiten si ya hay pulso direccional, si `foc < 0.5` o si es `FUTURE_LINK`.
3. **Anillos holográficos Macro** (`packages/core-graph/src/visual/holo-rings.ts`)
   - 3 círculos por cluster (ecuatorial + dos inclinados 60°), 64 segmentos, ≤ 15 clusters, 1 draw call aditivo antes de las fibras.
4. **Profundidad Z + bloom selectivo**
   - `uDepthAtten` atenúa brillo y saturación detrás del plano focal, aditivo a la niebla existente.
   - Bloom HDR a 1/4 de resolución (bright-pass con soft knee, Gauss separable 9-tap) sumado antes de la compresión de pico. `uBloom = 0` o float no soportado = ruta exacta de Fase 3B. Etiquetas 2D intactas.
5. **Paletas** `holo-neuronal` y `sinapsis-bio` (16 slots no pastel). `colorPalette` explícito gana sobre `visualTheme`. Fondo `#03050a` si Holo Neuronal parte de `#000000`.
6. **Controles:** selector Paleta (`Cósmica · OKLCH · Holo Neuronal · Sinapsis Bio`) y sliders rAF `Jerarquía de hubs`, `Pulsos sinápticos`, `Anillos holográficos`, `Profundidad atmosférica`, `Bloom selectivo`. Defaults: 0.60 / 0.45 / 0.50 / 0.45 / 0.40, umbral 0.85, paleta `cosmic`.

### Verificación

- `npm test`: 10/10 (fase 1) + 51/51 (TS, incluye 9 pruebas nuevas de Fase 3C) — 0 fallos.
- `npm run build`: typecheck de core, plugin y sandbox + builds en verde.
- Pruebas nuevas en `tests/ts/phase3c.test.ts`: defaults y paridad 3B, paletas, precedencia, curva de anillos, atenuación Z, bloom, centralidad y fuentes GLSL.
- Privacidad: fixtures 100 % sintéticos; escaneo de `git diff a8f03a46..HEAD` = 0 datos personales.

### Validación en vivo (Antigravity) — pendiente

| Métrica | Antes (a8f03a46) | Después (Fase 3C) |
| --- | --- | --- |
| FPS en reposo | pendiente | pendiente |
| FPS en movimiento | pendiente | pendiente |
| Legibilidad de hubs / pulsos / anillos Macro | pendiente | pendiente |
| Bloom sin quemar núcleos | pendiente | pendiente |
