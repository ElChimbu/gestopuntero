import { OneEuro2D, PRECISION, smoothingToFilter, speedGain } from "./filters";
import { computeFeatures, HandFeatures, mapToUnit } from "./features";
import { constrainToScreens, targetRect } from "./screens";
import { SwipeDetector } from "./swipe";
import { VolumeKnob } from "./volumeKnob";
import { KeySnap } from "./keyMagnet";
import { DwellClicker } from "./dwell";
import { Magnifier } from "./magnifier";
import {
  Action,
  CalibrationRect,
  DEFAULT_CALIBRATION,
  DEFAULT_CONFIG,
  EngineConfig,
  EngineOutput,
  EngineState,
  HandFrame,
  ScreenLayout,
  Vec2,
} from "./types";

/** Comparación estructural de dos disposiciones de monitores. */
function sameLayout(a: ScreenLayout, b: ScreenLayout): boolean {
  if (a === b) return true;
  if (a.aspect !== b.aspect || a.primary !== b.primary || a.monitors.length !== b.monitors.length) return false;
  for (let i = 0; i < a.monitors.length; i++) {
    const m = a.monitors[i];
    const n = b.monitors[i];
    if (m.x !== n.x || m.y !== n.y || m.w !== n.w || m.h !== n.h) return false;
  }
  return true;
}

interface HistoryEntry {
  t: number;
  x: number;
  y: number;
  /** métrica del botón izquierdo en ese cuadro (pinza o gatillo, según el modo) */
  press: number;
}

const HISTORY_MS = 500;
const MOVE_EPSILON = 1e-4;
/** distancia de pantalla que hay que mover la mano para absorber ~63 % de un desfase */
const OFFSET_ABSORB_DISTANCE = 0.05;
/** velocidad (altos de pantalla/s) por debajo de la cual la mano se considera quieta */
const SETTLE_STILL_SPEED = 0.08;
/** imán universal: engancha solo con la mano más lenta que esto (altos de pantalla por segundo) */
export const UI_SNAP_SPEED = 0.5;
/** y suelta (aunque siga cerca) si se mueve más rápido que esto: se está yendo */
export const UI_RELEASE_SPEED = 0.9;
const SETTLE_EXTRA_MS = 300;
/** clic derecho: frames de confirmación (más que la pinza principal: es menos frecuente) */
const RIGHT_CONFIRM_FRAMES = 3;
/** chasquido: cuánto debe flexionarse el medio de golpe al soltar el pulgar */
const SNAP_CURL_JUMP = 0.22;
/**
 * Chasquido «suelto» (sin un toque completo): el pulgar cerca de la punta del medio, con el medio
 * a lo sumo a medio doblar y el índice estirado, y dentro de SNAP_PRIME_MS el medio golpea la
 * palma (sube al menos SNAP_LOOSE_JUMP y queda por encima de SNAP_LOOSE_CURL).
 */
const SNAP_PRIME_MS = 200;
const SNAP_PRIME_CURL = 0.5;
const SNAP_LOOSE_JUMP = 0.45;
const SNAP_LOOSE_CURL = 0.85;
/**
 * El golpe es de un cuadro a otro (al formar la pistola o apuntar el medio se cierra de a poco) y
 * el pulgar cae junto al índice (al formar una «L» queda lejos).
 */
const SNAP_LOOSE_STEP = 0.45;
const SNAP_THUMB_LANDED = 0.8;
/** en el chasquido el índice sigue estirado (si se cierra, es un puño que se está formando) */
const SNAP_INDEX_CURL = 0.6;
/** tiempo para decidir si el pulgar-medio fue chasquido o un toque (clic central) */
const TAP_DECIDE_MS = 130;
/** el cursor se congela como mucho esto mientras el pulgar toca el medio o el anular */
const TAP_FREEZE_MS = 400;
/** un toque pulgar-medio más largo que esto no es un clic central (pulgar apoyado) */
const MIDDLE_CLICK_MAX_MS = 700;
/** preparación del chasquido más larga que esto se ignora */
const SNAP_MAX_HOLD_MS = 3000;
/** pausa mínima entre chasquidos (permite el doble clic: Windows da 500 ms) */
const TAP_REARM_MS = 60;
/** gatillo: el índice tiene que seguir apuntando (más flexión que esto ya es un puño a medias) */
/** scroll con el puño */
const SCROLL_AXIS_LOCK_PALMS = 0.12;
const SCROLL_DEADBAND_PALMS = 0.006;
const INERTIA_MIN_PALMS_PER_SEC = 1.0;
const INERTIA_TAU_MS = 300;
const INERTIA_STOP_UNITS_PER_SEC = 150;

/**
 * Motor de gestos de una mano: recibe los puntos de la mano que controla y produce acciones
 * tipadas (move, leftDown, leftUp, rightClick, scroll, hscroll). No conoce la cámara ni Windows;
 * es determinista respecto del tiempo que se le pasa, así se prueba con frames sintéticos.
 */
export class GestureEngine {
  private cfg: EngineConfig;
  private calib: CalibrationRect;
  private readonly filter: OneEuro2D;
  private readonly palmFilter = new OneEuro2D(2.5, 2.0);

  private enabled = false;
  private state: EngineState = "paused";
  private buttonDown = false;
  private armed = false;
  private neutralCount = 0;
  private closeCount = 0;
  private openCount = 0;
  private rightLatched = false;
  private readonly swipe = new SwipeDetector();
  private readonly knob = new VolumeKnob();
  private readonly keySnap = new KeySnap();
  private readonly uiSnap = new KeySnap();
  /** qué tan cerca está un clic (para el cursor visible) */
  private approach = 0;
  /** modo apoyado: al volver la mano, reanclar el desfase para que el cursor no salte */
  private relAnchor = true;
  /** modo apoyado: mano abierta entera = embrague (cursor quieto, se puede reubicar la mano) */
  private clutchCount = 0;
  private clutching = false;
  private readonly dwell = new DwellClicker((a, b) => this.screenDist(a, b));
  private readonly mag = new Magnifier((a, b) => this.screenDist(a, b));
  /** la lupa se atendió en este cuadro (si no, otro gesto tomó el cursor y se cierra) */
  private magStepped = false;
  private rightOpenCount = 0;
  private ratioHist: number[] = [];
  private middleHist: number[] = [];
  private ringHist: number[] = [];
  /**
   * Métrica del botón izquierdo en este cuadro: la relación de pinza (con la mediana). Arma,
   * presiona, suelta y alimenta el retroceso del clic.
   */
  private press = 1;
  /** igual que `press` pero sin la demora de la mediana (lo que guarda el historial) */
  private pressOnset = 1;

  // toques con pulgar + medio/anular y chasquido
  private tap: { finger: "middle" | "ring"; start: number; frames: number; curlSum: number; pos: Vec2 } | null = null;
  private tapRelease: { t: number; curlBefore: number; pos: Vec2; allowMiddle: boolean } | null = null;
  /** último cuadro listo para un chasquido suelto (pulgar cerca de la punta del medio) */
  private snapPrime: { t: number; curl: number; pos: Vec2 } | null = null;
  /** curvatura del medio en el cuadro anterior y en este (para ver un golpe de un cuadro a otro) */
  private middleCurlPrev = 0;
  private middleCurlNow = 0;
  /** los toques con medio/anular se habilitan aparte de la pinza: el doble chasquido no espera */
  private tapArmed = false;
  private tapArmCount = 0;
  /** dedo del último toque (para rearmar: después de uno con el medio alcanza con separar el medio) */
  private lastTapFinger: "middle" | "ring" | null = null;
  /** se rearmó con el anular todavía junto al pulgar: hasta que se separe no es clic derecho */
  private ringHeld = false;
  private tapBlockedUntil = 0;
  /** gesto de dos manos en curso: el cursor no se mueve hasta este momento */
  private suspendUntil = 0;
  private pendingSnap: { t: number; pos: Vec2; frames: number } | null = null;
  private snapAt = -Infinity;
  /** modo chasquido: posición donde se cerró la pinza, a la espera de que se mueva para arrastrar */
  private deferredPress: Vec2 | null = null;

  private cursor: Vec2 | null = null;
  private offset: Vec2 = { x: 0, y: 0 };
  private prevFiltered: Vec2 | null = null;
  private pressFiltered: Vec2 | null = null;
  private history: HistoryEntry[] = [];
  private heldIndexVec: Vec2 | null = null;

  private settleUntil = 0;
  private settleMaxUntil = 0;
  private pinchBlockedUntil = 0;
  private lastSeenT: number | null = null;
  private lastT: number | null = null;
  /** duración media de un cuadro (el retroceso del clic se mide también en cuadros) */
  private frameMs = 33;

  // scroll con el puño
  private fistCount = 0;
  private notFistCount = 0;
  /** el puño quedó cerrado tras un gesto de dos manos (zoom): no es scroll hasta abrir la mano */
  private fistBlocked = false;
  private scrollRest: Vec2 | null = null;
  private scrollLast: Vec2 | null = null;
  private scrollAxis: "x" | "y" | null = null;
  private accY = 0;
  private accX = 0;
  private velY = 0; // unidades de rueda / s
  private velX = 0;
  private inertia: { vy: number; vx: number } | null = null;

  constructor(config: Partial<EngineConfig> = {}, calibration: CalibrationRect | null = null) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
    this.calib = calibration ?? DEFAULT_CALIBRATION;
    const f = smoothingToFilter(this.cfg.smoothing);
    this.filter = new OneEuro2D(f.minCutoff, f.beta);
  }

  get config(): Readonly<EngineConfig> {
    return this.cfg;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get isButtonDown(): boolean {
    return this.buttonDown;
  }

  get currentState(): EngineState {
    return this.state;
  }

  /**
   * ¿Hay un scroll con el puño en curso (ya eligió eje y mueve la página)? Mientras tanto un puño
   * de la otra mano no arranca el zoom.
   */
  get scrollActive(): boolean {
    return this.state === "scrolling" && this.scrollAxis !== null;
  }

  /** Momento del último chasquido reconocido (para no confundirlo con un aplauso). */
  get lastSnapAt(): number {
    return this.snapAt;
  }

  setConfig(partial: Partial<EngineConfig>): void {
    // Solo si cambian de verdad: el worker reenvía la configuración entera (por ejemplo al cambiar
    // la app al frente) y reiniciar el filtro en medio de una pinza la vuelve arrastre.
    const layoutChanged =
      (partial.layout !== undefined && !sameLayout(partial.layout, this.cfg.layout)) ||
      (partial.monitorMode !== undefined && partial.monitorMode !== this.cfg.monitorMode);
    const modeChanged = partial.pointerMode !== undefined && partial.pointerMode !== this.cfg.pointerMode;
    this.cfg = { ...this.cfg, ...partial };
    const f = smoothingToFilter(this.cfg.smoothing);
    this.filter.configure(f.minCutoff, f.beta);
    if (layoutChanged) {
      this.filter.reset();
      this.offset = { x: 0, y: 0 };
    }
    // modo apoyado: el cursor sigue donde está (se reancla con el próximo cuadro)
    if (layoutChanged || modeChanged) this.relAnchor = true;
  }

  setCalibration(rect: CalibrationRect | null): void {
    this.calib = rect ?? DEFAULT_CALIBRATION;
    this.filter.reset();
    this.offset = { x: 0, y: 0 };
    this.relAnchor = true;
  }

  /** Activa o pausa el control. Al pausar devuelve la liberación del botón si estaba presionado. */
  setEnabled(on: boolean): Action[] {
    if (on === this.enabled) return [];
    const actions: Action[] = [];
    this.releaseAndReset(actions);
    this.enabled = on;
    this.state = on ? "searching" : "paused";
    this.lastSeenT = null;
    return actions;
  }

  /**
   * Congela el puntero hasta `untilT` (por ejemplo, mientras se arma un marco o un aplauso con
   * las dos manos): sin movimientos ni clics de la mano que controla.
   */
  suspend(untilT: number): void {
    this.suspendUntil = Math.max(this.suspendUntil, untilT);
  }

  /**
   * Después de un gesto de otra capa (el selector de ventanas): abrir o cerrar la mano que lo
   * hizo no es una pinza ni un scroll hasta ver la mano neutra, como al salir del zoom.
   */
  blockAfterGesture(): void {
    this.armed = false;
    this.neutralCount = 0;
    this.fistBlocked = true;
  }

  /** Fuerza la liberación (cámara desconectada, error, salida). */
  forceRelease(): Action[] {
    const actions: Action[] = [];
    this.releaseAndReset(actions);
    if (this.enabled) this.state = "searching";
    this.lastSeenT = null;
    return actions;
  }

  update(frame: HandFrame | null, tMs: number): EngineOutput {
    const features = frame ? computeFeatures(frame, this.cfg.tipWeight) : null;
    return this.updateFeatures(features, tMs);
  }

  /** Igual que `update`, con las características ya calculadas (el worker las comparte). */
  updateFeatures(features: HandFeatures | null, tMs: number): EngineOutput {
    const actions: Action[] = [];
    this.magStepped = false;

    if (!this.enabled) {
      return this.output(actions, features);
    }

    if (!features) {
      if (this.state !== "searching") {
        if (this.lastSeenT === null || tMs - this.lastSeenT >= this.cfg.lostGraceMs) {
          this.releaseAndReset(actions);
          this.state = "searching";
        }
      }
      return this.output(actions, null);
    }

    this.lastSeenT = tMs;
    const dt = this.lastT === null ? 33 : Math.min(Math.max(tMs - this.lastT, 1), 100);
    if (this.lastT !== null) this.frameMs += (dt - this.frameMs) * 0.2;
    this.lastT = tMs;

    if (this.state === "searching") {
      // Mano recuperada: empezamos limpios y sin pinza hasta ver la mano abierta.
      this.releaseAndReset(actions);
      this.lastT = tMs;
      this.state = "pointing";
    }

    // Mediana de 3: un frame con la mano en una perspectiva rara no cierra ni abre la pinza.
    const ratio = this.median(this.ratioHist, features.pinchRatio);
    const middleRatio = this.median(this.middleHist, features.middlePinchRatio);
    const ringRatio = this.median(this.ringHist, features.ringPinchRatio);
    this.press = ratio;
    this.middleCurlPrev = this.middleCurlNow;
    this.middleCurlNow = features.curl.middle;
    // Para el retroceso del clic cuenta el primer cuadro en que los dedos empiezan a cerrarse: la
    // mediana llega un cuadro tarde (~70 ms a 14 fps) y en ese cuadro la mano ya se corrió.
    this.pressOnset = Math.min(this.press, features.pinchRatio);
    this.approach = features.thumbResting
      ? this.clickApproach(Infinity, Infinity)
      : this.clickApproach(middleRatio, ringRatio);

    const pointer = this.stablePointer(features, ratio);
    const unit = mapToUnit(pointer, this.calib);
    const tr = targetRect(this.cfg.layout, this.cfg.monitorMode);
    // en modo apoyado la mano puede salir del área calibrada: el cursor sigue al desplazamiento
    const lim = this.cfg.pointerMode === "relative" ? 1 : 0.05;
    const ux = Math.min(Math.max(unit.x, -lim), 1 + lim);
    const uy = Math.min(Math.max(unit.y, -lim), 1 + lim);
    const fp = this.filter.filter(tr.x + ux * tr.w, tr.y + uy * tr.h, tMs);
    if (this.cfg.pointerMode === "relative" && this.relAnchor && this.cursor && this.state === "pointing") {
      // la mano volvió (embrague): el cursor sigue desde donde quedó
      this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
      this.relAnchor = false;
    }

    if (!this.armed) {
      this.neutralCount = this.press > this.cfg.pinchOpenRatio && !features.fist ? this.neutralCount + 1 : 0;
      if (this.neutralCount >= this.cfg.neutralFrames) this.armed = true;
    }

    const ringApart = ringRatio > this.cfg.pinchOpenRatio;
    if (ringApart) this.ringHeld = false;
    if (!this.tapArmed) {
      // Después de un toque con el medio alcanza con que el medio se separe: al preparar el
      // chasquido mucha gente deja el pulgar entre el medio y el anular, y el anular no se aleja.
      const apart =
        middleRatio > this.cfg.pinchOpenRatio && (ringApart || this.lastTapFinger === "middle") && !features.fist;
      this.tapArmCount = apart ? this.tapArmCount + 1 : 0;
      if (this.tapArmCount >= 2) {
        this.tapArmed = true;
        if (!ringApart) this.ringHeld = true;
      }
    }

    if (features.fist) {
      this.fistCount++;
      this.notFistCount = 0;
    } else {
      this.notFistCount++;
      this.fistCount = 0;
      if (this.notFistCount >= this.cfg.scrollExitFrames) this.fistBlocked = false;
    }

    if (this.state === "scrolling" && tMs < this.suspendUntil) {
      // Zoom con los dos puños: el puño de la mano que controla no es un scroll. Se corta sin inercia.
      this.exitScroll(fp, tMs);
      this.inertia = null;
    }

    if (this.state === "pointing" && tMs < this.suspendUntil) {
      // Gesto de dos manos en curso: cursor quieto, sin clics.
      this.dwell.reset(this.cursor);
      this.inertia = null;
      this.swipe.reset();
      this.closeCount = 0;
      this.tap = null;
      this.tapRelease = null;
      this.pendingSnap = null;
      if (features.fist) {
        // Puño de la mano que controla dentro de un zoom: al terminar, abrirlo no es una pinza
        // ni un scroll. Hace falta mano neutra (como al salir del scroll).
        this.armed = false;
        this.neutralCount = 0;
        this.fistBlocked = true;
        this.pinchBlockedUntil = Math.max(this.pinchBlockedUntil, this.suspendUntil + this.cfg.postScrollPinchBlockMs);
      }
      this.holdCursor(fp, tMs);
      this.prevFiltered = fp;
      return this.output(actions, features, pointer, ratio);
    }

    // Deslizar con dos dedos: mientras la pose está puesta el cursor no se mueve ni hace clic.
    // No mientras se resuelve un toque del pulgar: al separar pulgar y medio (clic central,
    // chasquido) el medio queda extendido como en la pose de dos dedos.
    const tapBusy = this.tap !== null || this.tapRelease !== null || this.pendingSnap !== null;

    // Perilla de volumen: la garra quieta desbloquea; agarrada, el cursor queda quieto y girar la
    // mano cambia el volumen. Se desbloquea solo desde apuntar, sin toques ni botón en curso.
    if (this.state === "knob" && !this.cfg.volumeKnob) {
      this.knob.cancel();
      this.state = "pointing";
    }
    if (this.cfg.volumeKnob && (this.state === "knob" || (this.state === "pointing" && !tapBusy && !this.buttonDown))) {
      actions.push(...this.knob.update(features, tMs));
      if (this.knob.active) {
        this.state = "knob";
        this.dwell.reset(this.cursor);
        this.inertia = null;
        this.swipe.reset();
        this.closeCount = 0;
        this.tap = null;
        this.tapRelease = null;
        this.pendingSnap = null;
        this.holdCursor(fp, tMs);
        this.prevFiltered = fp;
        return this.output(actions, features, pointer, ratio);
      }
      if (this.state === "knob") {
        // soltó la perilla: abrir o cerrar la mano después no es una pinza ni un scroll
        this.state = "pointing";
        this.armed = false;
        this.neutralCount = 0;
        this.fistBlocked = true;
      }
      // desbloqueando: el clic por permanencia no cuenta (la mano está quieta a propósito)
      if (this.knob.phase === "arming") this.dwell.reset(this.cursor);
    }

    if (this.state === "pointing" && this.cfg.swipe && !tapBusy) {
      const dir = this.swipe.update(features, tMs);
      if (this.swipe.active) {
        if (dir) actions.push({ type: "swipe", dir, target: this.cfg.swipeTarget });
        this.dwell.reset(this.cursor);
        this.inertia = null;
        this.closeCount = 0;
        this.tap = null;
        this.tapRelease = null;
        this.pendingSnap = null;
        this.holdCursor(fp, tMs);
        this.prevFiltered = fp;
        return this.output(actions, features, pointer, ratio);
      }
    } else if (!tapBusy) {
      this.swipe.reset();
    }

    switch (this.state) {
      case "pointing":
        this.stepPointing(actions, features, ratio, middleRatio, ringRatio, fp, tMs, dt);
        break;
      case "pinching":
      case "dragging":
        this.stepPressed(actions, fp, tMs, dt);
        break;
      case "scrolling":
        this.stepScrolling(actions, features, fp, tMs, dt);
        break;
      default:
        break;
    }

    this.stepDwell(actions, fp, tMs);
    this.stepMagnifier(actions, fp, tMs);

    this.prevFiltered = fp;
    return this.output(actions, features, pointer, ratio);
  }

  // ───────────────────────────── estados ─────────────────────────────

  private stepPointing(
    actions: Action[],
    f: HandFeatures,
    ratio: number,
    middleRatio: number,
    ringRatio: number,
    fp: Vec2,
    t: number,
    dt: number,
  ): void {
    const cfg = this.cfg;

    // Puño cerrado: agarrar y arrastrar = scroll.
    if (this.fistCount >= cfg.scrollEnterFrames && !this.fistBlocked) {
      this.inertia = null;
      this.tap = null;
      this.tapRelease = null;
      this.pendingSnap = null;
      this.state = "scrolling";
      this.scrollRest = this.palmFilter.filter(f.palmCenter.x, f.palmCenter.y, t);
      this.scrollLast = this.scrollRest;
      this.scrollAxis = null;
      this.accX = this.accY = this.velX = this.velY = 0;
      this.closeCount = 0;
      if (!this.cursor) this.cursor = this.constrain(fp);
      return;
    }

    // Modo apoyado: la mano abierta entera es el embrague (como levantar el mouse).
    if (cfg.pointerMode === "relative") {
      const flat = f.indexExtended && f.middleExtended && f.ringExtended && f.pinkyExtended;
      this.clutchCount = flat ? this.clutchCount + 1 : 0;
      if (this.clutchCount >= 2) {
        this.clutching = true;
        this.inertia = null;
        this.closeCount = 0;
        this.holdCursor(fp, t);
        return;
      }
    }
    this.clutching = false;

    this.emitInertia(actions, dt);

    const snapOn = cfg.clickMode === "snap" || cfg.clickMode === "both";
    const fistish = f.fist || this.fistCount > 0;

    // ── chasquido confirmado: un cuadro más para descartar que se esté formando un puño ──
    if (this.pendingSnap) {
      this.pendingSnap.frames++;
      if (fistish) {
        this.pendingSnap = null;
      } else if (this.pendingSnap.frames >= 2) {
        const pos = this.pendingSnap.pos;
        actions.push({ type: "leftDown", x: pos.x, y: pos.y }, { type: "leftUp" });
        this.snapAt = this.pendingSnap.t;
        this.pendingSnap = null;
        this.afterGestureClick(pos, fp, t, 450);
        return;
      }
      this.holdCursor(fp, t);
      return;
    }

    // ── el pulgar acaba de soltar el medio: ¿chasquido o toque? ──
    if (this.tapRelease) {
      const jump = f.curl.middle - this.tapRelease.curlBefore;
      if (snapOn && jump > SNAP_CURL_JUMP && !f.fist) {
        this.pendingSnap = { t: this.tapRelease.t, pos: this.tapRelease.pos, frames: 0 };
        this.tapRelease = null;
        this.holdCursor(fp, t);
        return;
      }
      if (t - this.tapRelease.t >= TAP_DECIDE_MS) {
        const { pos, allowMiddle } = this.tapRelease;
        this.tapRelease = null;
        if (cfg.middleClick && allowMiddle && !fistish) {
          actions.push({ type: "middleClick", x: pos.x, y: pos.y });
          this.afterGestureClick(pos, fp, t, 250);
          return;
        }
      } else {
        this.holdCursor(fp, t);
        return;
      }
    }

    // ── chasquido «suelto»: el pulgar rozó la punta del medio (sin el toque completo, o con un
    // roce que ya se gastó) y enseguida el medio golpeó la palma ──
    if (snapOn && !this.tap) {
      const p = this.snapPrime;
      if (
        p &&
        t - p.t <= SNAP_PRIME_MS &&
        f.curl.middle > SNAP_LOOSE_CURL &&
        f.curl.middle - p.curl > SNAP_LOOSE_JUMP &&
        f.curl.middle - this.middleCurlPrev > SNAP_LOOSE_STEP &&
        f.triggerRatio < SNAP_THUMB_LANDED &&
        f.curl.index < SNAP_INDEX_CURL &&
        !fistish
      ) {
        this.snapPrime = null;
        this.pendingSnap = { t: p.t, pos: p.pos, frames: 0 };
        this.holdCursor(fp, t);
        return;
      }
      if (
        f.middlePinchRatio < cfg.pinchOpenRatio &&
        f.middlePinchRatio < f.pinchRatio &&
        f.curl.middle < SNAP_PRIME_CURL &&
        f.curl.index < SNAP_INDEX_CURL &&
        !f.thumbResting &&
        !fistish
      ) {
        this.snapPrime = {
          t,
          curl: f.curl.middle,
          pos: this.positionAt(t - this.pressLookback()) ?? this.cursor ?? this.constrain(fp),
        };
      }
    }

    // ── qué dedo toca el pulgar ──
    // Un puño a medio formar también acerca pulgar e índice: eso no es una pinza.
    const fistLike = fistish || f.pinchReach < 0.85;
    const pinchFree = this.armed && t >= this.pinchBlockedUntil;
    const tapFree = this.tapArmed && t >= this.tapBlockedUntil;
    let contact: "index" | "middle" | "ring" | null = null;
    const tapContact = (m: number): "middle" | "ring" | null =>
      // En la «V» el pulgar suele sujetar el anular: eso no es clic derecho (con o sin deslizar).
      // Apuntando con el pulgar apoyado sobre el medio o el anular doblados tampoco es un toque.
      f.thumbResting ? null : m === middleRatio ? "middle" : f.vPose || this.ringHeld ? null : "ring";
    const min = Math.min(ratio, middleRatio, ringRatio);
    if (min < cfg.pinchCloseRatio) {
      if (min === ratio) contact = pinchFree && !fistLike ? "index" : null;
      else if (tapFree && !fistish) contact = tapContact(min);
    }
    let restingTap = false;

    // pulgar + medio (preparación del chasquido o toque para clic central)
    if (contact === "middle" || contact === "ring") {
      this.closeCount = 0;
      if (!this.tap || this.tap.finger !== contact) {
        this.tap = {
          finger: contact,
          start: t,
          frames: 0,
          curlSum: 0,
          pos: this.positionAt(t - this.pressLookback()) ?? this.cursor ?? this.constrain(fp),
        };
      }
      this.tap.frames++;
      this.tap.curlSum += f.curl.middle;
      if (contact === "ring" && cfg.rightClick && !this.rightLatched && this.tap.frames >= RIGHT_CONFIRM_FRAMES) {
        const pos = this.tap.pos;
        actions.push({ type: "rightClick", x: pos.x, y: pos.y });
        this.rightLatched = true;
        this.rightOpenCount = 0;
        this.afterGestureClick(pos, fp, t, 250, false);
        return;
      }
      if (t - this.tap.start < TAP_FREEZE_MS) {
        this.holdCursor(fp, t); // cursor quieto mientras los dedos se tocan
        return;
      }
      // Pulgar apoyado hace rato: el cursor vuelve a moverse (y el clic, si llega, va donde esté).
      restingTap = true;
    } else if (this.tap) {
      const tap = this.tap;
      this.tap = null;
      this.tapArmed = false;
      this.tapArmCount = 0;
      this.lastTapFinger = tap.finger;
      const held = t - tap.start;
      if (tap.finger === "middle" && tap.frames >= 2 && held < SNAP_MAX_HOLD_MS) {
        this.tapRelease = {
          t,
          curlBefore: tap.curlSum / tap.frames,
          pos: tap.pos,
          allowMiddle: held <= MIDDLE_CLICK_MAX_MS,
        };
        // el cuadro en que se suelta ya puede mostrar el medio cerrado (chasquido rápido)
        const jump = f.curl.middle - this.tapRelease.curlBefore;
        if (snapOn && jump > SNAP_CURL_JUMP && !f.fist) {
          this.pendingSnap = { t, pos: tap.pos, frames: 0 };
          this.tapRelease = null;
        }
        this.holdCursor(fp, t);
        return;
      }
    }
    if (this.rightLatched) {
      this.rightOpenCount = ringRatio > cfg.pinchOpenRatio ? this.rightOpenCount + 1 : 0;
      if (this.rightOpenCount >= 2) this.rightLatched = false;
    }

    // ── pinza pulgar-índice ──
    // Con los otros tres dedos muy cerrados y el índice curvándose, la mano puede estar
    // formando un puño: pedimos un par de frames más antes de presionar.
    const risky = f.curl.middle > 0.8 && f.curl.ring > 0.8 && f.curl.pinky > 0.8 && f.curl.index > 0.45;
    this.closeCount = contact === "index" ? this.closeCount + 1 : 0;
    const needed = cfg.pinchConfirmFrames + (risky ? 2 : 0);

    if (this.closeCount >= needed) {
      // Presionamos en la última posición estable, antes de que los dedos empezaran a cerrarse.
      const pos = this.stablePressPosition(t) ?? this.cursor ?? this.constrain(fp);
      this.inertia = null;
      this.state = "pinching";
      this.cursor = pos;
      this.pressFiltered = fp;
      this.closeCount = 0;
      this.openCount = 0;
      if (cfg.clickMode === "snap") {
        // En modo chasquido la pinza solo arrastra: se pulsa recién cuando la mano se mueve.
        this.deferredPress = pos;
      } else {
        actions.push({ type: "leftDown", x: pos.x, y: pos.y });
        this.buttonDown = true;
      }
      return;
    }

    const speed = this.prevFiltered ? this.screenDist(fp, this.prevFiltered) / (dt / 1000) : 0;
    const settling = t < this.settleUntil || (t < this.settleMaxUntil && speed < SETTLE_STILL_SPEED);
    if (!settling) this.settleMaxUntil = 0;
    if (settling && this.cursor) {
      // Cursor quieto mientras los dedos terminan de moverse y el filtro converge. Enganchado a
      // una tecla, el cursor no es donde apunta la mano: el desfase no se toca (no se acumula).
      if (this.keySnap.key < 0 && this.uiSnap.key < 0) this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
      this.record(t, this.cursor);
      return;
    }

    this.applyGain(fp, dt);

    // Lupa abierta: la mano mueve el cursor más lento y solo dentro de la zona ampliada (sin imán).
    if (this.mag.active) {
      const p = this.mag.map(fp, speed, t);
      if (p) {
        this.uiSnap.reset();
        this.emitMove(actions, p);
        this.record(t, p);
        if (restingTap && this.tap) this.tap.pos = p;
        return;
      }
      // se cerró: el cursor sigue desde donde quedó, sin saltar a donde señala la mano
      if (this.cursor) this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
    }

    // Teclado en pantalla abierto: dentro de su área, el cursor se engancha al centro de la tecla.
    const free = this.constrain({ x: fp.x + this.offset.x, y: fp.y + this.offset.y });
    let target = this.keySnap.apply(free, this.cfg.keyMagnet, this.cfg.layout.aspect);
    // Imán universal: con la mano lenta, el cursor se engancha al centro del botón o enlace
    // cercano. Cruzando la pantalla rápido no salta de control en control.
    if (this.keySnap.key < 0) {
      const slow = speed < (this.uiSnap.key >= 0 ? UI_RELEASE_SPEED : UI_SNAP_SPEED);
      if (slow) target = this.uiSnap.apply(free, this.cfg.uiMagnet, this.cfg.layout.aspect);
      else this.uiSnap.reset();
    } else {
      this.uiSnap.reset();
    }
    this.emitMove(actions, target);
    this.record(t, target);
    if (restingTap && this.tap) this.tap.pos = target;
  }

  /** Clic por permanencia: cuenta solo con el cursor libre (apuntando, sin otro gesto en curso). */
  private stepDwell(actions: Action[], fp: Vec2, t: number): void {
    const tapBusy = this.tap !== null || this.tapRelease !== null || this.pendingSnap !== null;
    const clicked = actions.some((a) => a.type === "leftDown" || a.type === "rightClick" || a.type === "middleClick");
    if (clicked && this.cursor) {
      this.dwell.disarm(this.cursor);
      return;
    }
    if (!this.cfg.dwellClick || this.state !== "pointing" || tapBusy || this.clutching || !this.cursor) {
      // Desarmado, no solo cortado: al terminar el otro gesto el cursor queda quieto y no tiene
      // que hacer clic solo; la permanencia vuelve a contar recién cuando el cursor se mueva.
      this.dwell.reset(this.cursor);
      return;
    }
    const pos = this.dwell.update(this.cursor, t, this.cfg.dwellMs, this.cfg.dwellRadius);
    if (pos) {
      actions.push({ type: "leftDown", x: pos.x, y: pos.y }, { type: "leftUp" });
      this.afterGestureClick(pos, fp, t, 0, false);
    }
  }

  /**
   * Lupa de precisión: abre con el cursor libre y quieto; se cierra con un clic o cuando el cursor
   * deja de estar libre (botón apretado, scroll, otro gesto). Al cerrarse, el desfase se reancla
   * para que el cursor no salte.
   */
  private stepMagnifier(actions: Action[], fp: Vec2, t: number): void {
    this.magStepped = true;
    const tapBusy = this.tap !== null || this.tapRelease !== null || this.pendingSnap !== null;
    const clicked = actions.some((a) => a.type === "leftDown" || a.type === "rightClick" || a.type === "middleClick");
    const free =
      this.cfg.magnifier &&
      !this.cfg.dwellClick &&
      this.state === "pointing" &&
      !this.clutching &&
      this.keySnap.key < 0 &&
      this.cursor !== null;
    if (clicked || !free) {
      const was = this.mag.active;
      this.mag.hold(this.cursor);
      if (was && this.cursor && this.state === "pointing") this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
      return;
    }
    // un toque en curso (pulgar y medio, chasquido) no abre la lupa, pero tampoco la cierra
    if (tapBusy || t < this.settleUntil) return;
    if (this.mag.watch(this.cursor!, fp, t, this.cfg.layout, this.cfg.magnifierLevel)) {
      this.dwell.reset(this.cursor);
    }
  }

  /**
   * Desfase entre la mano y el cursor en este cuadro.
   *  - Sin precisión: el desfase (de un clic o un scroll) se absorbe a medida que la mano se
   *    mueve, nunca solo.
   *  - Con precisión al mover lento: la parte del paso que el cursor no recorre se suma al
   *    desfase, y solo un movimiento rápido lo absorbe; así un ajuste fino lento no se deshace y
   *    un movimiento rápido vuelve a la correspondencia de siempre entre mano y pantalla.
   */
  private applyGain(fp: Vec2, dt: number, absorb = true): void {
    const prev = this.prevFiltered;
    if (!prev) return;
    const moved = this.screenDist(fp, prev);
    let fast = 1;
    if (this.cfg.precisionGain) {
      const g = speedGain(moved / Math.max(dt / 1000, 1e-3));
      fast = (g - PRECISION.minGain) / (1 - PRECISION.minGain);
      if (g < 1) {
        let ox = this.offset.x - (1 - g) * (fp.x - prev.x);
        let oy = this.offset.y - (1 - g) * (fp.y - prev.y);
        const mag = Math.hypot(ox * this.cfg.layout.aspect, oy);
        // en modo apoyado el desfase es la posición del cursor: no tiene tope
        if (mag > PRECISION.maxOffset && this.cfg.pointerMode !== "relative") {
          ox *= PRECISION.maxOffset / mag;
          oy *= PRECISION.maxOffset / mag;
        }
        this.offset = { x: ox, y: oy };
      }
    }
    if (!absorb && !this.cfg.precisionGain) return;
    // en modo apoyado el desfase no se absorbe nunca (la mano no señala un lugar fijo)
    if (this.cfg.pointerMode === "relative") return;
    if (this.offset.x !== 0 || this.offset.y !== 0) {
      const k = Math.exp((-moved * fast) / OFFSET_ABSORB_DISTANCE);
      this.offset = { x: this.offset.x * k, y: this.offset.y * k };
      if (Math.abs(this.offset.x) < 1e-4 && Math.abs(this.offset.y) < 1e-4) {
        this.offset = { x: 0, y: 0 };
      }
    }
  }

  /** Mantiene el cursor quieto en este cuadro (reanclando el desfase para no saltar después). */
  private holdCursor(fp: Vec2, t: number): void {
    if (!this.cursor) this.cursor = this.constrain(fp);
    this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
    this.record(t, this.cursor);
  }

  /** Tras un clic por gesto: cursor asentado y, opcionalmente, pinza bloqueada un momento. */
  private afterGestureClick(pos: Vec2, fp: Vec2, t: number, blockMs: number, needNeutral = true): void {
    this.cursor = pos;
    this.settleUntil = t + this.cfg.releaseSettleMs;
    this.settleMaxUntil = this.settleUntil + SETTLE_EXTRA_MS;
    this.offset = { x: pos.x - fp.x, y: pos.y - fp.y };
    // Solo se bloquea la pinza con el índice (después del chasquido el pulgar queda apoyado
    // junto al índice). Otro chasquido puede llegar enseguida: así funciona el doble clic.
    this.pinchBlockedUntil = Math.max(this.pinchBlockedUntil, t + blockMs);
    this.tapBlockedUntil = Math.max(this.tapBlockedUntil, t + TAP_REARM_MS);
    if (needNeutral) {
      this.armed = false;
      this.neutralCount = 0;
    }
    this.closeCount = 0;
    this.history = [];
  }

  private stepPressed(actions: Action[], fp: Vec2, t: number, dt: number): void {
    const cfg = this.cfg;
    this.openCount = this.press > this.cfg.pinchOpenRatio ? this.openCount + 1 : 0;

    if (this.openCount >= cfg.releaseConfirmFrames) {
      if (this.buttonDown) actions.push({ type: "leftUp" });
      this.deferredPress = null;
      this.buttonDown = false;
      this.state = "pointing";
      this.openCount = 0;
      this.closeCount = 0;
      this.settleUntil = t + cfg.releaseSettleMs;
      this.settleMaxUntil = this.settleUntil + SETTLE_EXTRA_MS;
      if (this.cursor) this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
      this.history = [];
      return;
    }

    if (this.state === "pinching") {
      const from = this.pressFiltered ?? fp;
      if (this.screenDist(fp, from) <= cfg.dragStartMargin) return; // clic: cursor inmóvil
      this.state = "dragging";
      if (this.deferredPress) {
        actions.push({ type: "leftDown", x: this.deferredPress.x, y: this.deferredPress.y });
        this.buttonDown = true;
        this.deferredPress = null;
      }
      if (this.cursor) this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
    } else {
      // arrastre: el desfase queda fijo salvo con la precisión al mover lento
      this.applyGain(fp, dt, false);
    }

    const target = this.constrain({ x: fp.x + this.offset.x, y: fp.y + this.offset.y });
    this.emitMove(actions, target);
  }

  private stepScrolling(actions: Action[], f: HandFeatures, fp: Vec2, t: number, dt: number): void {
    const cfg = this.cfg;
    if (this.notFistCount >= cfg.scrollExitFrames) {
      this.exitScroll(fp, t);
      return;
    }
    if (!f.fist || !this.scrollLast || !this.scrollRest) return; // tolera un frame dudoso

    const palm = this.palmFilter.filter(f.palmCenter.x, f.palmCenter.y, t);
    const L = f.palmLength;
    let dx = ((palm.x - this.scrollLast.x) * f.aspect) / L; // derecha = positivo
    let dy = (palm.y - this.scrollLast.y) / L; // abajo = positivo
    this.scrollLast = palm;
    // zona muerta por frame: el temblor residual no desplaza la página
    if (Math.abs(dx) < SCROLL_DEADBAND_PALMS) dx = 0;
    if (Math.abs(dy) < SCROLL_DEADBAND_PALMS) dy = 0;

    // Bloqueo de eje: el primer desplazamiento claro decide vertical u horizontal.
    if (!this.scrollAxis) {
      const tx = ((palm.x - this.scrollRest.x) * f.aspect) / L;
      const ty = (palm.y - this.scrollRest.y) / L;
      if (Math.hypot(tx, ty) < SCROLL_AXIS_LOCK_PALMS) return;
      this.scrollAxis = cfg.scrollHorizontal && Math.abs(tx) > Math.abs(ty) * 1.3 ? "x" : "y";
      // el recorrido hasta decidir el eje también cuenta
      if (this.scrollAxis === "y") this.accY += this.wheelFromHand(ty);
      else this.accX += this.wheelFromHand(-tx);
    } else if (this.scrollAxis === "y") {
      this.accY += this.wheelFromHand(dy);
    } else {
      this.accX += this.wheelFromHand(-dx);
    }

    // Velocidad para la inercia (EMA)
    const k = 0.35;
    const sec = dt / 1000;
    this.velY = this.velY * (1 - k) + (this.scrollAxis === "y" ? this.wheelFromHand(dy) / sec : 0) * k;
    this.velX = this.velX * (1 - k) + (this.scrollAxis === "x" ? this.wheelFromHand(-dx) / sec : 0) * k;

    this.flushScroll(actions);
  }

  /**
   * Mano → unidades de rueda. Por defecto el contenido sigue a la mano, como arrastrar una página
   * en el celular: subir el puño baja por la página (rueda negativa).
   */
  private wheelFromHand(palmsDown: number): number {
    const units = palmsDown * this.cfg.scrollNotchesPerPalm * 120;
    return this.cfg.scrollInvert ? -units : units;
  }

  private flushScroll(actions: Action[]): void {
    const dy = Math.trunc(this.accY);
    if (dy !== 0) {
      actions.push({ type: "scroll", delta: dy });
      this.accY -= dy;
    }
    const dx = Math.trunc(this.accX);
    if (dx !== 0) {
      actions.push({ type: "hscroll", delta: dx });
      this.accX -= dx;
    }
  }

  private exitScroll(fp: Vec2, t: number): void {
    const cfg = this.cfg;
    const palmsPerSec = Math.hypot(this.velX, this.velY) / (cfg.scrollNotchesPerPalm * 120);
    this.inertia =
      cfg.scrollInertia && palmsPerSec > INERTIA_MIN_PALMS_PER_SEC ? { vy: this.velY, vx: this.velX } : null;
    this.state = "pointing";
    this.scrollRest = null;
    this.scrollLast = null;
    this.scrollAxis = null;
    this.accX = this.accY = 0;
    // Abrir el puño no debe producir clics: exigimos mano neutra y un breve bloqueo.
    this.armed = false;
    this.neutralCount = 0;
    this.closeCount = 0;
    this.pinchBlockedUntil = t + cfg.postScrollPinchBlockMs;
    this.settleUntil = t + cfg.releaseSettleMs;
    this.settleMaxUntil = this.settleUntil + SETTLE_EXTRA_MS;
    if (this.cursor) this.offset = { x: this.cursor.x - fp.x, y: this.cursor.y - fp.y };
    this.history = [];
    this.palmFilter.reset();
  }

  private emitInertia(actions: Action[], dt: number): void {
    if (!this.inertia) return;
    const sec = dt / 1000;
    this.accY += this.inertia.vy * sec;
    this.accX += this.inertia.vx * sec;
    const decay = Math.exp(-dt / INERTIA_TAU_MS);
    this.inertia.vy *= decay;
    this.inertia.vx *= decay;
    this.flushScroll(actions);
    if (Math.hypot(this.inertia.vx, this.inertia.vy) < INERTIA_STOP_UNITS_PER_SEC) {
      this.inertia = null;
      this.accX = this.accY = 0;
    }
  }

  // ───────────────────────────── utilidades ─────────────────────────────

  private median(hist: number[], v: number): number {
    hist.push(v);
    if (hist.length > 3) hist.shift();
    const s = [...hist].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }

  /**
   * Punto de apuntado = nudillo del índice + tipWeight · (punta − nudillo). Cuando pulgar e
   * índice se acercan, el vector del dedo se congela: curvar el índice para la pinza no mueve
   * el cursor; solo lo mueve la mano.
   */
  private stablePointer(f: HandFeatures, ratio: number): Vec2 {
    const w = Math.min(Math.max(this.cfg.tipWeight, 0), 1);
    const near =
      ratio < this.cfg.pinchApproachRatio ||
      this.buttonDown ||
      f.middlePinchRatio < this.cfg.pinchApproachRatio ||
      f.curl.index > 0.55;
    if (near && this.heldIndexVec) {
      // mantener
    } else if (!this.heldIndexVec) {
      this.heldIndexVec = f.indexVec;
    } else {
      const k = 0.25;
      this.heldIndexVec = {
        x: this.heldIndexVec.x + (f.indexVec.x - this.heldIndexVec.x) * k,
        y: this.heldIndexVec.y + (f.indexVec.y - this.heldIndexVec.y) * k,
      };
    }
    const v = this.heldIndexVec;
    return { x: f.indexMcp.x + v.x * w, y: f.indexMcp.y + v.y * w };
  }

  private constrain(p: Vec2): Vec2 {
    return constrainToScreens(p, this.cfg.layout, this.cfg.monitorMode);
  }

  private releaseAndReset(actions: Action[]): void {
    // perilla de volumen agarrada: se suelta (no queda nada apretado)
    this.knob.cancel();
    if (this.buttonDown) {
      actions.push({ type: "leftUp" });
      this.buttonDown = false;
    }
    this.armed = false;
    this.neutralCount = 0;
    this.closeCount = 0;
    this.openCount = 0;
    this.rightLatched = false;
    this.rightOpenCount = 0;
    this.ratioHist = [];
    this.middleHist = [];
    this.ringHist = [];
    this.press = 1;
    this.pressOnset = 1;
    this.tap = null;
    this.tapRelease = null;
    this.pendingSnap = null;
    this.snapPrime = null;
    this.deferredPress = null;
    this.tapArmed = false;
    this.tapArmCount = 0;
    this.lastTapFinger = null;
    this.ringHeld = false;
    this.tapBlockedUntil = 0;
    this.suspendUntil = 0;
    this.swipe.reset();
    this.dwell.reset(this.cursor);
    this.mag.close(null);
    this.fistCount = 0;
    this.notFistCount = 0;
    this.fistBlocked = false;
    this.scrollRest = null;
    this.scrollLast = null;
    this.scrollAxis = null;
    this.accX = this.accY = this.velX = this.velY = 0;
    this.inertia = null;
    this.offset = { x: 0, y: 0 };
    this.relAnchor = true;
    this.clutchCount = 0;
    this.clutching = false;
    this.approach = 0;
    this.prevFiltered = null;
    this.pressFiltered = null;
    this.history = [];
    this.heldIndexVec = null;
    this.settleUntil = 0;
    this.settleMaxUntil = 0;
    this.pinchBlockedUntil = 0;
    this.lastT = null;
    this.filter.reset();
    this.palmFilter.reset();
    if (this.state === "pinching" || this.state === "dragging" || this.state === "scrolling") {
      this.state = "pointing";
    }
  }

  private emitMove(actions: Action[], target: Vec2): void {
    const c = this.cursor;
    if (!c || Math.abs(c.x - target.x) > MOVE_EPSILON || Math.abs(c.y - target.y) > MOVE_EPSILON) {
      actions.push({ type: "move", x: target.x, y: target.y });
    }
    this.cursor = target;
  }

  private record(t: number, p: Vec2): void {
    this.history.push({ t, x: p.x, y: p.y, press: this.pressOnset });
    const cutoff = t - HISTORY_MS;
    while (this.history.length && this.history[0].t < cutoff) this.history.shift();
  }

  private positionAt(target: number): Vec2 | null {
    const h = this.history;
    if (!h.length) return null;
    let best = h[h.length - 1];
    for (const e of h) {
      if (Math.abs(e.t - target) < Math.abs(best.t - target)) best = e;
    }
    return { x: best.x, y: best.y };
  }

  /**
   * Posición del cursor justo antes de que los dedos empezaran a cerrarse (pulgar e índice en la
   * pinza, pulgar bajando en el gatillo). Si ya estaban cerca, usa la de hace `pressLookbackMs`.
   */
  private stablePressPosition(t: number): Vec2 | null {
    const h = this.history;
    if (!h.length) return null;
    // A 13–15 fps, entre el primer cuadro del gesto y la pulsación hay ~5 (inicio, demora de la
    // mediana, dos de confirmación y el actual, que aún no está en el historial): 220 ms no
    // alcanzan para volver al cuadro anterior al gesto. Al menos 6 cuadros, sin pasar del historial.
    const minT = t - Math.min(Math.max(this.cfg.pressMaxLookbackMs, 6 * this.frameMs), HISTORY_MS);
    const approach = this.cfg.pinchApproachRatio;
    for (let i = h.length - 1; i >= 0; i--) {
      if (h[i].t < minT) break;
      if (h[i].press >= approach) return { x: h[i].x, y: h[i].y };
    }
    return this.positionAt(t - this.pressLookback());
  }

  /** Retroceso fijo (dedos ya cerca, toques con medio y anular): al menos dos cuadros. */
  private pressLookback(): number {
    return Math.max(this.cfg.pressLookbackMs, 2 * this.frameMs);
  }

  private screenDist(a: Vec2, b: Vec2): number {
    return Math.hypot((a.x - b.x) * this.cfg.layout.aspect, a.y - b.y);
  }

  /** Para el cursor visible: qué tan cerca está el clic, con los mismos umbrales que lo deciden. */
  private clickApproach(middleRatio: number, ringRatio: number): number {
    const cfg = this.cfg;
    const ramp = (v: number, far: number, close: number) => Math.min(Math.max((far - v) / Math.max(far - close, 1e-6), 0), 1);
    let a = 0;
    if (this.armed) a = ramp(this.press, cfg.pinchApproachRatio, cfg.pinchCloseRatio);
    const taps = cfg.middleClick || cfg.clickMode !== "pinch" ? middleRatio : Infinity;
    const right = cfg.rightClick ? ringRatio : Infinity;
    if (this.tapArmed) a = Math.max(a, ramp(Math.min(taps, right), cfg.pinchApproachRatio, cfg.pinchCloseRatio));
    return a;
  }

  private output(actions: Action[], f: HandFeatures | null, pointer?: Vec2, ratio?: number): EngineOutput {
    // con la mano a la vista, si la lupa no se atendió es que otro gesto tomó el cursor (dos manos,
    // perilla, deslizar): se cierra. Un cuadro sin mano (dentro del margen de pérdida) no la cierra.
    if (this.mag.active && (!this.enabled || (f && !this.magStepped))) {
      this.mag.close(this.cursor);
      if (this.cursor && this.prevFiltered) this.offset = { x: this.cursor.x - this.prevFiltered.x, y: this.cursor.y - this.prevFiltered.y };
    }
    return {
      actions,
      state: this.state,
      cursor: this.cursor,
      pointer: pointer ?? (f ? f.pointer : null),
      pinchRatio: ratio ?? (f ? f.pinchRatio : null),
      armed: this.armed,
      // el anillo alrededor del cursor también muestra el desbloqueo de la perilla
      // el anillo muestra también cuánto falta para la lupa
      // (solo la segunda mitad: cada pausa corta del cursor no tiene que dibujar el anillo)
      dwell: this.knob.phase === "arming" ? this.knob.progress : Math.max(this.dwell.progress, Math.max(0, (this.mag.progress - 0.4) / 0.6)),
      magnifier: this.mag.view,
      approach: !f || !this.enabled ? 0 : this.buttonDown ? 1 : this.state === "pointing" ? this.approach : 0,
    };
  }
}
