# Especificación Matemática y de Worker — Motor Topológico v5 (`@core-graph`)

Esta especificación define el motor topológico de **`@core-graph`** diseñado para ejecutarse en un **Web Worker sin asignaciones por frame (zero-GC)**, escalable a **10,000–15,000+ nodos** en `WKWebView` (iPhone 15 Pro+) y compatible con la interfaz `ISimulationDriver` ya declarada en `packages/core-graph/src/types.ts`.

---

## 1. Matriz de Relación Compuesta ($W$) y Escala de Masas

El grafo se modela como una red no dirigida y ponderada $G = (V_{\text{real}} \cup V_{\text{fut}}, E, W)$, separando estrictamente los **nodos reales** ($V_{\text{real}}$, notas existentes) de los **conceptos futuros** ($V_{\text{fut}}$, `unresolvedLinks`).

### 1.1 Peso relacional compuesto $w_{ij} \in (0, 1]$
Para todo par de nodos reales $(i, j) \in V_{\text{real}}^2$ ($i \neq j$), se calcula primero un puntaje bruto $s_{ij}$:

$$s_{ij} = \alpha\,E_{\text{link}}(i,j) + \beta\,E_{\text{recip}}(i,j) + \gamma\,E_{\text{cocit}}(i,j) + \delta\,E_{\text{tag}}(i,j) + \epsilon\,E_{\text{sem}}(i,j)$$

| Componente | Definición matemática | Rango / Peso por defecto | Propósito topológico |
| :--- | :--- | :--- | :--- |
| **$E_{\text{link}}$** | $\min\big(1,\; 0.55\cdot \mathbb{I}(i\to j \lor j\to i) + 0.25\cdot \mathbb{I}(\text{embed}) + 0.10\ln(1 + c_{ij})\big)$ | $\alpha = 0.45$ | Enlace explícito, embeds y frecuencia de mención $c_{ij}$ con saturación logarítmica. |
| **$E_{\text{recip}}$** | $\mathbb{I}(i \to j \land j \to i)$ | $\beta = 0.20$ | Prima estructural a relaciones bidireccionales confirmadas. |
| **$E_{\text{cocit}}$** | $\sum_{u \in N(i) \cap N(j)} \frac{1}{\ln(2 + \deg(u))}$ *(índice Adamic-Adar normalizado)* | $\gamma = 0.15$ | Co-citación y acoplamiento bibliográfico: une notas que comparten fuentes específicas sin colapsar por super-hubs. |
| **$E_{\text{tag}}$** | $\frac{\sum_{t \in T_i \cap T_j} \text{idf}(t)^2}{\sqrt{\sum_{t \in T_i} \text{idf}(t)^2}\sqrt{\sum_{t \in T_j} \text{idf}(t)^2}}$, con $\text{idf}(t) = \ln\left(\frac{N_{\text{real}} + 1}{df_t + 1}\right)$ | $\delta = 0.15$ | Coseno TF-IDF de tags: ignora tags masivos (`#inbox`, `#nota`) y premia tags específicos de dominio. |
| **$E_{\text{sem}}$** | $\max(0,\; \cos(\mathbf{v}_i, \mathbf{v}_j) - \tau_{\text{sem}})/(1 - \tau_{\text{sem}})$ | $\epsilon = 0.05$ *(0 si no hay embeddings)* | Puentes semánticos débiles opcionales cuando existan vectores locales. |

**Compresión final a $[0, 1]$:**
$$w_{ij} = \frac{s_{ij}}{s_{ij} + \kappa_w} \quad (\kappa_w = 0.35)$$

### 1.2 Esparsificación obligatoria (protección contra explosión $O(N^2)$)
1. **Conservar el 100% de los enlaces explícitos** (`EXPLICIT_LINK` / `EMBED`).
2. Para aristas **implícitas** (solo co-citación, tag-IDF o semánticas): descartar toda arista con $w_{ij} < \tau_{\text{impl}}$ ($\tau_{\text{impl}} = 0.12$) y conservar como máximo los **Top-$K_{\text{impl}} = 8$ vecinos implícitos** por nodo.
3. Con esto se acota $|E| \lesssim 6N\text{–}10N$ incluso con 15,000 notas.

### 1.3 Grado ponderado y masa gravitatoria logarítmica ($m_i$)
$$k_i = \sum_{j \in N(i)} w_{ij}, \qquad m_i = 1 + \lambda_k \ln(1 + k_i) + \lambda_I I_i \qquad (\lambda_k = 1.25,\; \lambda_I = 0.85)$$

Esta misma masa $m_i$ gobierna tanto la **repulsión de largo alcance** como el **radio visual de la esfera**, garantizando coherencia 1:1 entre peso físico y presencia visual.

### 1.4 Regla asimétrica para conceptos futuros ($V_{\text{fut}}$)
Todo enlace hacia un nodo $f \in V_{\text{fut}}$ se marca con `NodeFlag.FUTURE` y se **excluye** del cálculo de $k_i$, de la detección de comunidades Leiden y de la fuerza sobre nodos reales.

---

## 2. Detección de Comunidades Emergentes (Leiden Jerárquico + OKLCH)

### 2.1 Función objetivo (Modularidad con resolución $\gamma$)
$$Q_\gamma = \frac{1}{2M} \sum_{i,j \in V_{\text{real}}} \left[ w_{ij} - \gamma \frac{k_i k_j}{2M} \right] \delta(c_i, c_j)$$
$$\Delta Q_\gamma(i : A' \to B) = \frac{k_{i,B} - k_{i,A'}}{M} - \gamma \frac{k_i (\Sigma_B - \Sigma_{A'})}{2M^2}$$

### 2.2 Las 3 fases de Leiden en CSR (sin objetos temporales)
1. **Movimiento Local Rápido (*Fast Local Move*):** cola FIFO circular (`Int32Array`), semilla determinista, $\epsilon_Q = 10^{-6}$.
2. **Refinamiento (*Refinement*):** garantiza conectividad interna dentro de cada comunidad ($\theta_{\text{ref}} = 0.01$).
3. **Agregación jerárquica:** contracción de sub-comunidades en super-nodos hasta $\Delta Q \le \epsilon_Q$.

### 2.3 Jerarquía de 2 niveles útiles para Obsidian
- **Nivel Macro ($L_1$, $\gamma_1 \approx 0.75$):** 6–16 grandes dominios de pensamiento (`FieldCluster`).
- **Nivel Meso ($L_0$, $\gamma_0 \approx 1.60$):** sub-núcleos temáticos para HEB y etiquetas de distancia media.

### 2.4 Asignación de color perceptual en OKLCH
1. Matriz de tráfico inter-comunidad $T_{ab} = \frac{\sum_{i \in a,\, j \in b} w_{ij}}{\sqrt{\Sigma_a \Sigma_b}}$.
2. Ordenamiento circular por **vector de Fiedler**.
3. Ángulo de matiz $H_a \in [0^\circ, 360^\circ)$, luminosidad constante $L = 0.68$, croma $C_a = 0.14 + 0.05 \cdot \text{cohesión}(a)$ en **OKLCH**, convertido a sRGB para `clusterColorsRgb`.

---

## 3. Modelo de Energía: LinLog + Repulsión por Grado + Barnes-Hut 3D

### 3.1 Ecuaciones de fuerza sobre cada nodo real $i \in V_{\text{real}}$
$$\vec{F}_i = \sum_{j \in N(i)} \vec{F}_a(i,j) + \sum_{j \neq i} \vec{F}_r(i,j) + \vec{F}_g(i) + \vec{F}_{\text{tax}}(i) + \vec{F}_{\text{anchor}}(i)$$

1. **Atracción LinLog:** $\vec{F}_a(i,j) = k_a\, w_{ij} \, \frac{\ln(1 + d_{ij})}{d_{ij} + \varepsilon_a} \, (\vec{p}_j - \vec{p}_i)$
2. **Repulsión de largo alcance (Barnes-Hut 3D):** $\vec{F}_r(i,j) = -k_r \, \frac{m_i \, m_j}{d_{ij}^2 + \varepsilon_r^2} \, \frac{\vec{p}_j - \vec{p}_i}{d_{ij} + \varepsilon_a}$
3. **Gravedad central débil:** $\vec{F}_g(i) = -k_g \, m_i \, \frac{\vec{p}_i}{\|\vec{p}_i\| + r_0}$
4. **Sesgo taxonómico opcional:** $\vec{F}_{\text{tax}}(i) = k_{\text{tax}} \, (\vec{c}_{L_1(i)} - \vec{p}_i)$, $k_{\text{tax}} \in [0, 0.03]$ (por defecto `0.0`).

### 3.2 Posicionamiento asimétrico del enjambre exterior ($V_{\text{fut}}$)
Cada concepto futuro $f \in V_{\text{fut}}$ se proyecta hacia un cascarón exterior a radio $R_{\text{ext}} = 1.32\,R_{95}$ (o sector dedicado) en la dirección media de sus invocadores reales. Ninguna fuerza de $f$ se acumula sobre $V_{\text{real}}$.

### 3.3 Octree 3D Barnes-Hut plano sin GC (`FlatOctreePool`)
Arrays tipados preasignados (`cx/cy/cz`, `halfSize`, `mass`, `comX/Y/Z`, `children`, `bodyIndex`, `traversalStack` de 256), `MAX_DEPTH = 16`, resumen bottom-up lineal, criterio MAC $\frac{2\cdot\text{halfSize}_q}{d} < \theta$ con $\theta: 1.05 \to 0.75$.

---

## 4. Integrador Adaptativo (*Swing/Traction*), Enfriamiento y Evolución Incremental ($T_i$)

- **Swing / Traction (ForceAtlas2):** $\text{swing}_i = \|\vec{F}_i^{(t)} - \vec{F}_i^{(t-1)}\|$, $\text{traction}_i = \frac{1}{2}\|\vec{F}_i^{(t)} + \vec{F}_i^{(t-1)}\|$, paso efectivo $\eta_i = \frac{s_G^{(t)}}{1 + s_G^{(t)}\sqrt{\text{swing}_i}} \cdot T_i$, desplazamiento acotado por $\Delta_{\max} = 8.0$.
- **Regímenes:** 1. Génesis ($T_i=1.0$), 2. Diferenciación ($T \leftarrow 0.985\,T$), 3. Autosustentación Incremental (nuevas `1.0`, 1-hop `0.45`, 2-hop `0.15`, resto `0.02`, `PINNED` `0.0`, anclaje elástico $k_{\text{anchor}}=0.45$ con umbral de migración $\tau_{\text{mig}}$).
- **Parada estricta (0% CPU):** $E_k^{(t)} < 10^{-3}$ y $d_{\max}^{(t)} < 0.04$ durante 12 ticks consecutivos (o `maxTicks = 350` génesis / `80` incremental).

---

## 5. Tractos Jerárquicos (HEB) Derivados de Leiden

- **Intrazona ($c_0(i) = c_0(j)$):** $\beta_{\text{eff}} = 0.15(1 - w_{ij})$.
- **Inter-subzona ($c_1(i) = c_1(j),\, c_0(i) \neq c_0(j)$):** interpola hacia el punto medio de centroides $L_0$.
- **Tracto inter-campo ($c_1(i) \neq c_1(j)$):** interpola hacia centroides $L_1$ + desplazamiento radial exterior $h_{\text{void}}\,\hat{n}_{\text{out}}$.

---

## 6. Métricas de Auditoría Topológica (< 40 ms en 15K nodos)

1. **Modularidad $Q$:** objetivo $\ge 0.40$.
2. **Correlación de Spearman $\rho$:** objetivo $\ge 0.55$.
3. **Preservación de Vecindario $\text{Recall}@10$ (vía Octree):** objetivo $\ge 0.50$.
4. **Separación de Hubs $H_{\text{sep}}$:** objetivo $\ge 0.18$.

---

## 7. Arquitectura del Worker y Constantes Base

- **Presupuesto RAM en Worker (15K nodos / 100K aristas):** ~7.2 MB (< 10 MB).
- **Protocolo Zero-Copy (`packages/core-graph/src/simulation/protocol.ts`):** `INIT_GRAPH`, `STEP_START`, `PAUSE`, `REHEAT`, `SET_PIN`, `RETURN_BUFFER`, `RUN_AUDIT` $\leftrightarrow$ `COMMUNITIES_READY`, `FRAME_POSITIONS`, `HEB_READY`, `AUDIT_REPORT`.
- **Constantes iniciales:** $k_a = 1.0$, $k_r = 22.0$, $\varepsilon_r = 1.8$, $k_g = 0.18$, $\gamma_1 / \gamma_0 = 0.75 / 1.60$, $\theta_{\text{hot}} / \theta_{\text{cold}} = 1.05 / 0.75$, $k_{\text{anchor}} = 0.45$, $\Delta_{\max} = 8.0$.
- **Empaquetado Obsidian iOS:** Worker compilado inline en `esbuild.config.mjs` e instanciado vía `Blob` + `URL.createObjectURL`.
