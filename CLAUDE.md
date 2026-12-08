# GestoPuntero — guía para agentes

App de escritorio para Windows 10/11 (Tauri 2 + React 19 + MediaPipe en un Web Worker + Rust) que mueve el cursor real con gestos frente a la webcam. El `README.md` es la especificación de comportamiento y también el registro de qué está verificado: si cambiás comportamiento, el README cambia en el mismo trabajo.

## Idioma

- Textos de UI, README, comentarios y mensajes de commit: **español rioplatense** (voseo: «Mové», «Tocá»), como el código existente.
- Identificadores en el idioma en que ya estén (el código mezcla inglés en nombres y español en comentarios; seguí el archivo).

## Capas y dueños

| Capa | Archivos | Agente |
|---|---|---|
| Motor de gestos (puro, sin DOM) | `src/engine/**` | `motor-gestos` |
| Seguimiento (worker, cámara, audio, calibración, perfiles) | `src/tracking/**` | `motor-gestos` |
| UI y HUD | `src/ui/**`, `src/hud/**`, `index.html`, `hud.html` | `ui-hud` |
| Puente JS→nativo | `src/native/bridge.ts` | quien cambie el contrato (ver abajo) |
| App nativa | `src-tauri/src/**`, `Cargo.toml`, `tauri.conf.json`, `capabilities/` | `nativo-rust` |
| Ejecutor de entrada | `src-tauri/crates/input-exec/**` | `nativo-rust` |

## Contratos entre capas (cambiarlos de un solo lado rompe la app sin que falle ningún test)

1. **`Action`**: `src/engine/types.ts` ↔ `enum Action` en `src-tauri/crates/input-exec/src/lib.rs` (serde `tag = "type"`, camelCase; `hscroll` tiene rename explícito).
2. **Mensajes del worker**: `ToWorker` / `FromWorker` en `src/tracking/protocol.ts` ↔ `tracker.worker.ts` y `pipeline.ts`.
3. **Comandos Tauri**: `invoke("...")` en `src/native/bridge.ts` ↔ `generate_handler![...]` en `src-tauri/src/lib.rs` (nombres y forma de argumentos, snake_case en Rust / camelCase en JS).
4. **Configuración persistida**: `src/tracking/settings.ts` (localStorage). Campo nuevo ⇒ valor por defecto, y una config vieja guardada tiene que seguir cargando.

## Invariantes que no se negocian

- **Nunca queda un botón apretado**: pérdida de seguimiento, pausa, worker reiniciado, mouse físico o cierre ⇒ `leftUp`. El ejecutor Rust tiene perro guardián; no lo debilites.
- **Prioridad al mouse físico** (umbral 6 px netos, cesión 1,2 s).
- **Privacidad**: todo local. Nada de red, telemetría, ni guardar imagen/audio. El micrófono solo se abre con el control activo y alguna función que lo necesite.
- **Práctica y calibración no envían input a Windows.**
- **Presupuesto por cuadro**: PC objetivo de 2 núcleos sin GPU, 13–15 fps, inferencia 70–80 ms. Nada de trabajo O(n²) ni allocations grandes por cuadro en el worker o el motor.
- La app siempre arranca en pausa.

## Comandos

```powershell
npm run verificar          # typecheck + vitest + cargo test/clippy de input-exec + clippy de la app (resumen corto)
npm run verificar -- ts    # solo TypeScript
npm run verificar -- rust  # solo Rust
npm test                   # solo vitest
```

`input-exec` no es miembro de un workspace: sus tests se corren desde su carpeta (el script ya lo hace). La app (`src-tauri`) tiene pocos tests unitarios (lógica pura, como la ubicación del teclado); el resto se valida con clippy.

## Pruebas

- Lógica de gestos ⇒ test en `src/engine/__tests__` con `synthHand.ts` (mano sintética con poses, rotación y pinzas) o con `fixtures/real-hands.json`.
- Lógica de seguimiento pura ⇒ test en `src/tracking/__tests__`.
- Rust ⇒ tests en el crate con un `Injector` en memoria; nada que toque `SendInput` en tests.
- Lo que solo se puede probar en Windows con webcam va a la lista «A probar en tu PC» del README, no se declara verificado.
