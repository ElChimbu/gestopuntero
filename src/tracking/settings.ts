import type { PointerMode } from "../engine/types";
import type { CustomGesture, NegativeSample } from "../engine/customPose";
import { sanitizeCustomGestures, sanitizeNegatives } from "./customGestures";
import { sanitizeProfiles, type AppProfile } from "./appProfiles";
import { type CalibrationRect, type MonitorMode, type SwipeTarget } from "../engine/types";
import type { ControlHand } from "./protocol";
import { validTemplate, type FaceTemplate } from "../engine/faceId";
import type { FaceThreshold, FaceThresholds } from "../engine/faceEngine";

/** con qué se controla el cursor: la mano o la cara (cabeza y expresiones) */
export type InputMode = "hands" | "face";

// Persistencia local (localStorage del WebView, guardado en el perfil de la app).

export interface Settings {
  cameraId: string | null;
  smoothing: number;
  /** precisión al mover lento (apagada por defecto; una config vieja sin el campo queda apagada) */
  precisionGain: boolean;
  pinchClose: number;
  /** 0 = apuntar con el nudillo, 1 = con la punta del índice */
  tipWeight: number;
  scrollSpeed: number;
  scrollInvert: boolean;
  scrollHorizontal: boolean;
  scrollInertia: boolean;
  middleClick: boolean;
  rightClick: boolean;
  clap: boolean;
  /** detectar el aplauso también por sonido */
  clapMic: boolean;
  /** el aplauso también silencia las apps que no responden a los controles multimedia */
  clapMute: boolean;
  frame: boolean;
  /** zoom con los dos puños */
  zoom: boolean;
  /** deslizar con dos dedos (apagado por defecto; una config vieja sin el campo queda apagada) */
  swipe: boolean;
  /** cambiar de ventana con la pose «llamame» 🤙 (apagado por defecto; una config vieja queda apagada) */
  windowSwitch: boolean;
  /** volumen con la perilla (garra + girar la mano); apagado por defecto */
  volumeKnob: boolean;
  /** abrir el teclado en pantalla al tocar un campo de texto (solo con el control activo) */
  keyboardAuto: boolean;
  /** imán universal: el cursor se engancha a botones y enlaces cercanos con la mano lenta */
  uiMagnet: boolean;
  /** gestos propios grabados por el usuario, cada uno con su atajo (Mis gestos) */
  customGestures: CustomGesture[];
  /** posturas de uso normal (forma de la mano en números) para que los gestos propios no las confundan */
  customNegatives: NegativeSample[];
  swipeTarget: SwipeTarget;
  /** clic por permanencia (dejar el cursor quieto) */
  dwellClick: boolean;
  dwellMs: number;
  /** ajustar la calibración sola si la cámara se movió */
  autoRecalibrate: boolean;
  controlHand: ControlHand;
  /** «T» de tiempo fuera con las dos manos: pausa y reactiva el control (reemplaza a la mano fija) */
  timeOut: boolean;
  /** solo el admin (reconocido por la cara) puede reactivar con la «T» */
  adminOnly: boolean;
  monitorMode: MonitorMode;
  /** «absolute»: la mano señala el lugar; «relative»: modo apoyado, como un touchpad */
  pointerMode: PointerMode;
  physicalPriority: boolean;
  hud: boolean;
  /** mini-cámara flotante: área calibrada y mano, visible aunque la ventana esté minimizada */
  miniCam: boolean;
  /** la mini-cámara no aparece en capturas, grabaciones ni pantalla compartida */
  miniCamHideInCapture: boolean;
  autoEnable: boolean;
  /** ajustes propios por aplicación */
  appProfiles: AppProfile[];
  /**
   * modo simple: solo apuntar, pinza y puño (ver `effectiveSettings`). Encendido en una instalación
   * nueva; una config vieja sin el campo queda apagada, para no cambiarle los gestos a nadie.
   */
  simpleMode: boolean;
  /**
   * ya se vio (o se salteó) el tutorial de uso inicial. Una config vieja sin el campo lo ve una vez:
   * el tutorial llegó en la 0.5.2 y también le sirve a quien ya usaba la app.
   */
  tutorialSeen: boolean;
  /** halo grande alrededor del cursor con el estado del control y el clic que se acerca */
  cursorHalo: boolean;
  /** escala del halo (0,5–2) */
  cursorHaloSize: number;
  /** lupa de precisión: cursor quieto = ampliar la zona y mover más lento ahí (apagada por defecto) */
  magnifier: boolean;
  /** aumento de la lupa (1,5–4) */
  magnifierLevel: number;
  /** con qué se controla: manos o cara (una config de antes queda en manos) */
  inputMode: InputMode;
  /** modo cara: área del puntero de la cabeza que cubre la pantalla (null = sin calibrar) */
  faceRect: CalibrationRect | null;
  /** modo cara: umbrales de las expresiones calibrados para tu cara (null = de fábrica) */
  faceThresholds: FaceThresholds | null;
  /** modo cara: suavizado del cursor (0 = directo, 1 = muy suave) */
  faceSmoothing: number;
  /** modo cara: sonrisa = clic */
  faceClick: boolean;
  /** modo cara: cejas arriba = clic derecho */
  faceRightClick: boolean;
  /** modo cara: boca abierta = arrastrar */
  faceDrag: boolean;
  /** modo cara: beso + mover la cabeza = scroll */
  faceScroll: boolean;
  /** modo cara: ojos cerrados ~2 s = pausar / reactivar */
  facePause: boolean;
}

const KEY = "gp.settings.v1";
const CAL_PREFIX = "gp.calibration.v1.";

export const DEFAULT_SETTINGS: Settings = {
  cameraId: null,
  smoothing: 0.55,
  precisionGain: false,
  pinchClose: 0.32,
  tipWeight: 0.2,
  scrollSpeed: 8,
  scrollInvert: false,
  scrollHorizontal: true,
  scrollInertia: true,
  middleClick: true,
  rightClick: true,
  clap: true,
  clapMic: true,
  clapMute: true,
  frame: true,
  zoom: true,
  swipe: false,
  windowSwitch: false,
  volumeKnob: false,
  keyboardAuto: true,
  uiMagnet: true,
  customGestures: [],
  customNegatives: [],
  swipeTarget: "tabs",
  dwellClick: false,
  dwellMs: 900,
  autoRecalibrate: true,
  controlHand: "auto",
  timeOut: true,
  adminOnly: false,
  monitorMode: "all",
  pointerMode: "absolute",
  physicalPriority: true,
  hud: true,
  miniCam: false,
  miniCamHideInCapture: false,
  autoEnable: false,
  appProfiles: [],
  simpleMode: true,
  tutorialSeen: false,
  cursorHalo: true,
  cursorHaloSize: 1,
  magnifier: false,
  magnifierLevel: 2.5,
  inputMode: "hands",
  faceRect: null,
  faceThresholds: null,
  faceSmoothing: 0.6,
  faceClick: true,
  faceRightClick: true,
  faceDrag: true,
  faceScroll: true,
  facePause: true,
};

function validRect(r: unknown): r is CalibrationRect {
  if (!r || typeof r !== "object") return false;
  const { left, right, top, bottom } = r as CalibrationRect;
  return [left, right, top, bottom].every(Number.isFinite) && right - left > 0.01 && bottom - top > 0.01;
}

function validThresholds(t: unknown): t is FaceThresholds {
  if (!t || typeof t !== "object") return false;
  const ok = (x: unknown) => {
    const v = x as FaceThreshold | undefined;
    return !!v && Number.isFinite(v.on) && Number.isFinite(v.off) && v.on > v.off && v.off >= 0 && v.on <= 1;
  };
  const th = t as FaceThresholds;
  return ok(th.smile) && ok(th.brows) && ok(th.jawOpen) && ok(th.pucker) && ok(th.eyes);
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento: se usa la configuración en memoria */
  }
}

export function loadSettings(): Settings {
  const raw = safeGet(KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const stored = JSON.parse(raw) as Partial<Settings>;
    const s = {
      ...DEFAULT_SETTINGS,
      ...stored,
      appProfiles: sanitizeProfiles(stored.appProfiles),
      customGestures: sanitizeCustomGestures(stored.customGestures),
      customNegatives: sanitizeNegatives(stored.customNegatives),
    };
    if (s.pointerMode !== "absolute" && s.pointerMode !== "relative") s.pointerMode = DEFAULT_SETTINGS.pointerMode;
    // quien ya usaba la app sigue con sus gestos: el modo simple es para instalaciones nuevas
    if (typeof stored.simpleMode !== "boolean") s.simpleMode = false;
    if (typeof s.tutorialSeen !== "boolean") s.tutorialSeen = false;
    if (!Number.isFinite(s.cursorHaloSize)) s.cursorHaloSize = DEFAULT_SETTINGS.cursorHaloSize;
    s.cursorHaloSize = Math.min(Math.max(s.cursorHaloSize, 0.5), 2);
    if (!Number.isFinite(s.magnifierLevel)) s.magnifierLevel = DEFAULT_SETTINGS.magnifierLevel;
    s.magnifierLevel = Math.min(Math.max(s.magnifierLevel, 1.5), 4);
    if (s.inputMode !== "hands" && s.inputMode !== "face") s.inputMode = DEFAULT_SETTINGS.inputMode;
    s.faceRect = validRect(s.faceRect) ? s.faceRect : null;
    s.faceThresholds = validThresholds(s.faceThresholds) ? s.faceThresholds : null;
    if (!Number.isFinite(s.faceSmoothing)) s.faceSmoothing = DEFAULT_SETTINGS.faceSmoothing;
    s.faceSmoothing = Math.min(Math.max(s.faceSmoothing, 0), 1);
    for (const k of ["faceClick", "faceRightClick", "faceDrag", "faceScroll", "facePause"] as const) {
      if (typeof s[k] !== "boolean") s[k] = DEFAULT_SETTINGS[k];
    }
    // la mano fija (hasta la 0.4.1) se reemplazó por la «T» de tiempo fuera
    delete (s as Partial<Settings> & { handLock?: boolean }).handLock;
    // el clic izquierdo es siempre con la pinza (el chasquido y la pistola se sacaron en la 0.5.2)
    delete (s as Partial<Settings> & { clickMode?: string }).clickMode;
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  safeSet(KEY, JSON.stringify(s));
}

// ── cara del admin: solo números (distancias entre puntos de la cara), nunca una imagen ──

const ADMIN_FACE_KEY = "gp.admin.face.v1";

export function loadAdminFace(): FaceTemplate | null {
  const raw = safeGet(ADMIN_FACE_KEY);
  if (!raw) return null;
  try {
    const t: unknown = JSON.parse(raw);
    // una plantilla de otra versión (otros puntos) no sirve: hay que volver a registrarse
    return validTemplate(t) ? t : null;
  } catch {
    return null;
  }
}

export function saveAdminFace(t: FaceTemplate): void {
  safeSet(ADMIN_FACE_KEY, JSON.stringify(t));
}

export function clearAdminFace(): void {
  try {
    localStorage.removeItem(ADMIN_FACE_KEY);
  } catch {
    /* sin almacenamiento */
  }
}

export interface StoredCalibration {
  rect: CalibrationRect;
  savedAt: number;
  cameraLabel: string;
  /** ancho/alto de la imagen al calibrar (las calibraciones viejas no lo tienen) */
  aspect?: number;
}

/** Nombre corto de una proporción: 4:3, 16:9… */
export function aspectName(a: number): string {
  const known: [number, string][] = [[4 / 3, "4:3"], [16 / 9, "16:9"], [16 / 10, "16:10"], [1, "1:1"], [3 / 2, "3:2"]];
  const hit = known.find(([v]) => Math.abs(v - a) / v < 0.02);
  return hit ? hit[1] : a.toFixed(2);
}

/**
 * ¿La imagen actual tiene otra proporción que la de la calibración? Si la cámara pasó de 4:3 a
 * 16:9 (por ejemplo porque otra app la configuró), el alcance guardado ya no coincide.
 */
export function aspectMismatch(cal: StoredCalibration | null, current: number | null): boolean {
  if (!cal?.aspect || !current) return false;
  return Math.abs(cal.aspect - current) / current > 0.03;
}

/** Clave por cámara: el deviceId es estable para la app; la etiqueta es el respaldo. */
function camKey(deviceId: string | null, label: string): string {
  return CAL_PREFIX + (deviceId || "label:" + label);
}

export function loadCalibration(deviceId: string | null, label: string): StoredCalibration | null {
  const raw = safeGet(camKey(deviceId, label)) ?? safeGet(camKey(null, label));
  if (!raw) return null;
  try {
    const c = JSON.parse(raw) as StoredCalibration;
    const r = c.rect;
    if (r && r.right - r.left > 0.02 && r.bottom - r.top > 0.02) return c;
  } catch {
    /* ignorar */
  }
  return null;
}

export function saveCalibration(
  deviceId: string | null,
  label: string,
  rect: CalibrationRect,
  aspect: number | null,
): StoredCalibration {
  const c: StoredCalibration = { rect, savedAt: Date.now(), cameraLabel: label, aspect: aspect ?? undefined };
  safeSet(camKey(deviceId, label), JSON.stringify(c));
  if (label) safeSet(camKey(null, label), JSON.stringify(c));
  return c;
}
