# Reglas Ontológicas de Bóveda — Obsidian Connectome 3D (Arquitectura por Clases)

1. **Carpetas por clase ontológica, relaciones por enlaces:** Prohibido crear carpetas temáticas profundas (`IA/`, `Salud/`). Estructura fija:
   - `00_Meta/` (gobernanza, excluida del grafo conceptual): `schemas/`, `taxonomias/`, `manifests/`, `index/`, `templates/`, `bases/`, `log.md`, `index.md`, `hot.md`.
   - `10_MOCs/` (`class: "moc"`)
   - `20_Conceptos/` (`class: "concept"`)
   - `30_Entidades/` (`class: "entity"`)
   - `40_Proyectos/` (`class: "project"`)
   - `50_Sintesis/` (`class: "synthesis"`)
   - `60_Escritos/` (`class: "escrito"`)
   - `90_Fuentes/` (`class: "source"`, evidencia inmutable; `source_chat` queda como alias legacy)
2. **Nombres de archivo únicos globalmente:** Todo `.md` tiene nombre único en toda la bóveda para que `[[Wikilink]]` resuelva sin rutas largas.
3. **YAML 100% plano (`schema_version: 2`, contrato `schema/ontology-v2.json`):** Prohibido usar objetos anidados en frontmatter (compatibilidad con Obsidian Properties y Bases). Un nombre de propiedad = un solo tipo en toda la bóveda. Todos los enlaces YAML van entre comillas (`"[[Nota]]"`). Guardar siempre `created` y `updated` (`YYYY-MM-DD`) en YAML.
4. **Vocabulario cerrado de tags:** Prohibido inventar tags fuera de `schema/tags-v2.json`. Máximo 5 tags por nota, minúsculas, `snake_case`, jerarquía de hasta 2 niveles (`dom/*`, `fmt/*`, `reg/*`, `estado/*`). Cualquier tema emergente va a `tag_candidates`.
5. **Relaciones tipadas cerradas:** Predicados permitidos en frontmatter: `parent`, `concepts`, `entities`, `project`, `related`, `sources`, `continues`, `contradicts`.
6. **Triaje en 3 niveles:**
   - **Nivel 0 (`skipped`):** ruido operativo / consultas efímeras → registrado solo en `00_Meta/manifests/ingest_manifest.json`.
   - **Nivel 1 (`archived`):** evidencia en `90_Fuentes/gpt/YYYY/MM/` (dividir chats >15,000 palabras vía `continues`).
   - **Nivel 2 (`extracted`):** destilación atómica en `20_Conceptos/`, `30_Entidades/`, `40_Proyectos/`, `50_Sintesis/` apuntando a `sources: ["[[chat_...]]"]` y conservando `source_sha256`.
7. **Idempotencia y protección humana:** Si `human_edited: true` o el hash del archivo difiere de `writtenHash`, el pipeline jamás sobrescribe la nota.
8. **Auditoría determinista y privacidad:** Todo lote debe pasar `audit-vault.mjs` con **0 errores** y escáner de privacidad (`privacy-scanner.mjs`) antes de cerrar o hacer commit.
