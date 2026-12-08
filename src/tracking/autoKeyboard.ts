// Abrir el teclado en pantalla solo cuando el foco entra en un campo de texto (en cualquier app o
// en la web) y cerrarlo cuando sale, sin pelearse con lo que hace el usuario a mano:
// - si lo abrió el usuario, el foco nunca lo cierra;
// - si lo cerró el usuario (✕), no vuelve hasta el próximo cambio de foco a un campo;
// - salir del campo espera un momento antes de cerrar (el foco a veces pasa por otro elemento
//   al cambiar de campo, y el teclado no tiene que parpadear).

/** espera antes de cerrar al salir de un campo de texto */
export const AUTO_HIDE_MS = 700;

export type AutoKeyboardCmd = "open" | "close" | null;

export class AutoKeyboard {
  /** el teclado está abierto porque lo abrió el foco (y no el usuario) */
  private auto = false;
  private hideAt: number | null = null;

  /** El foco cambió de elemento (en otra app). */
  onFocus(editable: boolean, isOpen: boolean, t: number): AutoKeyboardCmd {
    if (editable) {
      this.hideAt = null;
      if (isOpen) return null;
      this.auto = true;
      return "open";
    }
    if (this.auto && isOpen) this.hideAt = t + AUTO_HIDE_MS;
    return null;
  }

  /** Llamar después de AUTO_HIDE_MS (o en cualquier momento): dice si hay que cerrarlo. */
  tick(isOpen: boolean, t: number): AutoKeyboardCmd {
    if (this.hideAt === null || t < this.hideAt) return null;
    this.hideAt = null;
    if (!this.auto || !isOpen) return null;
    this.auto = false;
    return "close";
  }

  /** El usuario lo abrió o cerró a mano (botón, bandeja o ✕): el foco ya no lo cierra. */
  manual() {
    this.auto = false;
    this.hideAt = null;
  }

  /** Se cerró por cualquier motivo. */
  closed() {
    this.manual();
  }
}
