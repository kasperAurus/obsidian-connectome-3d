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