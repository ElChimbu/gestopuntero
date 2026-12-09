import { useState } from "react";
import type { Hotkey } from "../engine/customPose";
import { MAX_CUSTOM_GESTURES, ruleName, zoneCount } from "../tracking/customGestures";
import { HOTKEY_KEYS, hotkeyLabel } from "../tracking/hotkeys";
import { pipeline, type CustomTestView, type PipelineState } from "../tracking/pipeline";

/** Mis gestos: registrar una postura propia por zonas (como una huella) y asociarle un atajo. */
export function CustomGesturesCard({ s }: { s: PipelineState }) {
  const [name, setName] = useState("");
  const [hk, setHk] = useState<Hotkey>({ ctrl: true, alt: false, shift: false, win: false, vk: 0x53 });
  const list = s.settings.customGestures;
  const rec = s.customRecording;
  const test = s.customTest;
  const camOk = s.camera === "running" && s.model === "ready";
  const canRecord = camOk && !rec && list.length < MAX_CUSTOM_GESTURES;
  const mod = (k: "ctrl" | "alt" | "shift" | "win", label: string) => (
    <label className="chip">
      <input type="checkbox" checked={hk[k]} onChange={(e) => setHk({ ...hk, [k]: e.target.checked })} />
      {label}
    </label>
  );

  return (
    <section className="card">
      <h2>Mis gestos</h2>
      <p className="muted small">
        Grabá una postura de la mano (por ejemplo 🤘 o tres dedos) y elegí qué atajo dispara. Se registra como una huella:
        de frente y desde varios ángulos, así la reconoce aunque gires la mano. Con el control activo, sostenela quieta
        ~0,6 s. Se guarda solo la forma de la mano en números, nunca una imagen.
      </p>
      {s.settings.simpleMode && list.length > 0 && (
        <p className="warn small">Modo simple: tus gestos no se reconocen mientras esté encendido (en «Gestos»).</p>
      )}

      {list.length > 0 && !rec && (
        <ul className="custom-list">
          {list.map((g) => (
            <li key={g.id}>
              <label className="toggle">
                <input type="checkbox" checked={g.enabled} onChange={(e) => pipeline.setCustomGestureEnabled(g.id, e.target.checked)} />
                <span className="switch" aria-hidden />
                <span>
                  <strong>{g.name}</strong> → {hotkeyLabel(g.hotkey)}{" "}
                  <small className="muted">
                    · {zoneCount(g.template)} {zoneCount(g.template) === 1 ? "perspectiva" : "perspectivas"}
                  </small>
                </span>
              </label>
              <span className="row">
                <button
                  className="btn btn-ghost small"
                  disabled={!camOk}
                  onClick={() => void pipeline.improveCustomGesture(g.id)}
                  title="Registrarlo de nuevo desde varios ángulos (se suma a lo que ya tiene)"
                >
                  Mejorar
                </button>
                <button className="btn btn-ghost small" onClick={() => pipeline.deleteCustomGesture(g.id)} aria-label={`Borrar ${g.name}`}>
                  Borrar
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {rec ? (
        <EnrollPanel rec={rec} />
      ) : test ? (
        <TestPanel test={test} camOk={camOk} />
      ) : (
        <>
          {list.length > 0 && (
            <button className="btn btn-ghost btn-sm" disabled={!camOk} onClick={() => void pipeline.startCustomTest()}>
              Probar mis gestos
            </button>
          )}
          <div className="custom-form">
            <label className="field">
              <span>Nombre</span>
              <input className="text" value={name} maxLength={30} placeholder="Ej.: Guardar" onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="field">
              <span>Atajo</span>
              <div className="row">
                {mod("ctrl", "Ctrl")}
                {mod("alt", "Alt")}
                {mod("shift", "Mayús")}
                {mod("win", "Win")}
              </div>
              <select value={hk.vk} onChange={(e) => setHk({ ...hk, vk: Number(e.target.value) })} aria-label="Tecla">
                {HOTKEY_KEYS.map((k) => (
                  <option key={k.vk} value={k.vk}>
                    {k.label}
                  </option>
                ))}
              </select>
              <small className="muted">{hotkeyLabel(hk)}</small>
            </div>
            <button
              className="btn btn-sm"
              disabled={!canRecord}
              onClick={() => void pipeline.startCustomRecording(name || "Mi gesto", hk)}
              title={list.length >= MAX_CUSTOM_GESTURES ? "Borrá un gesto para grabar otro" : "Pone el control en pausa mientras graba"}
            >
              Grabar gesto
            </button>
          </div>
        </>
      )}
      {s.customMessage && !rec && <p className={s.customMessage.warn ? "warn small" : "ok small"}>{s.customMessage.text}</p>}
    </section>
  );
}

function EnrollPanel({ rec }: { rec: NonNullable<PipelineState["customRecording"]> }) {
  const timed = rec.phase === "prep" || rec.phase === "negatives" || rec.phase === "extra";
  return (
    <div className="custom-rec">
      <p className="enroll-hint">
        <strong>{rec.hint}</strong>
        {rec.counting && <span className="ok"> ✓</span>}
      </p>
      {timed && (
        <div className="bar" aria-hidden>
          <div style={{ width: `${Math.round(rec.progress * 100)}%` }} />
        </div>
      )}
      {rec.mode === "zones" && rec.phase !== "negatives" && (
        <ul className="zones">
          {rec.zones.map((z) => (
            <li key={z.id} className={z.count >= z.need ? "full" : z.count > 0 ? "some" : ""}>
              <span className="zone-fill" style={{ height: `${Math.round((z.count / z.need) * 100)}%` }} aria-hidden />
              <span className="zone-label">{z.title}</span>
            </li>
          ))}
        </ul>
      )}
      {!rec.handVisible && <p className="warn small">No se ve tu mano.</p>}
      <div className="row">
        {rec.phase === "zones" && (
          <button className="btn btn-ghost small" disabled={!rec.canFinish} onClick={() => pipeline.finishCustomNow()} title="Hace falta «De frente» y al menos dos zonas más">
            Terminar con lo que hay
          </button>
        )}
        {rec.phase === "negatives" && (
          <button className="btn btn-ghost small" onClick={() => pipeline.finishCustomNow()}>
            Saltear
          </button>
        )}
        <button className="btn btn-ghost small" onClick={() => pipeline.cancelCustomRecording()}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

function TestPanel({ test, camOk }: { test: CustomTestView; camOk: boolean }) {
  return (
    <div className="custom-rec">
      <p className="small">
        <strong>Probando</strong> (no se envía nada): hacé tus gestos desde distintos ángulos. Si alguno no lo reconoce en una
        posición, dejá la mano así y tocá «Agregar esta perspectiva».
      </p>
      {!test.handVisible && <p className="warn small">No se ve tu mano.</p>}
      <ul className="custom-test">
        {test.items.map((i) => {
          const hit = i.score !== null && i.score < 1 && !i.blocked;
          // 100 % = justo en el umbral; el doble de lejos = 0 %
          const near = i.score === null ? 0 : Math.max(0, Math.min(1, 2 - i.score));
          const status =
            i.score === null
              ? "—"
              : i.blocked && i.score < 1
                ? `bloqueado: las reglas lo leen como «${ruleName(test.rule)}»`
                : hit
                  ? "lo reconoce ✓"
                  : `${Math.round(near * 100)} % cerca`;
          return (
            <li key={i.id} className={hit ? "hit" : ""}>
              <span className="name">{i.name}</span>
              <span className="bar" aria-hidden>
                <span style={{ width: `${Math.round(near * 100)}%` }} />
              </span>
              <span className="status small">{status}</span>
              <button
                className="btn btn-ghost small"
                disabled={!camOk}
                onClick={() => void pipeline.addCustomView(i.id)}
                title="Graba 1,5 s de la mano como está ahora (después de 2 s para acomodarla) y lo suma a este gesto"
              >
                Agregar esta perspectiva
              </button>
            </li>
          );
        })}
      </ul>
      <button className="btn btn-ghost small" onClick={() => pipeline.stopCustomTest()}>
        Terminar prueba
      </button>
    </div>
  );
}
