// Prueba del modo cara (fase 0): mide cuánto tarda el modelo de caras en esta PC y muestra en vivo
// cómo responde cada expresión. No mueve el mouse; el resultado queda en el registro de diagnóstico.

import { EXPR_KEYS, EXPR_LABEL } from "../engine/faceExpr";
import { pipeline, type PipelineState } from "../tracking/pipeline";

const VERDICT = {
  ok: "✓ Alcanza: esta PC puede seguir la cara tan rápido como sigue las manos.",
  tight: "Justo: andaría, pero con menos cuadros por segundo que con las manos (el cursor iría más a los saltos).",
  slow: "No alcanza en esta PC: el modo cara andaría muy a los saltos.",
} as const;

/** una expresión que no pasa de esto cuando la hacés no sirve como gesto */
const LOW_PEAK = 0.4;

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div className="probe-bar">
      <span>{label}</span>
      <div className="practice-bar">
        <div style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
      <span className="muted small">{value.toFixed(2)}</span>
    </div>
  );
}

export function FaceProbePanel({ s }: { s: PipelineState }) {
  const p = s.faceProbe!;
  const r = p.result;
  const running = p.phase === "loading" || p.phase === "warmup" || p.phase === "measuring";
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>Prueba del modo cara{p.cpu ? " · sin placa de video" : ""}</h2>
        <span className="muted small">El mouse no se mueve durante la prueba</span>
      </div>

      {p.phase === "loading" && <p>Cargando el reconocimiento de caras…</p>}
      {p.cpu && running && (
        <p className="muted small">
          Simulando una PC sin placa de video: el modelo de caras corre en el procesador, como en la PC objetivo.
        </p>
      )}
      {p.phase === "warmup" && <p>Preparando el modelo (los primeros cuadros no cuentan)…</p>}
      {(p.phase === "warmup" || p.phase === "measuring") && (
        <>
          <p>Mirá a la cámara y hacé cada gesto un par de segundos, relajando la cara entre uno y otro:</p>
          <ol className="probe-list">
            <li>Levantá las cejas, abrí la boca, sonreí y fruncí los labios como un beso.</li>
            <li>Guiñá el ojo izquierdo y después el derecho; cerrá los dos.</li>
            <li>Inflá los cachetes.</li>
            <li>Torcé la boca hacia tu izquierda y después hacia tu derecha (fijate qué barra sube con cada lado).</li>
            <li>Fruncí la nariz; fruncí el ceño (cejas abajo, como enojado).</li>
            <li>Girá la cabeza a los costados, arriba y abajo, e inclinala hacia cada hombro.</li>
          </ol>
          <div className="practice-bar" aria-label="Avance de la medición">
            <div style={{ width: `${Math.round(p.progress * 100)}%` }} />
          </div>
          {p.live ? (
            <div className="probe-bars">
              {EXPR_KEYS.map((k) => (
                <Bar key={k} label={EXPR_LABEL[k]} value={p.live!.expr[k]} />
              ))}
              <p className="muted small">
                Cabeza: giro {p.live.yaw === null ? "—" : `${Math.round(p.live.yaw)}°`}, inclinación{" "}
                {p.live.pitch === null ? "—" : `${Math.round(p.live.pitch)}°`}, hacia los hombros{" "}
                {p.live.roll == null ? "—" : `${Math.round(p.live.roll)}°`}
                {p.lastMs !== null && ` · ${p.lastMs} ms este cuadro`}
              </p>
            </div>
          ) : (
            <p className="warn small">No veo tu cara: mirá de frente a la cámara, con luz de frente.</p>
          )}
        </>
      )}

      {p.phase === "error" && <p className="warn">{p.error}</p>}

      {r && (
        <div className="practice-current">
          <strong>{VERDICT[r.verdict]}</strong>
          <p>
            El modelo de caras tardó <strong>{r.medianMs} ms</strong> por cuadro (el 90 % en menos de {r.p90Ms} ms)
            {r.handMs !== null && <>; el de manos, {r.handMs} ms</>}. Se procesaron {r.fps} cuadros por segundo
            {r.delegate === "GPU" ? ", con la placa de video" : r.delegate === "CPU" ? ", en el procesador" : ""}.
          </p>
          {r.simulated && (
            <p className="muted small">
              Simulación sin placa: el límite es {Math.round(1000 / 13)} ms por cuadro (13 por segundo). Es aproximada:
              un procesador más viejo o más lento que este puede tardar bastante más.
            </p>
          )}
          {!r.simulated && r.delegate === "GPU" && (
            <p className="muted small">
              Esta PC usó la placa de video. Para saber cómo andaría en una PC sin placa, probá «Simular sin placa de
              video».
            </p>
          )}
          {r.facePct < 80 && (
            <p className="warn small">
              Tu cara se vio en el {r.facePct} % de los cuadros: con más luz o mirando de frente debería ser casi siempre.
            </p>
          )}
          <p className="muted small">
            Lo más alto que llegó cada expresión. Para que un gesto sirva tiene que pasar de {LOW_PEAK} cuando lo hacés
            (y quedar bajo cuando no):
          </p>
          <div className="probe-bars">
            {EXPR_KEYS.map((k) => (
              <Bar key={k} label={`${EXPR_LABEL[k]}${r.peak[k] < LOW_PEAK ? " (¿lo probaste?)" : ""}`} value={r.peak[k]} />
            ))}
          </div>
          <p className="muted small">
            Cabeza: giro de {r.yawRange ? `${r.yawRange[0]}° a ${r.yawRange[1]}°` : "—"}, inclinación de{" "}
            {r.pitchRange ? `${r.pitchRange[0]}° a ${r.pitchRange[1]}°` : "—"}, hacia los hombros de{" "}
            {r.rollRange ? `${r.rollRange[0]}° a ${r.rollRange[1]}°` : "—"} (positivo = hombro derecho).
          </p>
          <p className="muted small">El resultado quedó en el registro de diagnóstico (solo números, sin imagen).</p>
        </div>
      )}

      <div className="row">
        {!running && (
          <>
            <button className="btn" onClick={() => void pipeline.startFaceProbe(false)}>
              {p.cpu ? "Probar con la placa de video" : "Repetir la prueba"}
            </button>
            <button
              className="btn"
              onClick={() => void pipeline.startFaceProbe(true)}
              title="El modelo de caras corre en el procesador, como en una PC de 2 núcleos sin placa de video"
            >
              {p.cpu ? "Repetir sin placa de video" : "Simular sin placa de video"}
            </button>
          </>
        )}
        <button className="btn btn-ghost" onClick={() => pipeline.closeFaceProbe()}>
          {running ? "Cancelar" : "Cerrar"}
        </button>
      </div>
    </section>
  );
}
