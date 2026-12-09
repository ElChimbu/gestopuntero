// Modo simple y cursor visible: políticas puras (con pruebas).

import type { EngineState } from "../engine/types";
import type { Settings } from "./settings";

/**
 * Modo simple: solo apuntar, la pinza (clic y arrastre) y el puño (scroll). Todo gesto que se puede
 * disparar sin querer queda apagado; lo que el usuario eligió en los ajustes no se toca y vuelve al
 * salir del modo. La «T» de tiempo fuera y el clic por permanencia siguen como estén: no son gestos
 * que salgan solos (la T es de dos manos) y la permanencia es de accesibilidad.
 */
export function effectiveSettings(st: Settings): Settings {
  if (!st.simpleMode) return st;
  return {
    ...st,
    clickMode: "pinch",
    middleClick: false,
    rightClick: false,
    clap: false,
    frame: false,
    zoom: false,
    swipe: false,
    windowSwitch: false,
    volumeKnob: false,
    customGestures: [],
  };
}

export type HaloState = "hidden" | "point" | "press" | "scroll" | "lost";

/** cuánto queda el halo gris y punteado después de perder la mano */
export const HALO_LOST_MS = 1500;

/**
 * Estado del halo alrededor del cursor. Con el control activo y la mano a la vista: libre, botón
 * apretado o scroll; al perder la mano queda gris un momento (para saber que no es el mouse el que
 * dejó de responder) y después se oculta.
 */
export class HaloTracker {
  private seenAt = -Infinity;

  update(t: number, on: boolean, state: EngineState, handVisible: boolean): HaloState {
    if (!on) {
      this.seenAt = -Infinity;
      return "hidden";
    }
    if (handVisible && state !== "searching" && state !== "paused") {
      this.seenAt = t;
      if (state === "pinching" || state === "dragging") return "press";
      if (state === "scrolling") return "scroll";
      return "point";
    }
    return t - this.seenAt <= HALO_LOST_MS ? "lost" : "hidden";
  }
}
