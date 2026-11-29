/**
 * Avisos de calidad del seguimiento: poca luz, cámara lenta, mano lejos, mano en el borde y
 * seguimiento que se corta. Es pura: recibe muestras con su tiempo y dice qué avisos están
 * activos y cuáles son nuevos (para mostrarlos una vez en el indicador flotante).
 */

export type QualityIssue = "dark" | "slowCamera" | "slowProcessing" | "handFar" | "edge" | "unstable";

export const QUALITY_TEXT: Record<QualityIssue, string> = {
  dark: "Poca luz: encendé una lámpara o abrí la cortina",
  slowCamera: "La cámara va lenta (suele ser por poca luz)",
  slowProcessing: "El reconocimiento va lento: cerrá programas pesados o desactivá los gestos de dos manos",
  handFar: "La mano se ve chica: acercate o usá el perfil Sillón",
  edge: "La mano está en el borde de la imagen: centrala",
  unstable: "El seguimiento se corta seguido: revisá la luz y el fondo",
};

const REPEAT_MS = 120_000;

export interface FrameSample {
  handVisible: boolean;
  /** largo de palma de la mano que controla (alto de imagen) */
  palm: number | null;
  /** centro de la palma en la imagen (0..1) */
  center: { x: number; y: number } | null;
}

export class QualityMonitor {
  private active = new Set<QualityIssue>();
  private lastShown = new Map<QualityIssue, number>();
  private fresh: QualityIssue[] = [];
  private darkRun = 0;
  private brightRun = 0;
  private slowRun = 0;
  private fastRun = 0;
  private procSlowRun = 0;
  private procFastRun = 0;
  private frames: { t: number; visible: boolean; palm: number | null; edge: boolean }[] = [];
  private losses: number[] = [];
  private wasVisible = false;

  /**
   * Estadísticas por segundo.
   * @param s.cameraFps cuadros que entrega la cámara (medidos en la vista previa; null si no se ve)
   * @param s.procFps cuadros que procesa el reconocimiento
   * @param s.luma brillo medio 0..255 (null si no se midió)
   */
  stats(s: { cameraFps: number | null; procFps: number; luma: number | null; idle: boolean }, t: number): void {
    if (s.idle) return;
    if (s.luma !== null) {
      this.darkRun = s.luma < 45 ? this.darkRun + 1 : 0;
      this.brightRun = s.luma > 55 ? this.brightRun + 1 : 0;
      if (this.darkRun >= 3) this.raise("dark", t);
      if (this.brightRun >= 3) this.active.delete("dark");
    }
    if (s.cameraFps !== null) {
      this.slowRun = s.cameraFps > 0 && s.cameraFps < 18 ? this.slowRun + 1 : 0;
      this.fastRun = s.cameraFps >= 22 ? this.fastRun + 1 : 0;
      if (this.slowRun >= 3) this.raise("slowCamera", t);
      if (this.fastRun >= 3) this.active.delete("slowCamera");
    }
    // La cámara puede dar 30 cuadros y el reconocimiento procesar menos (PC cargada).
    this.procSlowRun = s.procFps > 0 && s.procFps < 12 ? this.procSlowRun + 1 : 0;
    this.procFastRun = s.procFps >= 15 ? this.procFastRun + 1 : 0;
    if (this.procSlowRun >= 5) this.raise("slowProcessing", t);
    if (this.procFastRun >= 3) this.active.delete("slowProcessing");
  }

  frame(f: FrameSample, t: number): void {
    const edge = !!f.center && (f.center.x < 0.07 || f.center.x > 0.93 || f.center.y < 0.07 || f.center.y > 0.93);
    this.frames.push({ t, visible: f.handVisible, palm: f.palm, edge });
    while (this.frames.length && this.frames[0].t < t - 2000) this.frames.shift();
    if (this.wasVisible && !f.handVisible) this.losses.push(t);
    this.wasVisible = f.handVisible;
    while (this.losses.length && this.losses[0] < t - 30_000) this.losses.shift();

    const seen = this.frames.filter((x) => x.visible && x.palm);
    if (seen.length >= 15) {
      const palms = seen.map((x) => x.palm!).sort((a, b) => a - b);
      const med = palms[Math.floor(palms.length / 2)];
      if (med < 0.075) this.raise("handFar", t);
      else if (med > 0.085) this.active.delete("handFar");
    }
    const last1s = this.frames.filter((x) => x.t >= t - 1000 && x.visible);
    if (last1s.length >= 10) {
      const share = last1s.filter((x) => x.edge).length / last1s.length;
      if (share > 0.6) this.raise("edge", t);
      else if (share < 0.2) this.active.delete("edge");
    }
    // muchas pérdidas con la mano mayormente presente = seguimiento inestable
    const present = this.frames.filter((x) => x.visible).length / Math.max(this.frames.length, 1);
    if (this.losses.length >= 6 && present > 0.5) this.raise("unstable", t);
    else if (this.losses.length <= 2) this.active.delete("unstable");
  }

  /** Avisos activos, en orden de importancia. */
  issues(): QualityIssue[] {
    const order: QualityIssue[] = ["dark", "slowCamera", "slowProcessing", "unstable", "handFar", "edge"];
    return order.filter((i) => this.active.has(i));
  }

  /** Avisos recién aparecidos (como mucho uno cada 2 min por tipo), para el indicador flotante. */
  takeNew(): QualityIssue[] {
    const f = this.fresh;
    this.fresh = [];
    return f;
  }

  private raise(i: QualityIssue, t: number) {
    if (this.active.has(i)) return;
    this.active.add(i);
    const last = this.lastShown.get(i);
    if (last === undefined || t - last >= REPEAT_MS) {
      this.lastShown.set(i, t);
      this.fresh.push(i);
    }
  }
}
