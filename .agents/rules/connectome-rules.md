# Reglas Estrictas — Obsidian Connectome 3D

1. **Cero Node.js / Electron en código compartido y plugin:** Prohibido importar `fs`, `path`, `crypto`, `os`, `child_process`, `buffer` o prefijos `node:` dentro de `packages/core-graph` y `apps/obsidian-plugin/src`. Mantener `isDesktopOnly: false` en `manifest.json`.
2. **Aislamiento de `@core-graph`:** Nunca importar `obsidian` dentro de `packages/core-graph`. Toda integración con la bóveda se inyecta vía `GraphHostCallbacks`.
3. **Sin Metal nativo ni parches al grafo nativo:** Todo render corre sobre `WKWebView` (ruta futura WebGPU con fallback obligatorio a WebGL2 instanciado en <= 4 draw calls).
4. **Escala 10,000–15,000+ nodos (Zero-GC por frame):** Usar buffers planos SoA (`Float32Array`, `Uint32Array`, `Uint8Array`) y CSR para adyacencia. Prohibido crear objetos JS por nodo/arista en el bucle de render o en cada tick de física.
5. **Física fuera del hilo principal y 0% CPU en reposo:** El motor topológico (Leiden + OKLCH + LinLog + Barnes-Hut 3D + evolución incremental por temperatura `T_i`) corre en Web Worker con buffers ping-pong transferibles y se detiene al enfriarse (`settled`). En `apps/obsidian-plugin`, el Worker debe empaquetarse inline vía `Blob` + `URL.createObjectURL` para funcionar bajo `capacitor://` / `app://` en iOS.
6. **Compatibilidad estricta con Obsidian `ItemView`:**
   - Prohibido `100dvh` o `position: fixed` en el plugin; usar contenedor relativo (`100%`) y prefijo CSS `.c3d-*`.
   - Atajos de teclado acotados al foco del contenedor (`registerDomEvent` / `scope`), nunca secuestrar `window`.
   - Manejar siempre `webglcontextlost` y `webglcontextrestored`.
   - Persistir snapshots binarios grandes con `vault.adapter.writeBinary`, no inflar `data.json`.
7. **Estética calibrada:** Fondo `#000000`, calibración cromática sin quemado en reposo (`idleBright: 0.33`, `colorInt: 1.35`, `opacity: 0.86`), sin hemisferios anatómicos forzados, conceptos futuros `[[?]]` con física estrictamente asimétrica (nunca deforman nodos reales), etiquetas en `<canvas>` 2D (cero DOM masivo).
8. **Verificación obligatoria tras cambios:** Ejecutar `npm run typecheck` y `npm run build:plugin` antes de dar por cerrada una tarea.
