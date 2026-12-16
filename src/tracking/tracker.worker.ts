/// <reference lib="webworker" />
// Worker de seguimiento: lee frames de la cámara, ejecuta MediaPipe Hand Landmarker y los motores
// de gestos, y devuelve acciones tipadas. Vive fuera del hilo de la interfaz para que ocultar
// la ventana (sin requestAnimationFrame, timers frenados) no detenga el control del mouse.

import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from "@mediapipe/tasks-vision";

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
import { computeFeatures, type HandFeatures } from "../engine/features";
import { GestureEngine } from "../engine/gestureEngine";
import { chooseControlHand, type ControlHandPref } from "../engine/handSelect";
import { TimeOutGesture } from "../engine/timeOut";
import { CustomPoseTracker, matchGesture, poseDescriptor, type CustomGesture } from "../engine/customPose";
import { ruleLabel } from "./recorder";
import { WindowSwitcher } from "../engine/switcher";
import { AdminFace } from "./adminFace";
import { FaceRunner } from "./faceRunner";
import { EyesToggle, FaceEngine } from "../engine/faceEngine";
import { keyPoseOf } from "../engine/gestureKey";
import type { InputMode } from "./settings";
import type { RawHand } from "./recorder";
import { TwoHandGestures, type TwoHandEvent } from "../engine/twoHands";
import type { Action, Handedness, Vec2 } from "../engine/types";
import type { FromWorker, CustomInfo, FrameResult, HandDebug, TimeOutInfo, ToWorker } from "./protocol";
import { DetectorScheduler, Doze } from "./scheduler";
import { cursorBusy, DeferredCalibration } from "./calibrationGate";

declare const self: DedicatedWorkerGlobalScope;

// MediaStreamTrackProcessor existe en Chromium (WebView2) pero no está en lib.dom.
declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack; maxBufferSize?: number });
  readonly readable: ReadableStream<VideoFrame>;
}

const post = (msg: FromWorker, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

// Dos reconocedores: uno de una mano para cada cuadro y otro de dos manos que se consulta cada
// tanto (y toma el control mientras se vean dos manos). Ver scheduler.ts.
let lmOne: HandLandmarker | null = null;
let lmTwo: HandLandmarker | null = null;
let creatingTwo = false;
let twoWanted = true;
let fileset: WasmFileset | null = null;
const scheduler = new DetectorScheduler();
const doze = new Doze();
// recuperación del reconocimiento (contexto de la GPU perdido, driver actualizado, suspensión)
let initArgs: { wasmBase: string; modelUrl: string; delegates: ("GPU" | "CPU")[] } | null = null;
let currentDelegate: "GPU" | "CPU" | null = null;
let errorStreak = 0;
let lastErrorPost = 0;
let recreating = false;
const gpuFailures: number[] = [];
const ERRORS_BEFORE_RECREATE = 8;
const engine = new GestureEngine();
const twoHands = new TwoHandGestures();
// Una calibración nueva en plena pinza o scroll espera al primer cuadro con el cursor libre.
const calibGate = new DeferredCalibration((rect) => engine.setCalibration(rect));
const switcher = new WindowSwitcher();
const engineBusy = () => cursorBusy(engine.currentState, engine.isButtonDown) || switcher.active;
let controlPref: ControlHandPref = "auto";
let lastControl: Vec2 | null = null;
const timeOut = new TimeOutGesture();
/** gestos propios (Mis gestos) */
let customGestures: CustomGesture[] = [];
const customTracker = new CustomPoseTracker();
/** «T» de tiempo fuera para pausar y reactivar */
let timeOutOn = true;
/** se pausó con la «T»: hay que seguir mirando (aunque la ventana esté oculta) para reactivar */
let watchWhilePaused = false;
const admin = new AdminFace();
let faceModelUrl: string | null = null;
/** grabador de muestras activo */
let recording = false;
/** prueba del modo cara: mientras dura se corre solo el modelo de caras */
const faceRunner = new FaceRunner();
let faceProbeOn = false;
let lastProbeWait = 0;
/** con qué se controla: en modo cara se corre solo el modelo de caras y su motor */
let inputMode: InputMode = "hands";
const faceEngine = new FaceEngine();
const eyes = new EyesToggle();
let facePause = true;
let faceModelPosted = "";
/**
 * llave de gestos: mientras se pide (o se crea) se miran las manos aunque el control esté en
 * pausa, la ventana oculta o el modo sea cara, y se informa la postura de cada cuadro
 */
let keyEntry = false;

/** Postura de la llave de la mano que controla (o la primera a la vista). */
function keyPoseNow(feats: HandFeatures[], ci: number) {
  const f = feats[ci >= 0 ? ci : 0];
  return f ? keyPoseOf(f) : null;
}

/** Avisa el estado del modelo de caras (solo cuando cambia). */
function postFaceModel() {
  const state = faceRunner.ready ? "ready" : faceRunner.loadError ? "error" : "loading";
  const key = state + (faceRunner.loadError ?? "");
  if (key === faceModelPosted) return;
  faceModelPosted = key;
  post({ type: "faceModel", state, error: faceRunner.loadError });
}

/** El modelo de caras que hace falta ahora: el del modo cara, o el de la prueba (quizás en la CPU). */
function syncFaceRunner(probeCpu = false) {
  if (!fileset || !currentDelegate) return;
  const want: "GPU" | "CPU" | null = faceProbeOn ? (probeCpu ? "CPU" : currentDelegate) : inputMode === "face" ? currentDelegate : null;
  if (want === null) {
    faceRunner.close();
    return;
  }
  if (faceRunner.ready && faceRunner.delegate !== want) faceRunner.close();
  faceRunner.ensure(fileset, faceModelUrl, want, ensureModuleFactory);
}

/** Cambia entre manos y cara: suelta todo lo de un modo antes de pasar al otro. */
function setInputMode(m: InputMode) {
  if (m === inputMode) return;
  const actions = [...engine.forceRelease(), ...switcher.cancel(), ...faceEngine.forceRelease()];
  twoHands.reset();
  timeOut.reset();
  eyes.reset();
  watchWhilePaused = false;
  inputMode = m;
  faceModelPosted = "";
  post(emptyResult(actions));
  syncFaceRunner();
}

/**
 * Un cuadro del modo cara: la cabeza mueve el cursor y las expresiones hacen los clics. Los ojos
 * cerrados ~2 s pausan o reactivan (como la «T»): por eso se mira también en pausa.
 */
function faceFrame(frame: VideoFrame | ImageBitmap) {
  idleNow = !enabled && !visible && !watchWhilePaused && !keyEntry;
  if (idleNow) return;
  if (!doze.shouldProcess(performance.now())) return;
  measureLuma(frame);
  // el que quedó cargado para la prueba «sin placa de video» corre en la CPU: volver a la placa
  if (faceRunner.ready && faceRunner.delegate !== currentDelegate) syncFaceRunner();
  postFaceModel();
  if (!faceRunner.ready) {
    if (!faceRunner.busy && !faceRunner.loadError) syncFaceRunner();
    return;
  }
  const w = "displayWidth" in frame ? frame.displayWidth : frame.width;
  const h = "displayHeight" in frame ? frame.displayHeight : frame.height;
  let t = performance.now();
  if (t <= lastTs) t = lastTs + 0.01;
  lastTs = t;
  const t0 = performance.now();
  const r = faceRunner.detect(frame, t, w / h);
  const reading = r?.reading ?? null;
  doze.report(reading !== null, t);

  let timeOutInfo: TimeOutInfo | null = null;
  if (facePause) {
    const ev = eyes.update(reading?.expr ?? null, faceEngine.config.thresholds.eyes, t);
    let event: TimeOutInfo["event"] = null;
    // con «solo el admin», los ojos solo pausan: reactivar queda para la «T» del admin o el atajo
    if (ev.toggle && (enabled || !admin.gating)) {
      event = "toggle";
      if (enabled) watchWhilePaused = true;
    }
    timeOutInfo = { progress: ev.progress, event, faceScore: null };
  }
  const out = faceEngine.update(reading, t);
  procAvg = procAvg * 0.9 + (performance.now() - t0) * 0.1;
  framesDone++;
  post({
    ...emptyResult(out.actions),
    state: out.state,
    cursor: out.cursor,
    pointer: reading?.pointer ?? null,
    handVisible: reading !== null,
    hands: reading ? 1 : 0,
    // el anillo del halo se cierra mientras sostenés el gesto, como la pinza que se acerca
    approach: out.holding?.progress ?? 0,
    timeOut: timeOutInfo,
    face: { reading, holding: out.holding, eyes: timeOutInfo?.progress ?? 0 },
  });
}
/** carga el modelo de caras recién cuando se va a usar */
function syncAdminFace() {
  if (!fileset || !currentDelegate) return;
  if (admin.enrolling || (timeOutOn && admin.gating)) {
    void ensureModuleFactory().then(() => admin.ensure(fileset, faceModelUrl, currentDelegate));
  }
}
/** gestos de dos manos activados (aparte de la «T» y 🤙) */
let twoGestures = true;
let visible = true;
let enabled = false;
let lastTs = 0;

// ── fuente de frames: solo el más reciente ──
let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let pending: VideoFrame | ImageBitmap | null = null;
let busy = false;
const tick = new MessageChannel();
tick.port1.onmessage = () => processLatest();

// ── estadísticas ──
let framesIn = 0;
let framesDone = 0;
let dropped = 0;
let procAvg = 0;
let idleNow = false;

function closeFrame(f: VideoFrame | ImageBitmap) {
  try {
    f.close();
  } catch {
    /* ya cerrado */
  }
}

function accept(frame: VideoFrame | ImageBitmap) {
  framesIn++;
  if (pending) {
    // Llegó un frame nuevo antes de procesar el anterior: el viejo se descarta.
    closeFrame(pending);
    dropped++;
  }
  pending = frame;
  if (!busy) {
    busy = true;
    // Ceder una tarea permite que entren frames ya encolados y procesar el último.
    tick.port2.postMessage(0);
  }
}

function processLatest() {
  const frame = pending;
  pending = null;
  if (!frame) {
    busy = false;
    return;
  }
  try {
    handleFrame(frame);
    errorStreak = 0;
  } catch (e) {
    errorStreak++;
    const now = performance.now();
    if (now - lastErrorPost > 5000) {
      lastErrorPost = now;
      post({ type: "error", message: `Error al procesar un cuadro: ${String(e)}`, fatal: false });
    }
    if (errorStreak >= ERRORS_BEFORE_RECREATE && !recreating) void recreateLandmarker();
  } finally {
    closeFrame(frame);
  }
  if (pending) tick.port2.postMessage(0);
  else busy = false;
}

/** MediaPipe etiqueta la mano suponiendo una imagen espejada; la nuestra no lo está. */
function realHandedness(res: HandLandmarkerResult, i: number): Handedness | null {
  const cat = (res.handedness ?? res.handednesses)?.[i]?.[0]?.categoryName;
  if (cat === "Left") return "Right";
  if (cat === "Right") return "Left";
  return null;
}

function emptyResult(actions: Action[]): FrameResult {
  return {
    type: "result",
    actions,
    state: engine.currentState,
    cursor: null,
    pointer: null,
    pinchRatio: null,
    armed: false,
    dwell: 0,
    approach: 0,
    magnifier: null,
    handVisible: false,
    hands: 0,
    landmarks: null,
    controlIndex: -1,
    events: [],
    frameProgress: 0,
    debug: null,
    frameStatus: "",
    metrics: null,
    timeOut: null,
    custom: null,
    switcher: switcher.active,
    raw: null,
    rawOthers: null,
    face: null,
  };
}

// ── brillo de la imagen (para el aviso de poca luz): cada 15 cuadros, en miniatura ──
let lumaCanvas: OffscreenCanvas | null = null;
let lumaCtx: OffscreenCanvasRenderingContext2D | null = null;
let lumaAvg: number | null = null;
let lumaCounter = 0;

function measureLuma(frame: VideoFrame | ImageBitmap) {
  if (++lumaCounter % 15 !== 0) return;
  try {
    lumaCanvas ??= new OffscreenCanvas(32, 24);
    lumaCtx ??= lumaCanvas.getContext("2d", { willReadFrequently: true });
    if (!lumaCtx) return;
    lumaCtx.drawImage(frame, 0, 0, 32, 24);
    const d = lumaCtx.getImageData(0, 0, 32, 24).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const l = sum / (d.length / 4);
    lumaAvg = lumaAvg === null ? l : lumaAvg * 0.7 + l * 0.3;
  } catch {
    /* sin medición: el aviso de luz simplemente no aparece */
  }
}

/** Etiquetas cortas de lo que el motor ve en cada mano (para entender por qué un gesto no sale). */
function describeHand(f: HandFeatures, control: boolean): HandDebug {
  const close = engine.config.pinchCloseRatio;
  const labels: string[] = [];
  if (control) labels.push("controla");
  if (f.fist) labels.push("puño");
  else if (f.lPose) labels.push("L");
  else if (f.vPose) labels.push("dos dedos");
  else if (f.open) labels.push("abierta");
  if (f.pinchRatio < close) labels.push("pinza índice");
  if (f.middlePinchRatio < close) labels.push("pulgar+medio");
  if (f.ringPinchRatio < close) labels.push("pulgar+anular");
  return { x: f.palmCenter.x, y: f.palmCenter.y, labels };
}

/**
 * Un cuadro de la prueba del modo cara: solo el modelo de caras, como en el modo cara (el de manos
 * no corre, así se mide lo que costaría de verdad). Ni el reposo ni la ventana oculta la frenan.
 */
function probeFrame(frame: VideoFrame | ImageBitmap) {
  if (!faceRunner.ready) {
    const now = performance.now();
    if (faceRunner.loadError) {
      faceProbeOn = false;
      post({ type: "faceProbe", phase: "error", ms: null, reading: null, error: faceRunner.loadError, delegate: null });
    } else if (now - lastProbeWait > 500) {
      lastProbeWait = now;
      post({ type: "faceProbe", phase: "loading", ms: null, reading: null, error: null, delegate: null });
    }
    return;
  }
  let t = performance.now();
  if (t <= lastTs) t = lastTs + 0.01;
  lastTs = t;
  try {
    const fw = "displayWidth" in frame ? frame.displayWidth : frame.width;
    const fh = "displayHeight" in frame ? frame.displayHeight : frame.height;
    const r = faceRunner.detect(frame, t, fw / fh);
    if (!r) return;
    framesDone++;
    post({ type: "faceProbe", phase: "running", ms: r.ms, reading: r.reading, error: null, delegate: faceRunner.delegate });
  } catch (e) {
    faceProbeOn = false;
    syncFaceRunner();
    post({ type: "faceProbe", phase: "error", ms: null, reading: null, error: `El modelo de caras falló: ${String(e)}`, delegate: null });
  }
}

function handleFrame(frame: VideoFrame | ImageBitmap) {
  if (!lmOne) return;
  if (faceProbeOn) {
    probeFrame(frame);
    return;
  }
  // la llave de gestos es de manos: mientras se pide, el modo cara también mira las manos
  if (inputMode === "face" && !keyEntry) {
    faceFrame(frame);
    return;
  }
  // En pausa y con la ventana oculta no hace falta detectar (ahorro de CPU), salvo que se haya
  // pausado con la «T» (se sigue mirando para reactivar con otra «T») o se esté pidiendo la llave.
  idleNow = !enabled && !visible && !watchWhilePaused && !keyEntry;
  if (idleNow) return;
  // Modo reposo: sin manos hace 2 min, 5 cuadros por segundo (no mientras se pide la llave).
  if (!keyEntry && !doze.shouldProcess(performance.now())) {
    return;
  }
  measureLuma(frame);

  const w = "displayWidth" in frame ? frame.displayWidth : frame.width;
  const h = "displayHeight" in frame ? frame.displayHeight : frame.height;
  const aspect = w / h;
  let t = performance.now();
  if (t <= lastTs) t = lastTs + 0.01;
  lastTs = t;

  // Registro de la cara del admin (con la configuración a la vista, nunca en segundo plano).
  const enrollUpdate = admin.enrollFrame(frame, t, aspect);
  if (enrollUpdate) post({ type: "faceEnroll", ...enrollUpdate });

  const t0 = performance.now();
  const which = scheduler.pick(t) === "two" && lmTwo ? "two" : "one";
  const res = (which === "two" ? lmTwo! : lmOne).detectForVideo(frame, t);
  const count = res.landmarks?.length ?? 0;
  scheduler.report(which, count, t);
  doze.report(count > 0, t);
  const feats: HandFeatures[] = [];
  /** índice en el resultado de MediaPipe de cada mano de `feats` */
  const src: number[] = [];
  for (let i = 0; i < count; i++) {
    const f = computeFeatures(
      {
        landmarks: res.landmarks[i],
        world: res.worldLandmarks?.[i] ?? null,
        aspect,
        handedness: realHandedness(res, i),
      },
      engine.config.tipWeight,
    );
    if (f) {
      feats.push(f);
      src.push(i);
    }
  }

  // «T» de tiempo fuera: pausa o reactiva el control. Con «solo el admin», para reactivar se
  // mira la cara (únicamente mientras se sostiene la «T»); pausar lo puede hacer cualquiera.
  let timeOutInfo: TimeOutInfo | null = null;
  let holdingT = false;
  if (timeOutOn) {
    const gate =
      !enabled && admin.gating
        ? (at: Vec2, progress: number, claimId: number, tt: number) => admin.gate(at, progress, claimId, tt, frame, aspect)
        : undefined;
    const tr = timeOut.update(feats, t, gate);
    holdingT = tr.holding;
    if (holdingT) scheduler.boost(t); // las dos manos en cada cuadro mientras se sostiene
    if (tr.event === "toggle" && enabled) watchWhilePaused = true;
    timeOutInfo = { progress: tr.progress, event: tr.event, faceScore: gate ? admin.lastScore : null };
  }
  // Con la «T» en curso el puntero se queda quieto (sin mano, el motor suelta el botón).
  let ci = holdingT
    ? -1
    : chooseControlHand(
        feats.map((f) => ({ handedness: f.handedness, anchor: f.indexMcp })),
        controlPref,
        lastControl,
      );
  // Cambiar de ventana con 🤙: la mano que sostiene el selector no mueve el puntero; si hay otra a
  // la vista, esa apunta (y puede hacer clic en una miniatura).
  let switcherActions: Action[] = [];
  if (enabled && engine.config.windowSwitch) {
    const allowed = () => !holdingT;
    const canOpen = engine.currentState === "pointing" && !engine.isButtonDown;
    const wasActive = switcher.active;
    const sw = switcher.update(feats, t, allowed, canOpen);
    switcherActions = sw.actions;
    if (switcher.active) {
      scheduler.boost(t); // que la otra mano se vea en cada cuadro
      if (holdingT || sw.holder < 0) {
        ci = -1;
      } else {
        const others: number[] = [];
        feats.forEach((_, i) => i !== sw.holder && others.push(i));
        const k = chooseControlHand(
          others.map((i) => ({ handedness: feats[i].handedness, anchor: feats[i].indexMcp })),
          controlPref,
          lastControl,
        );
        ci = k >= 0 ? others[k] : -1;
      }
    } else if (wasActive) {
      engine.blockAfterGesture();
    }
  } else {
    switcherActions = switcher.cancel();
  }
  const control = ci >= 0 ? feats[ci] : null;
  if (control) lastControl = control.indexMcp;

  // Gestos de dos manos primero: si hay uno en curso, el puntero se congela este cuadro.
  let twoActions: Action[] = [];
  let events: TwoHandEvent[] = [];
  if (enabled) {
    // la mano del selector no participa (su puño de cancelar más el de la otra mano no es un zoom)
    // durante la «T» tampoco (dos manos juntas podrían parecer un aplauso)
    const twoFeats = holdingT ? [] : switcher.active ? (control ? [control] : []) : feats;
    const two = twoHands.update(twoFeats, t, engine.scrollActive);
    if (two.busy) engine.suspend(t + 150);
    // Un gesto de dos manos con el botón presionado podría soltar algo donde no se quería.
    if (!engine.isButtonDown) {
      twoActions = two.actions;
      events = two.events;
    }
  }
  calibGate.flush(engineBusy());
  const out = engine.updateFeatures(control, t);
  // Gestos propios: la mano que controla, quieta en una postura grabada, dispara su atajo. Solo
  // con el cursor libre (nada apretado ni otro gesto en curso).
  let customInfo: CustomInfo | null = null;
  if (customGestures.length) {
    let match = -1;
    let palm: { x: number; y: number; size: number } | null = null;
    const free =
      enabled && control && !holdingT && !switcher.active && !engine.isButtonDown && engine.currentState === "pointing";
    if (free && control) {
      const k = src[ci];
      const d = poseDescriptor(res.landmarks[k], res.worldLandmarks?.[k] ?? null, aspect, control.handedness);
      const th = { pinchClose: engine.config.pinchCloseRatio, triggerClose: engine.config.triggerCloseRatio };
      if (d) match = matchGesture(customGestures, d, ruleLabel(control, th));
      palm = { x: control.palmCenter.x, y: control.palmCenter.y, size: control.palmLength };
    }
    const cr = customTracker.update(match, palm, t);
    customInfo = { holding: cr.holding, progress: cr.progress, fired: cr.fired };
    if (cr.fired >= 0) {
      const h = customGestures[cr.fired].hotkey;
      out.actions.push({ type: "hotkey", ctrl: h.ctrl, alt: h.alt, shift: h.shift, win: h.win, vk: h.vk });
      engine.blockAfterGesture();
    }
  }
  // Clic de la otra mano con el selector abierto: Windows ya eligió la ventana; soltamos Alt
  // después del clic (las acciones del motor van primero en el lote).
  if (switcher.active && out.actions.some((a) => a.type === "leftUp")) {
    switcherActions = [...switcherActions, ...switcher.commit()];
  }
  const actions = [...out.actions, ...twoActions, ...switcherActions];
  procAvg = procAvg * 0.9 + (performance.now() - t0) * 0.1;
  framesDone++;

  let landmarks: Float32Array | null = null;
  if (visible && count > 0) {
    landmarks = new Float32Array(42 * count);
    for (let k = 0; k < count; k++) {
      res.landmarks[k].forEach((p, i) => {
        landmarks![k * 42 + i * 2] = 1 - p.x;
        landmarks![k * 42 + i * 2 + 1] = p.y;
      });
    }
  }
  // Grabador de muestras: los 21 puntos crudos (imagen sin espejar y en metros) de la mano que
  // controla y, para el aplauso, de las otras manos a la vista.
  let raw: RawHand | null = null;
  let rawOthers: RawHand[] | null = null;
  // con la «T» en curso no hay mano que controla, pero el grabador igual tiene que verlas
  const recIdx = ci >= 0 ? ci : feats.length ? 0 : -1;
  if (recording && recIdx >= 0) {
    const flat = (pts: { x: number; y: number; z: number }[]) => {
      const a = new Float32Array(pts.length * 3);
      for (let i = 0; i < pts.length; i++) {
        a[i * 3] = pts[i].x;
        a[i * 3 + 1] = pts[i].y;
        a[i * 3 + 2] = pts[i].z;
      }
      return a;
    };
    const rawOf = (i: number): RawHand => {
      const k = src[i];
      const world = res.worldLandmarks?.[k];
      return { lm: flat(res.landmarks[k]), world: world ? flat(world) : null, handedness: feats[i].handedness, aspect };
    };
    raw = rawOf(recIdx);
    if (feats.length > 1) rawOthers = feats.map((_, i) => i).filter((i) => i !== recIdx).map(rawOf);
  }
  post(
    {
      type: "result",
      actions,
      state: out.state,
      cursor: out.cursor,
      pointer: out.pointer,
      pinchRatio: out.pinchRatio,
      armed: out.armed,
      dwell: out.dwell,
      approach: Math.round(out.approach * 20) / 20,
      magnifier: out.magnifier,
      handVisible: control !== null,
      hands: count,
      landmarks,
      controlIndex: ci,
      events,
      frameProgress: twoHands.frameProgress(),
      debug: visible ? feats.map((f, i) => describeHand(f, i === ci)) : null,
      frameStatus: twoHands.frameStatus,
      metrics: control
        ? { pinch: control.pinchRatio, palm: control.palmLength, cx: control.palmCenter.x, cy: control.palmCenter.y }
        : null,
      timeOut: timeOutInfo,
      custom: customInfo,
      switcher: switcher.active,
      raw,
      rawOthers,
      face: null,
      keyPose: keyEntry ? keyPoseNow(feats, ci) : undefined,
    },
    [...(landmarks ? [landmarks.buffer] : []), ...(raw ? [raw.lm.buffer, ...(raw.world ? [raw.world.buffer] : [])] : [])],
  );
}

async function readLoop(r: ReadableStreamDefaultReader<VideoFrame>) {
  try {
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      if (r !== reader) {
        closeFrame(value);
        break;
      }
      accept(value);
    }
  } catch (e) {
    if (r === reader) post({ type: "error", message: `La cámara dejó de enviar video: ${String(e)}`, fatal: false });
  }
  if (r === reader) {
    reader = null;
    post({ type: "streamEnded" });
  }
}

function stopStream() {
  const r = reader;
  reader = null;
  if (r) r.cancel().catch(() => {});
  if (pending) {
    closeFrame(pending);
    pending = null;
  }
  emitRelease();
}

/** Libera el botón si el motor lo tenía presionado (cámara perdida, flujo detenido). */
function emitRelease() {
  const actions = [...engine.forceRelease(), ...switcher.cancel(), ...faceEngine.forceRelease()];
  twoHands.reset();
  calibGate.flush(engineBusy());
  if (actions.length || enabled) post(emptyResult(actions));
}

/**
 * Rehace el reconocedor después de errores seguidos. Si la GPU falla dos veces en dos minutos,
 * se pasa a la CPU (más lenta, pero estable).
 */
async function recreateLandmarker() {
  if (!initArgs) return;
  recreating = true;
  const t = performance.now();
  if (currentDelegate === "GPU") gpuFailures.push(t);
  while (gpuFailures.length && gpuFailures[0] < t - 120_000) gpuFailures.shift();
  const delegates: ("GPU" | "CPU")[] = gpuFailures.length >= 2 ? ["CPU"] : initArgs.delegates;
  for (const lm of [lmOne, lmTwo]) {
    try {
      lm?.close();
    } catch {
      /* ya inválido */
    }
  }
  lmOne = null;
  lmTwo = null;
  admin.close();
  emitRelease();
  await init(initArgs.wasmBase, initArgs.modelUrl, delegates, twoWanted ? 2 : 1);
  errorStreak = 0;
  recreating = false;
  if (lmOne) {
    post({
      type: "notice",
      text: delegates.length === 1 && delegates[0] === "CPU" && initArgs.delegates[0] === "GPU"
        ? "Reconocimiento reiniciado en la CPU (la placa de video falló)"
        : "Reconocimiento reiniciado",
      tone: "info",
    });
  }
}

let moduleFactory: unknown = null;

/**
 * MediaPipe carga el WASM con un import dinámico y borra `self.ModuleFactory` al crear cada
 * reconocedor; en un worker de módulo el segundo import sale de la caché y no lo vuelve a definir
 * ("ModuleFactory not set"). Lo guardamos y lo reponemos antes de cada creación (también hace
 * falta para rehacer el reconocedor tras errores).
 */
async function ensureModuleFactory() {
  const g = self as unknown as { ModuleFactory?: unknown };
  if (!moduleFactory) {
    const mod = (await import(/* @vite-ignore */ fileset!.wasmLoaderPath)) as { default?: unknown };
    moduleFactory = mod.default ?? g.ModuleFactory ?? null;
  }
  if (moduleFactory) g.ModuleFactory = moduleFactory;
}

async function createLandmarker(numHands: number, delegate: "GPU" | "CPU", modelUrl: string) {
  await ensureModuleFactory();
  return HandLandmarker.createFromOptions(fileset!, {
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: "VIDEO",
    numHands,
    // Umbrales algo más bajos que los de fábrica: la mano se sigue mejor en ángulos difíciles;
    // los falsos positivos los filtra el motor (frames de confirmación, mediana, histéresis).
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.4,
  });
}

/** Crea (o cierra) el reconocedor de dos manos según haga falta. */
/** ¿Hace falta el reconocedor de dos manos? Con 🤙 la otra mano apunta, la «T» es de dos manos y
 * el grabador de muestras graba el aplauso. */
function syncTwoWanted() {
  const wanted = twoGestures || timeOutOn || engine.config.windowSwitch || recording;
  if (wanted !== twoWanted) {
    twoWanted = wanted;
    void syncTwoHandLandmarker();
  }
}

async function syncTwoHandLandmarker() {
  scheduler.twoEnabled = twoWanted && lmTwo !== null;
  if (twoWanted && !lmTwo && !creatingTwo && fileset && currentDelegate && initArgs) {
    creatingTwo = true;
    try {
      lmTwo = await createLandmarker(2, currentDelegate, initArgs.modelUrl);
    } catch (e) {
      post({ type: "error", message: `No se pudo preparar la detección de dos manos: ${String(e)}`, fatal: false });
    }
    creatingTwo = false;
  } else if (!twoWanted && lmTwo) {
    try {
      lmTwo.close();
    } catch {
      /* ya cerrado */
    }
    lmTwo = null;
  }
  scheduler.twoEnabled = twoWanted && lmTwo !== null;
}

async function init(wasmBase: string, modelUrl: string, delegates: ("GPU" | "CPU")[], hands: number) {
  twoWanted = hands >= 2;
  if (!initArgs) initArgs = { wasmBase, modelUrl, delegates };
  try {
    fileset ??= await FilesetResolver.forVisionTasks(wasmBase, true);
    let lastErr: unknown = null;
    for (const delegate of delegates) {
      try {
        lmOne = await createLandmarker(1, delegate, modelUrl);
        currentDelegate = delegate;
        await syncTwoHandLandmarker();
        syncAdminFace();
        syncFaceRunner();
        post({ type: "ready", delegate });
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  } catch (e) {
    post({ type: "error", message: `No se pudo cargar el modelo de manos: ${String(e)}`, fatal: true });
  }
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  switch (msg.type) {
    case "init":
      faceModelUrl = msg.faceModelUrl;
      void init(msg.wasmBase, msg.modelUrl, msg.delegates, msg.numHands);
      break;
    case "record":
      recording = msg.on;
      // el aplauso de las muestras necesita ver las dos manos
      syncTwoWanted();
      break;
    case "keyEntry":
      keyEntry = msg.on;
      if (keyEntry) doze.wake(performance.now());
      break;
    case "faceProbe":
      faceProbeOn = msg.on;
      if (msg.on) {
        // el control está en pausa; igual se suelta todo y se borra la mano de la vista previa
        post(emptyResult([...engine.forceRelease(), ...switcher.cancel()]));
        twoHands.reset();
        timeOut.reset();
        lastProbeWait = 0;
        syncFaceRunner(!!msg.cpu);
      } else {
        // vuelve el modelo del modo cara (en la placa, si la hay) o se cierra
        syncFaceRunner();
        faceModelPosted = "";
        doze.wake(performance.now());
      }
      break;
    case "faceEnroll":
      if (msg.on) {
        admin.startEnroll();
        syncAdminFace();
      } else {
        admin.cancelEnroll();
      }
      break;
    case "stream":
      stopStream();
      reader = msg.readable.getReader();
      void readLoop(reader);
      break;
    case "track": {
      stopStream();
      try {
        const proc = new MediaStreamTrackProcessor({ track: msg.track, maxBufferSize: 2 });
        reader = proc.readable.getReader();
        void readLoop(reader);
      } catch {
        post({ type: "needBitmaps" });
      }
      break;
    }
    case "bitmap":
      accept(msg.bitmap);
      break;
    case "stopStream":
      stopStream();
      break;
    case "config": {
      const c = msg.config;
      if (c.engine) engine.setConfig(c.engine);
      if (c.twoHand) {
        twoHands.setConfig(c.twoHand);
        twoGestures = !!(c.twoHand.clap || c.twoHand.frame || c.twoHand.zoom);
      }
      if (c.timeOut !== undefined && c.timeOut !== timeOutOn) {
        timeOutOn = c.timeOut;
        timeOut.reset();
        if (!timeOutOn) watchWhilePaused = false;
      }
      if (c.twoHand || c.timeOut !== undefined || c.engine) syncTwoWanted();
      if (c.controlHand) controlPref = c.controlHand;
      if (c.customGestures) {
        customGestures = c.customGestures;
        customTracker.reset();
      }
      if (c.face) {
        const released = faceEngine.setConfig(c.face);
        if (released.length) post(emptyResult(released));
      }
      if (c.facePause !== undefined && c.facePause !== facePause) {
        facePause = c.facePause;
        eyes.reset();
        if (!facePause && inputMode === "face") watchWhilePaused = false;
      }
      if (c.inputMode) setInputMode(c.inputMode);
      if (c.adminOnly !== undefined || c.adminFace !== undefined) {
        const was = admin.gating;
        const prevFace = admin.template?.savedAt ?? null;
        if (c.adminOnly !== undefined) admin.adminOnly = c.adminOnly;
        if (c.adminFace !== undefined) admin.template = c.adminFace;
        const faceChanged = (admin.template?.savedAt ?? null) !== prevFace;
        if (admin.gating !== was || (admin.gating && faceChanged)) timeOut.reset();
        if (!admin.gating && !admin.enrolling) admin.close();
      }
      syncAdminFace();
      break;
    }
    case "calibration":
      calibGate.offer(msg.rect, engineBusy());
      break;
    case "enabled": {
      enabled = msg.enabled;
      // la «T» no se resetea: la misma «T» que pausó no tiene que reactivar enseguida
      if (enabled) watchWhilePaused = false;
      doze.wake(performance.now());
      twoHands.reset();
      post(emptyResult([...engine.setEnabled(msg.enabled), ...switcher.cancel(), ...faceEngine.setEnabled(msg.enabled)]));
      calibGate.flush(engineBusy());
      break;
    }
    case "visible":
      visible = msg.visible;
      break;
    case "forceRelease":
      emitRelease();
      break;
    case "audioTransient":
      // mismo reloj que los cuadros: performance.now() de este worker
      twoHands.audioTransient(msg.at - performance.timeOrigin);
      break;
  }
};

// Estadísticas cada segundo. Los timers de un worker dedicado no se frenan con la ventana oculta.
let lastStatT = performance.now();
setInterval(() => {
  const now = performance.now();
  const dt = (now - lastStatT) / 1000;
  lastStatT = now;
  post({
    type: "stats",
    fps: framesDone / dt,
    cameraFps: framesIn / dt,
    dropped,
    procMs: procAvg,
    visible,
    enabled,
    idle: idleNow,
    luma: lumaAvg,
    dozing: doze.dozing,
    twoMode: scheduler.twoMode(now),
  });
  framesDone = 0;
  framesIn = 0;
  dropped = 0;
}, 1000);
