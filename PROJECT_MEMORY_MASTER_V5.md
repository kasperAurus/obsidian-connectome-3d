# Memoria Técnica Maestra del Proyecto: Obsidian Connectome 3D (Actualizada a v5 — Etapa 1)

> **Propósito:** Fuente de verdad completa y autocontenida del proyecto desde la Fase 0 hasta la v5 (Etapa 1), diseñada para continuar en Google Antigravity o cualquier nuevo chat técnico sin pérdida de contexto ni decisiones arquitectónicas.

---

## 1. Visión Original y Restricciones Base (Fase 0)

# Memoria Técnica del Proyecto: Grafo Conectoma 3D para Obsidian (iOS-First)

> **Propósito de este documento:** Servir como contexto inicial compacto y autosuficiente para nuevos chats de desarrollo, evitando pérdida de decisiones arquitectónicas, metas visuales y restricciones técnicas de Obsidian en iOS.

---

## 1. Visión y Resultado Buscado
Rediseñar la visualización de grafos en Obsidian mediante un **plugin propio en 3D** con estética de **conectoma neuronal orgánico** (inspirado en referencias de fibras curvas luminosas, lóbulos semitransparentes y haces cromáticos sobre fondo negro, usando `Extended Graph` / `Advanced Graph` únicamente como referencia visual y de filtros, sin parchear el grafo nativo).

### Requisitos de experiencia
- **Escala objetivo:** Sostener **10,000+ nodos** y decenas de miles de conexiones en **iPhone 15 Pro en adelante** de forma fluida (~60 fps en render).
- **Coherencia y cohesión espacial:** Las neuronas/notas se organizan según **fuerza de relación** (fuertes agrupadas, débiles distantes) y en **«campos» de pensamiento asociativos** (regiones espaciales diferenciadas con puentes interdisciplinarios legibles).
- **Estética conectoma:**
  - Fondo negro + **mezcla aditiva (`AdditiveBlending`)** en fibras para generar resplandor natural en haces densos sin *bloom* pesado.
  - **Fibras curvas agrupadas (*Hierarchical Edge Bundling*)** con curvas Bézier/splines hacia centroides de campo en lugar de líneas rectas.
  - **Color por campo + gradiente en aristas** (interpolación origen → destino en *vertex shader*).
  - **Nodos como somas luminosos** (`InstancedMesh` / `Points` con *fragment shader* radial suave).
  - **Movimiento orgánico sutil (costo mínimo en CPU):** respiración lenta por onda sinusoidal en *vertex shader* e impulsos sinápticos opcionales (`t = 0..1`) a lo largo de aristas enfocadas.
- **Interactividad táctil en iOS:**
  - 1 dedo: orbitar · 2 dedos: *pan* + *pinch-zoom* · *tap*: aislar vecindario (1–2 saltos) · *double-tap*: abrir nota · *long-press*: anclar/menú radial.
  - Controles en **bottom sheet** compacto (umbral de fuerza mínima, filtros por campo, modo esfera de enfoque).
  - Tres capas de opacidad / LOD: vista global tenue (5%–15%), enfoque local brillante (90%–100%), y etiquetas renderizadas sin DOM masivo (solo centroides de campo + nodos cercanos / dentro de enfoque).

---

## 2. Viabilidad, Restricciones de Obsidian y Estrategia GPU en iOS
- **No es posible usar Metal directamente** desde un plugin estándar de Obsidian porque los plugins corren dentro de un **`WKWebView`** aislado de APIs nativas de Apple.
- **Sin APIs de Node.js / Electron:** Prohibido depender de `fs`, `path`, `crypto` o `child_process` en código compartido. Mantener `isDesktopOnly: false` en `manifest.json`.
- **Estrategia gráfica:**
  - **Ruta primaria:** **WebGPU** (cuando esté habilitado en el `WKWebView` objetivo, p. ej. iOS 26+ sobre Metal).
  - **Fallback universal:** **WebGL2 instanciado** (`InstancedMesh` / `LineSegments` / `Points` por atributos en 1–3 *draw calls*).
- **Evitar cuellos de botella reales:**
  1. *Física $O(N^2)$ en JS:* Nunca calcular repulsión todos-contra-todos en el hilo principal. Usar **Barnes-Hut 3D ($O(N \log N)$)** o grilla espacial en **Web Worker / Rust+WASM**, con **enfriamiento cinético** hasta detener la simulación (0% CPU en reposo).
  2. *Overdraw de aristas:* Aplicar *culling* y atenuación por distancia + umbral de fuerza.
  3. *Etiquetas DOM:* Prohibido crear miles de `<div>`. Limitar a centroides + vecinos cercanos (idealmente atlas SDF en canvas).
  4. *Persistencia:* Guardar coordenadas/anclas calculadas en caché por bóveda para no recalcular todo al abrir.

---

## 3. Modelo Matemático de «Campos» de Pensamiento
1. **Peso de arista (`w_ij`):** Combina enlace explícito (backlink/embed), co-ocurrencia de tags, tipo de relación y (opcional) similitud semántica. Modula rigidez y longitud objetivo del resorte.
2. **Pozos de campo (atractores blandos):** Cada campo/dominio (carpeta, tag raíz o clúster) tiene un centroide flotante `c_k` con atracción débil (`k_field`) para conservar identidad espacial sin atrapar notas puente.
3. **Repulsión acotada + amortiguación:** Evita *hairballs* y estabiliza el tejido para ahorrar batería y evitar *thermal throttling*.

---

## 4. Arquitectura de Monorepo (Desarrollo en Sandbox + Plugin)
Separar el motor gráfico del entorno de Obsidian para iterar rápido en navegador antes de probar en dispositivo:

- **`packages/core-graph`** *(TS puro + WebGL2/WebGPU + Worker)*
  - Contrato agnóstico: `GraphNode`, `GraphEdge`, `FieldCluster`, `CameraState`.
  - Inyección de dependencias por callbacks (`onOpenNote`, `onPersistLayout`).
  - Cero imports de `obsidian` ni Node.
- **`apps/sandbox`** *(Vite + React/Vanilla)*
  - Carga grafos sintéticos de **10,000+ nodos** en campos con puentes débiles.
  - Sliders en vivo para afinar opacidad, *additive blending*, curvatura, *thresholds* y simulación de gestos táctiles de iPhone.
- **`apps/obsidian-plugin`** *(esbuild + `manifest.json`)*
  - Adaptador delgado que lee `Vault` / `MetadataCache` y monta `core-graph` en un `ItemView` propio.

---

## 5. Pruebas, Distribución y Costos en Obsidian
- **Costo:** **$0**. Desarrollar, probar y publicar en Community Plugins es gratuito (no requiere cuenta de Apple Developer). Solo se necesita GitHub para releases (`main.js`, `manifest.json`, `styles.css`).
- **Pruebas en escritorio:** Compilar y copiar a `<TuBoveda>/.obsidian/plugins/<id-plugin>/`; depurar con `Ctrl/Cmd + Shift + I`.
- **Pruebas en iPhone/iPad:** Usar **GitHub Releases + BRAT** (*Beta Reviewers Auto-update Tool*) para instalar y actualizar el plugin en iOS sin copiar carpetas ocultas `.obsidian` a mano.
- **Depuración en iOS:** Web Inspector desde macOS o consola embebida (`vConsole`) durante desarrollo.

---

## 6. Flujo de Trabajo Recomendado con IA
- **Un chat por módulo** para cuidar la cuota de cómputo y mantener coherencia:
  1. Arquitectura / contrato de datos / shaders / física Barnes-Hut → modelo de razonamiento profundo (**Gemini 4 Neon**).
  2. *Scaffolding* (`package.json`, `tsconfig`, `esbuild`, `manifest.json`, CSS, adaptador `ItemView`, GitHub Actions) → modelo ligero/estándar (**Gemini 4 Hydrogen** o **Auto**).
- **Próximo paso inmediato:** Definir el contrato de datos y estructura del monorepo (`core-graph`, `sandbox`, `obsidian-plugin`), seguido del primer *sandbox* web con grafo sintético de 10,000 nodos.

---

## 2. Columna Vertebral del Monorepo (Chat 1 — Implementada en este starter)

- **`packages/core-graph`** (`@connectome/core-graph`, alias `@core-graph`): TypeScript puro con `types: []` para bloquear globals de Node. Contiene contratos agnósticos (`GraphNode`, `GraphEdge`, `FieldCluster`, `GraphSimulationBuffers`, `GraphDataset`, `CameraState`, `GraphFilterState`, `GraphThemeConfig`, `LayoutSnapshot`, `EngineMetrics`, `GraphHostCallbacks`, `IRendererBackend`, `ISimulationDriver`), asignador SoA (`buffers.ts`) y controlador `ConnectomeEngine` (`engine.ts`) sin adquirir contexto 2D para preservar el `<canvas>` limpio para WebGPU/WebGL2.
- **`apps/sandbox`** (`@connectome/sandbox`): Vite + TypeScript con `server.host: true` (puerto 5173) para pruebas táctiles reales en iPhone vía LAN y `worker.format: 'es'`.
- **`apps/obsidian-plugin`** (`@connectome/obsidian-plugin`): Adaptador delgado (`main.ts`, `view.ts`, `manifest.json` con `isDesktopOnly: false`, `styles.css`, `esbuild.config.mjs` con plugin `boundary-guard` que bloquea en compilación cualquier import de `obsidian` en `core-graph` o módulos de Node.js en ambos paquetes).

---

## 3. Evolución de Prototipos Visuales y Técnicos (v1 → v4)

### v1 — Primer Sandbox Cortical
- Prototipo WebGL2 nativo en un solo archivo con 8 campos, curvas Bézier agrupadas, mezcla aditiva, somas radiales y controles táctiles iOS.
- **Hallazgo de corrección:** Los hemisferios anatómicos forzados imponen una simetría artificial que contradice la cohesión orgánica real de una bóveda de Obsidian.

### v2 — Tejido Orgánico Sin Hemisferios + Física Ligera
- Eliminados hemisferios y halos esféricos artificiales.
- Topología emergente por matriz de afinidad entre zonas (fuertes = cortas y saturadas; medias = haces con gradiente; débiles = largas, tenues y periferia como zarcillos sueltos).
- Radio continuo de esferas según peso gravitatorio (conectividad ponderada + densidad informacional).
- **Hallazgo de corrección:** El sombreado Blinn-Phong dio un aspecto plástico tipo «Blender crudo».

### v3 / v3.1 — Vidrio Luminiscente (MatCap), Corpus Mixto, Optimización FPS y Navegación Interna
- **Corpus mixto realista:** 12 zonas temáticas asimétricas (00 Índices & MOCs hasta 11 Archivo Diario) + zona 12 separada (**Conceptos Futuros `[[?]]`**) con ley de potencias y escala logarítmica para super-hubs.
- **Vidrio luminiscente híbrido (Opción B):** Atlas **MatCap 2×2** procedural compartido (256×256 px, 1 lectura de textura para 12K nodos) + pasada con `depthWrite` solo para hubs oscuros con borde Fresnel.
- **Optimizaciones reales de FPS:** WebGL2 sin MSAA, DPR inteligente (`1.25×` base y `0.85×` dinámico al mover), fibras Bézier en 6 segmentos ordenadas por `w_ij` descendente para presupuesto dinámico $O(1)$, geometría híbrida (`gl.POINTS` con 3 capas LOD + quads instanciados para hubs) y etiquetas 2D limitadas a ~15 Hz.
- **Navegación interna total:** `near = 0.08`, `minDistance = 1.2`, **Dolly-Through** al hacer zoom-in continuo para atravesar el tejido, `WASD`/`Q`/`E`, botón `Entrar aquí` y `↺ Vista global`.
- **Calibración lumínica sin quemado:** Brillo en reposo `0.33`, intensidad de color `1.35×`, opacidad `0.86`, mezcla **Cromática** por defecto (reservando realce `~2.4×` al enfocar).

### v3.2 — Esferas Modulares e Interfaz Móvil (`prototypes/connectome-3d-v3.2.html`)
- **5 estilos de esfera en vivo (`uSphereStyle: 0..4`):** `Vidrio`, `Luz`, `Blanco`, `Anillo`, `Mate`, con botón rápido en HUD y sliders GPU de **Tamaño global** (`0.35×–2.20×`) y **Escala de hubs** (`0.50×–1.80×`) sincronizados con el picking.
- **UI iOS-first:** `100dvh`, `env(safe-area-inset-*)`, tipografía fluida `clamp()`, *Bottom Sheet* (`48dvh`) en móvil / panel lateral (`310px`) en escritorio con 4 pestañas (`Esferas`, `Red`, `Campos`, `Motor`) colapsado al iniciar.

### v4 — Inteligencia de Red y Lentes Analíticas (`prototypes/connectome-3d-v4.html`)
- **4 Lentes Analíticas en GPU sin mover nodos:** `Temas`, `Recencia`, `Puentes` (nodos bisagra inter-zona) y `Densidad`, con mini-leyenda cromática inferior.
- **Pathfinder `A → B` + Direccionalidad en Foco:** BFS sobre CSR (< 2 ms en 12K nodos) con pulsos direccionales de `A` a `B` y barra de pasos clicables; al enfocar una neurona se colorean `← Entrantes` (cian), `→ Salientes` (ámbar) y `⇄ Bidireccionales` (violeta) con lista de conexiones clicables.
- **Filtro ROI de puentes + Radar `[[?]]` / Periferia:** Aísla tractos y nodos bisagra entre 2+ zonas con diagnóstico de brechas estructurales.
- **Orientación interna:** Buscador instantáneo (`🔍`, `/`, `Ctrl/Cmd+K`) con `Fly-to`, **Migas de pan** (últimos 5 nodos), **Niebla de profundidad 3D** (*Depth Fog*) y **Zoom semántico de etiquetas** (Macro / Meso / Micro).

---

## 4. Compatibilidad Real con Obsidian (Área 1 — Auditoría)

100% viable como plugin nativo para iPhone 15 Pro+ y escritorio, aplicando **6 adaptaciones obligatorias** al migrar desde los prototipos web hacia `apps/obsidian-plugin`:
1. **Layout acotado al `ItemView`:** Sustituir `100dvh` y `position: fixed` por `width/height: 100%`, `position: absolute` dentro de `this.contentEl` y prefijo CSS único (`.c3d-*`).
2. **Eventos acotados:** Usar `this.registerDomEvent()` en el contenedor y `this.scope` para atajos; no secuestrar `window` ni el borde izquierdo en iOS (~20 px para el drawer nativo).
3. **Resiliencia GPU en `WKWebView`:** Escuchar `webglcontextlost` y `webglcontextrestored` para reconstruir shaders/buffers; pausar `requestAnimationFrame` si la vista no está visible.
4. **Web Worker inline en `esbuild`:** Empaquetar el Worker como string/bundle inline e instanciar con `Blob` + `URL.createObjectURL` (evita fallos de rutas `capacitor://` / `app://` en iOS).
5. **Caché binario de layout:** Usar `app.vault.adapter.writeBinary()` para `Float32Array` de posiciones en lugar de Base64 gigante dentro de `data.json`.
6. **Separación modular:** Extraer `renderer`, `camera`, `picking`, `simulation`, `lenses` y `labels` a `packages/core-graph`, dejando UI/Vault en `apps/obsidian-plugin`.

---

## 5. Especificación Matemática del Motor Topológico (Área 2 + v5 Etapa 1)

1. **Matriz de Relación Compuesta $W$:**
   - $s_{ij} = \alpha E_{\text{link}} + \beta E_{\text{recip}} + \gamma E_{\text{cocit}} + \delta E_{\text{tag-IDF}} + \epsilon E_{\text{sem}}$, comprimido con $w_{ij} = s_{ij}/(s_{ij} + 0.35)$.
   - Esparsificación: 100% enlaces explícitos + Top-$K_{\text{impl}}$ implícitos con $w_{ij} \ge 0.12$.
   - Masa gravitatoria logarítmica: $m_i = 1 + 1.25\ln(1 + k_i) + 0.85 I_i$ (unifica física y radio visual).
   - Regla asimétrica estricta: `V_fut` (`[[?]]`) nunca entra a Leiden ni ejerce fuerza sobre `V_real`.
2. **Comunidades Emergentes (Leiden Jerárquico + OKLCH):**
   - 3 fases sin GC en CSR (*Fast Local Move*, *Refinement*, *Aggregation*) en dos resoluciones: Macro $L_1$ ($\gamma_1 \approx 0.75$) y Meso $L_0$ ($\gamma_0 \approx 1.60$).
   - Ordenamiento circular de macro-campos por vector de Fiedler del tráfico inter-comunidad y paleta perceptual **OKLCH** ($L = 0.68$).
3. **Modelo de Energía LinLog + Barnes-Hut 3D:**
   - Atracción LinLog $\propto w_{ij}\frac{\ln(1+d_{ij})}{d_{ij}+\varepsilon_a}(\vec{p}_j-\vec{p}_i)$ + repulsión de largo alcance ponderada por masa $m_i m_j / (d_{ij}^2 + \varepsilon_r^2)$ sobre un **Octree 3D plano (`FlatOctreePool`)** sin recursión ni GC ($\theta: 1.05 \to 0.75$) + gravedad central acotada débil.
4. **Integrador Adaptativo (*Swing/Traction*) + Evolución Incremental ($T_i$):**
   - Control de oscilación por nodo (`swing_i` / `traction_i`) + temperatura individual $T_i$: nuevos `1.0`, vecinos 1 salto `0.45`, vecinos 2 saltos `0.15`, resto `0.02` con anclaje elástico suave y umbral de migración real. Parada estricta a `0% CPU` en `settled`.
5. **Tractos HEB sobre jerarquía Leiden + Auditoría Topológica:**
   - Métricas de veracidad en Worker (< 40 ms): Modularidad $Q$ ($\ge 0.40$), correlación de Spearman $\rho$ ($\ge 0.55$), `Recall@10` vía Octree ($\ge 0.50$) y separación de hubs $H_{\text{sep}}$ ($\ge 0.18$).
   - Presupuesto RAM del Worker: ~7.2 MB (< 10 MB para 15K nodos / 100K aristas).

---

## 6. Backlog Técnico Reservado (Arquitectura de Datos e Ingesta Real)

Congelado para la fase de pipeline de bóveda e ingesta real (fuera de los prototipos visuales):
1. **Esquema formal versionado (`neurona.v1.json` + JSON Schema):** Contrato único compartido entre Batch API, importador y auditor con migraciones automáticas.
2. **Búsqueda escalable separada:** SQLite + FTS5 para texto completo en milisegundos + `indice.json` ligero dedicado al visor 3D.
3. **Manifiesto de ingesta idempotente (`source_id` + `sha256`):** Evita duplicados y protege notas editadas a mano.
4. **Escáner automático de privacidad + bloqueo pre-Git:** Detecta y bloquea teléfonos, correos, tokens, cédulas o secretos antes de commit/push.
5. **Relaciones tipadas (`continúa`, `fuente-de`, `contradice`, `mismo-proyecto`):** Capas filtrables sobre `edgeKindFlags`.
6. **Parser offline de corpus real (10k–15k `.md`):** Combinando gobernanza (`cmds-system-files`), estructura real de Obsidian (`obsidian-hub`, `bramses-highly-opinionated-vault-2023`, `ideaverse-maps`) y masa crítica semántica (subgrafo Wikipedia a Markdown).

---

## 7. Hoja de Ruta Inmediata en Antigravity (Etapa 2 en adelante)

1. **Validar build base:** `npm install && npm run typecheck && npm run build:plugin`.
2. **Extraer módulos en `packages/core-graph/src/`:**
   - `simulation/`: `protocol.ts`, `weights.ts`, `leiden.ts`, `oklch.ts`, `octree.ts`, `linlog.ts`, `heb.ts`, `audit.ts`, `simulation.worker.ts` y `driver.ts`.
   - `renderer/`: `webgl2-backend.ts` (y futura interfaz `webgpu-backend.ts`), `matcap.ts`, `shaders.ts`, `labels2d.ts`.
   - `interaction/`: `camera.ts` (Dolly-Through + Fly-to + táctil iOS), `picking.ts`, `pathfinder.ts`.
3. **Unificar v4 + v5 en `apps/sandbox`:** Lentes analíticas, Pathfinder, ROI, buscador, migas de pan y Depth Fog conectados al Worker matemático real + carga Drag & Drop de JSON.
4. **Conectar adaptador completo en `apps/obsidian-plugin`:** `Vault` + `MetadataCache` (`resolvedLinks`, `unresolvedLinks`, `stat.mtime`, `stat.size`), Worker inline en `esbuild`, caché binario `writeBinary`, vista sincronizada con nota activa y prueba real en iPhone vía **GitHub Releases + BRAT**.
