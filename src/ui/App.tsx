import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { MonitorInfo } from "../native/bridge";
import { pipeline, type PipelineState } from "../tracking/pipeline";
import type { Settings } from "../tracking/settings";
import { effectiveSettings } from "../tracking/simpleMode";
import type { PrecisionResult } from "../tracking/practice";
import { PROFILE_IDS, PROFILE_NAMES, type ProfileMode } from "../tracking/profiles";
import { appName, type AppProfile } from "../tracking/appProfiles";
import { MATCH_MAX } from "../engine/faceId";
import { POSES, type PoseLabel, type RuleLabel } from "../tracking/recorder";
import { Preview } from "./Preview";
import { CustomGesturesCard } from "./CustomGestures";

function useStore(): PipelineState {
  return useSyncExternalStore(pipeline.store.subscribe, pipeline.store.get);
}

function statusOf(s: PipelineState): { label: string; tone: "paused" | "search" | "active"; detail: string } {
  if (!s.enabled) return { label: "En pausa", tone: "paused", detail: "El mouse no se mueve con la mano" };
  if (s.appPaused) {
    return {
      label: "En pausa",
      tone: "paused",
      detail: `Gestos en pausa en ${appName(s.foregroundApp?.exe ?? "")} (perfil de la app). Cambiá de app para seguir.`,
    };
  }
  if (s.switcherOpen) {
    return {
      label: "Control activo",
      tone: "active",
      detail: "Cambiando de ventana (🤙): bajá el pulgar para pasar, abrí la mano para elegir",
    };
  }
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
          : s.engineState === "knob"
            ? "Perilla de volumen: girá la mano"
            : s.hands > 1
              ? "Apuntando · dos manos a la vista"
              : "Apuntando";
  return { label: "Control activo", tone: "active", detail };
}

/** Resultado de la prueba de precisión, con una lectura de qué es lo que falla. */
/** Banda de admin: registrar la cara, «solo el admin toma el control», parecido medido y borrar. */
function AdminFacePanel({ s }: { s: PipelineState }) {
  const enroll = s.faceEnroll;
  if (enroll) {
    return (
      <div className="admin-face">
        <strong>Registrando tu cara…</strong>
        <p className="muted small">
          {enroll.message ?? "Mirá a la cámara y mové apenas la cabeza a los costados."}
        </p>
        <div className="practice-bar">
          <div style={{ width: `${Math.round(enroll.progress * 100)}%` }} />
        </div>
        <button className="btn btn-ghost small" onClick={() => pipeline.cancelFaceEnroll()}>
          Cancelar
        </button>
      </div>
    );
  }
  const registered = s.adminFaceAt !== null;
  return (
    <div className="admin-face">
      {registered ? (
        <>
          <Toggle k="adminOnly" s={s}>
            Solo el admin: con la «T» puede pausar cualquiera, pero reactivar solo quien tiene tu cara (se mira la cara solo mientras se sostiene la «T»)
          </Toggle>
          {s.settings.adminOnly && s.adminScore !== null && (
            <p className="muted small">
              Último parecido medido: {s.adminScore.toFixed(2)} (se acepta hasta {MATCH_MAX.toFixed(1)}; menos es más
              parecido).
            </p>
          )}
          <p className="muted small">
            Cara registrada el {new Date(s.adminFaceAt!).toLocaleDateString("es-AR")}. Se guardan solo medidas
            entre puntos de la cara, nunca una imagen, y no salen de esta PC.
          </p>
          <div className="row">
            <button className="btn btn-ghost small" disabled={s.model !== "ready"} onClick={() => pipeline.startFaceEnroll()}>
              Volver a registrar
            </button>
            <button className="btn btn-ghost small" onClick={() => pipeline.deleteAdminFace()}>
              Borrar mi cara
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small">
            Para que solo vos puedas tomar el control, registrá tu cara como admin. Se guardan solo medidas entre puntos
            de la cara (nunca una imagen) y no salen de esta PC.
          </p>
          <button className="btn small" disabled={s.model !== "ready"} onClick={() => pipeline.startFaceEnroll()}>
            Registrar mi cara como admin
          </button>
        </>
      )}
      {s.faceEnrollError && <p className="warn small">{s.faceEnrollError}</p>}
    </div>
  );
}

function PrecisionResultView({
  r,
  clickMode,
  precisionGain,
}: {
  r: PrecisionResult;
  clickMode: Settings["clickMode"];
  precisionGain: boolean;
}) {
  // Si el cursor ya tiembla tanto como se corre el clic, el problema es el temblor, no el gesto.
  const shaky = r.jitterPx >= r.medianPx * 0.8;
  return (
    <div className="precision">
      <p>
        Con <strong>{CLICK_LABEL[clickMode]}</strong>, el clic cae adentro de íconos de{" "}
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
          : "El gesto corre más al cursor que el temblor: probá otro tipo de clic (en Ajustes) y volvé a medir."}
      </p>
    </div>
  );
}

/** Práctica guiada: un paso a la vez, con lo que ve el motor en vivo. */
const POSE_TITLE: Record<RuleLabel, string> = {
  ...(Object.fromEntries(POSES.map((p) => [p.id, p.title])) as Record<PoseLabel, string>),
  other: "nada reconocible",
};

/** Grabador de muestras: guía pose por pose y después muestra cómo las leen las reglas actuales. */
function RecorderPanel({ s }: { s: PipelineState }) {
  const r = s.recording;
  const res = s.recordResult;
  return (
    <section className="card practice">
      <div className="card-head">
        <h2>Grabar muestras de gestos</h2>
        <span className="muted small">El mouse no se mueve · se guardan solo coordenadas, nunca imagen</span>
      </div>
      {r ? (
        <>
          <div className="practice-current">
            <span className="muted small">
              Paso {r.index + 1} de {r.total} · {r.phase === "prep" ? "preparate" : "grabando"}
            </span>
            <strong>{r.pose.title}</strong>
            <p>{r.pose.instruction}</p>
            <p className="muted small">
              {r.phase === "prep"
                ? "Poné la mano en posición; en un momento empieza a grabar."
                : !r.handVisible
                  ? "No veo tu mano: ponela frente a la cámara (el tiempo no corre sin mano)."
                  : r.pose.motion
                    ? "Repetí el movimiento completo hasta que se llene la barra."
                    : "Sostenela y mové la mano despacio: un poco a los costados, más cerca y más lejos, girándola apenas."}
            </p>
            <div className="practice-bar">
              <div style={{ width: `${Math.round(r.progress * 100)}%` }} />
            </div>
          </div>
          <div className="row">
            <button className="btn btn-ghost" onClick={() => pipeline.skipRecordingPose()}>
              Saltear esta pose
            </button>
            <button className="btn btn-ghost" onClick={() => pipeline.stopRecording()}>
              Cancelar
            </button>
          </div>
        </>
      ) : res ? (
        <>
          <div className="practice-current">
            <strong>Listo: {res.samples} cuadros grabados.</strong>
            <p className="muted small">
              Cuántos cuadros de cada pose reconocen las reglas actuales (sin tiempos ni histéresis, así que es una
              aproximación). Los movimientos (perilla, aplauso, «T» y 🤙) se pasan enteros por el mismo detector que
              usa la app: en la perilla cuenta qué parte de los pasos fue hacia el lado pedido; en el aplauso y la «T»,
              cuántas de 3 se reconocieron (el aplauso solo con la vista, sin micrófono), y en 🤙, cuántos de 3 cambios
              completos (abrir, pasar con el pulgar y elegir al abrir la mano).
            </p>
          </div>
          <table className="pose-scores">
            <thead>
              <tr>
                <th>Pose</th>
                <th>Reconocida</th>
                <th>La confunde con / detalle</th>
              </tr>
            </thead>
            <tbody>
              {res.scores.map((p) => (
                <tr key={p.label} className={p.hit < 0.8 ? "low" : undefined}>
                  <td>{POSE_TITLE[p.label]}</td>
                  <td>
                    {Math.round(p.hit * 100)} % <span className="muted small">({p.frames})</span>
                  </td>
                  <td className="muted">
                    {p.detail
                      ? p.detail
                      : p.confused && p.confusedShare >= 0.05
                        ? `${POSE_TITLE[p.confused]} (${Math.round(p.confusedShare * 100)} %)`
                        : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {res.savedPath && <p className="ok small">Guardado en {res.savedPath}</p>}
          {res.error && <p className="warn small">{res.error}</p>}
          <div className="row">
            {!res.savedPath && (
              <button className="btn" onClick={() => void pipeline.saveRecording()}>
                Guardar muestras
              </button>
            )}
            {res.savedPath && (
              <button className="btn btn-ghost" onClick={() => pipeline.openSamplesFolder()}>
                Abrir carpeta
              </button>
            )}
            <button className="btn btn-ghost" onClick={() => pipeline.dismissRecordResult()}>
              {res.savedPath ? "Cerrar" : "Descartar"}
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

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
          {p.measure.precision && (
            <PrecisionResultView
              r={p.measure.precision}
              clickMode={s.settings.clickMode}
              precisionGain={s.settings.precisionGain}
            />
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
        <button className="btn btn-ghost" onClick={() => pipeline.stopPractice()}>
          {p.finished ? "Cerrar" : "Terminar"}
        </button>
      </div>
    </section>
  );
}

/** Valor de un ajuste en un perfil de app: "" = igual que el ajuste general. */
function OverrideSelect<T extends string | number | boolean>(props: {
  label: string;
  value: T | undefined;
  general: string;
  options: { value: T; label: string }[];
  onChange: (v: T | undefined) => void;
}) {
  const idx = props.value === undefined ? "" : String(props.options.findIndex((o) => o.value === props.value));
  return (
    <label className="override">
      <span>{props.label}</span>
      <select
        value={idx}
        onChange={(e) => props.onChange(e.target.value === "" ? undefined : props.options[Number(e.target.value)].value)}
      >
        <option value="">General ({props.general})</option>
        {props.options.map((o, i) => (
          <option key={String(o.value)} value={String(i)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const CLICK_LABEL: Record<Settings["clickMode"], string> = {
  both: "chasquido o pinza",
  snap: "solo chasquido",
  pinch: "solo pinza",
  pistol: "gatillo (pistola)",
};

function AppProfilesCard({ s }: { s: PipelineState }) {
  const st = s.settings;
  const fg = s.foregroundApp;
  const canAdd = fg && !fg.own && fg.exe.trim() !== "" && !st.appProfiles.some((p) => p.exe === fg.exe);
  const upd = (p: AppProfile, patch: Partial<Omit<AppProfile, "exe">>) => pipeline.updateAppProfile(p.exe, patch);
  return (
    <section className="card">
      <h2>Perfiles por aplicación</h2>
      <p className="muted small">
        {fg
          ? `Trabajando en ${appName(fg.exe)}${s.appProfile ? " · usando su perfil" : " · ajustes generales"}.`
          : "Cuando cambies de app, acá aparece cuál está al frente."}{" "}
        Cada app puede tener su scroll, suavizado y clic, o dejar los gestos en pausa (por ejemplo, en un juego).
      </p>
      {canAdd && (
        <div className="row">
          <button className="btn" onClick={() => pipeline.addAppProfile(fg.exe)}>
            Crear perfil para {appName(fg.exe)}
          </button>
        </div>
      )}
      {st.appProfiles.map((p) => (
        <div key={p.exe} className={`app-profile${s.appProfile === p.exe ? " current" : ""}`}>
          <div className="card-head">
            <strong>{appName(p.exe)}</strong>
            <span className="muted small">{p.exe}.exe</span>
            <button className="btn btn-ghost small" onClick={() => pipeline.removeAppProfile(p.exe)}>
              Quitar
            </button>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={!!p.pause} onChange={(e) => upd(p, { pause: e.target.checked || undefined })} />
            <span className="switch" aria-hidden />
            <span>Pausar los gestos mientras esta app está al frente</span>
          </label>
          {!p.pause && (
            <div className="override-grid">
              <OverrideSelect
                label="Velocidad del scroll"
                value={p.scrollSpeed}
                general={String(st.scrollSpeed)}
                options={[4, 6, 8, 11, 14, 18].map((v) => ({ value: v, label: String(v) }))}
                onChange={(v) => upd(p, { scrollSpeed: v })}
              />
              <OverrideSelect
                label="Inercia del scroll"
                value={p.scrollInertia}
                general={st.scrollInertia ? "sí" : "no"}
                options={[
                  { value: true, label: "Sí" },
                  { value: false, label: "No" },
                ]}
                onChange={(v) => upd(p, { scrollInertia: v })}
              />
              <OverrideSelect
                label="Suavizado del puntero"
                value={p.smoothing}
                general={`${Math.round(st.smoothing * 100)} %`}
                options={[0.25, 0.4, 0.55, 0.7, 0.85].map((v) => ({ value: v, label: `${Math.round(v * 100)} %` }))}
                onChange={(v) => upd(p, { smoothing: v })}
              />
              <OverrideSelect
                label="Clic izquierdo"
                value={p.clickMode}
                general={CLICK_LABEL[st.clickMode]}
                options={(["both", "snap", "pinch", "pistol"] as const).map((v) => ({ value: v, label: CLICK_LABEL[v] }))}
                onChange={(v) => upd(p, { clickMode: v })}
              />
            </div>
          )}
        </div>
      ))}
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
  const eff = effectiveSettings(st);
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
          ) : s.recording || s.recordResult ? (
            <RecorderPanel s={s} />
          ) : (
          <section className="card gestures-card">
            <div className="card-head">
              <h2>Gestos</h2>
              <div className="row">
                <button
                  className="btn btn-sm"
                  onClick={() => void pipeline.startPractice()}
                  disabled={s.camera !== "running" || s.model !== "ready"}
                >
                  Practicar gestos
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => void pipeline.startPractice(["precision"])}
                  disabled={s.camera !== "running" || s.model !== "ready"}
                  title="Mide cuánto se corre el cursor al hacer clic con tu gesto"
                >
                  Probar precisión
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => void pipeline.startRecording()}
                  disabled={s.camera !== "running" || s.model !== "ready"}
                  title="Graba los puntos de tu mano en cada gesto (sin imagen) y mide cuáles reconoce peor"
                >
                  Grabar muestras
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => void pipeline.toggleKeyboard()}
                  title="Teclado en pantalla con teclas grandes: apuntá y hacé la pinza (también en la bandeja)"
                >
                  {s.keyboardOpen ? "Cerrar teclado" : "Teclado"}
                </button>
              </div>
            </div>
            <Toggle k="simpleMode" s={s}>
              Modo simple: solo apuntar, la pinza (clic y arrastre) y el puño (scroll). Los demás gestos quedan apagados
              para que no se disparen sin querer; apagalo para elegirlos
            </Toggle>
            <dl className="gestures">
              <dt>Apuntar</dt>
              <dd>Mové la mano con el índice extendido.</dd>
              <dt>Clic</dt>
              <dd>
                {eff.clickMode === "pinch"
                  ? "Juntá pulgar e índice y separalos enseguida."
                  : eff.clickMode === "snap"
                    ? "Chasquido de dedos (pulgar contra medio)."
                    : eff.clickMode === "pistol"
                      ? "Como una pistola: índice apuntando y pulgar levantado; bajá el pulgar contra el costado del índice y levantalo."
                      : "Chasquido de dedos, o pinza pulgar-índice breve."}{" "}
                Dos seguidos = doble clic.
              </dd>
              <dt>Arrastrar</dt>
              <dd>
                {eff.clickMode === "pistol"
                  ? "Mantené el pulgar abajo y mové la mano; levantalo para soltar."
                  : "Mantené la pinza pulgar-índice y mové la mano; abrila para soltar."}
              </dd>
              {eff.middleClick && (
                <>
                  <dt>Clic central</dt>
                  <dd>Tocá pulgar y medio y separalos sin chasquear (abre enlaces en pestaña nueva).</dd>
                </>
              )}
              {eff.rightClick && (
                <>
                  <dt>Clic derecho</dt>
                  <dd>Juntá pulgar y anular.</dd>
                </>
              )}
              <dt>Scroll</dt>
              <dd>Cerrá el puño y arrastrá la página arriba, abajo o a los costados; abrí la mano para soltar.</dd>
              {eff.clap && (
                <>
                  <dt>Aplauso</dt>
                  <dd>Con las manos a la vista: pausa toda la multimedia que suena; otro aplauso la reanuda.</dd>
                </>
              )}
              {eff.frame && (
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
            {s.drift && !calibrating && (
              <div className={`drift ${s.drift.kind}`}>
                <p className="small">
                  {s.drift.kind === "applied"
                    ? `La cámara parece haberse movido (${s.drift.reason}): corrí el área del perfil ${PROFILE_NAMES[s.drift.target]}.`
                    : `La cámara parece haberse movido: ${s.drift.reason}.`}
                </p>
                <div className="row">
                  {s.drift.kind === "suggested" && (
                    <button className="btn" onClick={() => pipeline.applyDrift()}>
                      Ajustar el área
                    </button>
                  )}
                  {s.drift.kind === "applied" && (
                    <button className="btn btn-ghost" onClick={() => pipeline.undoDrift()}>
                      Deshacer
                    </button>
                  )}
                  <button className="btn btn-ghost" onClick={() => pipeline.startCalibration(s.drift!.target)}>
                    Recalibrar
                  </button>
                  <button className="btn btn-ghost" onClick={() => pipeline.dismissDrift()}>
                    Cerrar
                  </button>
                </div>
              </div>
            )}
            <Toggle k="autoRecalibrate" s={s}>
              Si la cámara se mueve, ajustar el área sola (se puede deshacer)
            </Toggle>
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
            <label className="field">
              <span>Cómo sigue la mano</span>
              <select
                value={st.pointerMode}
                onChange={(e) => pipeline.setSetting("pointerMode", e.target.value as Settings["pointerMode"])}
              >
                <option value="absolute">Normal: la mano señala el lugar de la pantalla</option>
                <option value="relative">Apoyado, como un touchpad: la mano baja y descansada</option>
              </select>
            </label>
            <Toggle k="cursorHalo" s={s}>
              Cursor visible: un halo grande alrededor del cursor muestra si la mano lo controla, se cierra a medida que
              los dedos se acercan al clic y cambia de color al apretar o hacer scroll
            </Toggle>
            {st.cursorHalo && (
              <Slider
                label="Tamaño del halo"
                value={st.cursorHaloSize}
                min={0.5}
                max={2}
                step={0.1}
                format={(v) => `${Math.round(v * 100)} %`}
                ends={["Chico", "Grande"]}
                onChange={(v) => pipeline.setSetting("cursorHaloSize", v)}
              />
            )}
            <Toggle k="magnifier" s={s}>
              Lupa de precisión: con el cursor quieto un momento, la zona de alrededor se amplía y la mano mueve el
              cursor más lento ahí, para botones e íconos chicos. Se cierra con el clic o moviendo la mano rápido
            </Toggle>
            {st.magnifier && st.dwellClick && (
              <p className="warn small">
                Con el clic por permanencia prendido la lupa no se abre (las dos cuentan el cursor quieto).
              </p>
            )}
            {st.magnifier && (
              <Slider
                label="Aumento de la lupa"
                value={st.magnifierLevel}
                min={1.5}
                max={4}
                step={0.5}
                format={(v) => `${v.toLocaleString("es-AR")}×`}
                ends={["Poco", "Mucho (más lento)"]}
                onChange={(v) => pipeline.setSetting("magnifierLevel", v)}
              />
            )}
            <Toggle k="uiMagnet" s={s}>
              Imán: con la mano lenta, el cursor se engancha al centro del botón, enlace o casilla más cercano (Windows
              avisa dónde están; no se lee ningún texto)
            </Toggle>
            {st.pointerMode === "relative" && (
              <p className="muted small">
                El cursor se mueve con el desplazamiento de la mano, como un mouse. Para reubicar la mano sin mover el
                cursor, abrila entera (o sacala de la vista) y volvé a apuntar con el índice. Calibrá un área chica y baja,
                donde la mano descansa.
              </p>
            )}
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
            <Toggle k="precisionGain" s={s}>
              Precisión al mover lento: con la mano lenta el cursor se mueve menos (hasta 0,4×) para afinar sobre
              íconos chicos; un movimiento rápido vuelve a lo normal
            </Toggle>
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
            {st.simpleMode && (
              <p className="muted small">
                Modo simple: el clic es con la pinza y los demás gestos están apagados. Apagá el modo simple (en
                «Gestos») para elegir el chasquido, el gatillo, los clics central y derecho y el resto.
              </p>
            )}
            {!st.simpleMode && (
            <label className="field">
              <span>Clic izquierdo con</span>
              <select
                value={st.clickMode}
                onChange={(e) => pipeline.setSetting("clickMode", e.target.value as Settings["clickMode"])}
              >
                <option value="both">Chasquido o pinza</option>
                <option value="snap">Solo chasquido (la pinza solo arrastra)</option>
                <option value="pinch">Solo pinza</option>
                <option value="pistol">Gatillo de pistola (bajar el pulgar contra el índice)</option>
              </select>
            </label>
            )}
            <Toggle k="dwellClick" s={s}>
              Clic por permanencia: dejar el cursor quieto hace clic (aparece un anillo alrededor del cursor)
            </Toggle>
            {st.dwellClick && (
              <Slider
                label="Tiempo quieto para el clic"
                value={st.dwellMs}
                min={500}
                max={2000}
                step={100}
                format={(v) => `${(v / 1000).toFixed(1)} s`}
                ends={["Rápido", "Pausado"]}
                onChange={(v) => pipeline.setSetting("dwellMs", v)}
              />
            )}
            {!st.simpleMode && (
            <>
            <Toggle k="middleClick" s={s}>
              Clic central (rueda): tocar pulgar + medio y separar
            </Toggle>
            <Toggle k="rightClick" s={s}>
              Clic derecho: pulgar + anular
            </Toggle>
            <Toggle k="windowSwitch" s={s}>
              Cambiar de ventana: 🤙 (pulgar y meñique) abre Alt + Tab; con el meñique estirado, bajar el pulgar pasa a la
              siguiente; abrir la mano elige y el puño cancela. Mientras tanto, la otra mano mueve el puntero
            </Toggle>
            <Toggle k="volumeKnob" s={s}>
              Perilla de volumen: la «garra» (dedos curvados como agarrando una perilla) quieta medio segundo la
              desbloquea; girá la mano para subir (horario) o bajar, y abrila para soltar
            </Toggle>
            <Toggle k="swipe" s={s}>
              Deslizar: índice y medio extendidos y mover la mano rápido de costado
            </Toggle>
            {st.swipe && (
              <label className="field">
                <span>Al deslizar, cambiar de</span>
                <select
                  value={st.swipeTarget}
                  onChange={(e) => pipeline.setSetting("swipeTarget", e.target.value as Settings["swipeTarget"])}
                >
                  <option value="tabs">Pestaña (Ctrl + Tab)</option>
                  <option value="desktops">Escritorio virtual (Ctrl + Win + flechas)</option>
                  <option value="history">Página: atrás / adelante</option>
                </select>
              </label>
            )}
            </>
            )}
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

          <AppProfilesCard s={s} />

          <section className="card">
            <h2>Dos manos</h2>
            {st.simpleMode && (
              <p className="muted small">Modo simple: el aplauso, el marco y el zoom están apagados.</p>
            )}
            {!st.simpleMode && (
            <>
            <Toggle k="clap" s={s}>
              Aplauso: pausar / reanudar multimedia
            </Toggle>
            {st.clap && (
              <>
                <Toggle k="clapMute" s={s}>
                  Silenciar también lo que no se pausa (juegos, reproductores viejos…); el siguiente aplauso le devuelve el sonido
                </Toggle>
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
            <Toggle k="zoom" s={s}>
              Zoom: los dos puños cerrados, separarlos acerca y juntarlos aleja (Ctrl + rueda)
            </Toggle>
            </>
            )}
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
            <Toggle k="timeOut" s={s}>
              Tiempo fuera («T»): una mano plana arriba y la otra vertical debajo, con los dedos tocando la palma, sostenida
              medio segundo, pausa el control; otra «T» lo reactiva
            </Toggle>
            {st.timeOut && (
              <p className="muted small">
                Pausado con la «T», se sigue mirando la cámara para reactivar aunque esta ventana esté oculta. Con el
                atajo o la bandeja, también se reactiva con la «T» mientras esta ventana esté a la vista.
              </p>
            )}
            {st.timeOut && <AdminFacePanel s={s} />}
            <p className="muted small">
              {st.clap || st.frame || st.zoom || st.timeOut
                ? `Se siguen hasta dos manos (${s.hands} a la vista).`
                : "Sin gestos de dos manos se sigue una sola mano: usa menos CPU."}
            </p>
          </section>

          <CustomGesturesCard s={s} />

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
            <Toggle k="keyboardAuto" s={s}>
              Abrir el teclado en pantalla al tocar un campo de texto (en cualquier app o en la web), solo con el
              control activo; se cierra solo al salir del campo
            </Toggle>
            <Toggle k="miniCam" s={s}>
              Mini-cámara flotante: el área calibrada y tu mano, aunque esta ventana esté minimizada o en la bandeja
            </Toggle>
            {st.miniCam && (
              <Toggle k="miniCamHideInCapture" s={s}>
                Ocultar la mini-cámara en capturas, grabaciones y pantalla compartida (se sigue viendo en tu monitor)
              </Toggle>
            )}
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
