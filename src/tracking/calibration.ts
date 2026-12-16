// Calibración por dos esquinas: el usuario lleva el índice a la esquina superior izquierda y a la
// inferior derecha de su alcance cómodo y se queda quieto ~1,2 s en cada una. Sin efectos: el
// pipeline le pasa cada cuadro y guarda el resultado.

import { rectFromCorners } from "../engine/features";
import type { CalibrationRect, Vec2 } from "../engine/types";
import { PROFILE_NAMES, type ProfileId } from "./profiles";

export type CalibrationPhase = "idle" | "corner1" | "corner2" | "done" | "error";

export const DWELL_MS = 1200;
export const DWELL_RADIUS = 0.018;
/** con la cabeza: ~1,5° de giro (sostener la cabeza quieta cuesta más que la mano) */
export const FACE_DWELL_RADIUS = 0.03;
const MIN_RECT_W = 0.08;
const MIN_RECT_H = 0.06;
/** la segunda esquina tiene que estar al menos a esta distancia de la primera */
const MIN_CORNER_DIST = 0.1;

export interface CalibrationView {
  calibTarget: ProfileId;
  calibPhase: CalibrationPhase;
  calibProgress: number;
  calibMessage: string;
}

export interface CalibrationResult {
  target: ProfileId;
  rect: CalibrationRect;
  /** mediana del tamaño de la palma durante la calibración (para el perfil automático) */
  palm: number | null;
}

export class CornerCalibrator {
  private target: ProfileId = "desk";
  private phase: CalibrationPhase = "idle";
  private progress = 0;
  private message = "";
  private dwell: { t: number; p: Vec2 }[] = [];
  private corner1: Vec2 | null = null;
  private palms: number[] = [];
  /** con la cara: se apunta girando la cabeza (la nariz) en lugar del índice */
  private face = false;

  get forFace(): boolean {
    return this.face;
  }

  get active(): boolean {
    return this.phase === "corner1" || this.phase === "corner2";
  }

  view(): CalibrationView {
    return { calibTarget: this.target, calibPhase: this.phase, calibProgress: this.progress, calibMessage: this.message };
  }

  start(target: ProfileId, face = false): void {
    this.target = target;
    this.face = face;
    this.dwell = [];
    this.corner1 = null;
    this.palms = [];
    this.phase = "corner1";
    this.progress = 0;
    if (face) {
      this.message =
        "Sentado como vas a usar la PC, girá la cabeza para apuntar con la nariz a la esquina SUPERIOR IZQUIERDA de la pantalla y quedate quieto.";
      return;
    }
    this.message = `Perfil ${PROFILE_NAMES[target]}: ${
      target === "sofa" ? "sentado donde vas a usarlo, " : "con el codo apoyado, "
    }llevá el índice a la esquina SUPERIOR IZQUIERDA de tu alcance cómodo y quedate quieto.`;
  }

  cancel(): void {
    this.dwell = [];
    this.corner1 = null;
    this.phase = "idle";
    this.progress = 0;
    this.message = "";
  }

  /**
   * Un cuadro del motor. `p` es la punta del índice (null sin mano) y `palm` el tamaño de la
   * palma. Devuelve el resultado cuando se marcó la segunda esquina.
   */
  frame(p: Vec2 | null, palm: number | null, t: number): CalibrationResult | null {
    if (!this.active) return null;
    if (palm !== null) this.palms.push(palm);
    if (!p || (this.phase === "corner2" && this.corner1 && dist(p, this.corner1) < MIN_CORNER_DIST)) {
      this.dwell = [];
      this.progress = 0;
      return null;
    }
    this.dwell.push({ t, p });
    // conservar solo la racha quieta más reciente
    let i = this.dwell.length - 1;
    const radius = this.face ? FACE_DWELL_RADIUS : DWELL_RADIUS;
    while (i > 0 && dist(this.dwell[i - 1].p, p) <= radius) i--;
    this.dwell = this.dwell.slice(i);
    const span = t - this.dwell[0].t;
    this.progress = Math.round(Math.min(span / DWELL_MS, 1) * 20) / 20;
    if (span < DWELL_MS) return null;
    const avg = this.dwell.reduce((a, d) => ({ x: a.x + d.p.x, y: a.y + d.p.y }), { x: 0, y: 0 });
    return this.capture({ x: avg.x / this.dwell.length, y: avg.y / this.dwell.length });
  }

  /** Marca la esquina en `p` sin esperar (barra espaciadora o botón). */
  capture(p: Vec2): CalibrationResult | null {
    this.dwell = [];
    if (this.phase === "corner1") {
      this.corner1 = p;
      this.phase = "corner2";
      this.progress = 0;
      this.message = this.face
        ? "Bien. Ahora apuntá con la nariz a la esquina INFERIOR DERECHA de la pantalla y quedate quieto."
        : "Bien. Ahora llevá el índice a la esquina INFERIOR DERECHA de tu alcance cómodo y quedate quieto.";
      return null;
    }
    if (this.phase !== "corner2" || !this.corner1) return null;
    const rect = rectFromCorners(this.corner1, p);
    if (rect.right - rect.left < MIN_RECT_W || rect.bottom - rect.top < MIN_RECT_H) {
      this.corner1 = null;
      this.phase = "corner1";
      this.progress = 0;
      this.message = this.face
        ? "Las esquinas quedaron muy cerca. Probemos de nuevo: esquina SUPERIOR IZQUIERDA, girando un poco más la cabeza."
        : "Las esquinas quedaron muy cerca. Probemos de nuevo: esquina SUPERIOR IZQUIERDA, con un recorrido más amplio.";
      return null;
    }
    const palms = [...this.palms].sort((a, b) => a - b);
    this.phase = "done";
    this.progress = 1;
    this.message = this.face
      ? "Listo: la cabeza ya cubre toda la pantalla. Ya podés activar el control."
      : `Perfil ${PROFILE_NAMES[this.target]} guardado para esta cámara. Ya podés activar el control.`;
    return { target: this.target, rect, palm: palms.length ? palms[Math.floor(palms.length / 2)] : null };
  }
}

function dist(a: Vec2, b: Vec2) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
