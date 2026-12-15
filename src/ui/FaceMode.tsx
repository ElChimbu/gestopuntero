// Pantallas del modo cara: la barra para cambiar de modo, la lista de gestos con su lectura en
// vivo, las calibraciones (alcance de la cabeza y expresiones) y los ajustes propios del modo.

import { useEffect, useRef } from "react";
import { DEFAULT_FACE_THRESHOLDS, type FaceThresholds } from "../engine/faceEngine";
import type { FaceExpr } from "../engine/faceExpr";
import { live, pipeline, type PipelineState } from "../tracking/pipeline";
import type { InputMode, Settings } from "../tracking/settings";
import { Slider, Toggle } from "./controls";

const MODES: { id: InputMode; icon: string; title: string; sub: string }[] = [
  { id: "hands", icon: "✋", title: "Manos", sub: "Apuntá con el índice, clic con la pinza" },
  { id: "face", icon: "🙂", title: "Cara", sub: "La cabeza mueve el cursor, los gestos hacen clic" },
];

/** Barra grande para cambiar entre manos y cara. */
export function ModeTabs({ s }: { s: PipelineState }) {
  const cur = s.settings.inputMode;
  return (
    <nav className="mode-tabs" aria-label="Modo de uso">
      {MODES.map((m) => (
        <button
          key={m.id}
          className={`mode-tab ${cur === m.id ? "is-active" : ""}`}
          aria-pressed={cur === m.id}
          onClick={() => pipeline.setInputMode(m.id)}
        >
          <span className="mode-icon" aria-hidden>
            {m.icon}
          </span>
          <span>
            <strong>{m.title}</strong>
            <small>{m.sub}</small>
          </span>
        </button>
      ))}
    </nav>
  );
}

type Row = {
  key: keyof FaceThresholds;
  setting: keyof Settings;
  name: string;
  does: string;
  how: string;
  value: (e: FaceExpr) => number;
};

const ROWS: Row[] = [
  {
    key: "smile",
    setting: "faceClick",
    name: "Sonrisa",
    does: "Clic",
    how: "Sonreí y sostené un instante. El clic va donde estaba el cursor antes de sonreír.",
    value: (e) => e.smile,
  },
  {
    key: "brows",
    setting: "faceRightClick",
    name: "Cejas arriba",
    does: "Clic derecho",
    how: "Levantá las cejas y sostenelas un instante.",
    value: (e) => e.brows,
  },
  {
    key: "jawOpen",
    setting: "faceDrag",
    name: "Boca abierta",
    does: "Arrastrar",
    how: "Abrí la boca y sostenela: aprieta el botón. Girá la cabeza para arrastrar y cerrala para soltar.",
    value: (e) => e.jawOpen,
  },
  {
    key: "pucker",
    setting: "faceScroll",
    name: "Beso",
    does: "Scroll",
    how: "Fruncí los labios y bajá o subí la cabeza: más lejos, más rápido. Relajalos para terminar.",
    value: (e) => e.pucker,
  },
  {
    key: "eyes",
    setting: "facePause",
    name: "Ojos cerrados",
    does: "Pausar / reactivar",
    how: "Cerrá los dos ojos unos 2 segundos. Parpadear no cuenta.",
    value: (e) => Math.min(e.blinkL, e.blinkR),
  },
];

/** Barras en vivo de cada expresión con la marca del umbral (dibujadas fuera de React). */
function LiveBars({ thresholds, enabled }: { thresholds: FaceThresholds; enabled: Record<string, boolean> }) {
  const fills = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const fresh = performance.now() - live.updatedAt < 500;
      const e = fresh ? live.face?.reading?.expr : null;
      ROWS.forEach((r, i) => {
        const el = fills.current[i];
        if (!el) return;
        const v = e ? r.value(e) : 0;
        el.style.width = `${Math.round(v * 100)}%`;
        el.classList.toggle("over", v >= thresholds[r.key].on);
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [thresholds]);
  return (
    <div className="face-rows">
      {ROWS.map((r, i) => (
        <div key={r.key} className={`face-row ${enabled[r.setting] ? "" : "is-off"}`}>
          <div className="face-row-head">
            <strong>{r.name}</strong>
            <span className="face-does">{enabled[r.setting] ? r.does : `${r.does} (apagado)`}</span>
          </div>
          <div className="face-meter" style={{ ["--on" as string]: `${thresholds[r.key].on * 100}%` }}>
            <div
              className="face-fill"
              ref={(el) => {
                fills.current[i] = el;
              }}
            />
            <span className="face-mark" title="Umbral" />
          </div>
          <small className="muted">{r.how}</small>
        </div>
      ))}
    </div>
  );
}

/** Columna principal del modo cara: los gestos con su lectura en vivo. */
export function FaceMain({ s }: { s: PipelineState }) {
  const st = s.settings;
  const th = st.faceThresholds ?? DEFAULT_FACE_THRESHOLDS;
  const enabled = Object.fromEntries(ROWS.map((r) => [r.setting, Boolean(st[r.setting])]));
  return (
    <section className="card gestures-card">
      <div className="card-head">
        <h2>Gestos de la cara</h2>
        <button className="btn btn-sm" onClick={() => void pipeline.startFaceProbe()}>
          Probar rendimiento
        </button>
      </div>
      <p className="muted">
        <strong>Mover:</strong> girá la cabeza; el cursor sigue a la nariz. Mientras hacés un gesto el cursor se
        queda quieto, así el clic cae donde apuntabas.
      </p>
      <LiveBars thresholds={th} enabled={enabled} />
      <p className="muted small">
        La barra se pone verde al pasar la marca. Si un gesto se dispara solo, o no llega, calibrá las expresiones.
        Hablar no arrastra ni hace scroll: la boca que se abre y se cierra seguido no cuenta.
      </p>
    </section>
  );
}

/** Calibración de las expresiones, paso a paso (no mueve el mouse). */
export function FaceCalibPanel({ s }: { s: PipelineState }) {
  const c = s.faceCalib!;
  if (c.done && c.result) {
    const weak = c.result.weak;
    const names = Object.fromEntries(ROWS.map((r) => [r.key, r.name]));
    return (
      <section className="card practice">
        <div className="card-head">
          <h2>Calibración de expresiones</h2>
        </div>
        {weak.length < ROWS.length ? (
          <p>Listo: los umbrales quedaron ajustados a tu cara, por encima de lo que hace cuando hablás o leés.</p>
        ) : (
          <p>No se calibró ningún gesto: siguen los ajustes de fábrica.</p>
        )}
        {weak.length > 0 && weak.length < ROWS.length && (
          <p className="warn">
            {weak.map((k) => names[k]).join(", ")}: no se separó lo suficiente de tu cara relajada (o lo salteaste).
            Queda con el ajuste de fábrica; podés apagarlo o volver a calibrar haciendo el gesto más marcado.
          </p>
        )}
        <div className="row">
          <button className="btn btn-primary" onClick={() => pipeline.cancelExprCalibration()}>
            Cerrar
          </button>
          <button className="btn" onClick={() => pipeline.startExprCalibration()}>
            Repetir
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>
          Calibrar expresiones · {c.index + 1} de {c.total}
        </h2>
        <span className="muted small">El mouse no se mueve</span>
      </div>
      <h3>{c.step.title}</h3>
      <p>{c.step.instruction}</p>
      <div className="practice-bar" aria-label="Avance del paso">
        <div style={{ width: `${Math.round(c.progress * 100)}%` }} />
      </div>
      <p className="muted small">
        {c.noFace ? "No veo tu cara: mirá a la cámara." : c.recording ? "Grabando…" : "Preparate…"}
      </p>
      <div className="row">
        <button className="btn" onClick={() => pipeline.skipExprStep()}>
          Saltear este gesto
        </button>
        <button className="btn btn-ghost" onClick={() => pipeline.cancelExprCalibration()}>
          Cancelar
        </button>
      </div>
    </section>
  );
}

/** Columna lateral del modo cara: primeros pasos, calibraciones y ajustes del modo. */
export function FaceSide({ s }: { s: PipelineState }) {
  const st = s.settings;
  const calibrating = s.calibPhase === "corner1" || s.calibPhase === "corner2";
  const steps = [
    { done: s.camera === "running" && s.faceModel === "ready", label: "Mirá a la cámara (se carga el modelo de caras)" },
    { done: !!st.faceRect, label: "Calibrá hasta dónde girás la cabeza" },
    { done: !!st.faceThresholds, label: "Calibrá tus expresiones" },
    { done: s.enabled, label: "Activá el control" },
  ];
  return (
    <>
      <section className="card">
        <h2>Primeros pasos con la cara</h2>
        <ol className="steps">
          {steps.map((x) => (
            <li key={x.label} className={x.done ? "done" : ""}>
              {x.label}
            </li>
          ))}
        </ol>
        <p className="muted small">
          Sentate a la distancia de siempre, con la cara bien iluminada de frente. Los anteojos andan; una luz fuerte
          detrás tuyo, no.
        </p>
      </section>

      <section className="card">
        <h2>Calibración de la cara</h2>
        <div className="field">
          <span>Alcance de la cabeza {st.faceRect ? "· calibrado" : "· de fábrica"}</span>
          <div className="row">
            <button className="btn" onClick={() => pipeline.startCalibration()} disabled={calibrating || !!s.faceCalib}>
              Calibrar alcance
            </button>
            {st.faceRect && (
              <button className="btn btn-ghost" onClick={() => pipeline.resetFaceCalibration("rect")}>
                Restablecer
              </button>
            )}
          </div>
          <small className="muted">Apuntás con la nariz a dos esquinas de la pantalla, girando la cabeza sin forzar.</small>
        </div>
        <div className="field">
          <span>Expresiones {st.faceThresholds ? "· calibradas" : "· de fábrica"}</span>
          <div className="row">
            <button className="btn" onClick={() => pipeline.startExprCalibration()} disabled={calibrating || !!s.faceCalib}>
              Calibrar expresiones
            </button>
            {st.faceThresholds && (
              <button className="btn btn-ghost" onClick={() => pipeline.resetFaceCalibration("thresholds")}>
                Restablecer
              </button>
            )}
          </div>
          <small className="muted">
            Unos 30 s: cara relajada, un rato hablando y cada gesto. Así hablar o sonreír un poco no hace clic.
          </small>
        </div>
      </section>

      <section className="card">
        <h2>Gestos y cursor</h2>
        <Toggle k="faceClick" s={s}>
          Sonrisa = clic
        </Toggle>
        <Toggle k="faceRightClick" s={s}>
          Cejas arriba = clic derecho
        </Toggle>
        <Toggle k="faceDrag" s={s}>
          Boca abierta = arrastrar
        </Toggle>
        <Toggle k="faceScroll" s={s}>
          Beso + cabeza arriba/abajo = scroll
        </Toggle>
        <Toggle k="facePause" s={s}>
          Ojos cerrados 2 s = pausar / reactivar
        </Toggle>
        <Toggle k="scrollInvert" s={s}>
          Invertir el scroll
        </Toggle>
        <Slider
          label="Suavizado del cursor"
          value={st.faceSmoothing}
          min={0}
          max={1}
          step={0.05}
          format={(v) => `${Math.round(v * 100)} %`}
          ends={["Directo", "Muy suave"]}
          onChange={(v) => pipeline.setSetting("faceSmoothing", v)}
        />
        {st.adminOnly && st.facePause && (
          <p className="muted small">Con «solo el admin», cerrar los ojos solo pausa: para reactivar usá el atajo.</p>
        )}
      </section>
    </>
  );
}
