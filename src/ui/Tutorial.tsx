// Tutorial de uso inicial: ocupa la ventana, un paso por pantalla, con la cámara siempre a la vista.
// El recorrido (qué paso sigue, cuándo se cumple) vive en `tracking/tutorial.ts`; acá solo se muestra.
// Mientras está abierto el control queda en pausa: la calibración y la práctica no mueven el mouse.

import type { ReactNode } from "react";
import { pipeline, type PipelineState } from "../tracking/pipeline";
import type { Settings } from "../tracking/settings";
import { BASIC_PRACTICE, type TutorialStepId } from "../tracking/tutorial";
import { PracticePanel } from "./PracticePanel";
import { Preview } from "./Preview";

const STEP_TITLE: Record<TutorialStepId, string> = {
  welcome: "Bienvenida",
  camera: "Cámara",
  calibrate: "Alcance",
  basics: "Lo básico",
  pause: "Pausar",
  extras: "¿Más gestos?",
  extrasPractice: "Gestos extra",
  done: "Listo",
};

/** Gestos que se pueden sumar al salir del modo simple, con lo que hacen en dos palabras. */
const EXTRAS: { k: keyof Settings; label: string; how: string }[] = [
  { k: "middleClick", label: "Clic central", how: "tocar pulgar y medio y separarlos (abre enlaces en otra pestaña)" },
  { k: "rightClick", label: "Clic derecho", how: "tocar pulgar y anular" },
  { k: "windowSwitch", label: "Cambiar de ventana", how: "🤙 abre Alt + Tab, bajar el pulgar pasa, abrir la mano elige" },
  { k: "volumeKnob", label: "Perilla de volumen", how: "la «garra» quieta y girar la mano" },
  { k: "swipe", label: "Deslizar", how: "índice y medio en «V» y un movimiento rápido de costado" },
  { k: "clap", label: "Aplauso", how: "pausar o reanudar la música o el video" },
  { k: "frame", label: "Marco", how: "dos «L» como encuadrando una foto: pantalla completa del video" },
  { k: "zoom", label: "Zoom", how: "los dos puños: separarlos acerca y juntarlos aleja" },
];

function Check({ k, s, children }: { k: keyof Settings; s: PipelineState; children: ReactNode }) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        checked={Boolean(s.settings[k])}
        onChange={(e) => pipeline.setSetting(k, e.target.checked as never)}
      />
      <span className="switch" aria-hidden />
      <span>{children}</span>
    </label>
  );
}

function Welcome() {
  return (
    <>
      <h2>Tu mano como mouse</h2>
      <p>
        GestoPuntero mueve el cursor de Windows con tu mano frente a la webcam. En unos minutos te mostramos cómo
        apuntar, hacer clic, arrastrar y hacer scroll, y cómo pausarlo cuando quieras usar las manos para otra cosa.
      </p>
      <ul className="tutorial-list">
        <li>Todo pasa en esta PC: la imagen de la cámara no se guarda ni sale a internet.</li>
        <li>La app arranca siempre en pausa: nada se mueve hasta que tocás «Activar control».</li>
        <li>Durante el tutorial el mouse no se mueve: es solo práctica.</li>
      </ul>
    </>
  );
}

function Camera({ s }: { s: PipelineState }) {
  const t = s.tutorial!;
  return (
    <>
      <h2>Que la cámara te vea</h2>
      <label className="field">
        <span>Cámara</span>
        <select value={s.cameraId ?? ""} onChange={(e) => pipeline.selectCamera(e.target.value)}>
          {s.cameras.length === 0 && <option value="">(sin cámaras detectadas)</option>}
          {s.cameras.map((c) => (
            <option key={c.deviceId} value={c.deviceId}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <p>
        Sentate como vas a usar la PC y levantá una mano frente a la cámara, con la palma hacia ella. Cuando se dibuja
        el esqueleto de la mano sobre la imagen, te está viendo bien.
      </p>
      <div className="practice-bar" aria-label="Mano a la vista">
        <div style={{ width: `${Math.round(t.handProgress * 100)}%` }} />
      </div>
      {t.ready ? (
        <p className="ok">✓ Te veo la mano.</p>
      ) : s.camera !== "running" || s.model !== "ready" ? (
        <p className="muted small">Esperando la cámara…</p>
      ) : (
        <p className="muted small">
          Mejor con luz de frente (no una ventana atrás tuyo) y la mano entera adentro de la imagen.
        </p>
      )}
    </>
  );
}

function Calibrate({ s }: { s: PipelineState }) {
  const t = s.tutorial!;
  const calibrating = s.calibPhase === "corner1" || s.calibPhase === "corner2";
  const hadOne = !!s.profiles.profiles.desk;
  return (
    <>
      <h2>Tu alcance</h2>
      <p>
        Le mostrás a la app hasta dónde llega tu mano cómoda: apuntás con el índice a la esquina de arriba a la
        izquierda y después a la de abajo a la derecha. Cada esquina se marca sola cuando te quedás quieto un segundo.
      </p>
      <p className="muted small">
        No estires el brazo de más: lo que alcances cómodo va a ser toda la pantalla. Si después te cansa, se puede
        recalibrar cuando quieras.
      </p>
      {calibrating ? (
        <>
          <p>
            <strong>{s.calibMessage}</strong>
          </p>
          <div className="row">
            <button className="btn" onClick={() => pipeline.captureNow()} disabled={!s.handVisible}>
              Marcar ahora
            </button>
            <button className="btn btn-ghost" onClick={() => pipeline.cancelCalibration()}>
              Cancelar
            </button>
          </div>
          <p className="muted small">Espacio marca la esquina ya · Esc cancela</p>
        </>
      ) : (
        <div className="row">
          <button
            className={`btn ${t.calibrated ? "" : "btn-primary"}`}
            onClick={() => pipeline.startCalibration("desk")}
            disabled={s.camera !== "running" || s.model !== "ready"}
          >
            {t.calibrated || hadOne ? "Calibrar de nuevo" : "Calibrar"}
          </button>
        </div>
      )}
      {t.calibrated && !calibrating && <p className="ok">✓ Listo: tu alcance quedó guardado.</p>}
      {!t.calibrated && !calibrating && hadOne && (
        <p className="muted small">Ya tenías una calibración: si te queda cómoda, podés seguir con esa.</p>
      )}
    </>
  );
}

function Basics({ s }: { s: PipelineState }) {
  return (
    <>
      <h2>Lo básico</h2>
      <p>Con cuatro gestos ya podés usar la PC. Practicalos acá: el mouse no se mueve.</p>
      {s.practice ? (
        <PracticePanel s={s} embedded />
      ) : (
        <button className="btn btn-primary" onClick={() => void pipeline.startPractice(BASIC_PRACTICE)}>
          Empezar la práctica
        </button>
      )}
      <dl className="gestures">
        <dt>Apuntar</dt>
        <dd>Mové la mano con el índice extendido.</dd>
        <dt>Clic</dt>
        <dd>Juntá pulgar e índice y separalos enseguida. Dos seguidos = doble clic.</dd>
        <dt>Arrastrar</dt>
        <dd>Mantené la pinza y mové la mano; abrila para soltar.</dd>
        <dt>Scroll</dt>
        <dd>Cerrá el puño y movelo hacia arriba o hacia abajo.</dd>
      </dl>
    </>
  );
}

function Pause({ s }: { s: PipelineState }) {
  const t = s.tutorial!;
  const hk = s.hotkey;
  return (
    <>
      <h2>Pausar y retomar</h2>
      <p>
        Cuando quieras usar las manos para otra cosa (escribir, tomar algo, gesticular en una llamada), pausá el
        control:
      </p>
      <ul className="tutorial-list">
        <li>
          {hk?.registered ? (
            <>
              Con el atajo <kbd>{hk.label}</kbd>, desde cualquier ventana.
            </>
          ) : (
            "Desde el ícono de GestoPuntero en la bandeja, al lado del reloj."
          )}
        </li>
        {s.settings.timeOut && (
          <li>
            Con la «T» de tiempo fuera: una mano plana arriba y la otra vertical debajo, con los dedos tocando la
            palma, sostenida medio segundo. Otra «T» lo reactiva.
          </li>
        )}
        <li>Si agarrás el mouse de verdad, toma el control enseguida; la mano espera un momento antes de volver.</li>
        <li>Si la mano sale de la cámara, el cursor se queda quieto y nada queda apretado.</li>
      </ul>
      {s.settings.timeOut &&
        (t.timeOutSeen ? (
          <p className="ok">✓ ¡Así se pausa! (acá es práctica: el control sigue en pausa)</p>
        ) : (
          <p className="muted">
            Probá la «T» ahora{s.timeOutProgress > 0 ? `: sostenela… ${Math.round(s.timeOutProgress * 100)} %` : "."}
          </p>
        ))}
    </>
  );
}

function Extras({ s }: { s: PipelineState }) {
  const simple = s.settings.simpleMode;
  const any = EXTRAS.some((x) => s.settings[x.k]);
  return (
    <>
      <h2>¿Más gestos?</h2>
      <p>
        {simple
          ? "Ahora está prendido el modo simple: solo apuntar, la pinza y el puño, para que nada se dispare sin querer. Si querés, sumá otros gestos:"
          : "Estos son los gestos extra. Elegí cuáles querés tener prendidos:"}
      </p>
      <div className="tutorial-extras">
        {EXTRAS.map((x) => (
          <Check key={x.k} k={x.k} s={s}>
            <strong>{x.label}</strong>: {x.how}
          </Check>
        ))}
      </div>
      <p className="muted small">Podés cambiarlos cuando quieras en la ventana principal (tarjeta Gestos).</p>
      <div className="row">
        <button className="btn btn-primary" disabled={!any} onClick={() => pipeline.tutorialChooseExtras(true)}>
          Practicar los que elegí
        </button>
        <button className="btn" onClick={() => pipeline.tutorialChooseExtras(false)}>
          {simple ? "Quedarme con lo simple" : "Seguir sin practicarlos"}
        </button>
      </div>
    </>
  );
}

function ExtrasPractice({ s }: { s: PipelineState }) {
  return (
    <>
      <h2>Gestos extra</h2>
      <p>Probá cada gesto que elegiste. Si alguno no sale, saltealo: lo podés practicar después.</p>
      {s.practice ? <PracticePanel s={s} embedded /> : <p className="muted">No hay gestos extra prendidos.</p>}
    </>
  );
}

function Done({ s }: { s: PipelineState }) {
  const canEnable = s.camera === "running" && s.model === "ready";
  return (
    <>
      <h2>¡Listo!</h2>
      <p>Ya sabés lo necesario. Cuando actives el control, tu mano mueve el cursor de verdad.</p>
      <ul className="tutorial-list">
        <li>Podés minimizar la ventana: GestoPuntero sigue andando en la bandeja.</li>
        <li>Si algo se dispara sin querer, prendé el modo simple (tarjeta Gestos).</li>
        <li>Para repetir este tutorial: «Ver tutorial», en Primeros pasos.</li>
      </ul>
      <div className="row">
        <button
          className="btn btn-primary btn-lg"
          disabled={!canEnable}
          onClick={() => {
            pipeline.closeTutorial();
            pipeline.toggle();
          }}
        >
          Activar control
        </button>
        <button className="btn" onClick={() => pipeline.closeTutorial()}>
          Cerrar y seguir en pausa
        </button>
      </div>
    </>
  );
}

export function Tutorial({ s }: { s: PipelineState }) {
  const t = s.tutorial!;
  const body = (() => {
    switch (t.step) {
      case "welcome":
        return <Welcome />;
      case "camera":
        return <Camera s={s} />;
      case "calibrate":
        return <Calibrate s={s} />;
      case "basics":
        return <Basics s={s} />;
      case "pause":
        return <Pause s={s} />;
      case "extras":
        return <Extras s={s} />;
      case "extrasPractice":
        return <ExtrasPractice s={s} />;
      case "done":
        return <Done s={s} />;
    }
  })();
  // en «más gestos» y en el final los botones propios del paso reemplazan a «Siguiente»
  const showNext = t.step !== "extras" && t.step !== "done";
  return (
    <main className="tutorial" aria-label="Tutorial de uso inicial">
      <section className="tutorial-cam">
        <Preview s={s} />
      </section>
      <section className="card tutorial-card">
        <div className="card-head">
          <span className="muted small">
            Paso {t.index + 1} de {t.total} · {STEP_TITLE[t.step]}
          </span>
          {t.step !== "done" && (
            <button className="link" onClick={() => pipeline.closeTutorial()}>
              Saltar tutorial
            </button>
          )}
        </div>
        <div className="tutorial-dots" aria-hidden>
          {Array.from({ length: t.total }, (_, i) => (
            <span key={i} className={i < t.index ? "done" : i === t.index ? "current" : ""} />
          ))}
        </div>
        <div className="tutorial-body">{body}</div>
        <div className="row tutorial-nav">
          {t.index > 0 && (
            <button className="btn btn-ghost" onClick={() => pipeline.tutorialBack()}>
              Atrás
            </button>
          )}
          {showNext && (
            <button className={`btn ${t.ready ? "btn-primary" : ""}`} onClick={() => pipeline.tutorialNext()}>
              {t.step === "welcome" ? "Empezar" : t.ready ? "Siguiente" : "Seguir igual"}
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
