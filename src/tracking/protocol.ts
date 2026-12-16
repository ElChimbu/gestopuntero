import type { CustomGesture } from "../engine/customPose";
import type { FaceReading } from "../engine/faceExpr";
import type { FaceEngineConfig, FaceGesture } from "../engine/faceEngine";
import type { InputMode } from "./settings";
import type { KeyPose } from "../engine/gestureKey";
import type {
  Action,
  CalibrationRect,
  EngineConfig,
  EngineState,
  Handedness,
  Vec2,
} from "../engine/types";
import type { FaceTemplate } from "../engine/faceId";
import type { RawHand } from "./recorder";
import type { TwoHandConfig, TwoHandEvent } from "../engine/twoHands";

export type ControlHand = "auto" | Handedness;

export interface TrackerConfig {
  engine: Partial<EngineConfig>;
  twoHand: Partial<TwoHandConfig>;
  controlHand: ControlHand;
  /** «T» de tiempo fuera: pausa y reactiva el control */
  timeOut: boolean;
  /** solo el admin (reconocido por la cara) puede reactivar con la «T» */
  adminOnly: boolean;
  /** plantilla numérica de la cara del admin (sin imagen) */
  adminFace: FaceTemplate | null;
  /** gestos propios (plantillas numéricas de la forma de la mano, sin imagen) */
  customGestures: CustomGesture[];
  /** con qué se controla: en «face» el worker corre solo el modelo de caras */
  inputMode: InputMode;
  /** motor del modo cara */
  face: Partial<FaceEngineConfig>;
  /** modo cara: ojos cerrados ~2 s pausan y reactivan */
  facePause: boolean;
}

/** modo cara: lo que leyó de la cara en este cuadro (solo números) */
export interface FaceFrameInfo {
  reading: FaceReading | null;
  /** gesto que se está sosteniendo y su avance */
  holding: { gesture: FaceGesture; progress: number } | null;
  /** ojos cerrados: avance hacia la pausa (0..1) */
  eyes: number;
}

/** gesto propio en curso: índices en `customGestures` (−1 = ninguno) */
export interface CustomInfo {
  holding: number;
  progress: number;
  fired: number;
}

/** «T» de tiempo fuera (null = apagada) */
export interface TimeOutInfo {
  /** avance de la «T» sostenida (0..1) */
  progress: number;
  /** «toggle»: pausar o reactivar; «denied»: no es el admin */
  event: "toggle" | "denied" | null;
  /** último parecido con el admin medido al reactivar (null = sin medir) */
  faceScore: number | null;
}

/** Mensajes del hilo principal al worker de seguimiento. */
export type ToWorker =
  | {
      type: "init";
      wasmBase: string;
      modelUrl: string;
      /** modelo de caras: se carga solo al usar el reconocimiento del admin */
      faceModelUrl: string;
      delegates: ("GPU" | "CPU")[];
      numHands: number;
    }
  /** empezar (o cancelar) el registro de la cara del admin */
  | { type: "faceEnroll"; on: boolean }
  /** grabador de muestras: mandar los puntos crudos de la mano que controla */
  | { type: "record"; on: boolean }
  /**
   * prueba del modo cara: mientras dura, se corre solo el modelo de caras (no el de manos).
   * `cpu`: en la CPU aunque haya placa de video (simula la PC objetivo).
   */
  | { type: "faceProbe"; on: boolean; cpu?: boolean }
  /** llave de gestos: mirar las manos e informar la postura de cada cuadro */
  | { type: "keyEntry"; on: boolean }
  | { type: "stream"; readable: ReadableStream<VideoFrame> }
  | { type: "track"; track: MediaStreamTrack }
  | { type: "bitmap"; bitmap: ImageBitmap }
  | { type: "stopStream" }
  | { type: "config"; config: Partial<TrackerConfig> }
  | { type: "calibration"; rect: CalibrationRect | null }
  | { type: "enabled"; enabled: boolean }
  | { type: "visible"; visible: boolean }
  | { type: "forceRelease" }
  /** golpe de sonido del micrófono; `at` = performance.timeOrigin + performance.now() */
  | { type: "audioTransient"; at: number };

export interface FrameResult {
  type: "result";
  actions: Action[];
  state: EngineState;
  cursor: Vec2 | null;
  pointer: Vec2 | null;
  pinchRatio: number | null;
  armed: boolean;
  handVisible: boolean;
  /** cantidad de manos detectadas */
  hands: number;
  /** 21 puntos (x, y) por mano en imagen espejada, solo si la ventana está visible */
  landmarks: Float32Array | null;
  /** índice de la mano que controla dentro de `landmarks` (-1 = ninguna) */
  controlIndex: number;
  /** gestos de dos manos reconocidos en este frame */
  events: TwoHandEvent[];
  /** avance del gesto de marco (0..1) */
  frameProgress: number;
  /** avance del clic por permanencia (0..1) */
  dwell: number;
  /** qué tan cerca está un clic (0..1), para el cursor visible */
  approach: number;
  /** lupa de precisión abierta: zona del escritorio virtual (0..1) y aumento */
  magnifier: { x: number; y: number; w: number; h: number; level: number } | null;
  /** diagnóstico en pantalla (solo con la ventana visible) */
  debug: HandDebug[] | null;
  /** estado del gesto de marco para el diagnóstico */
  frameStatus: string;
  /** medidas crudas de la mano que controla (perfiles, avisos de calidad, práctica) */
  metrics: HandMetrics | null;
  /** «T» de tiempo fuera */
  timeOut: TimeOutInfo | null;
  /** gestos propios (null = no hay o no se evaluaron) */
  custom: CustomInfo | null;
  /** selector de ventanas (🤙) abierto: Alt apretado */
  switcher: boolean;
  /** puntos crudos de la mano que controla, solo con el grabador de muestras activo */
  raw: RawHand | null;
  /** grabando: las otras manos a la vista (para el aplauso) */
  rawOthers: RawHand[] | null;
  /** modo cara (null en modo manos); `handVisible` dice si se ve la cara */
  face: FaceFrameInfo | null;
  /** llave de gestos: postura de la mano en este cuadro (solo mientras se pide o se crea la llave) */
  keyPose?: KeyPose | null;
}

export interface HandMetrics {
  /** relación pulgar-índice sin filtrar */
  pinch: number;
  /** largo de palma en unidades de alto de imagen */
  palm: number;
  /** centro de la palma en imagen espejada */
  cx: number;
  cy: number;
}

export interface HandDebug {
  /** centro de la palma en imagen espejada */
  x: number;
  y: number;
  labels: string[];
}

export interface WorkerStats {
  type: "stats";
  fps: number;
  cameraFps: number;
  dropped: number;
  procMs: number;
  visible: boolean;
  enabled: boolean;
  idle: boolean;
  /** brillo medio de la imagen (0..255), null si todavía no se midió */
  luma: number | null;
  /** modo reposo (sin manos hace rato: 5 cuadros por segundo) */
  dozing: boolean;
  /** siguiendo dos manos en continuo */
  twoMode: boolean;
}

/** Mensajes del worker al hilo principal. */
export type FromWorker =
  | { type: "ready"; delegate: "GPU" | "CPU" }
  | { type: "error"; message: string; fatal: boolean }
  | { type: "streamEnded" }
  | { type: "needBitmaps" }
  /** aviso para el usuario (recuperaciones automáticas) */
  | { type: "notice"; text: string; tone: "info" | "warn" }
  /** modo cara: estado del modelo de caras */
  | { type: "faceModel"; state: "loading" | "ready" | "error"; error: string | null }
  /** avance del registro de la cara; con `template` terminó bien, con `failed` se cortó */
  | { type: "faceEnroll"; progress: number; message: string | null; template: FaceTemplate | null; failed: string | null }
  /** prueba del modo cara: cada cuadro, cuánto tardó el modelo y lo que leyó (solo números) */
  | {
      type: "faceProbe";
      phase: "loading" | "running" | "error";
      ms: number | null;
      reading: FaceReading | null;
      error: string | null;
      /** dónde corre el modelo de caras */
      delegate: "GPU" | "CPU" | null;
    }
  | FrameResult
  | WorkerStats;
