import type { HandFeatures } from "./features";
import type { Action } from "./types";

/**
 * Cambiar de ventana sin apuntar (Alt + Tab) con la pose «llamame» 🤙:
 *  - sostenerla abre el selector de Windows (Alt apretado + Tab: queda marcada la ventana anterior);
 *  - mover la mano de costado avanza o retrocede de a una ventana por cada `STEP_PALMS` palmas;
 *  - soltar la pose (abrir la mano) elige la marcada; cerrar el puño cancela (Esc).
 * Mostrarla y soltarla enseguida es un Alt + Tab común: vuelve a la ventana anterior.
 *
 * Mientras está abierto, Alt queda apretado como un botón en un arrastre: el motor lo cancela si se
 * pierde la mano o se pausa, y el ejecutor nativo también (perro guardián, mouse físico, cierre).
 */

/** cuadros con la pose para abrir (a 14 fps, ~140 ms) */
export const ENTER_FRAMES = 2;
/** cuadros sin la pose para cerrar (un cuadro raro no elige nada) */
export const EXIT_FRAMES = 2;
/** desplazamiento de la mano por ventana, en largos de palma */
export const STEP_PALMS = 0.5;
/** histéresis: hace falta pasar este tanto de un paso más allá del actual para cambiar */
const STEP_HYST = 0.75;
/** pasos como mucho por cuadro (un salto del seguimiento no recorre toda la lista) */
const MAX_STEPS_PER_FRAME = 2;
/** abierto y sin moverse este tiempo: se cancela solo */
export const IDLE_CANCEL_MS = 8000;

export class WindowSwitcher {
  active = false;
  private enter = 0;
  private exit = 0;
  private sawFist = false;
  private anchorX = 0;
  private index = 0;
  private lastMoveT = 0;
  /** después de cerrar, la pose tiene que soltarse antes de volver a abrir */
  private needRelease = false;

  /** posición horizontal de la palma en altos de imagen (corrige el aspecto) */
  private static x(f: HandFeatures): number {
    return f.palmCenter.x * f.aspect;
  }

  update(f: HandFeatures, t: number): Action[] {
    if (!this.active) {
      if (!f.callPose) {
        this.enter = 0;
        this.needRelease = false;
        return [];
      }
      if (this.needRelease || ++this.enter < ENTER_FRAMES) return [];
      this.active = true;
      this.enter = 0;
      this.exit = 0;
      this.sawFist = false;
      this.anchorX = WindowSwitcher.x(f);
      this.index = 0;
      this.lastMoveT = t;
      return [{ type: "switcherOpen" }];
    }

    if (f.callPose) {
      this.exit = 0;
      this.sawFist = false;
      // espejada: la mano hacia la derecha de la pantalla avanza
      const p = (WindowSwitcher.x(f) - this.anchorX) / (STEP_PALMS * Math.max(f.palmLength, 1e-3));
      const out: Action[] = [];
      while (p - this.index > STEP_HYST && out.length < MAX_STEPS_PER_FRAME) {
        this.index++;
        out.push({ type: "switcherStep", dir: "next" });
      }
      while (this.index - p > STEP_HYST && out.length < MAX_STEPS_PER_FRAME) {
        this.index--;
        out.push({ type: "switcherStep", dir: "prev" });
      }
      if (out.length) this.lastMoveT = t;
      else if (t - this.lastMoveT > IDLE_CANCEL_MS) return this.close(false);
      return out;
    }

    if (f.fist) this.sawFist = true;
    if (++this.exit < EXIT_FRAMES) return [];
    return this.close(!this.sawFist);
  }

  /** Cancela si estaba abierto (mano perdida, pausa, otro gesto). */
  cancel(): Action[] {
    return this.active ? this.close(false) : [];
  }

  private close(accept: boolean): Action[] {
    this.active = false;
    this.exit = 0;
    this.enter = 0;
    this.needRelease = true;
    return [{ type: "switcherClose", accept }];
  }
}
