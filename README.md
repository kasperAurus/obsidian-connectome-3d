# Obsidian Connectome 3D (Experimental — Antigravity AI)

> [!WARNING]
> **Experimento generado por IA (Antigravity AI):** Todo el código de este repositorio es un prototipo experimental creado por inteligencia artificial. **No ha sido auditado para producción y puede contener errores, fallas de estabilidad o vulnerabilidades de seguridad.** Se entrega «tal cual» (*AS IS*), sin garantía alguna. Consulta [DISCLAIMER.md](./DISCLAIMER.md) antes de usarlo y haz respaldo de tu bóveda.

Plugin experimental 3D de visualización de grafos tipo conectoma neuronal para **Obsidian** (iOS `WKWebView` y escritorio), separado en un motor gráfico agnóstico (`packages/core-graph`), un sandbox web (`apps/sandbox`) y un adaptador para Obsidian (`apps/obsidian-plugin`).

## Autoría y Alcance

- **Autoría técnica:** Antigravity AI (experimento técnico).
- **Datos:** Este repositorio contiene únicamente código fuente y corpus sintéticos de demostración.

## Comandos locales

```bash
npm install
npm run typecheck
npm test                 # Suite node:test (ontología v2, dedup, FTS5, auditor, grafo)
npm run build            # typecheck + plugin + sandbox
npm run dev:sandbox      # Sandbox local en http://localhost:5173
npm run build:plugin     # Compila apps/obsidian-plugin/main.js (sin APIs de Node.js)
```
