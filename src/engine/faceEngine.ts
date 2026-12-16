// Motor del modo cara (puro, sin MediaPipe ni DOM): la cabeza mueve el cursor y las expresiones
// hacen los clics. Emite las mismas acciones que el motor de manos, así el ejecutor nativo, el perro
// guardián y la prioridad del mouse físico valen igual.
//
//  - Sonrisa sostenida → clic (en el punto de antes de sonreír: sonreír mueve un poco la cara).
//  - Cejas arriba → clic derecho.
//  - Boca abierta sostenida → apretar y arrastrar; cerrarla suelta.
//  - Beso (labios fruncidos) → scroll: bajar o subir la cabeza; relajar termina.
//  - Ojos cerrados ~2 s → pausar / reactivar (ver `EyesToggle`, corre también en pausa).
//
// Nunca queda un botón apretado: perder la cara, pausar o desactivar el arrastre lo suelta.

import { mapToUnit } from "./features";
import { OneEuro2D, smoothingToFilter } from "./filters";
import { constrainToScreens, targetRect } from "./screens";
import type { FaceExpr, FaceReading } from "./faceExpr";
import type { Action, CalibrationRect, EngineState, MonitorMode, ScreenLayout, Vec2 } from "./types";
import { SINGLE_SCREEN } from "./types";

/** umbral de una expresión: se dispara al pasar `on` y se rearma al bajar de `off` */
export interface FaceThreshold {
  on: number;
  off: number;
}

export interface FaceThresholds {
  smile: FaceThreshold;
  brows: FaceThreshold;
  jawOpen: FaceThreshold;
  pucker: FaceThreshold;
  /** los dos ojos cerrados (pausa) */
  eyes: FaceThreshold;
}

/** Umbrales sin calibrar (con las muestras de la prueba del modo cara, 0.5.3). */
export const DEFAULT_FACE_THRESHOLDS: FaceThresholds = {
  smile: { on: 0.6, off: 0.35 },
  brows: { on: 0.4, off: 0.22 },
  jawOpen: { on: 0.45, off: 0.25 },
  pucker: { on: 0.6, off: 0.35 },
  eyes: { on: 0.5, off: 0.3 },
};

/** Área del puntero de la cabeza sin calibrar: unos ±20° de giro y ±12° de inclinación. */
export const DEFAULT_FACE_RECT: CalibrationRect = { left: 0.3, right: 0.7, top: 0.38, bottom: 0.62 };

export type FaceGesture = "click" | "right" | "drag" | "scroll";

export interface FaceEngineConfig {
  /** área del puntero de la cabeza que cubre la pantalla (calibración de alcance) */
  rect: CalibrationRect;
  /** 0 = directo, 1 = muy suave */
  smoothing: number;
  layout: ScreenLayout;
  monitorMode: MonitorMode;
  thresholds: FaceThresholds;
  click: boolean;
  rightClick: boolean;
  drag: boolean;
  scroll: boolean;
  /** muescas por segundo con la cabeza a todo el alto del área */
  scrollSpeed: number;
  scrollInvert: boolean;
}

export const DEFAULT_FACE_CONFIG: FaceEngineConfig = {
  rect: DEFAULT_FACE_RECT,
  smoothing: 0.6,
  layout: SINGLE_SCREEN,
  monitorMode: "all",
  thresholds: DEFAULT_FACE_THRESHOLDS,
  click: true,
  rightClick: true,
  drag: true,
  scroll: true,
  scrollSpeed: 20,
  scrollInvert: false,
};

/** cuánto hay que sostener cada gesto para que cuente */
export const HOLD_MS: Record<FaceGesture, number> = { click: 200, right: 250, drag: 350, scroll: 250 };
/** sin cara este tiempo = cara perdida (se suelta todo) */
export const LOST_MS = 250;
/** scroll: zona muerta alrededor de donde empezó, en altos del área */
const SCROLL_DEAD = 0.08;
/** hablar: la boca que se abre y se cierra seguido anula los gestos de boca un momento */
const TALK_LEVEL = 0.22;
const TALK_WINDOW_MS = 1500;
const TALK_EDGES = 2;
const TALK_HOLD_MS = 900;
/**
 * una expresión a medio camino congela el cursor como mucho esto: si no llega al gesto, era la cara
 * en reposo (o un gesto a medias) y el cursor vuelve a seguir la cabeza
 */
export const RISE_MAX_MS = 700;

const GESTURE_EXPR: Record<FaceGesture, keyof FaceExpr> = {
  click: "smile",
  right: "brows",
  drag: "jawOpen",
  scroll: "pucker",
};
const THRESHOLD_OF: Record<FaceGesture, keyof FaceThresholds> = {
  click: "smile",
  right: "brows",
  drag: "jawOpen",
  scroll: "pucker",
};
/** si dos pasan a la vez, gana el primero (abrir la boca al reírse no es un clic) */
const PRIORITY: FaceGesture[] = ["drag", "scroll", "click", "right"];

export interface FaceOutput {
  actions: Action[];
  state: EngineState;
  cursor: Vec2 | null;
  /** gesto que se está sosteniendo y cuánto falta (para la vista y el halo) */
  holding: { gesture: FaceGesture; progress: number } | null;
}

type Phase =
  | { kind: "free" }
  | { kind: "candidate"; gesture: FaceGesture; since: number; pos: Vec2 }
  | { kind: "dragging" }
  | { kind: "scrolling"; refY: number; acc: number; lastT: number }
  /** después de un clic: esperar a que la expresión baje antes del siguiente */
  | { kind: "rearm"; gesture: FaceGesture; at: number };

export class FaceEngine {
  private cfg: FaceEngineConfig = { ...DEFAULT_FACE_CONFIG };
  private enabled = false;
  private filter: OneEuro2D;
  private cursor: Vec2 | null = null;
  private phase: Phase = { kind: "free" };
  private buttonDown = false;
  private lastSeen = -Infinity;
  private lost = true;
  private jawUp = false;
  private talkEdges: number[] = [];
  private talkingUntil = -Infinity;
  /** desde cuándo hay una expresión a medio camino (null = ninguna) */
  private risingSince: number | null = null;

  constructor(cfg: Partial<FaceEngineConfig> = {}) {
    this.cfg = { ...DEFAULT_FACE_CONFIG, ...cfg };
    const f = smoothingToFilter(this.cfg.smoothing);
    this.filter = new OneEuro2D(f.minCutoff, f.beta);
  }

  get config(): FaceEngineConfig {
    return this.cfg;
  }

  get isButtonDown(): boolean {
    return this.buttonDown;
  }

  /** Cambia la configuración. Apagar el arrastre o el scroll en pleno gesto lo termina. */
  setConfig(partial: Partial<FaceEngineConfig>): Action[] {
    this.cfg = { ...this.cfg, ...partial, thresholds: { ...this.cfg.thresholds, ...partial.thresholds } };
    if (partial.smoothing !== undefined) {
      const f = smoothingToFilter(this.cfg.smoothing);
      this.filter.configure(f.minCutoff, f.beta);
    }
    const out: Action[] = [];
    if ((this.phase.kind === "dragging" && !this.cfg.drag) || (this.phase.kind === "scrolling" && !this.cfg.scroll)) {
      this.release(out);
    }
    return out;
  }

  setEnabled(on: boolean): Action[] {
    const out: Action[] = [];
    if (!on) this.release(out);
    this.enabled = on;
    this.filter.reset();
    return out;
  }

  /** Suelta todo (cámara perdida, pausa, worker reiniciado). */
  forceRelease(): Action[] {
    const out: Action[] = [];
    this.release(out);
    return out;
  }

  private release(out: Action[]) {
    if (this.buttonDown) out.push({ type: "leftUp" });
    this.buttonDown = false;
    this.phase = { kind: "free" };
  }

  update(r: FaceReading | null, t: number): FaceOutput {
    const actions: Action[] = [];
    const p = r?.pointer ?? null;
    if (!r || !p) {
      if (t - this.lastSeen > LOST_MS && !this.lost) {
        this.lost = true;
        this.release(actions);
        this.filter.reset();
      }
      return { actions, state: this.enabled ? "searching" : "paused", cursor: this.cursor, holding: null };
    }
    this.lastSeen = t;
    this.lost = false;
    this.trackTalking(r.expr.jawOpen, t);

    // cursor (filtrado, dentro de las pantallas)
    const unit = mapToUnit(p, this.cfg.rect);
    const ux = Math.min(Math.max(unit.x, -0.05), 1.05);
    const uy = Math.min(Math.max(unit.y, -0.05), 1.05);
    const tr = targetRect(this.cfg.layout, this.cfg.monitorMode);
    const fp = this.filter.filter(tr.x + ux * tr.w, tr.y + uy * tr.h, t);
    const target = constrainToScreens(fp, this.cfg.layout, this.cfg.monitorMode);

    if (!this.enabled) {
      this.cursor = target;
      return { actions, state: "paused", cursor: target, holding: null };
    }

    const th = this.cfg.thresholds;
    const level = (g: FaceGesture) => r.expr[GESTURE_EXPR[g]];
    const thr = (g: FaceGesture) => th[THRESHOLD_OF[g]];
    const allowed = (g: FaceGesture) =>
      (g === "click" && this.cfg.click) ||
      (g === "right" && this.cfg.rightClick) ||
      (g === "drag" && this.cfg.drag) ||
      (g === "scroll" && this.cfg.scroll);
    const talking = t < this.talkingUntil;
    const mouth = (g: FaceGesture) => g === "drag" || g === "scroll";
    // Alguna expresión empezó a subir: el cursor se queda quieto (gesticular mueve la cara). Así el
    // clic cae en el último punto libre, el de antes del gesto.
    // Hablando, la boca no congela (no puede ser arrastre ni scroll). Y si la expresión se queda a
    // medio camino más de RISE_MAX_MS, no era un gesto: el cursor sigue.
    const halfway = PRIORITY.some((g) => allowed(g) && level(g) > thr(g).off && !(mouth(g) && talking));
    if (!halfway) this.risingSince = null;
    else this.risingSince ??= t;
    const rising = halfway && t - (this.risingSince ?? t) <= RISE_MAX_MS;

    let holding: FaceOutput["holding"] = null;
    let freeze = false;
    const ph = this.phase;

    if (ph.kind === "free") {
      const g = PRIORITY.find((x) => allowed(x) && level(x) >= thr(x).on && !(mouth(x) && talking));
      if (g) {
        this.phase = { kind: "candidate", gesture: g, since: t, pos: this.cursor ?? target };
        freeze = true;
      } else {
        freeze = rising;
      }
    } else if (ph.kind === "candidate") {
      const g = ph.gesture;
      if (!allowed(g) || level(g) < thr(g).off || (mouth(g) && talking)) {
        this.phase = { kind: "free" };
        freeze = rising;
      } else {
        freeze = true;
        const held = t - ph.since;
        holding = { gesture: g, progress: Math.min(held / HOLD_MS[g], 1) };
        if (held >= HOLD_MS[g]) {
          if (g === "click") {
            actions.push({ type: "leftDown", x: ph.pos.x, y: ph.pos.y }, { type: "leftUp" });
            this.phase = { kind: "rearm", gesture: g, at: t };
          } else if (g === "right") {
            actions.push({ type: "rightClick", x: ph.pos.x, y: ph.pos.y });
            this.phase = { kind: "rearm", gesture: g, at: t };
          } else if (g === "drag") {
            actions.push({ type: "leftDown", x: ph.pos.x, y: ph.pos.y });
            this.buttonDown = true;
            this.cursor = ph.pos;
            this.phase = { kind: "dragging" };
            freeze = false;
          } else {
            this.phase = { kind: "scrolling", refY: unit.y, acc: 0, lastT: t };
          }
          holding = null;
        }
      }
    } else if (ph.kind === "rearm") {
      // quieto un momento después del clic (soltar la sonrisa mueve la cara); si la expresión no
      // baja, el cursor vuelve a seguir la cabeza igual, pero no hay otro clic hasta relajar
      freeze = t - ph.at <= RISE_MAX_MS;
      if (level(ph.gesture) < thr(ph.gesture).off) {
        this.phase = { kind: "free" };
        freeze = rising;
      }
    } else if (ph.kind === "dragging") {
      if (level("drag") < thr("drag").off) {
        actions.push({ type: "leftUp" });
        this.buttonDown = false;
        this.phase = { kind: "free" };
      }
    } else if (ph.kind === "scrolling") {
      freeze = true;
      if (level("scroll") < thr("scroll").off) {
        this.phase = { kind: "free" };
      } else {
        const off = unit.y - ph.refY;
        const mag = Math.max(Math.abs(off) - SCROLL_DEAD, 0);
        const dt = Math.min(t - ph.lastT, 200) / 1000;
        ph.lastT = t;
        // cabeza abajo = bajar la página (rueda negativa)
        const dir = (off > 0 ? -1 : 1) * (this.cfg.scrollInvert ? -1 : 1);
        ph.acc += dir * mag * this.cfg.scrollSpeed * dt;
        const notches = Math.trunc(ph.acc);
        if (notches !== 0) {
          ph.acc -= notches;
          actions.push({ type: "scroll", delta: notches * 120 });
        }
      }
    }

    if (!freeze) {
      if (!this.cursor || Math.abs(target.x - this.cursor.x) > 1e-4 || Math.abs(target.y - this.cursor.y) > 1e-4) {
        actions.push({ type: "move", x: target.x, y: target.y });
      }
      this.cursor = target;
    }

    const state: EngineState =
      this.phase.kind === "dragging" ? "dragging" : this.phase.kind === "scrolling" ? "scrolling" : "pointing";
    return { actions, state, cursor: this.cursor, holding };
  }

  private trackTalking(jaw: number, t: number) {
    const up = jaw > TALK_LEVEL;
    if (up && !this.jawUp) {
      this.talkEdges.push(t);
      while (this.talkEdges.length && this.talkEdges[0] < t - TALK_WINDOW_MS) this.talkEdges.shift();
      if (this.talkEdges.length >= TALK_EDGES) this.talkingUntil = t + TALK_HOLD_MS;
    }
    this.jawUp = up;
  }
}

/** Ojos cerrados ~2 s: pausa o reactiva el control (corre también en pausa). */
export const EYES_HOLD_MS = 2000;

export class EyesToggle {
  private since: number | null = null;
  private armed = true;

  /** @returns avance (0..1) y si se cumplió en este cuadro */
  update(expr: FaceExpr | null, th: FaceThreshold, t: number): { progress: number; toggle: boolean } {
    if (!expr) {
      this.since = null;
      return { progress: 0, toggle: false };
    }
    const closed = expr.blinkL >= th.on && expr.blinkR >= th.on;
    const open = expr.blinkL < th.off && expr.blinkR < th.off;
    if (open) this.armed = true;
    if (!closed || !this.armed) {
      this.since = null;
      return { progress: 0, toggle: false };
    }
    this.since ??= t;
    const progress = Math.min((t - this.since) / EYES_HOLD_MS, 1);
    if (progress >= 1) {
      this.armed = false;
      this.since = null;
      return { progress: 1, toggle: true };
    }
    return { progress, toggle: false };
  }

  reset() {
    this.since = null;
    this.armed = true;
  }
}
