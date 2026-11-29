// Controlador del seguimiento (fuera de React). Orquesta las piezas y es lo único que toca la
// interfaz (`pipeline.store` + métodos):
//   camera.ts       cámara, envío de cuadros al worker, vista previa
//   calibration.ts  calibración por dos esquinas
//   background.ts   prueba de segundo plano
//   workerConfig.ts preferencias → configuración del worker
//   audio.ts        micrófono para el aplauso
//   recovery.ts, profiles.ts, quality.ts, practice.ts (políticas puras)

import { layoutFromPixels } from "../engine/screens";
import type { Action, EngineState, ScreenLayout, Vec2 } from "../engine/types";
import { SINGLE_SCREEN } from "../engine/types";
import { isTauri, native, type HotkeyOption, type HotkeyStatus, type HudMessage, type MonitorInfo } from "../native/bridge";
import { ClapListener, micErrorMessage } from "./audio";
import { type BackgroundTestResult, backgroundLogLine, evaluateBackground, HiddenSession } from "./background";
import { CornerCalibrator, type CalibrationPhase } from "./calibration";
import { Camera, CAMERA_LOST, listCameras, type CameraError, type CameraInfo, type CaptureMode } from "./camera";
import { RecoveryPolicy, type RecoveryAction } from "./recovery";
import { PracticeSession, type PracticeMeasure, type PracticeStep } from "./practice";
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
import type { FromWorker, HandDebug, ToWorker, WorkerStats } from "./protocol";
import { loadSettings, aspectMismatch, aspectName, saveSettings, type Settings, type StoredCalibration } from "./settings";
import { Store } from "./store";
import { pinchThresholds, wantsTwoHands, workerConfig } from "./workerConfig";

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
}

/** Datos por frame (no disparan renderizados de React). */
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
  updatedAt: 0,
};

class Pipeline {
  readonly store: Store<PipelineState>;
  private settings: Settings = loadSettings();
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
  private practiceSession: PracticeSession | null = null;
  private practiceKey = "";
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
      hotkey: null,
      hotkeyOptions: [],
      platformSupported: false,
      logPath: null,
      windowHidden: false,
      hiddenSinceSec: null,
      backgroundTest: null,
    });
  }

  /** Arranque único: worker, modelo, eventos nativos y cámara guardada. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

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
    void native.setHudEnabled(this.settings.hud);
    this.autoEnablePending = this.settings.autoEnable;

    await native.onControlState((e) => this.applyEnabled(e.enabled));
    await native.onMonitorsChanged((m) => {
      this.setMonitors(m);
      this.pushConfig();
    });
    await native.onHud((m) => this.store.set({ lastHud: { ...m, at: Date.now() } }));
    await native.onAppQuitting(() => this.shutdown());
    await native.onWindowVisibility((visible) => {
      this.rustHidden = !visible;
      this.updateVisibility();
    });
    document.addEventListener("visibilitychange", () => this.updateVisibility());
    navigator.mediaDevices?.addEventListener?.("devicechange", () => void this.onDeviceChange());

    // Al pausar, si la app arranca con el control activo por algún motivo, sincronizamos el worker.
    this.send({ type: "enabled", enabled: this.store.get().enabled });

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
        this.store.set({ model: "loading", delegate: null });
        this.spawnWorker();
        this.pushConfig();
        this.applyProfile(this.selector.current);
        this.send({ type: "enabled", enabled: this.store.get().enabled });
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

  toggle() {
    void this.setEnabled(!this.store.get().enabled);
  }

  private applyEnabled(on: boolean) {
    if (on && this.practiceSession) this.stopPractice();
    this.store.set({ enabled: on });
    this.send({ type: "enabled", enabled: on });
    void this.syncAudio();
    if (this.hiddenSession && on) this.hiddenSession.enabled = true;
  }

  /** Cambia una preferencia, la guarda y la aplica. */
  setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.settings = { ...this.settings, [key]: value };
    saveSettings(this.settings);
    this.store.set({ settings: this.settings });
    if (key === "physicalPriority") void native.setPhysicalPriority(value as boolean);
    else if (key === "hud") void native.setHudEnabled(value as boolean);
    else this.pushConfig();
    if (key === "clap" || key === "clapMic") void this.syncAudio();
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
      this.settings.clap &&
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
    if (this.autoEnablePending && s.camera === "running" && s.model === "ready" && !s.enabled) {
      this.autoEnablePending = false;
      void this.setEnabled(true);
    }
  }

  /** Umbrales derivados: apertura = cierre + 0.16 (histéresis). */
  static pinchThresholds = pinchThresholds;

  private pushConfig() {
    this.send(workerConfig(this.settings, this.layout));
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

  /** Aplica la calibración de un perfil (o el área por defecto si no hay o no coincide el formato). */
  private applyProfile(id: ProfileId | null) {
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
    if (this.store.get().enabled) void this.setEnabled(false);
    if (this.practiceSession) this.stopPractice();
    this.calib.start(target);
    this.store.set(this.calib.view());
  }

  cancelCalibration() {
    this.calib.cancel();
    this.store.set(this.calib.view());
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
    const s = this.store.get();
    const profiles: CameraProfiles = {
      ...s.profiles,
      profiles: { ...s.profiles.profiles, [res.target]: makeProfile(res.rect, s.cameraLabel, this.aspect, res.palm) },
    };
    saveProfiles(s.cameraId, s.cameraLabel, profiles);
    this.store.set({ profiles });
    this.selector.current = res.target;
    this.applyProfile(res.target);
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
      case "stats":
        this.onStats(msg);
        break;
      case "ready":
        this.store.set({ model: "ready", delegate: msg.delegate, modelError: null });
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
    if (!this.practiceSession && (actions.length || this.store.get().enabled)) void native.executeActions(actions);

    // Aviso en pantalla si la mano se perdió con el botón presionado.
    if (actions.some((a) => a.type === "leftUp") && r.state === "searching" &&
        (this.lastState === "dragging" || this.lastState === "pinching")) {
      void native.hudMessage("Se perdió la mano: se soltó el botón", "warn");
      void native.logDiagnostic("mano perdida con el botón presionado: liberado");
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
    live.updatedAt = t;
    this.store.set({
      engineState: r.state,
      handVisible: r.handVisible,
      hands: r.hands,
      frameProgress: Math.round(r.frameProgress * 10) / 10,
    });
    const m = r.metrics;
    const calibrating = this.calib.active;
    if (calibrating) {
      const res = this.calib.frame(r.handVisible ? r.pointer : null, m?.palm ?? null, t);
      if (res) this.saveCalibration(res);
      this.store.set(this.calib.view());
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
      const out = ps.frame({ t, handVisible: r.handVisible, pinch: m?.pinch ?? null, state: r.state, actions });
      if (out.suggestedClose !== undefined) {
        this.setSetting("pinchClose", out.suggestedClose);
        void native.logDiagnostic(`práctica: sensibilidad de pinza ajustada a ${out.suggestedClose.toFixed(2)}`);
      }
      this.publishPractice(t);
    }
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

  async startPractice() {
    if (this.store.get().enabled) await this.setEnabled(false);
    if (this.calib.active) this.cancelCalibration();
    const st = this.settings;
    this.practiceSession = new PracticeSession({
      clickMode: st.clickMode,
      middleClick: st.middleClick,
      rightClick: st.rightClick,
      clap: st.clap,
      frame: st.frame,
    });
    this.practiceKey = "";
    // El motor se activa en el worker, pero Rust sigue en pausa y las acciones no se envían.
    this.send({ type: "enabled", enabled: true });
    this.publishPractice(performance.now());
    void this.syncAudio();
  }

  skipPracticeStep() {
    this.practiceSession?.skip();
    this.publishPractice(performance.now());
  }

  stopPractice() {
    if (!this.practiceSession) return;
    this.practiceSession = null;
    this.send({ type: "enabled", enabled: this.store.get().enabled });
    this.store.set({ practice: null });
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
if (!isTauri) (globalThis as unknown as { __gpPipeline: unknown }).__gpPipeline = pipeline;
export { Pipeline };
