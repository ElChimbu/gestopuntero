// Práctica guiada: un paso a la vez, con lo que ve el motor en vivo. La usan la ventana principal
// y el tutorial de uso inicial (ahí va «incrustada»: sin el botón de terminar, el tutorial la maneja).

import { pipeline, type PipelineState } from "../tracking/pipeline";
import type { PrecisionResult } from "../tracking/practice";

function PrecisionResultView({ r, precisionGain }: { r: PrecisionResult; precisionGain: boolean }) {
  // Si el cursor ya tiembla tanto como se corre el clic, el problema es el temblor, no el gesto.
  const shaky = r.jitterPx >= r.medianPx * 0.8;
  return (
    <div className="precision">
      <p>
        Con la pinza, el clic cae adentro de íconos de{" "}
        <strong>{r.targetPx} px</strong> o más (4 de cada 5 veces).
      </p>
      <p className="muted small">
        Se corre {r.medianPx} px típico, {r.worstPx} px el peor de {r.clicks} clics; el cursor quieto tiembla {r.jitterPx} px.
      </p>
      <p className="muted small">
        {shaky
          ? precisionGain
            ? "El temblor pesa más que el gesto: subí el suavizado, acercate a la cámara o mejorá la luz."
            : "El temblor pesa más que el gesto: activá «Precisión al mover lento» (en Puntero) o subí el suavizado, y volvé a medir."
          : "El gesto corre más al cursor que el temblor: separá los dedos sin mover la mano, o prendé la lupa de precisión (en Puntero) para los íconos chicos."}
      </p>
    </div>
  );
}

/** Práctica guiada: un paso a la vez, con lo que ve el motor en vivo. */
export function PracticePanel({ s, embedded = false }: { s: PipelineState; embedded?: boolean }) {
  const p = s.practice!;
  const cur = p.steps[p.index];
  const done = p.steps.filter((x) => x.status === "done").length;
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>Práctica de gestos</h2>
        <span className="muted small">El mouse no se mueve durante la práctica</span>
      </div>
      {p.finished ? (
        <div className="practice-current">
          <strong>
            ¡Listo! {done} de {p.steps.length} gestos salieron.
          </strong>
          {p.measure.suggestedClose !== undefined && (
            <p className="muted">
              Sensibilidad de la pinza ajustada a tu mano: {p.measure.suggestedClose.toFixed(2)}.
            </p>
          )}
          {p.measure.precision && (
            <PrecisionResultView r={p.measure.precision} precisionGain={s.settings.precisionGain} />
          )}
          {p.steps.some((x) => x.status === "skipped") && (
            <p className="muted">Los gestos salteados podés practicarlos de nuevo cuando quieras.</p>
          )}
        </div>
      ) : (
        <div className="practice-current">
          <span className="muted small">
            Paso {p.index + 1} de {p.steps.length}
          </span>
          <strong>{cur.title}</strong>
          <p>{cur.instruction}</p>
          <div className="practice-bar">
            <div style={{ width: `${Math.round(p.progress * 100)}%` }} />
          </div>
          {cur.needed > 1 && (
            <span className="muted small">
              {cur.count} de {cur.needed}
            </span>
          )}
          {cur.id === "precision" && p.measure.precision && (
            <span className="muted small">
              Hasta ahora: el clic se corre {p.measure.precision.medianPx} px (peor {p.measure.precision.worstPx} px)
            </span>
          )}
          {p.hint && <p className="warn small">{cur.hint}</p>}
        </div>
      )}
      <ol className="practice-steps">
        {p.steps.map((x) => (
          <li key={x.id} className={x.status}>
            {x.title}
          </li>
        ))}
      </ol>
      <div className="row">
        {!p.finished && (
          <button className="btn" onClick={() => pipeline.skipPracticeStep()}>
            Saltar este paso
          </button>
        )}
        {!embedded && (
          <button className="btn btn-ghost" onClick={() => pipeline.stopPractice()}>
            {p.finished ? "Cerrar" : "Terminar"}
          </button>
        )}
      </div>
    </section>
  );
}
