# GestoPuntero

Controlá el cursor real de Windows 10/11 con gestos de una mano frente a la webcam. Se instala, se calibra una vez y queda trabajando desde la bandeja del sistema mientras usás otras aplicaciones. Todo el procesamiento es local y sin conexión: no se graba ni se envía imagen ni sonido (el micrófono, opcional, solo se abre con el control activo para reconocer aplausos). Si registrás tu cara como admin (opcional), se guardan solo medidas entre puntos de la cara, nunca una imagen, y no salen de la PC.

| Gesto | Cómo |
|---|---|
| Apuntar | Mové la mano con el índice extendido |
| Clic | Chasquido de dedos (pulgar contra medio), o pinza pulgar-índice breve. Configurable: solo chasquido, solo pinza, ambos, o **gatillo de pistola** (índice apuntando y pulgar levantado; bajá el pulgar contra el costado del índice y levantalo) |
| Arrastrar | Mantené la pinza pulgar-índice (o el gatillo abajo), mové la mano y abrila (o levantá el pulgar) para soltar |
| Clic central | Tocá pulgar y medio y separalos sin chasquear (abre enlaces en pestaña nueva) |
| Clic derecho | Juntá pulgar y anular. Con *Deslizar* apagado, también cuenta en la «V» (pulgar sobre el anular) |
| Scroll | Cerrá el puño y arrastrá la página (arriba/abajo y a los costados); abrí la mano para soltar |
| Deslizar | Apagado por defecto (se activa en ajustes). Índice y medio extendidos (una «V») y mové la mano rápido hacia un costado: pestaña siguiente/anterior (o escritorio virtual, o atrás/adelante). Para repetir, soltá la pose o quedate quieto un momento |
| Cambiar de ventana | Apagado por defecto (se activa en ajustes). Hacé 🤙 (pulgar y meñique estirados, los otros tres dedos cerrados) y sostenelo: se abre Alt + Tab con la ventana anterior marcada. Mové la mano de costado para pasar de ventana (cada media palma, una) y abrí la mano para elegir; el puño cancela. Mostrarla y soltarla enseguida vuelve a la ventana anterior |
| Perilla de volumen | Apagada por defecto (se activa en ajustes). Curvá los dedos como agarrando una perilla grande (la «garra») y quedate quieto medio segundo: el anillo del cursor se llena y la perilla queda agarrada. Girá la mano en sentido horario para subir y antihorario para bajar (2 % cada 10°); abrí la mano para soltar. Para recorrer más, soltá y volvé a agarrar enseguida, o dejala girada más de 60° y sigue sola |
| Aplauso | Con las manos a la vista: pausa toda la multimedia que suena; otro aplauso reanuda |
| Marco | Dos «L» en las esquinas opuestas de un rectángulo (índices horizontales como en una foto, o verticales como un director), sostenido ~⅓ s: pantalla completa del video del monitor principal |
| Zoom | Cerrá los dos puños a la vez (≤0,3 s de diferencia), esperá un instante y separalos para acercar o juntalos para alejar (Ctrl + rueda, como mucho 2 muescas por cuadro: navegador, Office, visores de fotos, mapas). No arranca durante un scroll |
| Pausa | Atajo global (por defecto **Ctrl + Alt + G**) o menú de la bandeja |

En la vista previa, cada mano muestra qué reconoce el motor (L, puño, pinza, pulgar+medio…) y, con dos manos, por qué el marco todavía no se cumple. Sirve para ajustar la postura.

## Uso diario

1. Abrí GestoPuntero y elegí tu cámara.
2. **Calibrar**: hay dos perfiles por cámara, **Escritorio** y **Sillón**. En cada uno llevá el índice a la esquina superior izquierda de tu alcance cómodo y quedate quieto ~1 s; repetí en la esquina inferior derecha (Espacio marca al instante, Esc cancela). En modo automático se usa el perfil cuyo tamaño de mano se parece más al actual: desde el sillón la mano se ve más chica.
   Opcional: **Practicar gestos** te pide cada gesto, muestra si salió y ajusta la sensibilidad de la pinza a tu mano. Durante la práctica el mouse no se mueve.
3. **Activar control** (la app siempre arranca en pausa).
4. Cerrá la ventana o tocá **Enviar a la bandeja**: el control sigue activo. Para salir, ícono de la bandeja → **Salir** (libera la webcam y termina el proceso).

## Varios monitores

El alcance calibrado de la mano se mapea a **todas las pantallas** según su disposición en Windows (Configuración → Pantalla), usando coordenadas del escritorio virtual. Si los monitores tienen distinto tamaño o están desalineados, el cursor se pega al borde real más cercano y nunca queda en una zona sin pantalla. En *Pantallas* podés limitarlo a la principal para ganar precisión. Si conectás o desconectás un monitor, se adapta solo.

## Otras funciones

- **Perspectiva**: los dedos se clasifican por ángulos 3D de sus articulaciones y la pinza se mide con una escala de palma que combina ancho y largo, así una mano inclinada o de costado se reconoce igual. Un frame aislado raro no cambia el estado (mediana de 3 frames).
- **Clic sin corrimiento**: el clic se hace donde estaba el cursor justo antes de que los dedos empezaran a moverse, no donde quedó después. Se busca ese momento en el primer cuadro del gesto (sin esperar a la mediana) y la ventana se mide también en cuadros, así que a 13–15 fps vuelve hasta ~6 cuadros atrás en lugar de quedarse corta.
- **Gatillo de pistola** (en *Clic izquierdo con*): pensado para íconos chicos, porque bajar el pulgar casi no mueve la mano. El pulgar tiene que estar levantado para «cargar»: con el pulgar apoyado en reposo no dispara. En este modo la pinza no hace clic; el clic derecho (anular) y el central (medio) siguen andando.
- **Probar precisión** (en *Gestos*): cinco clics con la mano quieta y te dice, en píxeles reales del escritorio, cuánto se corre el clic, cuánto tiembla el cursor quieto y desde qué tamaño de ícono acertás 4 de cada 5 veces. Si el temblor pesa más que el gesto, sugiere suavizado o luz; si no, probar otro tipo de clic y volver a medir. Como toda la práctica, no mueve el mouse real.
- **Grabar muestras** (en *Gestos*): te guía por 11 poses (apuntar, palma, puño, pinza, pulgar y medio, pulgar y anular, pistola, gatillo abajo, «V», 🤙, garra). En cada una te da 2 s para acomodar la mano y graba unos 3,5 s mientras la movés despacio. El tiempo no corre si no ve la mano. Se guardan **solo los 21 puntos de la mano** (en la imagen y en metros), la mano y la pose, nunca imagen. Al terminar muestra qué porcentaje de cuadros de cada pose reconocen las reglas actuales y con qué la confunden; es una aproximación, sin los tiempos ni la histéresis del motor. **Guardar muestras** escribe un JSON en `Documentos\GestoPuntero\muestras` (nada se guarda si no lo pedís) y **Abrir carpeta** la muestra en el Explorador. Es la base para ajustar las reglas con datos reales y, más adelante, entrenar un clasificador. Mientras graba el control queda en pausa, y activarlo corta la grabación.
- **Precisión al mover lento** (apagada por defecto, en *Puntero*): con la mano lenta el cursor recorre menos que la mano, hasta 0,4 veces, así que un ajuste fino sobre un ícono chico pide un movimiento más grande y el temblor también se achica. Un movimiento rápido vuelve a 1:1 y recupera la correspondencia de siempre entre mano y pantalla. Afecta al puntero y al arrastre. Si la prueba de precisión dice que pesa más el temblor, la sugiere.
- **Cambiar de ventana con 🤙** (apagado por defecto, en *Gestos*): Alt + Tab sin apuntar. Mientras el selector está abierto el cursor queda quieto y no hay clics. Alt queda apretado como un botón en un arrastre, así que tiene las mismas protecciones: si se pierde la mano, pausás, tocás el mouse físico, el WebView deja de mandar cuadros (perro guardián, 0,7 s), se cierra la app o el selector queda abierto 8 s sin moverse, se cancela con Esc y se suelta Alt. Después de cerrarlo hay que soltar la pose para volver a abrirlo. No se abre en medio de un arrastre. Tiene paso en la práctica y pose en el grabador de muestras.
- **Perilla de volumen** (apagada por defecto, en *Gestos*): cambia el volumen general de Windows (la salida predeterminada) y el indicador muestra el nivel («🔊 Volumen 46 % ▮▮▮▮▮»). Se desbloquea con la garra quieta 0,5 s; mientras está agarrada el cursor queda quieto y no hay clics. Girar 10° es un paso de 2 % (hace falta pasar 8° para el primero, así un temblor no lo mueve), y como mucho 3 pasos por cuadro. Soltar y volver a agarrar antes de 1,5 s sigue sin esperar, con el cero en el nuevo agarre (trinquete). Girada más de 60°, sigue sola de a un paso cada 0,2 s. Se suelta sola si se pierde la mano, al pausar o tras 4 s agarrada sin girar; después de soltarse sola hay que abrir la mano antes de volver a agarrar. Cada paso es relativo al volumen actual, así que convive con el teclado y la bandeja. Subir con el sonido silenciado le quita el silencio. Con el mouse físico en uso, la perilla también cede. Tiene paso en la práctica y pose en el grabador.
- **Prioridad al mouse físico**: si movés el mouse o el touchpad reales (más de 6 px netos; un temblor del sensor o de la mesa no cuenta) o tocás un botón o la rueda, los gestos (incluidos zoom y deslizar) ceden el control 1,2 s y se suelta cualquier arrastre en curso.
- **Calibración y formato de imagen**: la calibración guarda la proporción de la cámara (4:3, 16:9…) y la app la vuelve a pedir al abrirla. Si otra app dejó la cámara en otro formato, se usa el área por defecto y se avisa que hay que recalibrar.
- **Avisos de calidad** en la vista previa y en el indicador (una vez cada 2 min): poca luz, cámara lenta, reconocimiento lento, mano lejos, mano en el borde, seguimiento que se corta.
- **Registro de diagnóstico** con tope de 1 MB (se guarda una copia anterior).
- **Indicador en pantalla**: una píldora breve abajo al centro (no toma el foco, deja pasar los clics) confirma pausa/activación, aplauso, pantalla completa y avisos.
- **Mini-cámara flotante** (apagada por defecto; en *Ajustes* o en el menú de la bandeja): una ventanita siempre arriba que muestra el cuadro de la cámara, el **área calibrada** y el punto con el que apunta tu mano, en ámbar si se sale del área (el cursor queda pegado al borde). Sigue andando con la configuración minimizada o en la bandeja, que es justo cuando la vista previa se apaga para ahorrar CPU. No lleva imagen: solo unas pocas coordenadas, y únicamente cuando algo cambia. No toma el foco; se arrastra desde arriba (con el mouse o con gestos), recuerda dónde la dejaste y se cierra con la **×**. Opcional: **ocultarla en capturas, grabaciones y pantalla compartida** (Teams, Zoom, OBS), que sigue viéndose en tu monitor; viene apagado para que aparezca si grabás una demostración.
- **Inicio con Windows** (en la bandeja) y opción de **activar el control al iniciar**.
- **Mano que controla**: automática, derecha o izquierda, cuando la cámara ve dos manos.
- **Mano fija** (apagada por defecto, en *Dos manos*): para cuando hay más gente frente a la cámara. Al activar el control nadie lo tiene hasta que alguien muestra la **palma abierta y quieta 1 s** (la vista previa marca el avance y el indicador avisa «tenés el control»). Desde ahí se sigue solo a esa mano por posición y tamaño: la de otra persona, aunque esté más cerca de la cámara o pase por delante, no mueve el cursor. Si tu mano no se ve durante 3 s, el control se suelta (con el botón liberado) y hay que volver a mostrar la palma. Si elegiste mano derecha o izquierda, solo esa puede tomarlo. En pausa, calibración y práctica no aplica.
- **Solo el admin** (con la mano fija, apagado por defecto): «Registrar mi cara como admin» mira tu cara unos segundos (solo vos frente a la cámara, moviendo apenas la cabeza) y guarda una plantilla de **números**: las distancias entre 18 puntos rígidos de la cara (ojos, nariz, frente, pómulos, mandíbula) divididas por la distancia entre los ojos, con su media y su variación. **No se guarda ninguna imagen**, queda en el perfil de la app de esta PC y se borra con «Borrar mi cara». Con *Solo el admin* prendido, cuando alguien sostiene la palma para tomar el control se mira la cara de esa persona (la que está del mismo lado que la mano) en algunos cuadros de ese segundo, y el control se lo lleva solo si se parece a la plantilla. Si no, el indicador avisa «No te reconozco como admin» y nadie puede reclamar durante 1,5 s. El modelo de caras se carga recién al registrarte o al activar la opción, y fuera del reclamo no corre: no suma costo por cuadro. La tarjeta muestra el último parecido medido (menos es más parecido; se acepta hasta 2,5) para ver qué tan holgado queda.
- **Clic por permanencia** (accesibilidad, apagado por defecto, en *Puntero*): dejar el cursor quieto entre 0,5 y 2 s hace clic. Un anillo alrededor del cursor real muestra cuánto falta. Para el siguiente hay que mover el cursor un poco; tampoco cuenta al aparecer la mano ni después de un scroll, un deslizar o un gesto de dos manos, hasta que muevas el cursor. Convive con la pinza y el chasquido.
- **Cámara movida** (en *Calibración y perfiles*): si en los últimos ~30 s de uso la mano que apunta se sale seguido del área calibrada por un lado y no llega al otro, el área se corre (mismo tamaño) y avisa con **Deshacer** y **Recalibrar**. Cuenta solo la mano en movimiento apuntando (una mano en reposo a la vista no suma) y exige haber recorrido el área en ambos ejes en esos 30 s. El ajuste se aplica con el cursor libre, nunca en medio de una pinza o un arrastre. Si se apaga el ajuste automático, solo avisa y ofrece **Ajustar el área**. Después de un ajuste espera un minuto antes de volver a revisar. Trabajar siempre en una parte de la pantalla no lo dispara: hace falta salirse del área.
- **Perfiles por aplicación**: en la tarjeta del mismo nombre, «Crear perfil para…» agrega la app que tenías al frente. Se usa solo el nombre del ejecutable de la ventana al frente, no el título; si no se puede leer (proceso protegido), rigen los ajustes generales. Cada app puede cambiar la velocidad e inercia del scroll, el suavizado y el tipo de clic, o **pausar los gestos** mientras está al frente (útil en juegos: el mouse físico sigue andando). Al abrir GestoPuntero para editar se mantiene el perfil de la app de la que venías. La app al frente se consulta cada 0,4 s.
- **Modo reposo**: si no aparece ninguna mano durante 2 minutos, se analizan 5 cuadros por segundo en lugar de todos. Al mostrar la mano vuelve enseguida al ritmo normal (el primer movimiento puede tardar hasta 0,2 s). La ventana muestra «reposo» junto a los fps.

## Desarrollo en Windows

Requisitos: Node 20+, Rust estable (`rustup`, toolchain MSVC), Visual Studio Build Tools con «Desarrollo para el escritorio con C++». WebView2 ya viene con Windows 10/11 actualizados.

```powershell
npm install
npm run app:dev        # copia WASM + modelo a public/ y abre la app con recarga en caliente
```

## Instalador

```powershell
npm run app:build
```

Genera `src-tauri\target\release\bundle\nsis\GestoPuntero_0.4.1_x64-setup.exe` (instalación por usuario, sin permisos de administrador). Los modelos `hand_landmarker.task` y `face_landmarker.task` (este último solo para reconocer al admin, ~3,7 MB) y los archivos WASM de MediaPipe quedan embebidos en el ejecutable: la app instalada funciona sin conexión. `npm run assets` descarga los modelos oficiales la primera vez (o tomalos de `HAND_MODEL_PATH` y `FACE_MODEL_PATH`).

El workflow `.github/workflows/windows.yml` corre en `windows-latest` en cada push y pull request: tipos de TypeScript, pruebas del motor, pruebas y Clippy (sin advertencias) de Rust, y el instalador, que publica como artefacto.

**Firma del instalador.** Sin firma, Windows SmartScreen muestra «Windows protegió tu PC» al instalar (se sigue con *Más información → Ejecutar de todas formas*). Para firmar hace falta un certificado de firma de código (OV o EV, de una autoridad como Sectigo, DigiCert o SSL.com; o Azure Trusted Signing). Con el certificado en `.pfx`, cargá dos secretos en el repositorio de GitHub: `WINDOWS_CERTIFICATE` (el `.pfx` en base64: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`) y `WINDOWS_CERTIFICATE_PASSWORD`. El workflow lo importa y firma el `.exe` y el instalador con sello de tiempo. Para firmar en tu PC: instalá el certificado en *Usuario actual → Personal* y agregá su huella en `tauri.conf.json` → `bundle.windows.certificateThumbprint`.

## Pruebas

```powershell
npm test                                                        # motor de gestos (Vitest)
cargo test --manifest-path src-tauri/crates/input-exec/Cargo.toml   # ejecutor de entrada (Rust)
```

- `src/engine/__tests__/gestureEngine.test.ts`: frames sintéticos de una mano (21 puntos de imagen + 3D). Cubre: pinza sostenida = una sola pulsación, liberación única, clic sin movimiento entre pulsar y soltar, clic en la posición previa a curvar el índice, histéresis, arrastre, temblor sin arrastre, pérdida de la mano en pleno arrastre → `leftUp`, parpadeo breve sin soltar, posición neutra obligatoria al recuperar la mano, pausa con botón presionado, scroll arriba/abajo/centro, salida del scroll sin clic ni salto, y una sesión mixta donde cada pulsación tiene exactamente una liberación.
- `src/engine/__tests__/fixtures/real-hands.json`: puntos reales de MediaPipe sacados de una foto del gesto de marco (y su espejo); la prueba verifica que se reconoce.
- `src/tracking/__tests__/scheduler.test.ts`: la búsqueda de la segunda mano corre ~1 de cada 5 cuadros, toma todos mientras ve dos manos, y el modo reposo baja a 5 cuadros por segundo y despierta al ver una mano o al activar el control.
- `src/tracking/__tests__/clapCore.test.ts`: el detector de sonido acepta aplausos y rechaza pitidos, notificaciones, voz sostenida y golpes graves.
- `src/engine/__tests__/twoHands.test.ts`: aplauso (con y sin desaparición de una mano al chocar), acercamiento lento sin aplauso, rebotes, puños; marco sostenido, marco breve, alternancia y poses que no forman un rectángulo.
- `src/engine/__tests__/newGestures.test.ts`: deslizar (una vez por movimiento, sin mover el cursor, sin el gesto contrario al volver, quieto para repetir, lento no cuenta, desactivado, «V» sin clic derecho, clic central intacto) y zoom con los puños (separar/juntar, quietos no hacen nada, abrir una mano lo termina, el puño no hace scroll durante el zoom).
- Scroll con el puño (dirección, inversión, horizontal, inercia, formar el puño sin clic), clic derecho, perspectivas (mano inclinada, de costado, rotada) y varios monitores están en `gestureEngine.test.ts`.
- `src/tracking/__tests__/drift.test.ts`: cámara movida (corre el área sin cambiarle el tamaño; usar toda o parte del área no la toca; salirse por los dos lados no es estar corrida; una mano en reposo no cuenta; exige recorrer ambos ejes; espera ~25 s de uso y un minuto entre ajustes; no sale de la imagen).
- `src/engine/__tests__/reviewFixes.test.ts`: correcciones de la revisión (zoom con puños simultáneos, máximo 2 pasos por cuadro y sin scroll en curso; permanencia tras scroll, deslizar o dos manos; deslizar apagado por defecto y «V» como clic derecho).
- Clic por permanencia en `newGestures.test.ts`: un clic por pausa, hay que moverse para el siguiente, la mano recién aparecida no cuenta, el progreso se reinicia al moverse, no suma un clic encima de una pinza.
- `src/tracking/__tests__/appProfiles.test.ts`: perfiles por aplicación (qué cambia, búsqueda por ejecutable, volver a «General», datos guardados rotos, mantener la app de trabajo al abrir GestoPuntero).
- `src/tracking/__tests__/calibration.test.ts`: calibración por dos esquinas (espera quieta, reinicio al moverse o perder la mano, esquinas muy cerca, segunda esquina sobre la primera, cancelar) y evaluación de la prueba de segundo plano.
- `src/tracking/__tests__/`: además, recuperación automática, perfiles Escritorio/Sillón, avisos de calidad, práctica guiada y preferencias.
- `src-tauri/crates/input-exec`: agrupación de movimientos conservando el orden de pulsaciones, descarte de pulsaciones duplicadas, pausa que libera, perro guardián que suelta el botón si dejan de llegar lotes, cierre que libera.

## Arquitectura

```
Cámara ──MediaStreamTrackProcessor──▶ Worker (fuera de React)
                                        ├─ MediaPipe Hand Landmarker (GPU, respaldo CPU):
                                        │    uno de 1 mano en cada cuadro + uno de 2 manos cada 150 ms
                                        │    (toma todos los cuadros mientras vea dos manos, y 1,5 s más)
                                        ├─ solo el frame más reciente; los atrasados se descartan
                                        ├─ GestureEngine (mano que controla) → move · leftDown · leftUp ·
                                        │                                     rightClick · middleClick · scroll ·
                                        │                                     hscroll · swipe
                                        └─ TwoHandGestures → mediaToggle · fullscreenToggle · zoom
Hilo de la interfaz: reenvía cada lote ──invoke──▶ Rust
Rust: hilo input-exec → SendInput sobre el escritorio virtual (orden preservado, mouse físico primero)
      hilo de sistema → multimedia (GlobalSystemMediaTransportControls) · pantalla completa
      bandeja · RegisterHotKey · monitores · indicador flotante · estado de pausa · diagnóstico
```

Módulos del lado de la interfaz (`src/tracking/`):

| Archivo | Qué hace |
|---|---|
| `pipeline.ts` | Orquesta todo y expone `pipeline.store` a React; no tiene lógica propia de gestos |
| `camera.ts` | Abre la cámara, envía los cuadros al worker (flujo, pista o imágenes), vista previa y fps reales |
| `calibration.ts` | Calibración por dos esquinas (pura, con pruebas) |
| `background.ts` | Prueba de segundo plano (pura, con pruebas) |
| `workerConfig.ts` | Preferencias → configuración del motor |
| `appProfiles.ts` | Perfiles por aplicación (puro, con pruebas) |
| `drift.ts` | Detecta que la cámara se movió y corre el área (puro, con pruebas) |
| `audio.ts`, `clapCore.ts` | Micrófono y detector de golpes para el aplauso |
| `recovery.ts`, `profiles.ts`, `quality.ts`, `practice.ts`, `scheduler.ts` | Políticas puras: recuperación, perfiles, avisos, práctica, reposo y segunda mano |
| `tracker.worker.ts` | MediaPipe + motor de gestos, fuera del hilo de la interfaz |

El motor (`src/engine/`) no depende del navegador ni de Windows: recibe puntos de la mano y devuelve acciones. Es la pieza que se reutilizaría en otra plataforma.

- **Segundo plano.** El seguimiento no depende de `requestAnimationFrame` ni de timers del hilo principal: los frames llegan al worker como un flujo y las acciones vuelven por mensajes. Además, el WebView2 se inicia con `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows` y sin el cálculo de oclusión nativo, y el proceso se excluye del modo eficiencia (EcoQoS) de Windows 11.
- **Recuperación automática.** Si la cámara deja de enviar imagen 3 s (típico al volver de la suspensión), se reinicia; si está desconectada u ocupada, se reintenta cada 5, 10, 30 y 60 s. Si el reconocimiento falla varias veces seguidas, se rehace, y si la placa de video falla dos veces en dos minutos pasa a la CPU. Si el worker deja de responder 6 s, se crea de nuevo. Todo queda en el registro y se avisa en pantalla.
- **Seguridad del botón.** El motor libera al pausar, perder la mano (>200 ms), perder la cámara o salir; Rust vuelve a liberar al pausar/salir y tiene un perro guardián: si el botón quedó presionado y no llegan lotes durante 700 ms, lo suelta.
- **Clic estable.** La pinza se mide como distancia pulgar–índice / ancho de palma (puntos 3D, no cambia al rotar la mano) con umbrales distintos para cerrar y abrir. Mientras los dedos se acercan, el vector del índice se congela, y la pulsación se emite en la posición previa al acercamiento.
- **Calibración** en coordenadas de la vista espejada, mapeada al monitor principal y limitada a sus bordes; se guarda por cámara.

## Prueba en segundo plano (hito técnico)

La app mide sola el ritmo de seguimiento mientras la ventana está oculta. Activá el control, enviá la app a la bandeja, trabajá ≥ 60 s en el Explorador y volvé a abrirla: la tarjeta **Segundo plano** muestra fps promedio y mínimo, tiempo de inferencia y lotes por segundo que llegaron a Windows, con OK / revisar. El detalle queda en `%LOCALAPPDATA%\ar.gestopuntero.app\logs\diagnostico.log` (ruta exacta en el pie de la ventana).

## Problemas frecuentes

- **Sin permiso de cámara**: Configuración → Privacidad y seguridad → Cámara → activá el acceso y «Permitir que las aplicaciones de escritorio accedan a la cámara». Reintentar.
- **Cámara ocupada**: cerrá Teams/Zoom/Cámara u otra app que la use. Si se desconecta en uso, el botón se libera y la app se reanuda sola al reconectarla.
- **El atajo no se registra**: otra app lo usa; elegí otro en la tarjeta *Atajo global*.
- **No hace clic en ciertas ventanas**: Windows impide que una app normal controle ventanas abiertas como administrador (Administrador de tareas, instaladores). Es una restricción de seguridad (UIPI).

## Limitaciones conocidas

- **Aplauso y micrófono**: a 30 fps la cámara ve el choque de las manos borroso y MediaPipe suele perderlas, así que el aplauso se escucha además con el micrófono (opcional, activado por defecto). El micrófono se abre solo con el control activo, no graba ni envía audio: mide la energía en bloques de 3 ms y busca un golpe corto, agudo y sin tono. Para contar, la cámara tiene que haber visto dos manos en el último segundo y medio, así que la música de los parlantes no pausa sola. Un redoble de caja en la música con las manos levantadas podría colarse.
- **Zoom y deslizar**: el zoom usa puños y no pinzas porque una pinza de la mano que controla ya presiona el botón; mientras los dos puños están cerrados el puntero espera y el puño no hace scroll. *Deslizar* viene apagado; con él activo, en la «V» el pulgar puede sujetar el anular sin que eso sea clic derecho, y si hacés el clic derecho con el medio extendido y el meñique cerrado, se toma como «V». Con *Deslizar* apagado, esa «V» sí cuenta como clic derecho. El zoom exige cerrar los dos puños casi a la vez (≤0,3 s) y no arranca durante un scroll. Atrás/adelante usa las teclas de navegador, que entienden los navegadores y el Explorador.
- **Cambiar de ventana**: la pose 🤙 y el paso de media palma por ventana salen de manos sintéticas; todavía no se probaron con una mano real. Si en tu cámara el pulgar abierto no se reconoce bien, la pose no abre. Con una ventana de administrador al frente, Windows no deja que una app común le mande teclas (lo mismo que con los clics). Cancelar manda Esc: si el selector ya se había cerrado por otro lado, ese Esc le llega a la ventana al frente.
- **Perilla de volumen**: la garra y el giro salen de manos sintéticas. La parte más incierta es la garra con una mano real: puede confundirse con un puño a medio cerrar o no reconocerse si el pulgar queda cerca del índice; para eso está la pose «Garra» del grabador. El giro se mide en la imagen (línea muñeca → nudillo del medio), así que con la mano muy de canto los puntos de MediaPipe empeoran. Cambia solo la salida predeterminada de Windows, no el volumen de cada app.
- **Gatillo**: los umbrales (dispara por debajo de 0,40 palmas del costado del índice, se carga por encima de 0,62) salen de manos sintéticas; todavía no se ajustaron con una mano real frente a la webcam. Si con el pulgar levantado no se carga, o se dispara solo, contalo con el valor que muestra la prueba de precisión.
- **Chasquido**: se reconoce por la postura (pulgar contra la punta del medio) seguida de un cierre brusco del medio hacia la palma. Si tu cámara pierde la mano en el chasquido, el motor espera ~250 ms a recuperarla; si no vuelve, no hay clic.
- **Aplauso (multimedia)**: pausa las apps que se registran en los controles multimedia de Windows (Spotify, navegadores, Reproductor multimedia, VLC reciente…). Solo lo que siga sonando ~0,3 s después de pausar (juegos, reproductores viejos, llamadas, otra pestaña) se **silencia** desde el Mezclador de volumen, en todas las salidas de audio; el siguiente aplauso reanuda lo pausado y le devuelve el sonido a lo silenciado, aunque haya pasado mucho tiempo. No se tocan los sonidos de Windows ni las sesiones que ya silenciaste vos (se identifica cada sesión, así que una silenciada a mano sigue silenciada). Si la app se cierra con algo silenciado, le devuelve el sonido al salir; si se cierra de golpe, lo devuelve al volver a abrirla. Si una app silenciada por GestoPuntero se cierra y se vuelve a abrir, el siguiente aplauso igual le devuelve el sonido; si al aplaudir sigue cerrada, GestoPuntero la olvida: si Windows recuerda el silencio de esa app, quitalo en el Mezclador de volumen. Se puede apagar en *Dos manos*. Un juego silenciado sigue corriendo: silenciar no lo pone en pausa.
- **Marco**: si el navegador tiene un cursor de texto activo (buscador, barra de direcciones), no envía nada y avisa. Los navegadores no siempre exponen ese cursor, así que es una protección parcial. En navegadores envía «F», que es el atajo de pantalla completa de YouTube, Netflix, Twitch, Vimeo y la mayoría de los reproductores web; en otras páginas no hace nada. VLC/mpv usan «F», MPC y el Reproductor de Windows Media Alt+Enter, PotPlayer Enter y el resto F11.
- **Precisión al mover lento**: mientras la mano se mueve lento, la mano y el cursor se van desfasando (hasta un cuarto de pantalla como mucho). Hasta que hagas un movimiento rápido, el borde de la pantalla del lado al que avanzaste puede quedar un poco más lejos de lo habitual. Los umbrales de velocidad (lento por debajo de 0,08 altos de pantalla por segundo, normal desde 0,45) salen de cuentas, no de una mano real.
- **Mano fija**: la mano se reconoce por dónde está y por su tamaño en la imagen, no por quién es. Si otra persona pone la mano justo donde estaba la tuya mientras la tuya no se ve (menos de 3 s), puede quedarse con el control. MediaPipe sigue como mucho dos manos: con tres o más a la vista, la tuya puede no estar entre las que mira. Mientras haya otra mano a la vista se usa el reconocedor de dos manos en continuo, que gasta más CPU.
- **Solo el admin**: **no es seguridad**. Compara proporciones de la cara, así que distingue entre las pocas personas de una casa u oficina, pero un familiar parecido, una foto o un ángulo muy de perfil lo pueden confundir. El umbral (2,5) y la firma se probaron solo con caras sintéticas; todavía no con caras reales frente a la webcam. Una vez que el admin tomó el control, se sigue a la mano como en la mano fija común: la cara no se vuelve a mirar hasta el próximo reclamo. Qué cara es de qué mano se decide por cercanía de costado (la cara más próxima en horizontal, hasta 3 anchos de cara): si dos personas están muy juntas, la mano de una puede asociarse a la cara de la otra. Durante el segundo del reclamo, el modelo de caras corre en uno de cada dos cuadros y en la PC de 2 núcleos los fps pueden bajar en ese momento.
- **Dos manos**: la segunda mano se busca cada 150 ms, no en cada cuadro (con `numHands: 2` MediaPipe corre el detector de palmas en todos los cuadros mientras ve una sola). En una PC de 2 núcleos sin placa de video, con una mano a la vista, pasó de 10 a 13–15 fps y la inferencia media de 94 a 70–80 ms. Un gesto de dos manos puede tardar hasta 150 ms más en empezar a seguirse; el marco y el aplauso ya esperan más que eso. Si no usás aplauso ni marco, desactivalos y el segundo reconocedor ni se carga.

## Próximo paso

- Smart TV con una Raspberry Pi: el motor de gestos (`src/engine/`) ya no depende del navegador ni de Windows; falta la capa de cámara, reconocimiento y entrada para Linux.

## Estado de la verificación

Se desarrolla en un entorno Linux sin Windows ni webcam física; lo que depende de Windows se prueba en tu PC.

**Verificado acá:**
- 250 pruebas de TypeScript (motor de gestos, perilla de volumen, cambiar de ventana con 🤙, mano fija, grabador de muestras y evaluación de las reglas, reconocimiento del admin con caras sintéticas, precisión al mover lento, gatillo de pistola, clic sin corrimiento a 14 fps, dos manos, zoom, deslizar, permanencia, cámara movida, correcciones de la revisión, recuperación, perfiles de cámara y de app, calidad, práctica y prueba de precisión, mini-cámara, configuración vieja, calibración, reposo) y 27 del ejecutor Rust (incluidos los pasos de volumen y Alt del selector de ventanas con perro guardián, pausa, cierre y mouse físico).
- Clippy sin advertencias en la app y el ejecutor, compilando para Windows x64; el instalador NSIS se genera por compilación cruzada.
- En Chrome (mismo motor que WebView2) con cámara simulada: control con video real de una mano; marco con una foto real (pantalla completa); aplauso con sonido sintético (pausa); calibración; práctica guiada sin enviar nada a Windows; reinicio del worker y de la cámara sin perder el control; avisos de calidad. Rendimiento en CPU de 2 núcleos sin placa de video: 13–15 fps, inferencia de 70–80 ms.

**A probar en tu PC con webcam:**
1. Hito técnico: control activo, app en la bandeja, Explorador al frente ≥ 60 s → la tarjeta *Segundo plano* debe decir OK.
2. Clic sobre un botón chico (p. ej. la X de una pestaña) sin que el cursor se desplace.
3. Arrastrar una ventana del Explorador por la barra de título con la app en la bandeja.
4. Pérdida de seguimiento a mitad de un arrastre (sacá la mano del cuadro): la ventana debe soltarse.
5. Atajo global con otra ventana enfocada, menú de la bandeja, y **Salir** apagando la luz de la cámara.
6. Modo reposo: 2 minutos sin manos → «reposo» junto a los fps; al mostrar la mano responde enseguida.
7. Aplauso con un juego o un reproductor viejo sonando: se silencia y el siguiente aplauso le devuelve el sonido (mirá el Mezclador de volumen).
8. Perfiles por aplicación: perfil con «Pausar los gestos» para un juego; al pasar a esa ventana el cursor deja de seguir la mano.
9. Zoom con los dos puños en el navegador y deslizar con dos dedos (activalo antes en ajustes) entre pestañas, escritorios virtuales y atrás/adelante.
10. Clic por permanencia: el anillo aparece centrado en el cursor también en el segundo monitor y con escalado distinto de 100 %.
11. Cámara movida: corré la webcam unos centímetros de costado y usá el control ~30 s; tiene que aparecer el aviso con Deshacer.
12. Pinza (clic) y arrastre sobre una ventana de otra app que no tenía el foco: el clic no debe volverse arrastre ni lo arrastrado saltar.
13. Mano en reposo visible abajo 1 min con la recalibración automática activa: el área no debe correrse.
14. Aplauso con YouTube sonando: se pausa y NO queda silenciado en el Mezclador de volumen.
15. Silenciá a mano una de dos sesiones de la misma app y aplaudí dos veces: la silenciada a mano sigue silenciada.
16. Con algo silenciado por un aplauso, matá GestoPuntero desde el Administrador de tareas y reabrilo: vuelve el sonido.
17. Usá el mouse físico mientras la otra mano hace zoom o deslizar: no pasa nada hasta 1,2 s después.
18. Zoom: cerrar los dos puños a la vez funciona; un puño quieto de la otra mano durante un scroll no hace zoom.
19. Aplaudí con un juego sonando (se silencia), cerrá el juego, volvé a abrirlo y aplaudí de nuevo: recupera el sonido.
20. **Probar precisión** con cada tipo de clic (pinza, chasquido, gatillo): anotá el «íconos de N px» de cada uno. Es lo que dice cuál conviene y si el problema es el temblor o el gesto.
21. Gatillo de pistola: con el pulgar levantado tiene que cargarse (la práctica lo marca), bajarlo hace clic sin correr el cursor, y con el pulgar apoyado en reposo no dispara solo. Probalo también con la mano un poco girada.
22. Clic sobre la X de una pestaña con la pinza, comparando con la versión anterior: el clic tendría que caer donde apuntabas aunque la PC vaya a 13–15 fps.
23. Mini-cámara: activala, minimizá la configuración y mandala a la bandeja; el punto tiene que seguir a la mano y ponerse ámbar al salir del área. Al aparecer no debe robarle el foco a la ventana en la que estás escribiendo.
24. Mini-cámara: arrastrala a otro monitor (con el mouse y con gestos), cerrala con la × y reabrí la app: vuelve apagada; activala de nuevo y aparece donde la dejaste. Desconectá ese monitor: tiene que volver a un lugar visible.
25. Mini-cámara con «Ocultar en capturas»: en una captura de pantalla (Win + Mayús + S) o en OBS no aparece; en el monitor sí. Sin la opción, aparece en la grabación.
26. Mano fija con otra persona a la vista: tomá el control con la palma y que la otra persona mueva la mano cerca de la tuya y delante de la cámara; el cursor tiene que seguir solo a la tuya. Bajá la mano 1 s y volvé a subirla: seguís con el control. Bajala más de 3 s: aparece «Se soltó la mano fija» y la otra persona puede tomarlo con su palma.
27. Precisión al mover lento: corré **Probar precisión** con la opción apagada y prendida y compará los «íconos de N px». Con la opción prendida, después de un ajuste lento un movimiento rápido tiene que devolverte a los bordes de la pantalla sin tener que recalibrar.
28. Admin: registrá tu cara (que se complete la barra sin avisos), prendé *Solo el admin*, activá el control y tomalo con la palma: tiene que aceptarte en 1–2 s. Anotá el «último parecido» en varias tomas (con otra luz, con anteojos, más lejos).
29. Admin con otra persona: que la otra persona sostenga la palma a la vista. Tiene que aparecer «No te reconozco como admin» y el cursor no se mueve. Anotá también su parecido: si queda cerca de 2,5, el umbral hay que ajustarlo.
30. Admin y rendimiento: en la PC de 2 núcleos, mirá los fps durante el reclamo (pueden bajar ese segundo) y comprobá que después vuelven a 13–15. «Borrar mi cara» tiene que apagar *Solo el admin* y dejar la tarjeta como al principio.
31. Grabar muestras: completá las 11 poses. La barra avanza solo con la mano a la vista, el mouse no se mueve y al final aparece la tabla. **Guardar muestras** crea el JSON en `Documentos\GestoPuntero\muestras` y **Abrir carpeta** lo muestra. Pasame ese archivo (o la tabla): con eso ajusto las reglas con tu mano real y vemos si vale la pena un clasificador.
32. Cambiar de ventana: activalo en *Gestos*, abrí tres o cuatro ventanas y hacé 🤙. Tiene que abrirse Alt + Tab y quedarse abierto mientras sostenés la pose; mové la mano de costado y comprobá que pasa de a una ventana sin saltear, y que abrir la mano elige. Probá también: mostrar y soltar rápido (vuelve a la anterior), el puño (cancela y no hace scroll), sacar la mano de la cámara y tocar el mouse con el selector abierto (se cierra y **Alt no queda apretado**: escribí algo después para comprobarlo). Contame si la pose se confunde con la pistola o con el puño.
33. Perilla de volumen: activala en *Gestos*, poné música y hacé la garra quieta: el anillo del cursor se llena en medio segundo y el indicador dice el volumen al girar. Comprobá que horario sube, que un temblor no lo cambia, que soltar y volver a agarrar enseguida sigue desde ahí, que girada más de 60° sigue sola y que al abrir la mano el cursor vuelve a moverse sin hacer clic. Probá también que apuntar, el puño del scroll y la pinza **no** desbloquean la perilla por accidente. Anotá cuántos grados podés girar cómodo y si 2 % por paso te parece mucho o poco.
