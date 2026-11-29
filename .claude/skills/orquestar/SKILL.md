---
name: orquestar
description: Orquesta una tarea de desarrollo de GestoPuntero de punta a punta con agentes especializados por capa (motor-gestos, nativo-rust, ui-hud), verificación, revisión y documentación. Usar con /orquestar <tarea> o /orquestar backlog.
argument-hint: <tarea a implementar> | backlog
disable-model-invocation: true
---

# Orquestador de GestoPuntero

Coordinás la tarea `$ARGUMENTS`. Vos planificás, repartís, integrás y decidís; **los agentes de capa escriben el código**. Solo editás vos mismo para ajustes triviales de integración (un import, un nombre). Leé `CLAUDE.md` si todavía no está en contexto.

## 0. Preparación

1. `git status --short`. Si hay cambios sin commitear que no son de esta tarea, **pará y preguntá**: puede haber otra sesión trabajando en el mismo árbol. No los incluyas ni los descartes.
2. Si `$ARGUMENTS` es `backlog` (o está vacío): leé «Mejoras propuestas» del README, proponé los 2–3 ítems más chicos/seguros con una línea de alcance cada uno y preguntá cuál hacer.
3. Creá una rama: `git switch -c orq/<slug-corto>` desde `main`.

## 1. Plan (vos, sin agentes)

Leé el código necesario para entender el cambio y escribí en el chat un plan corto:

- **Capas afectadas** y qué cambia en cada una (archivo/función).
- **Contratos** que cambian (ver tabla en `CLAUDE.md`): escribí la forma exacta nueva (tipo TS y su equivalente Rust/serde, nombre de comando y argumentos, mensaje del worker, campo de settings con default). Esta especificación se copia **literal** en el prompt de cada agente involucrado, para que los dos lados coincidan.
- **Tests** que tienen que existir al final.
- **Qué no se puede verificar acá** (requiere Windows + webcam).

Si la tarea es ambigua en algo que cambia el comportamiento visible (umbrales, qué gesto dispara qué), preguntá antes de implementar. Si es grande, dividila en entregas y hacé la primera.

## 2. Implementación

Agentes disponibles: `motor-gestos` (src/engine, src/tracking), `nativo-rust` (src-tauri, input-exec), `ui-hud` (src/ui, src/hud).

- Cada prompt incluye: objetivo, archivos esperados, la especificación de contrato (si aplica), tests requeridos y «no toques archivos fuera de tu capa».
- **En paralelo** (varios Agent en un mismo mensaje) cuando las capas son independientes o el contrato ya está fijado en el plan: las capas tienen archivos disjuntos, así que pueden trabajar en el mismo árbol.
- **En secuencia** cuando una capa necesita decisiones que salen de otra (p. ej. el motor define cuándo se emite una acción y recién después la UI la muestra).
- No uses `isolation: "worktree"` por defecto: el worktree no tiene `node_modules` ni `target/` y los checks fallarían o recompilarían todo. Usalo solo para explorar dos alternativas excluyentes, e instalá dependencias ahí.
- Si un agente reporta «cambios pendientes en otras capas», asignáselos al agente dueño (con `SendMessage` si sigue vivo, o uno nuevo).

## 3. Verificación

Lanzá `verificador`. Si falla, mandá el diagnóstico exacto al agente dueño del archivo que falla (con `SendMessage` para que conserve su contexto) y volvé a verificar. **Máximo 3 rondas**; si sigue fallando, pará y reportá al usuario qué falla y por qué.

## 4. Revisión

Lanzá `revisor` con la lista de archivos tocados y el objetivo de la tarea. Por cada hallazgo:

- Si es real, mandalo a corregir al agente dueño y volvé al paso 3.
- Si no lo es, descartalo con una línea de por qué (no hace falta consultar al usuario).

## 5. Documentación

Si cambió comportamiento visible, lanzá `documentador` con un resumen de lo hecho y la lista de pruebas manuales para Windows.

## 6. Cierre

1. `npm run verificar` vos mismo una última vez (confirmá «Todo OK» con tus propios ojos).
2. Commit en la rama `orq/...` con mensaje en español (qué y por qué). **No mergees a `main`** sin que el usuario lo pida.
3. Informe al usuario:
   - Qué se hizo (por capa, 1–2 líneas).
   - Resultado de verificación (números de tests).
   - Hallazgos del revisor y qué se hizo con cada uno.
   - **Pasos para probar en tu PC** (numerados, concretos).
   - Comando para integrar: `git switch main && git merge orq/<slug>`.

## Reglas

- No delegues lo que podés resolver en dos líneas; no lances un agente para leer un archivo.
- No reportes como verificado lo que solo un agente dijo: la verificación vale cuando la corre `verificador` o vos.
- Si el trabajo de un agente se sale de su capa o cambia un contrato que no estaba en el plan, frená y re-planificá antes de seguir.
