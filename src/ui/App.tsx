import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { MonitorInfo } from "../native/bridge";
import { pipeline, type PipelineState } from "../tracking/pipeline";
import type { Settings } from "../tracking/settings";
import { PROFILE_IDS, PROFILE_NAMES, type ProfileMode } from "../tracking/profiles";
import { Preview } from "./Preview";

function useStore(): PipelineState {
  return useSyncExternalStore(pipeline.store.subscribe, pipeline.store.get);
}

function statusOf(s: PipelineState): { label: string; tone: "paused" | "search" | "active"; detail: string } {
  if (!s.enabled) return { label: "En pausa", tone: "paused", detail: "El mouse no se mueve con la mano" };
  if (s.camera !== "running" || s.model !== "ready" || s.engineState === "searching" || s.engineState === "paused") {
    return {
      label: "Buscando mano",
      tone: "search",
      detail: s.dozing ? "En reposo para ahorrar energía: mostrá la mano" : "Mostrá la mano abierta frente a la cámara",
    };
  }
  const detail =
    s.engineState === "pinching"
      ? "Pinza cerrada (clic)"
      : s.engineState === "dragging"
        ? "Arrastrando"
        : s.engineState === "scrolling"
          ? "Desplazando con el puño"
          : s.hands > 1
            ? "Apuntando · dos manos a la vista"
            : "Apuntando";
  return { label: "Control activo", tone: "active", detail };
}

/** Práctica guiada: un paso a la vez, con lo que ve el motor en vivo. */
function PracticePanel({ s }: { s: PipelineState }) {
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
        <button className="btn btn-ghost" onClick={() => pipeline.stopPractice()}>
          {p.finished ? "Cerrar" : "Terminar"}
        </button>
      </div>
    </section>
  );
}

function formatDate(ms: number) {
  return new Date(ms).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
}

function Toggle({ k, s, children }: { k: keyof Settings; s: PipelineState; children: ReactNode }) {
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

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  ends: [string, string];
  onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span>
        {props.label} <output>{props.format(props.value)}</output>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <small className="range-ends">
        <span>{props.ends[0]}</span>
        <span>{props.ends[1]}</span>
      </small>
    </label>
  );
}

/** Esquema de los monitores tal como están dispuestos en Windows. */
function MonitorMap({ monitors, mode }: { monitors: MonitorInfo[]; mode: string }) {
  if (!monitors.length) return null;
  const minX = Math.min(...monitors.map((m) => m.x));
  const minY = Math.min(...monitors.map((m) => m.y));
  const W = Math.max(...monitors.map((m) => m.x + m.w)) - minX;
  const H = Math.max(...monitors.map((m) => m.y + m.h)) - minY;
  const pad = W * 0.02;
  return (
    <svg className="monitor-map" viewBox={`${-pad} ${-pad} ${W + 2 * pad} ${H + 2 * pad}`} role="img" aria-label="Monitores">
      {monitors.map((m) => {
        const active = mode === "all" || m.primary;
        return (
          <g key={m.name + m.x}>
            <rect
              x={m.x - minX}
              y={m.y - minY}
              width={m.w}
              height={m.h}
              rx={W * 0.012}
              className={active ? "mon active" : "mon"}
              strokeWidth={W * 0.006}
            />
            <text x={m.x - minX + m.w / 2} y={m.y - minY + m.h / 2} fontSize={Math.min(m.h, m.w) * 0.16} textAnchor="middle" dominantBaseline="middle">
              {m.primary ? "Principal" : m.name.replace("DISPLAY", "Pantalla ")}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function App() {
  const s = useStore();
  const st = s.settings;
  const status = statusOf(s);

  useEffect(() => {
    void pipeline.start();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cur = pipeline.store.get();
      if (cur.calibPhase !== "corner1" && cur.calibPhase !== "corner2") return;
      if (e.code === "Space") {
        e.preventDefault();
        pipeline.captureNow();
      } else if (e.code === "Escape") {
        pipeline.cancelCalibration();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const canEnable = s.camera === "running" && s.model === "ready";
  const calibrating = s.calibPhase === "corner1" || s.calibPhase === "corner2";
  const hk = s.hotkey;
  const recentHud = s.lastHud && Date.now() - s.lastHud.at < 8000 ? s.lastHud : null;

  const steps = [
    { done: s.camera === "running", label: "Elegí tu cámara" },
    { done: !!s.calibration, label: "Calibrá tu alcance" },
    { done: s.enabled, label: "Activá el control" },
    { done: !!s.backgroundTest?.passed, label: "Enviá la app a la bandeja y trabajá" },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="/favicon.png" alt="" width={28} height={28} />
          <div>
            <h1>GestoPuntero</h1>
            <span>Tu mano como mouse</span>
          </div>
        </div>

        <div className={`status status-${status.tone}`} role="status" aria-live="polite">
          <span className="dot" />
          <div>
            <strong>{status.label}</strong>
            <small>{recentHud ? recentHud.text : status.detail}</small>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            className={`btn btn-primary btn-lg ${s.enabled ? "is-on" : ""}`}
            disabled={!s.enabled && !canEnable}
            onClick={() => pipeline.toggle()}
            title={hk ? `Atajo: ${hk.label}` : undefined}
          >
            {s.enabled ? "Pausar control" : "Activar control"}
          </button>
          <span className="hotkey-hint">
            {hk?.registered ? (
              <>
                Atajo global <kbd>{hk.label}</kbd>
              </>
            ) : (
              <span className="warn">Sin atajo global</span>
            )}
          </span>
        </div>
      </header>

      <main className="layout">
        <section className="col-main">
          <div className="camera-row">
            <label htmlFor="cam">Cámara</label>
            <select
              id="cam"
              value={s.cameraId ?? ""}
              onChange={(e) => pipeline.selectCamera(e.target.value)}
              disabled={calibrating}
            >
              {s.cameras.length === 0 && <option value="">(sin cámaras detectadas)</option>}
              {s.cameras.map((c) => (
                <option key={c.deviceId} value={c.deviceId}>
                  {c.label}
                </option>
              ))}
            </select>
            <span className="metrics" title="Frames procesados por segundo · tiempo de inferencia">
              {s.camera === "running" && s.model === "ready"
                ? `${s.fps.toFixed(0)} fps · ${s.procMs.toFixed(0)} ms · ${s.delegate}${s.dozing ? " · reposo" : s.twoMode ? " · 2 manos" : ""}`
                : ""}
            </span>
          </div>
          <Preview s={s} />

          {s.practice ? (
            <PracticePanel s={s} />
          ) : (
          <section className="card gestures-card">
            <div className="card-head">
              <h2>Gestos</h2>
              <button
                className="btn btn-sm"
                onClick={() => void pipeline.startPractice()}
                disabled={s.camera !== "running" || s.model !== "ready"}
              >
                Practicar gestos
              </button>
            </div>
            <dl className="gestures">
              <dt>Apuntar</dt>
              <dd>Mové la mano con el índice extendido.</dd>
              <dt>Clic</dt>
              <dd>
                {st.clickMode === "pinch"
                  ? "Juntá pulgar e índice y separalos enseguida."
                  : st.clickMode === "snap"
                    ? "Chasquido de dedos (pulgar contra medio)."
                    : "Chasquido de dedos, o pinza pulgar-índice breve."}{" "}
                Dos seguidos = doble clic.
              </dd>
              <dt>Arrastrar</dt>
              <dd>
                Mantené la pinza pulgar-índice y mové la mano; abrila para soltar.
              </dd>
              {st.middleClick && (
                <>
                  <dt>Clic central</dt>
                  <dd>Tocá pulgar y medio y separalos sin chasquear (abre enlaces en pestaña nueva).</dd>
                </>
              )}
              {st.rightClick && (
                <>
                  <dt>Clic derecho</dt>
                  <dd>Juntá pulgar y anular.</dd>
                </>
              )}
              <dt>Scroll</dt>
              <dd>Cerrá el puño y arrastrá la página arriba, abajo o a los costados; abrí la mano para soltar.</dd>
              {st.clap && (
                <>
                  <dt>Aplauso</dt>
                  <dd>Con las manos a la vista: pausa toda la multimedia que suena; otro aplauso la reanuda.</dd>
                </>
              )}
              {st.frame && (
                <>
                  <dt>Marco</dt>
                  <dd>Formá un rectángulo con dos «L» (como encuadrar una foto) y sostenelo: pantalla completa del video del monitor principal.</dd>
                </>
              )}
              <dt>Pausa</dt>
              <dd>{hk?.registered ? <kbd>{hk.label}</kbd> : "Menú de la bandeja"} desde cualquier ventana.</dd>
            </dl>
          </section>
          )}
        </section>

        <aside className="col-side">
          <section className="card">
            <h2>Primeros pasos</h2>
            <ol className="steps">
              {steps.map((x) => (
                <li key={x.label} className={x.done ? "done" : ""}>
                  {x.label}
                </li>
              ))}
            </ol>
          </section>

          <section className="card">
            <h2>Calibración y perfiles</h2>
            <label className="field">
              <span>Perfil en uso</span>
              <select
                value={s.profiles.mode}
                disabled={calibrating}
                onChange={(e) => pipeline.setProfileMode(e.target.value as ProfileMode)}
              >
                <option value="auto">Automático (según el tamaño de la mano)</option>
                <option value="desk">Escritorio</option>
                <option value="sofa">Sillón</option>
              </select>
            </label>
            {!calibrating && (
              <ul className="profiles">
                {PROFILE_IDS.map((id) => {
                  const p = s.profiles.profiles[id];
                  const inUse = s.activeProfile === id;
                  return (
                    <li key={id} className={inUse ? "in-use" : ""}>
                      <div>
                        <strong>{PROFILE_NAMES[id]}</strong>
                        {inUse && <span className="tag">en uso</span>}
                        <small className="muted">{p ? `Calibrado el ${formatDate(p.savedAt)}` : "Sin calibrar"}</small>
                      </div>
                      <div className="row">
                        <button
                          className="btn btn-sm"
                          onClick={() => pipeline.startCalibration(id)}
                          disabled={s.camera !== "running" || s.model !== "ready"}
                        >
                          {p ? "Recalibrar" : "Calibrar"}
                        </button>
                        {p && (
                          <button className="link" onClick={() => pipeline.resetCalibration(id)}>
                            Borrar
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {!calibrating && !s.calibration && (
              <p className="muted small">Sin calibrar: se usa un área central por defecto (rectángulo punteado).</p>
            )}
            {!calibrating && s.profiles.mode === "auto" && s.profiles.profiles.desk && s.profiles.profiles.sofa && (
              <p className="muted small">Se cambia solo cuando la mano se ve claramente más grande o más chica.</p>
            )}
            {s.calibrationWarning && !calibrating && <p className="warn">{s.calibrationWarning}</p>}
            {s.calibPhase === "done" && <p className="ok">{s.calibMessage}</p>}
            {calibrating && (
              <div className="row">
                <button className="btn" onClick={() => pipeline.captureNow()} disabled={!s.handVisible}>
                  Marcar ahora
                </button>
                <button className="btn btn-ghost" onClick={() => pipeline.cancelCalibration()}>
                  Cancelar
                </button>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Puntero</h2>
            <Slider
              label="Suavizado"
              value={st.smoothing}
              min={0}
              max={1}
              step={0.01}
              format={(v) => String(Math.round(v * 100))}
              ends={["Directo", "Estable"]}
              onChange={(v) => pipeline.setSetting("smoothing", v)}
            />
            <Slider
              label="Apuntar con"
              value={st.tipWeight}
              min={0}
              max={0.6}
              step={0.05}
              format={(v) => (v < 0.15 ? "nudillo" : v < 0.4 ? "mixto" : "punta")}
              ends={["Nudillo (más estable)", "Punta (más fino)"]}
              onChange={(v) => pipeline.setSetting("tipWeight", v)}
            />
            <Slider
              label="Sensibilidad de la pinza"
              value={st.pinchClose}
              min={0.2}
              max={0.45}
              step={0.01}
              format={(v) => v.toFixed(2)}
              ends={["Dedos bien juntos", "Cierra antes"]}
              onChange={(v) => pipeline.setSetting("pinchClose", v)}
            />
            <label className="field">
              <span>Clic izquierdo con</span>
              <select
                value={st.clickMode}
                onChange={(e) => pipeline.setSetting("clickMode", e.target.value as Settings["clickMode"])}
              >
                <option value="both">Chasquido o pinza</option>
                <option value="snap">Solo chasquido (la pinza solo arrastra)</option>
                <option value="pinch">Solo pinza</option>
              </select>
            </label>
            <Toggle k="middleClick" s={s}>
              Clic central (rueda): tocar pulgar + medio y separar
            </Toggle>
            <Toggle k="rightClick" s={s}>
              Clic derecho: pulgar + anular
            </Toggle>
          </section>

          <section className="card">
            <h2>Scroll con el puño</h2>
            <Slider
              label="Velocidad"
              value={st.scrollSpeed}
              min={3}
              max={20}
              step={1}
              format={(v) => String(v)}
              ends={["Preciso", "Rápido"]}
              onChange={(v) => pipeline.setSetting("scrollSpeed", v)}
            />
            <Toggle k="scrollInvert" s={s}>
              Invertir dirección (subir la mano sube la página)
            </Toggle>
            <Toggle k="scrollHorizontal" s={s}>
              Scroll horizontal al arrastrar hacia los costados
            </Toggle>
            <Toggle k="scrollInertia" s={s}>
              Inercia al soltar rápido
            </Toggle>
          </section>

          <section className="card">
            <h2>Dos manos</h2>
            <Toggle k="clap" s={s}>
              Aplauso: pausar / reanudar multimedia
            </Toggle>
            {st.clap && (
              <>
                <Toggle k="clapMic" s={s}>
                  Escuchar el aplauso con el micrófono (más confiable; no graba)
                </Toggle>
                {st.clapMic && (
                  <p className={`small ${s.audio === "error" ? "warn" : "muted"}`}>
                    {s.audio === "error"
                      ? s.audioError
                      : s.audio === "on"
                        ? s.lastSoundAt && Date.now() - s.lastSoundAt < 5000
                          ? "Micrófono: golpe de sonido detectado"
                          : "Micrófono escuchando golpes de sonido"
                        : "El micrófono se abre solo mientras el control está activo."}
                  </p>
                )}
              </>
            )}
            <Toggle k="frame" s={s}>
              Marco: pantalla completa del video
            </Toggle>
            <label className="field">
              <span>Mano que mueve el cursor</span>
              <select
                value={st.controlHand}
                onChange={(e) => pipeline.setSetting("controlHand", e.target.value as Settings["controlHand"])}
              >
                <option value="auto">Automática (la que ya controlaba)</option>
                <option value="Right">Derecha</option>
                <option value="Left">Izquierda</option>
              </select>
            </label>
            <p className="muted small">
              {st.clap || st.frame
                ? `Se siguen hasta dos manos (${s.hands} a la vista).`
                : "Sin gestos de dos manos se sigue una sola mano: usa menos CPU."}
            </p>
          </section>

          <section className="card">
            <h2>Pantallas</h2>
            <MonitorMap monitors={s.monitors} mode={st.monitorMode} />
            <label className="field">
              <span>El alcance de la mano cubre</span>
              <select
                value={st.monitorMode}
                onChange={(e) => pipeline.setSetting("monitorMode", e.target.value as Settings["monitorMode"])}
              >
                <option value="all">Todas las pantallas</option>
                <option value="primary">Solo la pantalla principal</option>
              </select>
            </label>
            <p className="muted small">
              {s.monitors.length > 1
                ? st.monitorMode === "all"
                  ? "El cursor pasa de una pantalla a otra según su disposición en Windows. Si necesitás más precisión, calibrá un alcance más amplio."
                  : "El cursor se queda en la principal: más precisión en una sola pantalla."
                : "Se detectó una sola pantalla. Si conectás otra, se agrega sola."}
            </p>
          </section>

          <section className="card">
            <h2>Segundo plano e inicio</h2>
            <p className="muted">
              Cerrar esta ventana la envía a la bandeja; el control sigue funcionando. Para salir usá «Salir» en el
              menú del ícono.
            </p>
            <div className="row">
              <button className="btn" onClick={() => pipeline.hideToTray()}>
                Enviar a la bandeja
              </button>
            </div>
            <label className="toggle">
              <input
                type="checkbox"
                checked={s.autostart}
                disabled={!s.platformSupported}
                onChange={(e) => void pipeline.setAutostart(e.target.checked)}
              />
              <span className="switch" aria-hidden />
              <span>Iniciar con Windows (en la bandeja)</span>
            </label>
            <Toggle k="autoEnable" s={s}>
              Activar el control al iniciar
            </Toggle>
            <Toggle k="hud" s={s}>
              Indicador en pantalla (pausa, aplauso, pantalla completa…)
            </Toggle>
            <Toggle k="physicalPriority" s={s}>
              Prioridad al mouse físico: si lo usás, los gestos esperan un momento
            </Toggle>
            {s.backgroundTest && (
              <div className={`bgtest ${s.backgroundTest.passed ? "pass" : "fail"}`}>
                <strong>{s.backgroundTest.passed ? "Prueba en segundo plano: OK" : "Prueba en segundo plano: revisar"}</strong>
                <span>
                  {s.backgroundTest.durationSec.toFixed(0)} s oculta · {s.backgroundTest.avgFps.toFixed(1)} fps
                  promedio · mínimo {s.backgroundTest.minFps.toFixed(1)} · inferencia{" "}
                  {s.backgroundTest.avgProcMs.toFixed(0)} ms
                  {s.backgroundTest.rustBatchesPerSec !== null &&
                    ` · ${s.backgroundTest.rustBatchesPerSec.toFixed(1)} lotes/s a Windows`}
                </span>
                <small>{s.backgroundTest.note}</small>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Atajo global</h2>
            <select
              value={hk?.id ?? ""}
              onChange={(e) => void pipeline.setHotkey(e.target.value)}
              disabled={!s.platformSupported}
            >
              {s.hotkeyOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            {hk && !hk.registered && (
              <p className="warn">
                {hk.error ?? "No se pudo registrar el atajo."} Elegí otra combinación; mientras tanto podés pausar
                desde la bandeja.
              </p>
            )}
            {hk?.registered && <p className="muted">Pausa o reanuda aunque otra ventana tenga el foco.</p>}
          </section>
        </aside>
      </main>

      <footer className="footer">
        <span>Todo el procesamiento es local. La cámara solo se usa para video, sin audio ni conexión.</span>
        {s.logPath && (
          <span className="logpath" title={s.logPath}>
            Registro: {s.logPath}
          </span>
        )}
        <button className="btn btn-ghost" onClick={() => pipeline.quit()}>
          Salir
        </button>
      </footer>
    </div>
  );
}
