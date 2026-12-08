/**
 * Planificación del reconocimiento para gastar menos CPU/GPU.
 *
 * Buscar una segunda mano cuesta caro: con `numHands: 2` MediaPipe corre el detector de palmas
 * en cada cuadro mientras vea una sola. Por eso hay dos reconocedores:
 *  - "one" (una mano) en cada cuadro: el detector corre solo cuando se pierde la mano;
 *  - "two" (dos manos) cada `probeMs` para ver si apareció la otra mano. Si la ve, toma todos los
 *    cuadros durante `twoModeMs` (se renueva mientras siga viendo dos), así los gestos de dos
 *    manos tienen seguimiento continuo.
 */
export class DetectorScheduler {
  twoEnabled = true;
  private lastProbe = -Infinity;
  private twoUntil = -Infinity;

  constructor(
    readonly probeMs = 150,
    readonly twoModeMs = 1500,
  ) {}

  pick(t: number): "one" | "two" {
    if (!this.twoEnabled) return "one";
    if (t < this.twoUntil) return "two";
    if (t - this.lastProbe >= this.probeMs) {
      this.lastProbe = t;
      return "two";
    }
    return "one";
  }

  /** Resultado del reconocedor usado en este cuadro. */
  report(which: "one" | "two", hands: number, t: number): void {
    if (which === "two" && hands >= 2) this.twoUntil = t + this.twoModeMs;
  }

  /**
   * Con la mano fija y otra mano a la vista: el reconocedor de una mano puede quedarse siguiendo a
   * la ajena, así que se busca con el de dos manos un rato para reencontrar la propia.
   */
  boost(t: number): void {
    if (this.twoEnabled) this.twoUntil = Math.max(this.twoUntil, t + this.twoModeMs);
  }

  /** ¿Se está siguiendo a dos manos en continuo? */
  twoMode(t: number): boolean {
    return this.twoEnabled && t < this.twoUntil;
  }
}

/**
 * Modo reposo: sin ninguna mano durante `afterMs`, se procesa un cuadro cada `intervalMs`
 * (5 por segundo). Al aparecer una mano se vuelve enseguida al ritmo normal.
 */
export class Doze {
  private lastHand: number | null = null;
  private lastProcessed = -Infinity;

  constructor(
    readonly afterMs = 120_000,
    readonly intervalMs = 200,
  ) {}

  get dozing(): boolean {
    return this.isDozing;
  }

  private isDozing = false;

  /** ¿Hay que procesar este cuadro? */
  shouldProcess(t: number): boolean {
    this.lastHand ??= t;
    this.isDozing = t - this.lastHand >= this.afterMs;
    // 0,9: con cuadros cada 33 ms, 200 ms quedan en 6 cuadros (5 por segundo) y no en 7
    if (this.isDozing && t - this.lastProcessed < this.intervalMs * 0.9) return false;
    this.lastProcessed = t;
    return true;
  }

  report(handSeen: boolean, t: number): void {
    if (handSeen) {
      this.lastHand = t;
      this.isDozing = false;
    }
  }

  /** Despierta (por ejemplo al activar el control). */
  wake(t: number): void {
    this.lastHand = t;
    this.isDozing = false;
  }
}
