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
