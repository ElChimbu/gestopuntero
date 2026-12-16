// Controlador del seguimiento (fuera de React). Orquesta las piezas y es lo único que toca la
// interfaz (`pipeline.store` + métodos):
//   camera.ts       cámara, envío de cuadros al worker, vista previa
//   calibration.ts  calibración por dos esquinas
//   background.ts   prueba de segundo plano
//   workerConfig.ts preferencias → configuración del worker
//   audio.ts        micrófono para el aplauso
//   recovery.ts, profiles.ts, quality.ts, practice.ts (políticas puras)

import { layoutFromPixels } from "../engine/screens";
import type { Action, CalibrationRect, EngineState, KeyMagnet, ScreenLayout, ScreenRect, Vec2 } from "../engine/types";
import { DEFAULT_CALIBRATION, DEFAULT_CONFIG, SINGLE_SCREEN } from "../engine/types";
import {
  evaluateSamples,
  RecorderSession,
  samplesFileName,
  type PoseScore,
  type RawHand,
  type RecorderView,
  type SampleSet,
} from "./recorder";
import { checkGesture, type Hotkey } from "../engine/customPose";
import { MAX_CUSTOM_GESTURES, newCustomGesture, nextExtraZone, templateFromEnrollment } from "./customGestures";
import { GestureEnrollment, readRaw, type EnrollView } from "./enrollment";
import { hotkeyLabel } from "./hotkeys";
import { FatigueMonitor } from "./fatigue";
import {
  isTauri,
  native,
  type HotkeyOption,
  type HotkeyStatus,
  type HudMessage,
  type KeyboardPlacement,
  type MonitorInfo,
} from "../native/bridge";
import { magnetFromWindow } from "../engine/keyMagnet";
import { AUTO_HIDE_MS, AutoKeyboard } from "./autoKeyboard";
import {
  addProfile,
  appName,
  applyAppProfile,
  findProfile,
  removeProfile,
  updateProfile,
  workingApp,
  type AppProfile,
  type ForegroundApp,
} from "./appProfiles";
import { ClapListener, micErrorMessage } from "./audio";
import { type BackgroundTestResult, backgroundLogLine, evaluateBackground, HiddenSession } from "./background";
import { CornerCalibrator, type CalibrationPhase } from "./calibration";
import { DriftMonitor } from "./drift";
import { Camera, CAMERA_LOST, listCameras, type CameraError, type CameraInfo, type CaptureMode } from "./camera";
import { RecoveryPolicy, type RecoveryAction } from "./recovery";
import { PracticeSession, type PracticeMeasure, type PracticeStep, type StepId } from "./practice";
import { miniCamFrame, MiniCamThrottle } from "./miniCam";
import {
  loadProfiles,
  makeProfile,
  PROFILE_NAMES,
  ProfileSelector,
  saveProfiles,
  type CameraProfiles,
  type ProfileId,
  type ProfileMode,
} from "./profiles";
import { QUALITY_TEXT, QualityMonitor, type QualityIssue } from "./quality";
import type { CustomInfo, FaceFrameInfo, FromWorker, HandDebug, ToWorker, WorkerStats } from "./protocol";
import {
  aspectMismatch,
  aspectName,
  clearAdminFace,
  loadAdminFace,
  loadSettings,
  saveAdminFace,
  saveSettings,
  type InputMode,
  type Settings,
  type StoredCalibration,
} from "./settings";
import type { FaceTemplate } from "../engine/faceId";
import { Store } from "./store";
import { pinchThresholds, wantsTwoHands, workerConfig } from "./workerConfig";
import { effectiveSettings, HaloTracker } from "./simpleMode";
import { BASIC_PRACTICE, extraPracticeSteps, TutorialFlow, type TutorialView } from "./tutorial";
import { FaceProbeStats, probeLogLine, type FaceProbeSummary } from "./faceProbe";
import { FaceCalibration, type FaceCalibResult, type FaceCalibView } from "./faceCalibration";
import { DEFAULT_FACE_RECT, type FaceGesture } from "../engine/faceEngine";
import { KeySequencer, type KeyEvent, type KeyPose } from "../engine/gestureKey";
import { checkKey, checkPin, loadLock, makeLock, saveLock, validPin, type StoredLock } from "./lock";
import type { FaceReading } from "../engine/faceExpr";

export type { BackgroundTestResult } from "./background";
export type { CalibrationPhase } from "./calibration";
export type { CameraError, CameraErrorKind } from "./camera";

export interface PracticeView {
  steps: PracticeStep[];
  index: number;
  progress: number;
  hint: boolean;
  measure: PracticeMeasure;
  finished: boolean;
}

export interface CustomTestView {
  handVisible: boolean;
  /** cómo leen las reglas la mano ahora */
  rule: string;
  /** por gesto: distancia/umbral (menos de 1 lo reconoce; null sin mano) y si lo bloquean las reglas */
  items: { id: string; name: string; score: number | null; blocked: boolean }[];
}

export interface PipelineState {
  cameras: CameraInfo[];
  cameraId: string | null;
  cameraLabel: string;
  camera: "idle" | "starting" | "running" | "error";
  cameraError: CameraError | null;
  model: "loading" | "ready" | "error";
  modelError: string | null;
  delegate: "GPU" | "CPU" | null;
  captureMode: CaptureMode | null;
  enabled: boolean;
  engineState: EngineState;
  /** selector de ventanas (🤙) abierto */
  switcherOpen: boolean;
  /** teclado en pantalla abierto */
  keyboardOpen: boolean;
  handVisible: boolean;
  fps: number;
  cameraFps: number;
  procMs: number;
  settings: Settings;
  monitors: MonitorInfo[];
  autostart: boolean;
  lastHud: (HudMessage & { at: number }) | null;
  hands: number;
  frameProgress: number;
  /** avance de la «T» de tiempo fuera sostenida (0..1; 0 = no hay «T» en curso) */
  timeOutProgress: number;
  /** fecha de la cara del admin guardada (null = no hay) */
  adminFaceAt: number | null;
  /** último parecido medido con el admin al reclamar (para ajustar el umbral) */
  adminScore: number | null;
  /** registro de la cara en curso */
  faceEnroll: { progress: number; message: string | null } | null;
  faceEnrollError: string | null;
  dozing: boolean;
  twoMode: boolean;
  audio: "off" | "on" | "error";
  audioError: string | null;
  lastSoundAt: number | null;
  /** calibración del perfil en uso */
  calibration: StoredCalibration | null;
  /** la calibración guardada es de otra proporción de imagen: hay que recalibrar */
  calibrationWarning: string | null;
  profiles: CameraProfiles;
  activeProfile: ProfileId | null;
  /** perfil que se está calibrando */
  calibTarget: ProfileId;
  quality: QualityIssue[];
  practice: PracticeView | null;
  /** tutorial de uso inicial abierto (pantalla de bienvenida) */
  tutorial: TutorialView | null;
  /** prueba del modo cara (fase 0): cuánto tarda el modelo de caras en esta PC */
  faceProbe: FaceProbeView | null;
  /** modo cara: estado del modelo de caras */
  faceModel: "off" | "loading" | "ready" | "error";
  faceModelError: string | null;
  /** modo cara: calibración de las expresiones en curso */
  faceCalib: FaceCalibView | null;
  /** la calibración de esquinas en curso es la de la cabeza (modo cara) */
  calibForFace: boolean;
  /** modo cara: gesto que se está sosteniendo (avance en décimos) */
  faceHolding: { gesture: FaceGesture; progress: number } | null;
  /** modo cara: ojos cerrados, avance hacia la pausa (en décimos) */
  faceEyes: number;
  /** llave de gestos: si hay una y de cuántas posturas */
  lock: { configured: boolean; length: number };
  /** se está pidiendo la llave para reactivar el control */
  unlock: UnlockView | null;
  /** creando la llave */
  keySetup: KeySetupView | null;
  /** grabador de muestras en curso */
  recording: RecorderView | null;
  /** registrando un gesto propio por zonas, o agregándole una perspectiva (Mis gestos) */
  customRecording: (EnrollView & { name: string }) | null;
  /** probando los gestos propios: qué tan cerca está cada uno de la mano (sin enviar nada) */
  customTest: CustomTestView | null;
  /** resultado de la última grabación de un gesto propio */
  customMessage: { text: string; warn: boolean } | null;
  /** gesto propio que se está sosteniendo y su avance */
  customHolding: { name: string; progress: number } | null;
  /** resultado de la última grabación: cómo leen las reglas actuales cada pose */
  recordResult: {
    samples: number;
    scores: PoseScore[];
    savedPath: string | null;
    error: string | null;
  } | null;
  calibPhase: CalibrationPhase;
  calibProgress: number;
  calibMessage: string;
  hotkey: HotkeyStatus | null;
  hotkeyOptions: HotkeyOption[];
  platformSupported: boolean;
  logPath: string | null;
  windowHidden: boolean;
  hiddenSinceSec: number | null;
  backgroundTest: BackgroundTestResult | null;
  /** app en la que estás trabajando (la última al frente que no es GestoPuntero) */
  foregroundApp: ForegroundApp | null;
  /** perfil de app en uso (ejecutable) */
  appProfile: string | null;
  /** los gestos están en pausa por el perfil de la app al frente */
  appPaused: boolean;
  /** la cámara parece haberse movido: área ajustada (o a ajustar) */
  drift: DriftNotice | null;
}

export interface FaceProbeView {
  phase: "loading" | "warmup" | "measuring" | "done" | "error";
  /** avance de la medición (0..1) */
  progress: number;
  /** lo que lee de tu cara ahora (para ver cómo responde cada expresión) */
  live: FaceReading | null;
  /** tiempo del modelo en el último cuadro (ms) */
  lastMs: number | null;
  result: FaceProbeSummary | null;
  error: string | null;
  /** simulando una PC sin placa de video */
  cpu: boolean;
}

export interface DriftNotice {
  kind: "applied" | "suggested";
  target: ProfileId;
  oldRect: CalibrationRect;
  newRect: CalibrationRect;
  reason: string;
  at: number;
}

/** Datos por frame (no disparan renderizados de React). */
/** cuánto se espera la llave después de pedir activar */
const UNLOCK_WINDOW_MS = 30_000;
/** intentos fallidos seguidos antes de esperar */
const UNLOCK_MAX_FAILS = 5;
const UNLOCK_BLOCK_MS = 30_000;

export interface UnlockView {
  entered: number;
  total: number;
  /** cuánto falta para que cuente la postura que se sostiene (0..1); sin decir cuál */
  holding: number;
  error: string | null;
  /** comprobando la llave o el PIN */
  checking: boolean;
}

export interface KeySetupView {
  phase: "record" | "confirm" | "pin" | "done";
  length: number;
  /** posturas grabadas en esta pasada (en la pantalla de creación se muestran) */
  entered: KeyPose[];
  /** postura que se ve ahora */
  live: KeyPose | null;
  holding: number;
  error: string | null;
}

export const live = {
  landmarks: null as Float32Array | null,
  controlIndex: -1,
  debug: null as HandDebug[] | null,
  frameStatus: "",
  pointer: null as Vec2 | null,
  cursor: null as Vec2 | null,
  pinchRatio: null as number | null,
  armed: false,
  handVisible: false,
  state: "paused" as EngineState,
  /** avance del clic por permanencia (0..1) */
  dwell: 0,
  /** modo cara: expresiones leídas, gesto que se sostiene y ojos cerrados */
  face: null as FaceFrameInfo | null,
  updatedAt: 0,
};

class Pipeline {
  readonly store: Store<PipelineState>;
  private settings: Settings = loadSettings();
  /** plantilla numérica de la cara del admin (sin imagen), guardada en este equipo */
  private adminFace: FaceTemplate | null = loadAdminFace();
  /** teclado en pantalla: dónde está la ventana (escritorio virtual) y sus teclas (fracciones) */
  private kbRect: ScreenRect | null = null;
  private kbKeys: ScreenRect[] = [];
  private keyMagnet: KeyMagnet | null = null;
  /** abrir el teclado solo al tocar un campo de texto */
  private readonly autoKb = new AutoKeyboard();
  private autoKbTimer: ReturnType<typeof setTimeout> | undefined;
  private textFocusWatch = false;
  /** imán universal: control tocable cerca del cursor (lo avisa Rust) */
  private uiMagnet: KeyMagnet | null = null;
  private uiMagnetWatch = false;
  private lastDeniedHud = -Infinity;
  private recorder: RecorderSession | null = null;
  private customRec: {
    name: string;
    hotkey: Hotkey;
    /** gesto que se mejora o al que se le agrega una perspectiva (null: gesto nuevo) */
    gestureId: string | null;
    enroll: GestureEnrollment;
  } | null = null;
  private customTesting = false;
  private readonly fatigue = new FatigueMonitor();
  /** última grabación terminada (para guardarla), solo en memoria hasta que se guarde */
  private recordedSet: SampleSet | null = null;
  private worker: Worker | null = null;
  private readonly camera = new Camera({
    send: (msg, transfer) => this.send(msg, transfer),
    onEnded: (track) => this.onCameraLost(track),
    onCaptureMode: (mode) => this.store.set({ captureMode: mode }),
  });
  private started = false;
  private quitting = false;
  private layout: ScreenLayout = SINGLE_SCREEN;
  private autoEnablePending = false;
  /** ancho/alto de la imagen actual de la cámara */
  private aspect: number | null = null;
  private readonly clap = new ClapListener();
  private readonly selector = new ProfileSelector();
  private readonly qualityMon = new QualityMonitor();
  private readonly calib = new CornerCalibrator();
  private readonly drift = new DriftMonitor();
  /** perfil de app con el que se mandó la configuración al worker */
  private appliedAppProfile: AppProfile | null = null;
  private practiceSession: PracticeSession | null = null;
  private readonly miniCamTh = new MiniCamThrottle();
  private practiceKey = "";
  private tutorial: TutorialFlow | null = null;
  /** prueba del modo cara en curso: el worker corre solo el modelo de caras */
  private probe: {
    stats: FaceProbeStats | null;
    handMs: number | null;
    lastPub: number;
    /** simulando una PC sin placa de video (modelo de caras en la CPU) */
    cpu: boolean;
    delegate: "GPU" | "CPU" | null;
  } | null = null;
  private tutorialKey = "";
  private recovery = new RecoveryPolicy(Date.now());
  private healthTimer: number | undefined;
  private recovering = false;
  private lastState: EngineState = "paused";

  // segundo plano
  private rustHidden = false;
  private hiddenSession: HiddenSession | null = null;
  private statsCount = 0;

  constructor() {
    this.store = new Store<PipelineState>({
      cameras: [],
      cameraId: this.settings.cameraId,
      cameraLabel: "",
      camera: "idle",
      cameraError: null,
      model: "loading",
      modelError: null,
      delegate: null,
      captureMode: null,
      enabled: false,
      engineState: "paused",
      switcherOpen: false,
      keyboardOpen: false,
      handVisible: false,
      fps: 0,
      cameraFps: 0,
      procMs: 0,
      settings: this.settings,
      monitors: [],
      autostart: false,
      lastHud: null,
      hands: 0,
      frameProgress: 0,
      timeOutProgress: 0,
      adminFaceAt: this.adminFace?.savedAt ?? null,
      adminScore: null,
      faceEnroll: null,
      faceEnrollError: null,
      dozing: false,
      twoMode: false,
      audio: "off",
      audioError: null,
      lastSoundAt: null,
      calibration: null,
      calibrationWarning: null,
      profiles: { profiles: {}, mode: "auto" },
      activeProfile: null,
      ...this.calib.view(),
      quality: [],
      practice: null,
      tutorial: null,
      faceProbe: null,
      faceModel: this.settings.inputMode === "face" ? "loading" : "off",
      faceModelError: null,
      faceCalib: null,
      calibForFace: false,
      faceHolding: null,
      faceEyes: 0,
      lock: { configured: this.lockData !== null, length: this.lockData?.length ?? 0 },
      unlock: null,
      keySetup: null,
      recording: null,
      recordResult: null,
      customRecording: null,
      customTest: null,
      customMessage: null,
      customHolding: null,
      hotkey: null,
      hotkeyOptions: [],
      platformSupported: false,
      logPath: null,
      windowHidden: false,
      hiddenSinceSec: null,
      backgroundTest: null,
      foregroundApp: null,
      appProfile: null,
      appPaused: false,
      drift: null,
    });
  }

  /** Arranque único: worker, modelo, eventos nativos y cámara guardada. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    // antes que nada: Rust no activa el control hasta saber si hay llave de gestos
    void native.setLockConfigured(this.lockData !== null);
    this.spawnWorker();

    try {
      const snap = await native.getAppState();
      this.setMonitors(snap.monitors);
      // Arrancó en la bandeja: la ventana nunca se mostró.
      if (snap.launchedMinimized) {
        this.rustHidden = true;
        this.updateVisibility();
      }
      this.store.set({
        enabled: snap.enabled,
        hotkey: snap.hotkey,
        hotkeyOptions: snap.hotkeyOptions,
        platformSupported: snap.platformSupported,
        logPath: snap.logPath,
        autostart: snap.autostart,
      });
    } catch (e) {
      console.error(e);
    }
    this.pushConfig();
    void native.setPhysicalPriority(this.settings.physicalPriority);
    void native.setMuteOthers(this.settings.clapMute);
    void native.setHudEnabled(this.settings.hud);
    this.syncMiniCam();
    this.autoEnablePending = this.settings.autoEnable;
    // primera vez: el tutorial de uso inicial (y nada de activarse solo mientras dura)
    if (!this.settings.tutorialSeen) {
      this.autoEnablePending = false;
      void this.openTutorial();
    }

    await native.onControlState((e) => this.applyEnabled(e.enabled));
    await native.onUnlockRequest(() => this.beginUnlock());
    await native.onMonitorsChanged((m) => {
      this.setMonitors(m);
      this.pushConfig();
    });
    await native.onHud((m) => this.store.set({ lastHud: { ...m, at: Date.now() } }));
    await native.onAppQuitting(() => this.shutdown());
    await native.onMiniCamClosed(() => this.setSetting("miniCam", false));
    await native.onMiniCamToggle(() => this.setSetting("miniCam", !this.settings.miniCam));
    await native.onKeyboardToggle(() => void this.toggleKeyboard());
    await native.onTextFocus((editable) => this.onTextFocus(editable));
    await native.onUiMagnet((t) => this.onUiMagnet(t));
    await native.onKeyboardPlacement((p) => this.onKeyboardPlacement(p));
    await native.onKeyboardKeys((keys) => {
      this.kbKeys = keys;
      this.syncKeyMagnet();
    });
    await native.onForegroundApp((app) => this.onForeground(app));
    void native.getForegroundApp().then((app) => app && this.onForeground(app)).catch(() => {});
    await native.onWindowVisibility((visible) => {
      this.rustHidden = !visible;
      this.updateVisibility();
    });
    document.addEventListener("visibilitychange", () => this.updateVisibility());
    navigator.mediaDevices?.addEventListener?.("devicechange", () => void this.onDeviceChange());

    // Al pausar, si la app arranca con el control activo por algún motivo, sincronizamos el worker.
    this.syncWorkerEnabled();

    // Revisión de salud cada 2 s: worker colgado o cámara con error que conviene reintentar.
    this.healthTimer = window.setInterval(() => this.healthTick(), 2000);

    await this.startCamera(this.settings.cameraId);
  }

  /** Crea el worker de seguimiento y le manda todo el estado actual. */
  private spawnWorker() {
    this.worker = new Worker(new URL("./tracker.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => this.onWorker(ev.data);
    this.worker.onerror = (ev) => {
      void native.logDiagnostic(`el worker falló: ${ev.message}`);
      void this.recover("restartWorker");
    };
    const base = new URL(import.meta.env.BASE_URL, window.location.href);
    this.send({
      type: "init",
      wasmBase: new URL("mediapipe/wasm", base).href,
      modelUrl: new URL("mediapipe/hand_landmarker.task", base).href,
      faceModelUrl: new URL("mediapipe/face_landmarker.task", base).href,
      // GPU primero (WebGL en el worker); CPU como respaldo. `?delegate=CPU` fuerza la CPU.
      delegates:
        new URLSearchParams(window.location.search).get("delegate")?.toUpperCase() === "CPU"
          ? ["CPU"]
          : ["GPU", "CPU"],
      numHands: wantsTwoHands(this.settings) ? 2 : 1,
    });
    this.recovery.workerMessage(Date.now());
  }

  private healthTick() {
    if (this.quitting) return;
    const s = this.store.get();
    const camErr = s.camera === "error" && (s.cameraError?.kind === "disconnected" || s.cameraError?.kind === "busy");
    const action = this.recovery.tick(Date.now(), this.worker !== null, camErr);
    if (action) void this.recover(action);
  }

  /** Ejecuta una acción de recuperación y avisa en pantalla y en el registro. */
  async recover(action: RecoveryAction) {
    if (this.recovering || this.quitting) return;
    this.recovering = true;
    try {
      if (action === "restartWorker") {
        void native.hudMessage("El reconocimiento no respondía: reiniciándolo", "warn");
        void native.logDiagnostic("recuperación: worker sin respuesta, se reinicia");
        void native.releaseAll();
        this.worker?.terminate();
        this.worker = null;
        // el worker nuevo no sigue con la prueba del modo cara
        this.closeFaceProbe();
        this.store.set({ model: "loading", delegate: null });
        this.spawnWorker();
        this.pushConfig();
        this.applyProfile(this.selector.current);
        this.syncWorkerEnabled();
        this.send({ type: "visible", visible: !this.isHidden() });
        await this.startCamera(this.store.get().cameraId);
      } else if (action === "restartCamera") {
        void native.hudMessage("La cámara dejó de enviar imagen: reiniciándola", "warn");
        void native.logDiagnostic("recuperación: cámara congelada, se reinicia");
        await this.startCamera(this.store.get().cameraId);
      } else {
        void native.logDiagnostic("recuperación: reintentando abrir la cámara");
        await this.startCamera(this.store.get().cameraId);
        if (this.store.get().camera === "running") void native.hudMessage("Cámara recuperada", "ok");
      }
    } finally {
      this.recovering = false;
    }
  }

  // ─────────────────────────── cámara ───────────────────────────

  async refreshCameras(): Promise<void> {
    this.store.set({ cameras: await listCameras() });
  }

  async startCamera(deviceId: string | null): Promise<void> {
    if (this.quitting) return;
    this.store.set({ camera: "starting", cameraError: null });
    // Pedimos la misma proporción con la que se calibró esta cámara (por defecto 4:3).
    const saved = deviceId ? loadProfiles(deviceId, "").profiles : {};
    const r = await this.camera.open(deviceId, saved.desk?.aspect ?? saved.sofa?.aspect ?? 4 / 3);
    if (!r.ok) {
      // Si la cámara guardada ya no existe, probamos con la predeterminada.
      if (deviceId && r.error.kind === "notfound") return this.startCamera(null);
      this.store.set({ camera: "error", cameraError: r.error });
      await this.refreshCameras().catch(() => {});
      return;
    }
    if (this.quitting) {
      this.camera.stop();
      return;
    }
    this.settings.cameraId = r.deviceId;
    saveSettings(this.settings);
    this.aspect = r.aspect;
    const profiles = loadProfiles(r.deviceId, r.label);
    this.selector.reset();
    this.selector.update(profiles, null, performance.now(), true);
    this.store.set({ camera: "running", cameraId: r.deviceId, cameraLabel: r.label, cameraError: null, profiles });
    this.applyProfile(this.selector.current);
    await this.refreshCameras().catch(() => {});
    this.camera.connectToWorker();
    this.maybeAutoEnable();
    void native.logDiagnostic(`cámara iniciada: ${r.label}`);
  }

  private onCameraLost(track: MediaStreamTrack) {
    if (track !== this.camera.track || this.quitting) return;
    this.send({ type: "forceRelease" });
    void native.releaseAll();
    this.camera.stop();
    this.store.set({ camera: "error", cameraError: CAMERA_LOST });
    void native.logDiagnostic("cámara perdida: botones liberados");
  }

  private async onDeviceChange() {
    await this.refreshCameras().catch(() => {});
    const s = this.store.get();
    if (s.camera === "error" && s.cameraError?.kind === "disconnected") {
      const back = s.cameras.some((c) => c.deviceId === s.cameraId);
      if (back) void this.startCamera(s.cameraId);
    }
  }

  selectCamera(deviceId: string) {
    void this.startCamera(deviceId);
  }

  retryCamera() {
    void this.startCamera(this.store.get().cameraId);
  }

  attachPreview(video: HTMLVideoElement | null) {
    this.camera.attachPreview(video);
  }

  // ─────────────────────────── control ───────────────────────────

  async setEnabled(on: boolean): Promise<void> {
    if (on && this.calib.active) {
      this.cancelCalibration();
    }
    await native.setControlEnabled(on); // Rust confirma con el evento control-state
  }

  /**
   * «T» de tiempo fuera: pausa o reactiva (Rust avisa en el indicador). En la práctica, la
   * calibración o la grabación de muestras no hace nada: ahí el control está en pausa a propósito.
   */
  private onTimeOut() {
    // en el tutorial la «T» se practica: no pausa ni reactiva el control
    if (this.tutorial?.timeOutGesture()) {
      this.publishTutorial();
      return;
    }
    if (this.practiceSession || this.calib.active || this.recorder) return;
    const on = !this.store.get().enabled;
    void native.logDiagnostic(`tiempo fuera: ${on ? "reactivar" : "pausar"}`);
    void this.setEnabled(on);
  }

  toggle() {
    void this.setEnabled(!this.store.get().enabled);
  }

  private applyEnabled(on: boolean) {
    if (on && this.practiceSession) this.stopPractice();
    // la grabación de muestras no mueve el mouse: activar el control la corta (lo grabado se descarta)
    if (on && this.recorder) this.stopRecording();
    if (on && this.customRec) this.cancelCustomRecording();
    if (on && this.customTesting) this.stopCustomTest();
    // activar el control (botón, atajo o el final del tutorial) cierra el tutorial
    if (on && this.tutorial) this.closeTutorial();
    if (on && this.store.get().faceProbe) this.closeFaceProbe();
    if (on) this.cancelExprCalibration();
    if (on && this.unlockSeq) this.endUnlock();
    this.store.set({ enabled: on });
    this.syncTextFocusWatch();
    this.syncUiMagnet();
    this.syncWorkerEnabled();
    void this.syncAudio();
    if (this.hiddenSession && on) this.hiddenSession.enabled = true;
  }

  /** Cambia una preferencia, la guarda y la aplica. */
  setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.settings = { ...this.settings, [key]: value };
    saveSettings(this.settings);
    this.store.set({ settings: this.settings });
    if (key === "physicalPriority") void native.setPhysicalPriority(value as boolean);
    else if (key === "clapMute") void native.setMuteOthers(value as boolean);
    else if (key === "hud") void native.setHudEnabled(value as boolean);
    else if (key === "miniCam" || key === "miniCamHideInCapture") this.syncMiniCam();
    else if (key === "appProfiles") this.applyAppContext();
    else if (key === "keyboardAuto") this.syncTextFocusWatch();
    else if (key === "uiMagnet") {
      this.syncUiMagnet();
      this.pushConfig();
    }
    else this.pushConfig();
    if (key === "clap" || key === "clapMic" || key === "simpleMode") void this.syncAudio();
    if (key === "cursorHalo" || key === "cursorHaloSize") this.haloKey = "";
  }

  /** Muestra u oculta la mini-cámara según los ajustes; al mostrarla, el próximo cuadro sale sí o sí. */
  private syncMiniCam() {
    this.miniCamTh.reset();
    void native.setMiniCam(this.settings.miniCam, this.settings.miniCamHideInCapture).catch(() => {});
  }

  /** Cuadro para la mini-cámara: el área que usa el motor de verdad y el punto de la mano. */
  private feedMiniCam(r: Extract<FromWorker, { type: "result" }>, t: number) {
    if (!this.settings.miniCam) return;
    const st = this.store.get();
    const f = miniCamFrame({
      active: (st.enabled && !st.appPaused) || this.practiceSession !== null,
      state: r.state,
      handVisible: r.handVisible,
      pointer: r.pointer,
      // con otra proporción de imagen el motor usa el área por defecto (ver applyProfile)
      // modo cara: el área de la cabeza y el punto de la nariz, como en la vista previa
      rect: r.face
        ? (this.settings.faceRect ?? DEFAULT_FACE_RECT)
        : st.calibration && !st.calibrationWarning
          ? st.calibration.rect
          : DEFAULT_CALIBRATION,
      aspect: this.aspect,
      hands: r.hands,
    });
    if (this.miniCamTh.shouldSend(f, t)) void native.miniCamFrame(f).catch(() => {});
  }

  async setAutostart(on: boolean) {
    try {
      const now = await native.setAutostart(on);
      this.store.set({ autostart: now });
    } catch (e) {
      void native.hudMessage(String(e), "warn");
    }
  }

  /**
   * Micrófono para el aplauso: abierto solo mientras el control está activo y la opción
   * está encendida. No graba: solo detecta golpes de sonido.
   */
  private async syncAudio() {
    const want =
      (this.store.get().enabled || this.practiceSession !== null) &&
      effectiveSettings(this.settings).clap &&
      this.settings.clapMic &&
      !this.quitting;
    if (want && !this.clap.running) {
      try {
        await this.clap.start((tr) => {
          this.send({ type: "audioTransient", at: tr.at });
          this.store.set({ lastSoundAt: Date.now() });
        });
        this.store.set({ audio: "on", audioError: null });
        void native.logDiagnostic("micrófono activo para aplausos");
      } catch (e) {
        const msg = micErrorMessage(e);
        this.store.set({ audio: "error", audioError: msg });
      }
    } else if (!want && this.clap.running) {
      this.clap.stop();
      this.store.set({ audio: "off" });
    }
  }

  private setMonitors(m: MonitorInfo[]) {
    this.layout = m.length ? layoutFromPixels(m) : SINGLE_SCREEN;
    this.store.set({ monitors: m });
  }

  /** Con «Activar el control al iniciar», se activa cuando cámara y modelo están listos. */
  private maybeAutoEnable() {
    const s = this.store.get();
    if (this.autoEnablePending && !this.tutorial && s.camera === "running" && s.model === "ready" && !s.enabled) {
      this.autoEnablePending = false;
      void this.setEnabled(true);
    }
  }

  /** Umbrales derivados: apertura = cierre + 0.16 (histéresis). */
  static pinchThresholds = pinchThresholds;

  private pushConfig() {
    const eff = applyAppProfile(this.settings, this.currentAppProfile());
    // En la práctica la permanencia contaría como un clic: se apaga mientras dura.
    if (this.practiceSession) eff.dwellClick = false;
    // la práctica no toca Windows: tampoco la lupa
    if (this.practiceSession) eff.magnifier = false;
    const msg = workerConfig(eff, this.layout);
    msg.config.adminFace = this.adminFace;
    if (msg.config.engine) {
      msg.config.engine.keyMagnet = this.keyMagnet;
      msg.config.engine.uiMagnet = this.settings.uiMagnet ? this.uiMagnet : null;
    }
    this.send(msg);
  }

  // ─────────────────────────── teclado en pantalla ───────────────────────────

  /** Abre (en el monitor del cursor) o cierra el teclado en pantalla. */
  async toggleKeyboard(on = !this.store.get().keyboardOpen) {
    this.autoKb.manual();
    this.onKeyboardPlacement(await native.keyboardShow(on));
  }

  /** El aviso de foco corre solo si sirve: opción prendida y control activo (no en práctica). */
  private syncTextFocusWatch() {
    const on = this.settings.keyboardAuto && this.store.get().enabled;
    if (on === this.textFocusWatch) return;
    this.textFocusWatch = on;
    void native.setTextFocusWatch(on);
    if (!on) clearTimeout(this.autoKbTimer);
  }

  /** El imán universal corre solo con el control activo y la opción prendida. */
  private syncUiMagnet() {
    const on = this.settings.uiMagnet && this.store.get().enabled;
    if (on === this.uiMagnetWatch) return;
    this.uiMagnetWatch = on;
    void native.setUiMagnet(on);
    if (!on && this.uiMagnet) {
      this.uiMagnet = null;
      this.pushConfig();
    }
  }

  private onUiMagnet(t: { rect: ScreenRect; area: ScreenRect } | null) {
    const m = t && this.uiMagnetWatch ? { area: t.area, keys: [t.rect] } : null;
    if (!m && !this.uiMagnet) return;
    this.uiMagnet = m;
    this.pushConfig();
  }

  /** El foco entró en otro elemento de otra app: abrir o cerrar el teclado si corresponde. */
  private onTextFocus(editable: boolean) {
    if (!this.textFocusWatch || this.practiceSession) return;
    const open = this.store.get().keyboardOpen;
    if (this.autoKb.onFocus(editable, open, performance.now()) === "open") {
      void native.keyboardShowForField().then((p) => this.onKeyboardPlacement(p));
    } else if (!editable) {
      clearTimeout(this.autoKbTimer);
      this.autoKbTimer = setTimeout(() => {
        if (this.autoKb.tick(this.store.get().keyboardOpen, performance.now()) === "close") {
          void native.keyboardShow(false).then((p) => this.onKeyboardPlacement(p));
        }
      }, AUTO_HIDE_MS + 20);
    }
  }

  private onKeyboardPlacement(p: KeyboardPlacement) {
    if (!p.rect) this.autoKb.closed();
    const was = this.kbRect;
    this.kbRect = p.rect;
    if (p.rect && (!was || was.x !== p.rect.x || was.y !== p.rect.y)) {
      // ventana nueva o movida: las teclas se vuelven a medir
      this.kbKeys = [];
      void native.keyboardRequestKeys();
    }
    if (!p.rect) this.kbKeys = [];
    this.store.set({ keyboardOpen: p.rect !== null });
    this.syncKeyMagnet();
  }

  private syncKeyMagnet() {
    const m = magnetFromWindow(this.kbRect, this.kbKeys);
    if (JSON.stringify(m) === JSON.stringify(this.keyMagnet)) return;
    this.keyMagnet = m;
    this.pushConfig();
  }

  /**
   * Con el teclado abierto, deslizar la «V» edita en lugar de cambiar de pestaña: a la izquierda
   * borra la palabra y a la derecha escribe un espacio. Devuelve las acciones que siguen a Rust.
   */
  private keyboardGestures(actions: Action[]): Action[] {
    if (!this.kbRect || !actions.some((a) => a.type === "swipe")) return actions;
    for (const a of actions) {
      if (a.type !== "swipe") continue;
      if (a.dir === "left") void native.keyboardKey("wordBackspace");
      else void native.keyboardType(" ");
    }
    return actions.filter((a) => a.type !== "swipe");
  }

  // ─────────────────────────── admin (cara) ───────────────────────────

  /** Registrar la cara del admin: el worker junta muestras con la cámara y devuelve la plantilla. */
  startFaceEnroll() {
    if (this.store.get().model !== "ready") return;
    this.store.set({ faceEnroll: { progress: 0, message: "Mirá a la cámara…" }, faceEnrollError: null });
    this.send({ type: "faceEnroll", on: true });
  }

  cancelFaceEnroll() {
    this.store.set({ faceEnroll: null });
    this.send({ type: "faceEnroll", on: false });
  }

  /** Borra la plantilla guardada y apaga «solo el admin». */
  deleteAdminFace() {
    clearAdminFace();
    this.adminFace = null;
    this.store.set({ adminFaceAt: null, adminScore: null });
    if (this.settings.adminOnly) this.setSetting("adminOnly", false);
    else this.pushConfig();
    void native.logDiagnostic("admin: cara borrada");
  }

  private onFaceEnroll(msg: Extract<FromWorker, { type: "faceEnroll" }>) {
    if (msg.template) {
      saveAdminFace(msg.template);
      this.adminFace = msg.template;
      this.store.set({ faceEnroll: null, faceEnrollError: null, adminFaceAt: msg.template.savedAt });
      this.pushConfig();
      void native.hudMessage("Cara registrada como admin");
      void native.logDiagnostic("admin: cara registrada");
    } else if (msg.failed) {
      this.store.set({ faceEnroll: null, faceEnrollError: msg.failed });
    } else if (this.store.get().faceEnroll) {
      this.store.set({ faceEnroll: { progress: Math.round(msg.progress * 20) / 20, message: msg.message } });
    }
  }

  // ─────────────────────────── perfiles por aplicación ───────────────────────────

  private currentAppProfile(): AppProfile | null {
    return findProfile(this.settings.appProfiles, this.store.get().foregroundApp?.exe);
  }

  /**
   * El motor del worker corre si el control está activo y la app al frente no lo pausa
   * (en la práctica guiada corre siempre, pero nada llega a Windows).
   */
  private syncWorkerEnabled() {
    const s = this.store.get();
    const on = this.practiceSession !== null || (s.enabled && !s.appPaused);
    this.send({ type: "enabled", enabled: on });
    if (!on) {
      this.syncDwell(0);
      this.syncHalo(performance.now(), false, "paused", false, 0);
      this.syncMagnifier(null);
    }
  }

  private onForeground(app: ForegroundApp) {
    const prev = this.store.get().foregroundApp;
    const work = workingApp(prev, app);
    if (work?.exe === prev?.exe) return;
    this.store.set({ foregroundApp: work });
    this.applyAppContext();
  }

  /** Aplica el perfil de la app al frente (o los ajustes generales si no tiene). */
  private applyAppContext() {
    const s = this.store.get();
    const p = this.currentAppProfile();
    const paused = !!p?.pause;
    const wasPaused = s.appPaused;
    this.store.set({ appProfile: p?.exe ?? null, appPaused: paused });
    // Solo si cambió el perfil efectivo: reenviar la misma configuración en medio de una pinza no
    // tiene que tocar el motor (antes reiniciaba el filtro y el clic se volvía arrastre).
    if (p !== this.appliedAppProfile) {
      this.appliedAppProfile = p;
      this.pushConfig();
    }
    if (paused !== wasPaused) {
      this.syncWorkerEnabled();
      if (s.enabled) {
        const name = appName(s.foregroundApp?.exe ?? "");
        void native.hudMessage(paused ? `Gestos en pausa en ${name}` : "Gestos activos", "info");
      }
      void native.logDiagnostic(`perfil de app: ${p?.exe ?? "ninguno"}${paused ? " (gestos en pausa)" : ""}`);
    }
  }

  addAppProfile(exe: string) {
    this.setSetting("appProfiles", addProfile(this.settings.appProfiles, exe));
  }

  updateAppProfile(exe: string, patch: Partial<Omit<AppProfile, "exe">>) {
    this.setSetting("appProfiles", updateProfile(this.settings.appProfiles, exe, patch));
  }

  removeAppProfile(exe: string) {
    this.setSetting("appProfiles", removeProfile(this.settings.appProfiles, exe));
  }

  async setHotkey(id: string) {
    try {
      const status = await native.setHotkey(id);
      this.store.set({ hotkey: status });
    } catch (e) {
      this.store.set({
        hotkey: { id, label: id, registered: false, error: String(e) },
      });
    }
  }

  hideToTray() {
    void native.hideToTray();
  }

  quit() {
    void native.quitApp();
  }

  // ─────────────────────────── calibración ───────────────────────────

  // ─────────────────────────── recalibración automática ───────────────────────────

  /** El worker aplica el área nueva recién con el cursor libre (ver calibrationGate.ts). */
  private onDrift(target: ProfileId, oldRect: CalibrationRect, newRect: CalibrationRect, reason: string) {
    const auto = this.settings.autoRecalibrate;
    if (auto) this.setProfileRect(target, newRect);
    this.store.set({ drift: { kind: auto ? "applied" : "suggested", target, oldRect, newRect, reason, at: Date.now() } });
    void native.hudMessage(
      auto ? "La cámara se movió: ajusté el área de la mano" : "Parece que la cámara se movió: revisá la calibración",
      "info",
    );
    void native.logDiagnostic(
      `cámara movida (${reason}): área ${auto ? "corrida" : "a revisar"} ` +
        `x ${oldRect.left.toFixed(2)}→${newRect.left.toFixed(2)}, y ${oldRect.top.toFixed(2)}→${newRect.top.toFixed(2)}`,
    );
  }

  /** Cambia el área de un perfil sin tocar el resto (tamaño de mano, formato). */
  private setProfileRect(target: ProfileId, rect: CalibrationRect) {
    const s = this.store.get();
    const prev = s.profiles.profiles[target];
    if (!prev) return;
    const profiles: CameraProfiles = {
      ...s.profiles,
      profiles: { ...s.profiles.profiles, [target]: { ...prev, rect, savedAt: Date.now() } },
    };
    saveProfiles(s.cameraId, s.cameraLabel, profiles);
    this.store.set({ profiles });
    if (this.selector.current === target) this.applyProfile(target, false);
  }

  /** Ajuste sugerido: aplicarlo. */
  applyDrift() {
    const d = this.store.get().drift;
    if (!d || d.kind !== "suggested") return;
    this.setProfileRect(d.target, d.newRect);
    this.store.set({ drift: { ...d, kind: "applied" } });
  }

  /** Volver al área de antes del ajuste. */
  undoDrift() {
    const d = this.store.get().drift;
    if (!d) return;
    if (d.kind === "applied") this.setProfileRect(d.target, d.oldRect);
    this.store.set({ drift: null });
    this.drift.reset(performance.now(), true);
  }

  dismissDrift() {
    this.store.set({ drift: null });
  }

  /** Aplica la calibración de un perfil (o el área por defecto si no hay o no coincide el formato). */
  private applyProfile(id: ProfileId | null, resetDrift = true) {
    if (resetDrift) this.drift.reset(performance.now());
    const cal = id ? this.store.get().profiles.profiles[id] ?? null : null;
    const mismatch = aspectMismatch(cal, this.aspect);
    // Con otra proporción el alcance guardado no coincide: se usa el área por defecto y se avisa.
    this.send({ type: "calibration", rect: cal && !mismatch ? cal.rect : null });
    this.store.set({
      activeProfile: id,
      calibration: cal,
      calibrationWarning: mismatch
        ? `La cámara cambió de formato (${aspectName(cal!.aspect!)} → ${aspectName(this.aspect!)}): volvé a calibrar.`
        : null,
    });
  }

  setProfileMode(mode: ProfileMode) {
    const s = this.store.get();
    const profiles = { ...s.profiles, mode };
    saveProfiles(s.cameraId, s.cameraLabel, profiles);
    this.store.set({ profiles });
    this.selector.update(profiles, null, performance.now(), true);
    this.applyProfile(this.selector.current);
  }

  startCalibration(target: ProfileId = "desk") {
    this.closeFaceProbe();
    this.cancelExprCalibration();
    if (this.store.get().enabled) void this.setEnabled(false);
    if (this.practiceSession) this.stopPractice();
    const face = this.settings.inputMode === "face";
    this.calib.start(target, face);
    this.store.set({ ...this.calib.view(), calibForFace: face });
  }

  cancelCalibration() {
    this.calib.cancel();
    this.store.set(this.calib.view());
  }

  // ─────────────────────────── llave de gestos ───────────────────────────

  private lockData: StoredLock | null = loadLock();
  private unlockSeq: KeySequencer | null = null;
  private unlockTimer: ReturnType<typeof setTimeout> | undefined;
  private unlockFails = 0;
  private unlockBlockedUntil = 0;
  private setupSeq: KeySequencer | null = null;
  private setupFirst: KeyPose[] | null = null;

  /** El worker mira las manos e informa la postura mientras se pide o se crea la llave. */
  private syncKeyEntry() {
    this.send({ type: "keyEntry", on: this.unlockSeq !== null || this.setupSeq !== null });
  }

  /** Rust no activó el control porque falta la llave: se pide (también con la ventana oculta). */
  private beginUnlock() {
    const lock = this.lockData;
    if (!lock) return;
    clearTimeout(this.unlockTimer);
    this.unlockTimer = setTimeout(() => {
      if (!this.unlockSeq) return;
      void native.hudMessage("No llegó la llave: el control sigue en pausa", "warn");
      this.endUnlock();
    }, UNLOCK_WINDOW_MS);
    if (this.unlockSeq) return;
    this.unlockSeq = new KeySequencer(lock.length);
    this.syncKeyEntry();
    this.store.set({ unlock: { entered: 0, total: lock.length, holding: 0, error: null, checking: false } });
  }

  /** Deja de pedir la llave (el control sigue como esté). */
  endUnlock() {
    clearTimeout(this.unlockTimer);
    this.unlockSeq = null;
    this.syncKeyEntry();
    if (this.store.get().unlock) this.store.set({ unlock: null });
  }

  private onKeyPose(pose: KeyPose | null, t: number) {
    if (this.setupSeq) {
      this.onSetupPose(pose, t);
      return;
    }
    const seq = this.unlockSeq;
    const view = this.store.get().unlock;
    if (!seq || !view || view.checking) return;
    const ev = seq.update(pose, t);
    const holding = Math.round((seq.holding(t)?.progress ?? 0) * 10) / 10;
    if (ev?.type === "done") {
      this.store.set({ unlock: { ...view, entered: view.total, holding: 0, checking: true, error: null } });
      void this.tryUnlock(() => checkKey(this.lockData!, ev.sequence), "llave");
      return;
    }
    const next = {
      ...view,
      entered: seq.entered,
      holding,
      error: ev?.type === "timeout" ? "Se cortó: empezá de nuevo desde la primera postura" : ev ? null : view.error,
    };
    if (next.entered !== view.entered || next.holding !== view.holding || next.error !== view.error) {
      this.store.set({ unlock: next });
      if (ev?.type === "step") void native.hudMessage(`Llave: ${"●".repeat(seq.entered)}${"○".repeat(seq.total - seq.entered)}`, "info");
    }
  }

  /** PIN de respaldo: reactiva igual que la llave. */
  async unlockWithPin(pin: string) {
    if (!this.lockData || !this.unlockSeq) return;
    const view = this.store.get().unlock;
    if (view) this.store.set({ unlock: { ...view, checking: true } });
    await this.tryUnlock(() => checkPin(this.lockData!, pin), "PIN");
  }

  private async tryUnlock(check: () => Promise<boolean>, how: "llave" | "PIN") {
    const now = Date.now();
    let ok = false;
    if (now >= this.unlockBlockedUntil) ok = await check();
    const view = this.store.get().unlock;
    if (!this.unlockSeq || !view) return;
    if (ok) {
      this.unlockFails = 0;
      void native.logDiagnostic(`control reactivado con ${how === "llave" ? "la llave de gestos" : "el PIN"}`);
      this.endUnlock();
      await native.unlockControl();
      return;
    }
    let error: string;
    if (now < this.unlockBlockedUntil) {
      error = `Demasiados intentos: esperá ${Math.ceil((this.unlockBlockedUntil - now) / 1000)} s`;
    } else {
      this.unlockFails++;
      error = how === "llave" ? "La llave no coincide: probá de nuevo" : "PIN incorrecto";
      if (this.unlockFails >= UNLOCK_MAX_FAILS) {
        this.unlockFails = 0;
        this.unlockBlockedUntil = now + UNLOCK_BLOCK_MS;
        error = `Demasiados intentos: esperá ${UNLOCK_BLOCK_MS / 1000} s`;
      }
      void native.logDiagnostic(`reactivar: ${how === "llave" ? "llave" : "PIN"} incorrecto`);
    }
    void native.hudMessage(error, "warn");
    this.unlockSeq.reset();
    this.store.set({ unlock: { ...view, entered: 0, holding: 0, checking: false, error } });
  }

  /**
   * Crear (o cambiar) la llave: se graba dos veces y después el PIN de respaldo. Si ya hay una,
   * hace falta el PIN actual. El control queda en pausa mientras dura.
   */
  async startKeySetup(length: number, currentPin = ""): Promise<string | null> {
    if (this.lockData && !(await checkPin(this.lockData, currentPin))) return "PIN actual incorrecto";
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    this.cancelExprCalibration();
    this.closeFaceProbe();
    if (this.practiceSession) this.stopPractice();
    if (this.recorder) this.stopRecording();
    this.endUnlock();
    this.setupSeq = new KeySequencer(length);
    this.setupFirst = null;
    this.syncKeyEntry();
    this.store.set({
      keySetup: { phase: "record", length, entered: [], live: null, holding: 0, error: null },
    });
    return null;
  }

  cancelKeySetup() {
    this.setupSeq = null;
    this.setupFirst = null;
    this.syncKeyEntry();
    if (this.store.get().keySetup) this.store.set({ keySetup: null });
  }

  /** Vuelve a grabar desde la primera vez. */
  restartKeySetup() {
    const v = this.store.get().keySetup;
    if (!v) return;
    this.setupSeq = new KeySequencer(v.length);
    this.setupFirst = null;
    this.syncKeyEntry();
    this.store.set({ keySetup: { ...v, phase: "record", entered: [], live: null, holding: 0, error: null } });
  }

  private onSetupPose(pose: KeyPose | null, t: number) {
    const seq = this.setupSeq!;
    const v = this.store.get().keySetup;
    if (!v || (v.phase !== "record" && v.phase !== "confirm")) return;
    const ev: KeyEvent | null = seq.update(pose, t);
    const holding = Math.round((seq.holding(t)?.progress ?? 0) * 10) / 10;
    let next: KeySetupView = { ...v, live: pose, holding };
    if (ev?.type === "step") next = { ...next, entered: [...v.entered, ev.pose], error: null };
    else if (ev?.type === "timeout") next = { ...next, entered: [], error: "Se cortó: empezá de nuevo desde la primera postura" };
    else if (ev?.type === "done") {
      if (v.phase === "record") {
        this.setupFirst = ev.sequence;
        next = { ...next, phase: "confirm", entered: [], error: null };
      } else if (this.setupFirst && ev.sequence.join() === this.setupFirst.join()) {
        // listo: se deja de mirar las manos; falta el PIN
        this.setupSeq = null;
        this.syncKeyEntry();
        next = { ...next, phase: "pin", entered: ev.sequence, live: null, holding: 0, error: null };
      } else {
        this.setupFirst = null;
        next = { ...next, phase: "record", entered: [], error: "No coincidió con la primera vez: grabala de nuevo" };
      }
    }
    if (
      next.phase !== v.phase ||
      next.entered.length !== v.entered.length ||
      next.live !== v.live ||
      next.holding !== v.holding ||
      next.error !== v.error
    )
      this.store.set({ keySetup: next });
  }

  /** Último paso: el PIN de respaldo (dos veces). Guarda la llave como hash. */
  async finishKeySetup(pin: string, again: string) {
    const v = this.store.get().keySetup;
    const seq = this.setupFirst;
    if (!v || v.phase !== "pin" || !seq) return;
    let error: string | null = null;
    if (!validPin(pin)) error = "El PIN tiene que tener entre 4 y 8 números";
    else if (pin !== again) error = "Los dos PIN no coinciden";
    if (error) {
      this.store.set({ keySetup: { ...v, error } });
      return;
    }
    const lock = await makeLock(seq, pin);
    saveLock(lock);
    this.lockData = lock;
    this.setupSeq = null;
    this.setupFirst = null;
    this.syncKeyEntry();
    await native.setLockConfigured(true);
    this.store.set({ lock: { configured: true, length: lock.length }, keySetup: { ...v, phase: "done", error: null } });
    void native.logDiagnostic(`llave de gestos guardada (${lock.length} posturas)`);
  }

  /** Quita la llave (con el PIN). */
  async removeLock(pin: string): Promise<string | null> {
    if (!this.lockData) return null;
    if (!(await checkPin(this.lockData, pin))) return "PIN incorrecto";
    saveLock(null);
    this.lockData = null;
    this.endUnlock();
    await native.setLockConfigured(false);
    this.store.set({ lock: { configured: false, length: 0 } });
    void native.logDiagnostic("llave de gestos quitada");
    return null;
  }

  // ─────────────────────────── modo cara ───────────────────────────

  /**
   * Cambia entre manos y cara. Pausa el control y corta lo que esté en curso (práctica,
   * calibración, prueba, grabación): cada modo tiene su pantalla y sus calibraciones.
   */
  setInputMode(m: InputMode) {
    if (m === this.settings.inputMode) return;
    if (this.store.get().enabled) void this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    this.cancelExprCalibration();
    this.closeFaceProbe();
    if (this.practiceSession) this.stopPractice();
    if (this.recorder) this.stopRecording();
    if (this.customRec) this.cancelCustomRecording();
    if (this.customTesting) this.stopCustomTest();
    if (this.tutorial) this.closeTutorial();
    live.face = null;
    this.store.set({ faceModel: m === "face" ? "loading" : "off", faceModelError: null, faceHolding: null, faceEyes: 0 });
    this.setSetting("inputMode", m);
    void native.logDiagnostic(`modo de uso: ${m === "face" ? "cara" : "manos"}`);
  }

  /** Calibración de las expresiones (modo cara): cara neutra, hablando y cada gesto. */
  private exprCalib: FaceCalibration | null = null;

  startExprCalibration() {
    if (this.store.get().enabled) void this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    this.closeFaceProbe();
    this.exprCalib = new FaceCalibration();
    this.store.set({ faceCalib: this.exprCalib.view(performance.now()) });
  }

  cancelExprCalibration() {
    this.exprCalib = null;
    if (this.store.get().faceCalib) this.store.set({ faceCalib: null });
  }

  /** Saltea el gesto en pantalla: queda con el umbral de fábrica. */
  skipExprStep() {
    if (!this.exprCalib) return;
    const res = this.exprCalib.skip();
    if (res) this.saveExprCalibration(res);
    this.store.set({ faceCalib: this.exprCalib.view(performance.now()) });
  }

  private saveExprCalibration(res: FaceCalibResult) {
    // todo salteado o sin separar: queda de fábrica (no figura como calibrado)
    const any = res.weak.length < Object.keys(res.levels).length;
    this.setSetting("faceThresholds", any ? res.thresholds : null);
    const parts = (Object.keys(res.levels) as (keyof FaceCalibResult["levels"])[]).map(
      (k) => `${k} ${res.levels[k].base.toFixed(2)}→${res.levels[k].peak.toFixed(2)}`,
    );
    void native.logDiagnostic(
      `modo cara: expresiones calibradas (${parts.join(", ")})${res.weak.length ? `; sin separar: ${res.weak.join(", ")}` : ""}`,
    );
  }

  /** Vuelve a lo de fábrica: el área de la cabeza o los umbrales de las expresiones. */
  resetFaceCalibration(which: "rect" | "thresholds") {
    if (which === "rect") this.setSetting("faceRect", null);
    else this.setSetting("faceThresholds", null);
  }

  /** Marca la esquina actual sin esperar (barra espaciadora o botón). */
  captureNow() {
    if (!live.pointer || !live.handVisible) return;
    const res = this.calib.capture(live.pointer);
    if (res) this.saveCalibration(res);
    this.store.set(this.calib.view());
  }

  resetCalibration(target: ProfileId) {
    const s = this.store.get();
    const rest = { ...s.profiles.profiles };
    delete rest[target];
    const profiles = { ...s.profiles, profiles: rest };
    saveProfiles(s.cameraId, s.cameraLabel, profiles);
    this.store.set({ profiles });
    this.selector.reset();
    this.selector.update(profiles, null, performance.now(), true);
    this.applyProfile(this.selector.current);
  }

  private saveCalibration(res: NonNullable<ReturnType<CornerCalibrator["capture"]>>) {
    if (this.calib.forFace) {
      // modo cara: el área de la cabeza es una sola (no depende del tamaño de la mano)
      this.setSetting("faceRect", res.rect);
      const r = res.rect;
      void native.logDiagnostic(
        `modo cara: área de la cabeza x ${r.left.toFixed(2)}–${r.right.toFixed(2)}, y ${r.top.toFixed(2)}–${r.bottom.toFixed(2)}`,
      );
      return;
    }
    const s = this.store.get();
    const profiles: CameraProfiles = {
      ...s.profiles,
      profiles: { ...s.profiles.profiles, [res.target]: makeProfile(res.rect, s.cameraLabel, this.aspect, res.palm) },
    };
    saveProfiles(s.cameraId, s.cameraLabel, profiles);
    this.store.set({ profiles, drift: null });
    this.selector.current = res.target;
    this.applyProfile(res.target);
    if (this.tutorial) {
      this.tutorial.calibrationSaved();
      this.publishTutorial();
    }
    const r = res.rect;
    void native.logDiagnostic(
      `calibración guardada: x ${r.left.toFixed(2)}–${r.right.toFixed(2)}, y ${r.top.toFixed(2)}–${r.bottom.toFixed(2)}`,
    );
  }

  // ─────────────────────────── worker ───────────────────────────

  private send(msg: ToWorker, transfer: Transferable[] = []) {
    this.worker?.postMessage(msg, transfer);
  }

  private onWorker(msg: FromWorker) {
    this.recovery.workerMessage(Date.now());
    switch (msg.type) {
      case "notice":
        void native.hudMessage(msg.text, msg.tone);
        void native.logDiagnostic(`recuperación: ${msg.text}`);
        break;
      case "result":
        this.onResult(msg.actions, msg);
        break;
      case "faceEnroll":
        this.onFaceEnroll(msg);
        break;
      case "faceProbe":
        this.onFaceProbe(msg);
        break;
      case "faceModel":
        if (this.settings.inputMode !== "face") break;
        this.store.set({ faceModel: msg.state, faceModelError: msg.error });
        if (msg.state === "error") void native.logDiagnostic(`modo cara: no cargó el modelo de caras: ${msg.error}`);
        else if (msg.state === "ready") void native.logDiagnostic("modo cara: modelo de caras listo");
        break;
      case "stats":
        this.onStats(msg);
        break;
      case "ready":
        this.store.set({ model: "ready", delegate: msg.delegate, modelError: null });
        this.syncKeyEntry();
        if (this.recorder) this.send({ type: "record", on: true });
        this.maybeAutoEnable();
        void native.logDiagnostic(`modelo listo (${msg.delegate})`);
        break;
      case "error":
        if (msg.fatal) this.store.set({ model: "error", modelError: msg.message });
        else console.warn(msg.message);
        void native.logDiagnostic(`error: ${msg.message}`);
        break;
      case "streamEnded": {
        const track = this.camera.track;
        if (track && track.readyState === "ended") this.onCameraLost(track);
        break;
      }
      case "needBitmaps":
        this.camera.startBitmapLoop();
        break;
    }
  }

  private onResult(actions: Action[], r: Extract<FromWorker, { type: "result" }>) {
    // Las acciones van directo a Rust; con el control activo cada frame envía un lote
    // (vacío = latido para el perro guardián del botón).
    // En la práctica el motor corre igual, pero nada llega a Windows.
    if (!this.practiceSession) actions = this.keyboardGestures(actions);
    if (!this.practiceSession && (actions.length || this.store.get().enabled)) void native.executeActions(actions);

    // Aviso en pantalla si la mano se perdió con el botón presionado.
    if (actions.some((a) => a.type === "leftUp") && r.state === "searching" &&
        (this.lastState === "dragging" || this.lastState === "pinching")) {
      const what = r.face ? "la cara" : "la mano";
      void native.hudMessage(`Se perdió ${what}: se soltó el botón`, "warn");
      void native.logDiagnostic(`${what} perdida con el botón presionado: liberado`);
    }
    this.lastState = r.state;

    const t = performance.now();
    live.landmarks = r.landmarks;
    live.controlIndex = r.controlIndex;
    live.debug = r.debug;
    live.frameStatus = r.frameStatus;
    live.pointer = r.pointer;
    live.cursor = r.cursor;
    live.pinchRatio = r.pinchRatio;
    live.armed = r.armed;
    live.handVisible = r.handVisible;
    live.state = r.state;
    live.dwell = r.dwell;
    live.face = r.face;
    live.updatedAt = t;
    this.syncDwell(r.dwell);
    {
      const s = this.store.get();
      const live = s.enabled && !s.appPaused && !this.practiceSession;
      this.syncHalo(t, live, r.state, r.handVisible, r.approach);
      this.syncMagnifier(live ? r.magnifier : null);
    }
    this.feedMiniCam(r, t);
    this.feedRecorder(r.raw, t, r.rawOthers);
    this.store.set({
      engineState: r.state,
      switcherOpen: r.switcher,
      handVisible: r.handVisible,
      hands: r.hands,
      frameProgress: Math.round(r.frameProgress * 10) / 10,
      timeOutProgress: r.timeOut ? Math.round(r.timeOut.progress * 10) / 10 : 0,
    });
    this.onCustomResult(r.custom);
    if (r.keyPose !== undefined) this.onKeyPose(r.keyPose, t);
    // modo cara: lo de las manos (perfiles, cámara corrida, calidad, cansancio) no corre; los
    // resultados vacíos del worker (pausa, configuración) tampoco tocan la calibración en curso
    if (r.face || this.settings.inputMode === "face") {
      if (r.face) this.onFaceResult(r, t);
      return;
    }
    // aviso de cansancio: solo con el brazo en el aire (modo normal) y el control activo
    if (this.store.get().enabled && this.settings.pointerMode === "absolute") {
      if (this.fatigue.update(r.handVisible, t)) {
        void native.hudMessage(
          `Llevás ${this.fatigue.minutes} min con el brazo arriba: probá el modo apoyado (Puntero) o descansá con la «T»`,
          "warn",
        );
      }
    } else {
      this.fatigue.reset();
    }
    if (r.timeOut?.faceScore != null && r.timeOut.faceScore !== this.store.get().adminScore)
      this.store.set({ adminScore: r.timeOut.faceScore });
    if (r.timeOut?.event === "denied" && t - this.lastDeniedHud > 4000) {
      this.lastDeniedHud = t;
      void native.hudMessage("No te reconozco como admin: solo el admin puede reactivar con la «T»", "warn");
    }
    if (r.timeOut?.event === "toggle") this.onTimeOut();
    const m = r.metrics;
    const calibrating = this.calib.active;
    if (calibrating) {
      const res = this.calib.frame(r.handVisible ? r.pointer : null, m?.palm ?? null, t);
      if (res) this.saveCalibration(res);
      this.store.set(this.calib.view());
    }

    // ¿Se movió la cámara? Solo con el control activo y la mano apuntando, sobre una calibración
    // propia (en un arrastre o un scroll la mano no recorre el área como al apuntar).
    const st = this.store.get();
    if (
      st.enabled &&
      !this.practiceSession &&
      !calibrating &&
      r.handVisible &&
      r.pointer &&
      r.state === "pointing" &&
      st.calibration &&
      !st.calibrationWarning &&
      st.activeProfile
    ) {
      const shift = this.drift.feed(r.pointer, st.calibration.rect, t);
      if (shift) this.onDrift(st.activeProfile, st.calibration.rect, shift.rect, shift.reason);
    }

    // Perfil automático según el tamaño de la mano (no durante la calibración ni la práctica)
    if (!this.practiceSession && !calibrating) {
      const changed = this.selector.update(this.store.get().profiles, m?.palm ?? null, t, r.state === "pointing");
      if (changed) {
        this.applyProfile(changed);
        if (this.store.get().enabled) void native.hudMessage(`Perfil: ${PROFILE_NAMES[changed]}`, "info");
        void native.logDiagnostic(`perfil en uso: ${PROFILE_NAMES[changed]}`);
      }
    }

    // Avisos de calidad
    this.qualityMon.frame({ handVisible: r.handVisible, palm: m?.palm ?? null, center: m ? { x: m.cx, y: m.cy } : null }, t);
    this.syncQuality();

    // Práctica guiada
    const ps = this.practiceSession;
    if (ps) {
      const out = ps.frame({ t, handVisible: r.handVisible, pinch: m?.pinch ?? null, state: r.state, actions, cursor: r.cursor });
      if (out.suggestedClose !== undefined) {
        this.setSetting("pinchClose", out.suggestedClose);
        void native.logDiagnostic(`práctica: sensibilidad de pinza ajustada a ${out.suggestedClose.toFixed(2)}`);
      }
      this.publishPractice(t);
    }

    // Tutorial de uso inicial
    if (this.tutorial) {
      this.tutorial.frame(r.handVisible, t);
      if (ps?.finished) this.tutorial.practiceFinished();
      this.publishTutorial();
    }
  }

  /**
   * Un cuadro del modo cara: pausa con los ojos, las dos calibraciones. Sin perfiles por tamaño
   * de mano, ni cámara corrida, ni aviso de cansancio (son cosas de la mano).
   */
  private onFaceResult(r: Extract<FromWorker, { type: "result" }>, t: number) {
    const f = r.face!;
    const cur0 = this.store.get();
    if (cur0.faceModel !== "ready") this.store.set({ faceModel: "ready", faceModelError: null });
    const hold = f.holding ? { gesture: f.holding.gesture, progress: Math.round(f.holding.progress * 10) / 10 } : null;
    if (hold?.gesture !== cur0.faceHolding?.gesture || hold?.progress !== cur0.faceHolding?.progress)
      this.store.set({ faceHolding: hold });
    const eyes = Math.round(f.eyes * 10) / 10;
    if (eyes !== cur0.faceEyes) this.store.set({ faceEyes: eyes });
    if (r.timeOut?.event === "toggle") {
      if (!this.calib.active && !this.exprCalib && !this.store.get().faceProbe) {
        const on = !this.store.get().enabled;
        void native.logDiagnostic(`modo cara: ojos cerrados: ${on ? "reactivar" : "pausar"}`);
        void native.hudMessage(on ? "Control activo" : "Control en pausa: cerrá los ojos 2 s para volver", "info");
        void this.setEnabled(on);
      }
    }
    if (this.calib.active) {
      const res = this.calib.frame(r.handVisible ? r.pointer : null, null, t);
      if (res) this.saveCalibration(res);
      this.store.set(this.calib.view());
    }
    const ec = this.exprCalib;
    if (ec) {
      const res = ec.frame(r.face?.reading?.expr ?? null, t);
      if (res) this.saveExprCalibration(res);
      const v = ec.view(t);
      const cur = this.store.get().faceCalib;
      if (!cur || cur.index !== v.index || cur.progress !== v.progress || cur.recording !== v.recording || cur.noFace !== v.noFace || cur.done !== v.done)
        this.store.set({ faceCalib: v });
    }
  }

  /**
   * Anillo de permanencia: se dibuja desde el 15 % (antes sería un parpadeo en cada pausa del
   * movimiento) y solo se avisa a Rust cuando cambia lo suficiente.
   */
  private dwellShown = 0;
  private syncDwell(p: number) {
    const v = this.practiceSession || p < 0.15 ? 0 : Math.round(p * 20) / 20;
    if (v === this.dwellShown) return;
    this.dwellShown = v;
    void native.dwellIndicator(v);
  }

  /**
   * Lupa: abierta se manda cada cuadro (Rust la cierra sola si deja de llegar); cerrada, una vez.
   */
  private magnifierOpen = false;
  private syncMagnifier(view: Extract<FromWorker, { type: "result" }>["magnifier"]) {
    if (!view && !this.magnifierOpen) return;
    this.magnifierOpen = view !== null;
    void native.setMagnifier(view);
  }

  /** Cursor visible: solo se avisa a Rust cuando cambia algo (Rust también filtra repetidos). */
  private halo = new HaloTracker();
  private haloKey = "";
  private syncHalo(t: number, on: boolean, state: EngineState, handVisible: boolean, approach: number) {
    const st = this.settings;
    const h = this.halo.update(t, on && st.cursorHalo, state, handVisible);
    // el acercamiento se dibuja desde el 15 %: por debajo es el temblor normal de los dedos
    const a = h === "point" && approach >= 0.15 ? Math.round(approach * 20) / 20 : 0;
    const key = `${h}|${a}|${st.cursorHaloSize}`;
    if (key === this.haloKey) return;
    this.haloKey = key;
    void native.cursorHalo(h, a, st.cursorHaloSize);
  }

  private syncQuality() {
    const issues = this.qualityMon.issues();
    const cur = this.store.get().quality;
    if (issues.join() !== cur.join()) this.store.set({ quality: issues });
    for (const i of this.qualityMon.takeNew()) {
      if (this.store.get().enabled) void native.hudMessage(QUALITY_TEXT[i], "warn");
      void native.logDiagnostic(`calidad: ${QUALITY_TEXT[i]}`);
    }
  }

  // ─────────────────────────── práctica ───────────────────────────

  /** Práctica guiada; con `only` practica solo esos pasos (por ejemplo, la prueba de precisión). */
  async startPractice(only?: StepId[]) {
    this.closeFaceProbe();
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    const st = effectiveSettings(this.settings);
    const mons = this.store.get().monitors;
    const desktopPx = mons.length
      ? {
          w: Math.max(...mons.map((m) => m.x + m.w)) - Math.min(...mons.map((m) => m.x)),
          h: Math.max(...mons.map((m) => m.y + m.h)) - Math.min(...mons.map((m) => m.y)),
        }
      : undefined;
    this.practiceSession = new PracticeSession({
      only,
      desktopPx,
      middleClick: st.middleClick,
      rightClick: st.rightClick,
      clap: st.clap,
      frame: st.frame,
      swipe: st.swipe,
      windowSwitch: st.windowSwitch,
      volumeKnob: st.volumeKnob,
      zoom: st.zoom,
    });
    this.practiceKey = "";
    this.pushConfig();
    // El motor se activa en el worker, pero Rust sigue en pausa y las acciones no se envían.
    this.syncWorkerEnabled();
    this.publishPractice(performance.now());
    void this.syncAudio();
  }

  // ─────────────────────────── grabador de muestras ───────────────────────────

  /** Graba los puntos de la mano en cada pose (solo coordenadas). El control queda en pausa. */
  async startRecording() {
    this.closeFaceProbe();
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    if (this.practiceSession) this.stopPractice();
    const t = performance.now();
    this.recorder = new RecorderSession(t);
    this.recordedSet = null;
    this.store.set({ recording: this.recorder.view(t), recordResult: null });
    this.send({ type: "record", on: true });
  }

  skipRecordingPose() {
    const t = performance.now();
    this.recorder?.skip(t);
    this.publishRecording(t);
  }

  /** Corta la grabación sin evaluar ni guardar. */
  stopRecording() {
    if (!this.recorder) return;
    this.recorder = null;
    this.send({ type: "record", on: false });
    this.store.set({ recording: null });
  }

  private feedRecorder(raw: RawHand | null, t: number, others: RawHand[] | null = null) {
    if (this.customRec || this.customTesting) {
      this.feedCustom(raw, t);
      return;
    }
    if (!this.recorder) return;
    this.recorder.frame(raw, t, others);
    this.publishRecording(t);
  }

  private publishRecording(t: number) {
    const rec = this.recorder;
    if (!rec) return;
    if (rec.done) {
      this.finishRecording();
      return;
    }
    const v = rec.view(t);
    v.progress = Math.round(v.progress * 20) / 20;
    const prev = this.store.get().recording;
    if (
      !prev ||
      prev.index !== v.index ||
      prev.phase !== v.phase ||
      prev.progress !== v.progress ||
      prev.handVisible !== v.handVisible
    )
      this.store.set({ recording: v });
  }

  private finishRecording() {
    const rec = this.recorder;
    if (!rec) return;
    this.recorder = null;
    this.send({ type: "record", on: false });
    const st = this.settings;
    const set = rec.dataset({
      tipWeight: st.tipWeight,
      pinchClose: pinchThresholds(st.pinchClose).close,
      triggerClose: DEFAULT_CONFIG.triggerCloseRatio,
    });
    this.recordedSet = set;
    this.store.set({
      recording: null,
      recordResult: { samples: set.samples.length, scores: evaluateSamples(set), savedPath: null, error: null },
    });
    void native.logDiagnostic(`muestras: ${set.samples.length} cuadros grabados`);
  }

  // ─────────────────────────── gestos propios (Mis gestos) ───────────────────────────

  private customTh() {
    const st = this.settings;
    return { tipWeight: st.tipWeight, pinchClose: pinchThresholds(st.pinchClose).close, triggerClose: DEFAULT_CONFIG.triggerCloseRatio };
  }

  /** Registrar o probar gestos no envía nada a Windows: pausa el control y corta lo demás. */
  private async prepareCustom() {
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    if (this.practiceSession) this.stopPractice();
    if (this.recorder) this.stopRecording();
  }

  /** Los puntos crudos de la mano hacen falta mientras se registra o se prueba. */
  private syncRaw() {
    this.send({ type: "record", on: !!(this.customRec || this.customTesting || this.recorder) });
  }

  private beginEnroll(rec: NonNullable<Pipeline["customRec"]>) {
    this.customRec = rec;
    this.customTesting = false;
    this.store.set({
      customRecording: { ...rec.enroll.view(performance.now()), name: rec.name },
      customTest: null,
      customMessage: null,
    });
    this.syncRaw();
  }

  /** Registra una postura propia por zonas, como una huella. No envía nada a Windows. */
  async startCustomRecording(name: string, hotkey: Hotkey) {
    if (this.settings.customGestures.length >= MAX_CUSTOM_GESTURES) {
      this.store.set({ customMessage: { text: `Hay ${MAX_CUSTOM_GESTURES} gestos propios: borrá uno para grabar otro.`, warn: true } });
      return;
    }
    await this.prepareCustom();
    // el uso normal se graba una vez (sirve para todos los gestos)
    const withNeg = this.settings.customNegatives.length < 10;
    this.beginEnroll({ name, hotkey, gestureId: null, enroll: new GestureEnrollment(performance.now(), this.customTh(), "zones", withNeg) });
  }

  /** Vuelve a registrar las zonas de un gesto: lo nuevo se suma a lo que ya tenía. */
  async improveCustomGesture(id: string) {
    const g = this.settings.customGestures.find((x) => x.id === id);
    if (!g) return;
    await this.prepareCustom();
    const withNeg = this.settings.customNegatives.length < 10;
    this.beginEnroll({ name: g.name, hotkey: g.hotkey, gestureId: id, enroll: new GestureEnrollment(performance.now(), this.customTh(), "zones", withNeg) });
  }

  /** Graba ~1,5 s de la postura tal como no la reconoció y la suma al gesto. */
  async addCustomView(id: string) {
    const g = this.settings.customGestures.find((x) => x.id === id);
    if (!g) return;
    await this.prepareCustom();
    const enroll = new GestureEnrollment(performance.now(), this.customTh(), "extra", false, nextExtraZone(g.template));
    this.beginEnroll({ name: g.name, hotkey: g.hotkey, gestureId: id, enroll });
  }

  /** Terminar el registro con las zonas que ya tiene, o saltear el uso normal. */
  finishCustomNow() {
    this.customRec?.enroll.finishNow(performance.now());
  }

  cancelCustomRecording() {
    if (!this.customRec) return;
    this.customRec = null;
    this.syncRaw();
    this.store.set({ customRecording: null });
  }

  /** Probar: cada gesto muestra qué tan cerca está de la mano y si las reglas lo bloquean. */
  async startCustomTest() {
    if (!this.settings.customGestures.length) return;
    await this.prepareCustom();
    this.customRec = null;
    this.customTesting = true;
    this.store.set({ customTest: { items: [], rule: "", handVisible: false }, customRecording: null });
    this.syncRaw();
  }

  stopCustomTest() {
    if (!this.customTesting) return;
    this.customTesting = false;
    this.syncRaw();
    this.store.set({ customTest: null });
  }

  private feedCustom(raw: RawHand | null, t: number) {
    const rec = this.customRec;
    if (!rec) {
      if (this.customTesting) this.testCustom(raw);
      return;
    }
    rec.enroll.frame(raw, t);
    if (rec.enroll.done) {
      this.finishCustom();
      return;
    }
    const v = { ...rec.enroll.view(t), name: rec.name };
    v.progress = Math.round(v.progress * 20) / 20;
    const prev = this.store.get().customRecording;
    if (!prev || JSON.stringify(prev) !== JSON.stringify(v)) this.store.set({ customRecording: v });
  }

  private testCustom(raw: RawHand | null) {
    const list = this.settings.customGestures;
    const read = raw ? readRaw(raw, this.customTh()) : null;
    const v: CustomTestView = {
      handVisible: raw !== null,
      rule: read?.label ?? "",
      items: list.map((g) => {
        const c = read ? checkGesture(g, read.d, read.label) : null;
        // redondeado: la vista no se redibuja por diferencias que no se ven
        return { id: g.id, name: g.name, score: c ? Math.min(Math.round(c.score * 20) / 20, 3) : null, blocked: c?.blocked ?? false };
      }),
    };
    const prev = this.store.get().customTest;
    if (!prev || JSON.stringify(prev) !== JSON.stringify(v)) this.store.set({ customTest: v });
  }

  private finishCustom() {
    const rec = this.customRec;
    if (!rec) return;
    this.customRec = null;
    this.syncRaw();
    const enroll = rec.enroll;
    if (enroll.phase === "failed") {
      this.store.set({ customRecording: null, customMessage: { text: enroll.error ?? "No se pudo grabar.", warn: true } });
      return;
    }
    const st = this.settings;
    const { samples, negatives } = enroll.result();
    if (negatives.length >= 10) this.setSetting("customNegatives", negatives);
    const negs = negatives.length >= 10 ? negatives : st.customNegatives;
    const base = rec.gestureId ? st.customGestures.find((g) => g.id === rec.gestureId) : undefined;
    if (rec.gestureId && !base) {
      this.store.set({ customRecording: null });
      return;
    }
    const others = st.customGestures.filter((g) => g.id !== rec.gestureId);
    const res = templateFromEnrollment(samples, negs, others, base?.template);
    if (!res.template) {
      this.store.set({ customRecording: null, customMessage: { text: res.error ?? "No se pudo grabar.", warn: true } });
      return;
    }
    let ok: string;
    if (base) {
      const template = res.template;
      this.setSetting(
        "customGestures",
        st.customGestures.map((g) => (g.id === base.id ? { ...g, template } : g)),
      );
      ok =
        enroll.mode === "extra"
          ? `Perspectiva agregada a «${base.name}». Probalo de nuevo.`
          : `«${base.name}» mejorado: reconoce ${res.zones} perspectivas. Probalo desde distintos ángulos.`;
    } else {
      const g = newCustomGesture(rec.name, rec.hotkey, res.template);
      this.setSetting("customGestures", [...st.customGestures, g]);
      ok = `Listo: «${g.name}» reconoce ${res.zones} perspectivas y dispara ${hotkeyLabel(g.hotkey)}. Probalo: hacelo desde distintos ángulos.`;
    }
    this.store.set({
      customRecording: null,
      customMessage: { text: [ok, ...res.warnings].join(" "), warn: res.warnings.length > 0 },
    });
    void native.logDiagnostic(
      `gesto propio: ${samples.length} cuadros, ${res.zones} zonas, ${res.template.frames.length} muestras, umbral ${res.template.threshold.toFixed(2)}`,
    );
    // directo a probarlo (el control sigue en pausa)
    void this.startCustomTest();
  }

  deleteCustomGesture(id: string) {
    this.setSetting(
      "customGestures",
      this.settings.customGestures.filter((g) => g.id !== id),
    );
  }

  setCustomGestureEnabled(id: string, enabled: boolean) {
    this.setSetting(
      "customGestures",
      this.settings.customGestures.map((g) => (g.id === id ? { ...g, enabled } : g)),
    );
  }

  private onCustomResult(c: CustomInfo | null) {
    const list = this.settings.customGestures;
    const holding = c && c.holding >= 0 && c.progress > 0 && list[c.holding] ? { name: list[c.holding].name, progress: Math.round(c.progress * 10) / 10 } : null;
    const prev = this.store.get().customHolding;
    if (holding?.name !== prev?.name || holding?.progress !== prev?.progress) this.store.set({ customHolding: holding });
    if (c && c.fired >= 0 && list[c.fired]) {
      const g = list[c.fired];
      void native.hudMessage(`«${g.name}»: ${hotkeyLabel(g.hotkey)}`);
    }
  }

  /** Guarda la última grabación en Documentos\GestoPuntero\muestras. */
  async saveRecording() {
    const set = this.recordedSet;
    const res = this.store.get().recordResult;
    if (!set || !res) return;
    try {
      const path = await native.saveSamples(samplesFileName(), JSON.stringify(set));
      this.store.set({ recordResult: { ...res, savedPath: path, error: null } });
    } catch (e) {
      this.store.set({ recordResult: { ...res, error: `No se pudieron guardar las muestras: ${String(e)}` } });
    }
  }

  openSamplesFolder() {
    void native.openSamplesFolder();
  }

  dismissRecordResult() {
    this.recordedSet = null;
    this.store.set({ recordResult: null });
  }

  skipPracticeStep() {
    this.practiceSession?.skip();
    this.publishPractice(performance.now());
    if (this.tutorial && this.practiceSession?.finished) {
      this.tutorial.practiceFinished();
      this.publishTutorial();
    }
  }

  stopPractice() {
    if (!this.practiceSession) return;
    this.practiceSession = null;
    this.pushConfig();
    this.store.set({ practice: null });
    this.syncWorkerEnabled();
    void this.syncAudio();
  }

  private publishPractice(t: number) {
    const p = this.practiceSession;
    if (!p) return;
    const progress = Math.round(p.progress() * 20) / 20;
    const hint = p.showHint(t);
    const key = `${p.index}|${progress}|${hint}|${p.steps.map((s) => s.count + s.status).join()}`;
    if (key === this.practiceKey) return;
    this.practiceKey = key;
    this.store.set({
      practice: {
        steps: p.steps.map((s) => ({ ...s })),
        index: p.index,
        progress,
        hint,
        measure: { ...p.measure },
        finished: p.finished,
      },
    });
  }

  // ─────────────────────────── prueba del modo cara ───────────────────────────

  /**
   * Fase 0 del modo cara: durante unos 10 s el worker corre solo el modelo de caras (con
   * expresiones y orientación de la cabeza) y se mide cuánto tarda. El control queda en pausa y
   * no se envía nada a Windows. El resultado queda en el registro de diagnóstico (solo números).
   */
  async startFaceProbe(cpu = false) {
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    if (this.practiceSession) this.stopPractice();
    if (this.recorder) this.stopRecording();
    if (this.customRec) this.cancelCustomRecording();
    if (this.customTesting) this.stopCustomTest();
    const handMs = this.store.get().procMs;
    this.probe = { stats: null, handMs: handMs > 0 ? handMs : null, lastPub: 0, cpu, delegate: null };
    this.send({ type: "faceProbe", on: true, cpu });
    this.store.set({
      faceProbe: { phase: "loading", progress: 0, live: null, lastMs: null, result: null, error: null, cpu },
    });
  }

  /** Corta la prueba (si sigue) y cierra el resultado. */
  closeFaceProbe() {
    if (this.probe) this.send({ type: "faceProbe", on: false });
    this.probe = null;
    if (this.store.get().faceProbe) this.store.set({ faceProbe: null });
  }

  private onFaceProbe(msg: Extract<FromWorker, { type: "faceProbe" }>) {
    const p = this.probe;
    if (!p) return;
    const now = performance.now();
    if (msg.phase === "error") {
      this.probe = null;
      void native.logDiagnostic(`prueba del modo cara: ${msg.error}`);
      this.store.set({
        faceProbe: { phase: "error", progress: 0, live: null, lastMs: null, result: null, error: msg.error, cpu: p.cpu },
      });
      return;
    }
    if (msg.phase === "loading") return;
    p.delegate = msg.delegate;
    p.stats ??= new FaceProbeStats(now);
    p.stats.add(now, msg.ms ?? NaN, msg.reading);
    if (p.stats.done(now)) {
      this.send({ type: "faceProbe", on: false });
      this.probe = null;
      const result = p.stats.summary(p.handMs, p.delegate, p.cpu);
      void native.logDiagnostic(probeLogLine(result));
      this.store.set({
        faceProbe: { phase: "done", progress: 1, live: null, lastMs: null, result, error: null, cpu: p.cpu },
      });
      return;
    }
    // la vista se refresca unas 8 veces por segundo (no en cada cuadro)
    if (now - p.lastPub < 120) return;
    p.lastPub = now;
    this.store.set({
      faceProbe: {
        phase: p.stats.warmingUp ? "warmup" : "measuring",
        progress: Math.round(p.stats.progress(now) * 100) / 100,
        live: msg.reading,
        lastMs: msg.ms === null ? null : Math.round(msg.ms),
        result: null,
        error: null,
        cpu: p.cpu,
      },
    });
  }

  // ─────────────────────────── tutorial ───────────────────────────

  /** Abre el tutorial de uso inicial. Mientras dura el control queda en pausa. */
  async openTutorial() {
    this.closeFaceProbe();
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    if (this.practiceSession) this.stopPractice();
    if (this.recorder) this.stopRecording();
    this.tutorial = new TutorialFlow(this.settings.timeOut);
    this.tutorialKey = "";
    this.publishTutorial();
  }

  /** Cierra el tutorial (terminado o salteado): no vuelve a abrirse solo. */
  closeTutorial() {
    if (!this.tutorial) return;
    this.leaveTutorialStep();
    this.tutorial = null;
    this.tutorialKey = "";
    if (!this.settings.tutorialSeen) this.setSetting("tutorialSeen", true);
    this.store.set({ tutorial: null });
  }

  tutorialNext() {
    if (!this.tutorial) return;
    this.leaveTutorialStep();
    this.tutorial.next();
    this.enterTutorialStep();
  }

  tutorialBack() {
    if (!this.tutorial) return;
    this.leaveTutorialStep();
    this.tutorial.back();
    this.enterTutorialStep();
  }

  /** Gestos extra: probarlos apaga el modo simple; quedarse con lo simple lo deja como está. */
  tutorialChooseExtras(want: boolean) {
    if (!this.tutorial) return;
    if (want && this.settings.simpleMode) this.setSetting("simpleMode", false);
    this.tutorial.chooseExtras(want);
    this.enterTutorialStep();
  }

  /** Al salir de un paso se corta lo que haya quedado andando (calibración o práctica). */
  private leaveTutorialStep() {
    if (this.calib.active) this.cancelCalibration();
    if (this.practiceSession) this.stopPractice();
  }

  /** Los pasos de práctica arrancan solos al entrar. */
  private enterTutorialStep() {
    const tut = this.tutorial;
    if (!tut) return;
    if (tut.step === "basics") void this.startPractice(BASIC_PRACTICE);
    if (tut.step === "extrasPractice") {
      const only = extraPracticeSteps(effectiveSettings(this.settings));
      if (only.length) void this.startPractice(only);
      else tut.practiceFinished();
    }
    this.publishTutorial();
  }

  private publishTutorial() {
    const v = this.tutorial?.view() ?? null;
    const key = v ? JSON.stringify(v) : "";
    if (key === this.tutorialKey) return;
    this.tutorialKey = key;
    this.store.set({ tutorial: v });
  }

  // ─────────────────────────── segundo plano ───────────────────────────

  private isHidden() {
    return this.rustHidden || document.visibilityState === "hidden";
  }

  private updateVisibility() {
    const hidden = this.isHidden();
    this.send({ type: "visible", visible: !hidden });
    if (hidden && !this.hiddenSession) {
      this.hiddenSession = new HiddenSession(Date.now(), this.store.get().enabled);
      void native.getDiagnostics(); // reinicia el contador de lotes por segundo
      void native.logDiagnostic(`ventana oculta (control ${this.store.get().enabled ? "activo" : "en pausa"})`);
      this.store.set({ windowHidden: true, hiddenSinceSec: 0 });
    } else if (!hidden && this.hiddenSession) {
      void this.finishHiddenSession();
    }
  }

  private async finishHiddenSession() {
    const s = this.hiddenSession;
    this.hiddenSession = null;
    this.store.set({ windowHidden: false, hiddenSinceSec: null });
    if (!s) return;
    let rustBps: number | null = null;
    try {
      const d = await native.getDiagnostics();
      rustBps = d ? d.batchesPerSec : null;
    } catch {
      rustBps = null;
    }
    const result = evaluateBackground(s, Date.now(), rustBps);
    this.store.set({ backgroundTest: result });
    void native.logDiagnostic(backgroundLogLine(result));
  }

  private onStats(s: WorkerStats) {
    const camFps = this.isHidden() ? null : this.camera.videoFps();
    this.qualityMon.stats({ cameraFps: camFps, procFps: s.fps, luma: s.luma, idle: s.idle || s.dozing }, performance.now());
    this.store.set({ dozing: s.dozing, twoMode: s.twoMode });
    this.syncQuality();
    // En el modo de respaldo (imágenes desde la interfaz) no llegan cuadros con la ventana oculta:
    // eso no es una cámara congelada.
    const st = this.store.get();
    const watch = st.camera === "running" && !(st.captureMode === "imágenes desde la interfaz" && this.isHidden());
    const action = this.recovery.stats(s.cameraFps, watch, Date.now());
    if (action) void this.recover(action);
    this.store.set({
      fps: Math.round(s.fps * 10) / 10,
      cameraFps: Math.round(s.cameraFps * 10) / 10,
      procMs: Math.round(s.procMs * 10) / 10,
    });
    this.statsCount++;
    if (this.hiddenSession) {
      this.hiddenSession.add(s);
      const sec = this.hiddenSession.seconds(Date.now());
      this.store.set({ hiddenSinceSec: sec });
      if (this.hiddenSession.samples.length % 5 === 0) {
        void native.logDiagnostic(
          `oculta +${sec}s: procesados ${s.fps.toFixed(1)} fps, cámara ${s.cameraFps.toFixed(1)} fps, inferencia ${s.procMs.toFixed(1)} ms, descartados ${s.dropped}${s.idle ? " (en reposo)" : ""}`,
        );
      }
    } else if (this.statsCount % 30 === 0) {
      void native.logDiagnostic(
        `visible: procesados ${s.fps.toFixed(1)} fps, cámara ${s.cameraFps.toFixed(1)} fps, inferencia ${s.procMs.toFixed(1)} ms`,
      );
    }
  }

  // ─────────────────────────── salida ───────────────────────────

  shutdown() {
    if (this.quitting) return;
    this.quitting = true;
    clearInterval(this.healthTimer);
    this.clap.stop();
    this.send({ type: "enabled", enabled: false });
    this.camera.stop(); // libera la webcam
    this.worker?.terminate();
    this.worker = null;
  }
}

export const pipeline = new Pipeline();

// En el navegador (pruebas automatizadas, sin Tauri) se expone para simular fallas.
if (!isTauri) Object.assign(globalThis as object, { __gpPipeline: pipeline, __gpLive: live });
export { Pipeline };
