import { useState } from "react";
import type { Hotkey } from "../engine/customPose";
import { MAX_CUSTOM_GESTURES } from "../tracking/customGestures";
import { HOTKEY_KEYS, hotkeyLabel } from "../tracking/hotkeys";
import { pipeline, type PipelineState } from "../tracking/pipeline";

/** Mis gestos: grabar una postura propia y asociarle un atajo de teclado. */
export function CustomGesturesCard({ s }: { s: PipelineState }) {
  const [name, setName] = useState("");
  const [hk, setHk] = useState<Hotkey>({ ctrl: true, alt: false, shift: false, win: false, vk: 0x53 });
  const list = s.settings.customGestures;
  const rec = s.customRecording;
  const canRecord = s.camera === "running" && s.model === "ready" && !rec && list.length < MAX_CUSTOM_GESTURES;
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
        Grabá una postura de la mano (por ejemplo 🤘 o tres dedos) y elegí qué atajo dispara. Con el control activo,
        sostenela quieta ~0,6 s. Se guarda solo la forma de la mano en números, nunca una imagen.
      </p>

      {list.length > 0 && (
        <ul className="custom-list">
          {list.map((g) => (
            <li key={g.id}>
              <label className="toggle">
                <input type="checkbox" checked={g.enabled} onChange={(e) => pipeline.setCustomGestureEnabled(g.id, e.target.checked)} />
                <span className="switch" aria-hidden />
                <span>
                  <strong>{g.name}</strong> → {hotkeyLabel(g.hotkey)}
                </span>
              </label>
              <button className="btn btn-ghost small" onClick={() => pipeline.deleteCustomGesture(g.id)} aria-label={`Borrar ${g.name}`}>
                Borrar
              </button>
            </li>
          ))}
        </ul>
      )}

      {rec ? (
        <div className="custom-rec">
          <p>
            <strong>{rec.phase === "prep" ? "Acomodá la mano en tu gesto…" : "Grabando: sostenelo, moviéndolo apenas"}</strong>{" "}
            {Math.round(rec.progress * 100)} %
          </p>
          {!rec.handVisible && <p className="warn small">No se ve tu mano.</p>}
          <button className="btn btn-ghost small" onClick={() => pipeline.cancelCustomRecording()}>
            Cancelar
          </button>
        </div>
      ) : (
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
      )}
      {s.customMessage && <p className={s.customMessage.warn ? "warn small" : "ok small"}>{s.customMessage.text}</p>}
    </section>
  );
}
