// Tipos compartidos por el motor de gestos, el worker de seguimiento y la capa nativa.

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Handedness = "Left" | "Right";

/**
 * Una mano detectada en un frame.
 * `landmarks`: 21 puntos normalizados de la imagen SIN espejar (x: 0 = izquierda de la imagen
 * de la cámara, y: 0 = arriba). `world`: 21 puntos en metros que MediaPipe entrega
 * independientes de la rotación de la mano; se usan para ángulos y distancias.
 */
export interface HandFrame {
  landmarks: Vec3[];
  world?: Vec3[] | null;
  /** ancho / alto del frame de video */
  aspect: number;
  /** mano real del usuario (ya corregida para cámara sin espejar) */
  handedness?: Handedness | null;
}

/**
 * Acciones tipadas que Rust ejecuta. Coordenadas normalizadas (0..1) sobre el rectángulo que
 * envuelve TODOS los monitores (escritorio virtual de Windows).
 */
export type Action =
  | { type: "move"; x: number; y: number }
  | { type: "leftDown"; x: number; y: number }
  | { type: "leftUp" }
  | { type: "rightClick"; x: number; y: number }
  /** clic con la rueda (botón del medio): abre enlaces en una pestaña nueva */
  | { type: "middleClick"; x: number; y: number }
  /** rueda vertical, unidades de Windows (120 = una muesca); positivo = hacia arriba */
  | { type: "scroll"; delta: number }
  /** rueda horizontal; positivo = hacia la derecha */
  | { type: "hscroll"; delta: number }
  /** aplauso: pausa toda la multimedia que suena, o reanuda lo que se pausó */
  | { type: "mediaToggle" }
  /** gesto de marco: pantalla completa del video del monitor principal */
  | { type: "fullscreenToggle" }
  /** Ctrl + rueda: steps > 0 acerca, < 0 aleja (un paso = una muesca) */
  | { type: "zoom"; steps: number }
  /** deslizar con dos dedos: la mano fue hacia `dir` (en el sentido de la pantalla) */
  | { type: "swipe"; dir: "left" | "right"; target: SwipeTarget }
  /** cambiar de ventana: aprieta Alt (y lo deja apretado) + Tab */
  | { type: "switcherOpen" }
  /** con el selector abierto: Tab (siguiente) o Mayús + Tab (anterior) */
  | { type: "switcherStep"; dir: "next" | "prev" }
  /** suelta Alt: `accept` elige la ventana marcada; si no, Esc (cancela) y suelta Alt */
  | { type: "switcherClose"; accept: boolean }
  /** volumen general de Windows: pasos de 2 % (positivo sube) */
  | { type: "volume"; steps: number }
  /** atajo de un gesto propio: modificadores + tecla virtual de Windows (Rust solo acepta las de la lista) */
  | { type: "hotkey"; ctrl: boolean; alt: boolean; shift: boolean; win: boolean; vk: number };

/** Qué cambia el gesto de deslizar: pestañas, escritorios virtuales o atrás/adelante. */
export type SwipeTarget = "tabs" | "desktops" | "history";

export type EngineState =
  | "paused"
  | "searching"
  | "pointing"
  | "pinching"
  | "dragging"
  | "scrolling"
  /** perilla de volumen agarrada: cursor quieto, sin clics */
  | "knob";

/** Rectángulo de alcance cómodo en coordenadas de imagen ESPEJADA (0..1). */
export interface CalibrationRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Rectángulo normalizado dentro del escritorio virtual (0..1). */
export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ScreenLayout {
  monitors: ScreenRect[];
  primary: number;
  /** ancho / alto en píxeles del escritorio virtual */
  aspect: number;
}

export const SINGLE_SCREEN: ScreenLayout = {
  monitors: [{ x: 0, y: 0, w: 1, h: 1 }],
  primary: 0,
  aspect: 16 / 9,
};

export type MonitorMode = "all" | "primary";

/**
 * Cómo se hace el clic izquierdo:
 *  - "pinch": pinza pulgar-índice (pulsa al cerrar, suelta al abrir).
 *  - "snap": chasquido de dedos; la pinza solo sirve para arrastrar (pulsa recién al moverse).
 *  - "both": las dos cosas.
 *  - "pistol": gatillo de pistola; con el índice apuntando, bajar el pulgar contra el costado del
 *    índice pulsa y levantarlo suelta. Casi no mueve la mano, así que no corre el cursor.
 */
export type ClickMode = "pinch" | "snap" | "both" | "pistol";

export const CLICK_MODES: readonly ClickMode[] = ["pinch", "snap", "both", "pistol"];

export interface EngineConfig {
  /** 0 = respuesta inmediata, 1 = máximo suavizado */
  smoothing: number;
  /** relación pulgar-índice / tamaño de palma por debajo de la cual la pinza se cierra */
  pinchCloseRatio: number;
  /** relación por encima de la cual la pinza se abre (histéresis: > pinchCloseRatio) */
  pinchOpenRatio: number;
  /** relación a partir de la cual consideramos que los dedos empiezan a acercarse */
  pinchApproachRatio: number;
  pinchConfirmFrames: number;
  releaseConfirmFrames: number;
  /** distancia (en altos del escritorio) que la mano recorre con la pinza cerrada para arrastrar */
  dragStartMargin: number;
  /** monitores y modo de uso */
  layout: ScreenLayout;
  monitorMode: MonitorMode;
  /** tiempo sin mano antes de declararla perdida (y liberar botones) */
  lostGraceMs: number;
  /** frames con la mano abierta necesarios para rearmar la pinza */
  neutralFrames: number;
  pressLookbackMs: number;
  pressMaxLookbackMs: number;
  releaseSettleMs: number;
  /** puño: frames para entrar y salir del scroll */
  scrollEnterFrames: number;
  scrollExitFrames: number;
  /** muescas de rueda por cada largo de palma que se arrastra el puño */
  scrollNotchesPerPalm: number;
  /** false = el contenido sigue a la mano (como arrastrar una página en el celular) */
  scrollInvert: boolean;
  scrollHorizontal: boolean;
  scrollInertia: boolean;
  postScrollPinchBlockMs: number;
  /** peso de la punta del índice frente a su nudillo para apuntar (0 = nudillo, 1 = punta) */
  tipWeight: number;
  clickMode: ClickMode;
  /**
   * gatillo de pistola: distancia del pulgar al costado del índice / palma. Por debajo de
   * `triggerCloseRatio` dispara; por encima de `triggerOpenRatio` está cargado (y suelta);
   * por debajo de `triggerApproachRatio` el pulgar ya empezó a bajar (para el retroceso).
   */
  triggerCloseRatio: number;
  triggerOpenRatio: number;
  triggerApproachRatio: number;
  /** tocar pulgar + medio y separarlos (sin chasquear) = clic con la rueda */
  middleClick: boolean;
  /** pulgar + anular = clic derecho */
  rightClick: boolean;
  /** índice y medio extendidos + movimiento rápido de costado = deslizar (apagado por defecto) */
  swipe: boolean;
  swipeTarget: SwipeTarget;
  /** clic por permanencia: cursor quieto `dwellMs` = clic */
  dwellClick: boolean;
  dwellMs: number;
  /** lupa de precisión: el cursor quieto amplía la zona y la mano lo mueve más lento ahí (ver `Magnifier`) */
  magnifier: boolean;
  /** aumento de la lupa (1,5–4) */
  magnifierLevel: number;
  /** radio de «quieto», en altos del escritorio virtual */
  dwellRadius: number;
  /** precisión al mover lento: con la mano lenta el cursor recorre menos que la mano */
  precisionGain: boolean;
  /** cambiar de ventana con la pose «llamame» 🤙 (Alt + Tab) */
  windowSwitch: boolean;
  /** volumen con la perilla: garra para desbloquear y girar la mano */
  volumeKnob: boolean;
  /** teclado en pantalla abierto: dentro de su área el cursor se engancha al centro de la tecla */
  keyMagnet: KeyMagnet | null;
  /**
   * imán universal: control tocable (botón, enlace…) cerca del cursor, que avisa Windows; con la
   * mano lenta, dentro de `area` el cursor se engancha a su centro
   */
  uiMagnet: KeyMagnet | null;
  /**
   * «absolute»: la mano señala el lugar de la pantalla (área calibrada = pantalla).
   * «relative» (modo apoyado, como un touchpad): el cursor se mueve con el desplazamiento de la
   * mano; sacarla de la vista o abrirla entera es el embrague (el cursor queda donde está).
   */
  pointerMode: PointerMode;
}

export type PointerMode = "absolute" | "relative";

/** Teclas del teclado en pantalla, en coordenadas del escritorio virtual (0..1). */
export interface KeyMagnet {
  area: ScreenRect;
  keys: ScreenRect[];
}

export const DEFAULT_CONFIG: EngineConfig = {
  smoothing: 0.55,
  pinchCloseRatio: 0.32,
  pinchOpenRatio: 0.48,
  pinchApproachRatio: 0.7,
  pinchConfirmFrames: 2,
  releaseConfirmFrames: 2,
  dragStartMargin: 0.02,
  layout: SINGLE_SCREEN,
  monitorMode: "all",
  lostGraceMs: 250,
  neutralFrames: 3,
  pressLookbackMs: 90,
  pressMaxLookbackMs: 220,
  releaseSettleMs: 150,
  scrollEnterFrames: 4,
  scrollExitFrames: 3,
  scrollNotchesPerPalm: 8,
  scrollInvert: false,
  scrollHorizontal: true,
  scrollInertia: true,
  postScrollPinchBlockMs: 350,
  tipWeight: 0.2,
  clickMode: "both",
  triggerCloseRatio: 0.4,
  triggerOpenRatio: 0.62,
  triggerApproachRatio: 0.8,
  middleClick: true,
  rightClick: true,
  swipe: false,
  swipeTarget: "tabs",
  dwellClick: false,
  dwellMs: 900,
  magnifier: false,
  magnifierLevel: 2.5,
  dwellRadius: 0.015,
  precisionGain: false,
  windowSwitch: false,
  volumeKnob: false,
  keyMagnet: null,
  uiMagnet: null,
  pointerMode: "absolute",
};

export const DEFAULT_CALIBRATION: CalibrationRect = {
  left: 0.25,
  top: 0.2,
  right: 0.75,
  bottom: 0.7,
};

export interface EngineOutput {
  actions: Action[];
  state: EngineState;
  /** posición del cursor en el escritorio virtual (0..1), si existe */
  cursor: Vec2 | null;
  /** punto de apuntado en imagen espejada (0..1), para calibración y overlay */
  pointer: Vec2 | null;
  /** relación de pinza actual */
  pinchRatio: number | null;
  /** la pinza está habilitada (se vio una posición neutra) */
  armed: boolean;
  /** avance del clic por permanencia (0..1); 0 si no está contando */
  dwell: number;
  /**
   * qué tan cerca está un clic (0..1): los dedos acercándose al umbral con que el motor hace clic
   * (pinza, gatillo o toque con medio/anular); 1 con el botón apretado. 0 si un clic no puede pasar
   * ahora (sin posición neutra, pausado, scroll).
   */
  approach: number;
  /**
   * lupa de precisión abierta: la zona ampliada (escritorio virtual, 0..1) y el aumento; null =
   * cerrada. Mientras está abierta el cursor no sale de la zona.
   */
  magnifier: (ScreenRect & { level: number }) | null;
}

/** Índices de MediaPipe Hand Landmarker */
export const LM = {
  WRIST: 0,
  THUMB_MCP: 2,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_DIP: 7,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_DIP: 11,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_PIP: 14,
  RING_DIP: 15,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_DIP: 19,
  PINKY_TIP: 20,
} as const;
