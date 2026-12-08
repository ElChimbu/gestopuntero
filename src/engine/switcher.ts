import type { HandFeatures } from "./features";
import type { Action } from "./types";

/**
 * Cambiar de ventana sin apuntar (Alt + Tab) con la pose «llamame» 🤙:
 *  - sostenerla abre el selector de Windows (Alt apretado + Tab: queda marcada la ventana anterior);
 *  - con el meñique estirado, bajar el pulgar contra los dedos («detonar») pasa a la ventana
 *    siguiente (Tab), de a una por toque;
 *  - soltar la pose (abrir la mano) elige la marcada; cerrar el puño cancela (Esc).
 * Mostrarla y soltarla enseguida es un Alt + Tab común: vuelve a la ventana anterior.
 *
 * Lo maneja el worker y no el motor de una mano: mientras una mano sostiene 🤙, la otra sigue
 * moviendo el puntero (y puede hacer clic en una miniatura del selector).
 *
 * Alt queda apretado como un botón en un arrastre: el worker lo cancela si se pierde la mano o se
 * pausa, y el ejecutor nativo también (perro guardián, mouse físico, cierre).
 */

/** cuadros con la pose para abrir (a 14 fps, ~140 ms) */
export const ENTER_FRAMES = 2;
/** cuadros sin la pose para cerrar (un cuadro raro no elige nada) */
export const EXIT_FRAMES = 2;
/** pulgar «adentro» (toque): distancia de la punta al costado del índice, en palmas */
export const THUMB_IN = 0.45;
/** pulgar «afuera» otra vez (histéresis: el próximo toque pide levantarlo) */
export const THUMB_OUT = 0.65;
/** sin ver la mano que sostiene el selector este tiempo, se cancela */
export const LOST_MS = 400;
/** abierto sin toques y sin otra mano a la vista este tiempo: se cancela solo */
export const IDLE_CANCEL_MS = 10000;
/** distancia máxima para seguir a la mano que sostiene el selector (en altos de imagen) */
const FOLLOW_DIST = 0.3;

export interface SwitcherOutput {
  actions: Action[];
  /** mano (índice en `hands`) que sostiene o está abriendo el selector, o −1 */
  holder: number;
}

export class WindowSwitcher {
  active = false;
  private enter = 0;
  private exit = 0;
  private sawFist = false;
  private thumbDown = false;
  private anchor = { x: 0, y: 0 };
  private lastSeenT = 0;
  private lastPressT = 0;
  /** después de cerrar, la pose tiene que soltarse antes de volver a abrir */
  private needRelease = false;

  /**
   * @param hands características de todas las manos a la vista
   * @param allowed qué manos pueden abrir o sostener el selector (por ejemplo, ninguna mientras se sostiene la «T»)
   * @param canOpen falso con un botón apretado u otro gesto en curso en la mano que controla
   */
  update(hands: HandFeatures[], t: number, allowed: (i: number) => boolean, canOpen: boolean): SwitcherOutput {
    if (!this.active) {
      const i = hands.findIndex((f, k) => allowed(k) && f.callPose);
      if (i < 0) {
        this.enter = 0;
        if (!hands.some((f, k) => allowed(k) && f.pinkyPose)) this.needRelease = false;
        return { actions: [], holder: -1 };
      }
      if (this.needRelease || !canOpen) {
        this.enter = 0;
        return { actions: [], holder: -1 };
      }
      if (++this.enter < ENTER_FRAMES) return { actions: [], holder: -1 };
      this.active = true;
      this.enter = 0;
      this.exit = 0;
      this.sawFist = false;
      this.thumbDown = false;
      this.anchor = WindowSwitcher.pos(hands[i]);
      this.lastSeenT = t;
      this.lastPressT = t;
      return { actions: [{ type: "switcherOpen" }], holder: i };
    }

    const h = this.follow(hands, allowed);
    if (h < 0) {
      if (t - this.lastSeenT > LOST_MS) return { actions: this.close(false), holder: -1 };
      return { actions: [], holder: -1 };
    }
    const f = hands[h];
    this.anchor = WindowSwitcher.pos(f);
    this.lastSeenT = t;

    if (f.pinkyPose) {
      this.exit = 0;
      this.sawFist = false;
      const out: Action[] = [];
      if (!this.thumbDown && f.triggerRatio < THUMB_IN) {
        this.thumbDown = true;
        this.lastPressT = t;
        out.push({ type: "switcherStep", dir: "next" });
      } else if (this.thumbDown && f.triggerRatio > THUMB_OUT) {
        this.thumbDown = false;
      }
      if (!out.length && hands.length < 2 && t - this.lastPressT > IDLE_CANCEL_MS) {
        return { actions: this.close(false), holder: h };
      }
      return { actions: out, holder: h };
    }

    if (f.fist) this.sawFist = true;
    if (++this.exit < EXIT_FRAMES) return { actions: [], holder: h };
    return { actions: this.close(!this.sawFist), holder: h };
  }

  /**
   * Elige y suelta Alt si estaba abierto: la otra mano hizo clic en una miniatura (Windows ya
   * cambió a esa ventana). La pose tiene que soltarse antes de volver a abrir.
   */
  commit(): Action[] {
    return this.active ? this.close(true) : [];
  }

  /** Cancela si estaba abierto (mano perdida, pausa, opción apagada). */
  cancel(): Action[] {
    return this.active ? this.close(false) : [];
  }

  /** posición de la palma corrigiendo el aspecto */
  private static pos(f: HandFeatures) {
    return { x: f.palmCenter.x * f.aspect, y: f.palmCenter.y };
  }

  private follow(hands: HandFeatures[], allowed: (i: number) => boolean): number {
    let best = -1;
    let bestD = FOLLOW_DIST;
    hands.forEach((f, i) => {
      if (!allowed(i)) return;
      const p = WindowSwitcher.pos(f);
      const d = Math.hypot(p.x - this.anchor.x, p.y - this.anchor.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  private close(accept: boolean): Action[] {
    this.active = false;
    this.exit = 0;
    this.enter = 0;
    this.thumbDown = false;
    this.needRelease = true;
    return [{ type: "switcherClose", accept }];
  }
}
