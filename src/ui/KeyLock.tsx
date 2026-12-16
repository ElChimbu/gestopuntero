// Llave de gestos (fase 2): la tarjeta de ajustes, la pantalla para crearla y la que la pide para
// reactivar el control. En la de reactivar no se muestra qué postura se ve (solo el avance): la
// llave no tiene que quedar a la vista de otros.

import { useState } from "react";
import { KEY_MAX_LENGTH, KEY_MIN_LENGTH, KEY_POSE_ICON, KEY_POSE_LABEL, KEY_POSES } from "../engine/gestureKey";
import { pipeline, type PipelineState } from "../tracking/pipeline";
import { PIN_MAX } from "../tracking/lock";

function Dots({ done, total, holding }: { done: number; total: number; holding: number }) {
  return (
    <div className="key-dots" aria-label={`${done} de ${total} posturas`}>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={`key-dot ${i < done ? "is-done" : ""}`}
          style={i === done ? { ["--p" as string]: holding } : undefined}
        />
      ))}
    </div>
  );
}

function PinInput(props: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={PIN_MAX}
        value={props.value}
        autoFocus={props.autoFocus}
        onChange={(e) => props.onChange(e.target.value.replace(/\D/g, ""))}
      />
    </label>
  );
}

/** Tarjeta de ajustes: crear, cambiar o quitar la llave. */
export function KeyLockCard({ s }: { s: PipelineState }) {
  const [length, setLength] = useState(4);
  const [pin, setPin] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const busy = !!s.keySetup;
  const has = s.lock.configured;
  return (
    <section className="card">
      <h2>Llave de gestos</h2>
      <p className="muted small">
        Una secuencia de posturas de mano que se pide para reactivar el control cada vez que queda en pausa (por
        botón, atajo, bandeja, la «T» o los ojos). Pausar nunca la pide. Tiene un PIN de respaldo. Se guarda solo como
        hash en esta PC. No es seguridad fuerte: evita que alguien reactive el control sin saberla.
      </p>
      {has ? (
        <>
          <p>
            Llave activa · {s.lock.length} posturas
          </p>
          <PinInput label="PIN actual (para cambiarla o quitarla)" value={pin} onChange={setPin} />
          <div className="row">
            <label className="field inline">
              <span>Posturas</span>
              <select value={length} onChange={(e) => setLength(Number(e.target.value))} disabled={busy}>
                {Array.from({ length: KEY_MAX_LENGTH - KEY_MIN_LENGTH + 1 }, (_, i) => KEY_MIN_LENGTH + i).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn"
              disabled={busy || !pin}
              onClick={async () => {
                const err = await pipeline.startKeySetup(length, pin);
                setMsg(err);
                if (!err) setPin("");
              }}
            >
              Cambiar llave
            </button>
            <button
              className="btn btn-ghost"
              disabled={busy || !pin}
              onClick={async () => {
                const err = await pipeline.removeLock(pin);
                setMsg(err ?? "Llave quitada: reactivar ya no la pide");
                setPin("");
              }}
            >
              Quitar llave
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <label className="field inline">
            <span>Posturas</span>
            <select value={length} onChange={(e) => setLength(Number(e.target.value))} disabled={busy}>
              {Array.from({ length: KEY_MAX_LENGTH - KEY_MIN_LENGTH + 1 }, (_, i) => KEY_MIN_LENGTH + i).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button
            className="btn"
            disabled={busy}
            onClick={async () => setMsg(await pipeline.startKeySetup(length))}
          >
            Crear llave
          </button>
        </div>
      )}
      {msg && <p className="warn small">{msg}</p>}
    </section>
  );
}

/** Crear la llave: grabarla, repetirla y elegir el PIN de respaldo. */
export function KeySetupPanel({ s }: { s: PipelineState }) {
  const v = s.keySetup!;
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>
          {v.phase === "record"
            ? "Crear la llave · grabala"
            : v.phase === "confirm"
              ? "Crear la llave · repetila"
              : v.phase === "pin"
                ? "Crear la llave · PIN de respaldo"
                : "Llave guardada"}
        </h2>
        <span className="muted small">El mouse no se mueve</span>
      </div>

      {(v.phase === "record" || v.phase === "confirm") && (
        <>
          <p>
            {v.phase === "record"
              ? `Hacé ${v.length} posturas en el orden que quieras, sosteniendo cada una hasta que se marque. Para repetir una postura, soltá la mano y volvé a hacerla.`
              : "Ahora repetila igual, para confirmar."}{" "}
            Hacelo donde nadie te vea.
          </p>
          <div className="key-poses">
            {KEY_POSES.map((p) => (
              <span key={p} className={`key-pose ${v.live === p ? "is-live" : ""}`}>
                <span className="key-pose-icon" aria-hidden>
                  {KEY_POSE_ICON[p]}
                </span>
                {KEY_POSE_LABEL[p]}
              </span>
            ))}
          </div>
          <Dots done={v.entered.length} total={v.length} holding={v.holding} />
          <p className="muted small">
            {v.entered.length ? `Grabado: ${v.entered.map((p) => KEY_POSE_LABEL[p]).join(" → ")}` : "Todavía nada grabado."}{" "}
            {v.live ? `Veo: ${KEY_POSE_LABEL[v.live]}.` : "No veo ninguna postura de la lista."}
          </p>
        </>
      )}

      {v.phase === "pin" && (
        <>
          <p>
            Llave confirmada: {v.entered.map((p) => KEY_POSE_LABEL[p]).join(" → ")}. Elegí un PIN de 4 a 8 números por
            si la llave no sale (poca luz, otra cámara).
          </p>
          <PinInput label="PIN" value={pin} onChange={setPin} autoFocus />
          <PinInput label="Repetí el PIN" value={again} onChange={setAgain} />
          <button className="btn btn-primary" onClick={() => void pipeline.finishKeySetup(pin, again)}>
            Guardar llave
          </button>
        </>
      )}

      {v.phase === "done" && (
        <p>
          Listo. Desde ahora, cada vez que el control quede en pausa, reactivarlo pide la llave (o el PIN). Guardá el PIN en
          un lugar seguro: si te olvidás de los dos, hay que borrar los datos de la app.
        </p>
      )}

      {v.error && <p className="warn">{v.error}</p>}

      <div className="row">
        {(v.phase === "record" || v.phase === "confirm" || v.phase === "pin") && (
          <button className="btn" onClick={() => pipeline.restartKeySetup()}>
            Empezar de nuevo
          </button>
        )}
        <button className="btn btn-ghost" onClick={() => pipeline.cancelKeySetup()}>
          {v.phase === "done" ? "Cerrar" : "Cancelar"}
        </button>
      </div>
    </section>
  );
}

/** Reactivar el control: la llave o el PIN. */
export function UnlockPanel({ s }: { s: PipelineState }) {
  const u = s.unlock!;
  const [pin, setPin] = useState("");
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>Mostrá tu llave para activar</h2>
      </div>
      <p>Hacé tus posturas en orden, sosteniendo cada una hasta que se marque.</p>
      <Dots done={u.entered} total={u.total} holding={u.holding} />
      {u.checking && <p className="muted">Comprobando…</p>}
      {u.error && <p className="warn">{u.error}</p>}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void pipeline.unlockWithPin(pin);
          setPin("");
        }}
      >
        <PinInput label="o con el PIN" value={pin} onChange={setPin} />
        <button className="btn" type="submit" disabled={u.checking || pin.length < 4}>
          Activar con el PIN
        </button>
      </form>
      <button className="btn btn-ghost" onClick={() => pipeline.endUnlock()}>
        Seguir en pausa
      </button>
    </section>
  );
}
