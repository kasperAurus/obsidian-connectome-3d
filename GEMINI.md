# Obsidian Connectome 3D — Contexto Raíz del Repositorio

Este monorepo construye un plugin 3D de visualización de grafos tipo conectoma neuronal para **Obsidian** con prioridad en **iOS (`WKWebView`, iPhone 15 Pro+)** y soporte completo de escritorio.

## Paquetes
- `packages/core-graph`: Motor TS puro, WebGL2/WebGPU y Web Worker topológico. **Cero imports de `obsidian` ni módulos de Node.js.**
- `apps/sandbox`: Entorno Vite + TS para iterar a 60 fps y probar en navegador / iPhone por LAN.
- `apps/obsidian-plugin`: Adaptador delgado (`ItemView` + `Vault`/`MetadataCache`, `esbuild` → `main.js`, `isDesktopOnly: false`).
- `prototypes/`: Prototipos ejecutables `v3.2` y `v4` como referencia visual y de shaders al extraer el motor modular.

## Referencias de diseño y estado
- Reglas innegociables: ver `.agents/rules/connectome-rules.md`.
- Memoria técnica completa (arquitectura, evolución v1–v5, especificación matemática Leiden + LinLog + Barnes-Hut 3D, compatibilidad Obsidian y backlog): consultar `@PROJECT_MEMORY_MASTER_V5.md` bajo demanda.

## Comandos de verificación
- `npm run typecheck`
- `npm run dev:sandbox`
- `npm run build:plugin`
