import type { Action, ClickMode, EngineState } from "../engine/types";

/**
 * Práctica guiada: pide cada gesto, muestra si salió y ajusta la sensibilidad de la pinza a la
 * mano del usuario. Durante la práctica el motor corre igual que siempre, pero sus acciones no
 * llegan a Windows: así se prueba exactamente lo que después va a pasar al usarlo.
 */

export type StepId =
  | "open"
  | "pinchHold"
  | "pinchClick"
  | "snap"
  | "middle"
  | "right"
  | "fist"
  | "swipe"
  | "clap"
  | "frame"
  | "zoom";

export interface PracticeStep {
  id: StepId;
  title: string;
  instruction: string;
  /** consejo si el paso tarda */
  hint: string;
  needed: number;
  count: number;
  status: "pending" | "active" | "done" | "skipped";
}

export interface PracticeOptions {
  clickMode: ClickMode;
  middleClick: boolean;
  rightClick: boolean;
  clap: boolean;
  frame: boolean;
  swipe?: boolean;
  zoom?: boolean;
}

export interface PracticeFrame {
  t: number;
  handVisible: boolean;
  /** relación pulgar-índice cruda de la mano que controla */
  pinch: number | null;
  state: EngineState;
  actions: Action[];
}

export interface PracticeMeasure {
  openMedian?: number;
  closedP90?: number;
  /** sensibilidad de pinza sugerida (umbral de cierre) */
  suggestedClose?: number;
}

const SAMPLES_OPEN = 40;
const SAMPLES_CLOSED = 35;
const HINT_AFTER_MS = 15_000;

function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

export class PracticeSession {
  readonly steps: PracticeStep[];
  index = 0;
  readonly measure: PracticeMeasure = {};
  private openSamples: number[] = [];
  private closedSamples: number[] = [];
  private prevState: EngineState = "paused";
  private stepStart: number | null = null;
  private scrolledInFist = false;

  constructor(o: PracticeOptions) {
    const all: (Omit<PracticeStep, "count" | "status"> & { when: boolean })[] = [
      {
        id: "open",
        when: true,
        title: "Mano abierta",
        instruction: "Mostrá la mano abierta y relajada frente a la cámara, con el pulgar separado del índice.",
        hint: "Asegurate de que la mano entre entera en la vista previa.",
        needed: 1,
      },
      {
        id: "pinchHold",
        when: true,
        title: "Pinza sostenida",
        instruction: "Juntá la punta del pulgar con la del índice y mantenelas juntas un par de segundos.",
        hint: "Tocá punta con punta, de frente a la cámara: si el índice tapa al pulgar, la cámara no los ve juntos.",
        needed: 1,
      },
      {
        id: "pinchClick",
        when: o.clickMode !== "snap",
        title: "Clic con pinza",
        instruction: "Hacé dos clics: juntá pulgar e índice y separalos enseguida, dos veces.",
        hint: "Abrí bien los dedos entre un clic y otro.",
        needed: 2,
      },
      {
        id: "snap",
        when: o.clickMode !== "pinch",
        title: "Chasquido",
        instruction: "Chasqueá los dedos dos veces (pulgar contra el medio).",
        hint: "Apoyá primero el pulgar en la punta del medio un instante y después chasqueá; de frente a la cámara funciona mejor.",
        needed: 2,
      },
      {
        id: "middle",
        when: o.middleClick,
        title: "Clic central",
        instruction: "Tocá el pulgar con el dedo medio y separalos suavemente, sin chasquear.",
        hint: "El toque tiene que ser breve (menos de medio segundo).",
        needed: 1,
      },
      {
        id: "right",
        when: o.rightClick,
        title: "Clic derecho",
        instruction: "Tocá el pulgar con el dedo anular.",
        hint: "Dejá el índice y el medio separados del pulgar.",
        needed: 1,
      },
      {
        id: "fist",
        when: true,
        title: "Scroll con el puño",
        instruction: "Cerrá el puño y movelo hacia arriba o hacia abajo; después abrí la mano.",
        hint: "Cerrá bien los cuatro dedos y mové todo el brazo, no solo la muñeca.",
        needed: 1,
      },
      {
        id: "swipe",
        when: !!o.swipe,
        title: "Deslizar",
        instruction: "Extendé el índice y el medio (como una «V») y mové la mano rápido hacia un costado.",
        hint: "Un movimiento corto y rápido, de unos dos anchos de mano. Los otros dedos, cerrados.",
        needed: 1,
      },
      {
        id: "clap",
        when: o.clap,
        title: "Aplauso",
        instruction: "Aplaudí una vez con las dos manos a la vista de la cámara.",
        hint: "Empezá con las manos separadas y a la altura de la cara; con el micrófono activado es más fácil.",
        needed: 1,
      },
      {
        id: "frame",
        when: o.frame,
        title: "Marco",
        instruction: "Formá un rectángulo con dos «L» en esquinas opuestas y sostenelo un momento.",
        hint: "Mirá la línea «Marco:» de la vista previa: te dice qué falta.",
        needed: 1,
      },
      {
        id: "zoom",
        when: !!o.zoom,
        title: "Zoom",
        instruction: "Cerrá los dos puños frente a la cámara y separalos para acercar (juntalos para alejar).",
        hint: "Primero los dos puños quietos un instante, después separalos despacio.",
        needed: 1,
      },
    ];
    this.steps = all
      .filter((s) => s.when)
      .map(({ when: _w, ...s }) => ({ ...s, count: 0, status: "pending" as const }));
    this.steps[0].status = "active";
  }

  get current(): PracticeStep | null {
    return this.steps[this.index] ?? null;
  }

  get finished(): boolean {
    return this.index >= this.steps.length;
  }

  /** Avance del paso actual (0..1), para la barra de progreso. */
  progress(): number {
    const s = this.current;
    if (!s) return 1;
    if (s.id === "open") return Math.min(this.openSamples.length / SAMPLES_OPEN, 1);
    if (s.id === "pinchHold") return Math.min(this.closedSamples.length / SAMPLES_CLOSED, 1);
    return s.count / s.needed;
  }

  /** ¿Conviene mostrar el consejo del paso actual? */
  showHint(t: number): boolean {
    return this.stepStart !== null && t - this.stepStart > HINT_AFTER_MS;
  }

  skip(): void {
    const s = this.current;
    if (!s) return;
    s.status = "skipped";
    this.next();
  }

  /** Procesa un cuadro. Devuelve la sensibilidad sugerida cuando se mide (para aplicarla). */
  frame(f: PracticeFrame): { suggestedClose?: number } {
    const s = this.current;
    if (!s) return {};
    this.stepStart ??= f.t;
    const out: { suggestedClose?: number } = {};
    const has = (type: Action["type"]) => f.actions.some((a) => a.type === type);

    switch (s.id) {
      case "open":
        if (f.handVisible && f.pinch !== null && f.pinch > 0.6) this.openSamples.push(f.pinch);
        if (this.openSamples.length >= SAMPLES_OPEN) {
          this.measure.openMedian = quantile(this.openSamples, 0.5);
          this.hit(s);
        }
        break;
      case "pinchHold": {
        const open = this.measure.openMedian ?? 1.2;
        if (f.handVisible && f.pinch !== null && f.pinch < Math.max(0.5 * open, 0.35)) this.closedSamples.push(f.pinch);
        if (this.closedSamples.length >= SAMPLES_CLOSED) {
          const p90 = quantile(this.closedSamples, 0.9);
          // cierre: un poco por encima de lo que da la pinza sostenida; apertura = cierre + 0.16,
          // que tiene que quedar bien por debajo de la mano abierta
          let close = p90 + 0.06;
          close = Math.min(close, open * 0.85 - 0.16);
          close = Math.round(Math.min(Math.max(close, 0.2), 0.45) * 100) / 100;
          this.measure.closedP90 = p90;
          this.measure.suggestedClose = close;
          out.suggestedClose = close;
          this.hit(s);
        }
        break;
      }
      case "pinchClick":
        if (f.state === "pinching" && this.prevState !== "pinching" && this.prevState !== "dragging") this.hit(s);
        break;
      case "snap":
        // el chasquido emite pulsación y liberación juntas, sin pasar por la pinza
        if (has("leftDown") && has("leftUp") && f.state === "pointing") this.hit(s);
        break;
      case "middle":
        if (has("middleClick")) this.hit(s);
        break;
      case "right":
        if (has("rightClick")) this.hit(s);
        break;
      case "fist":
        if (f.state === "scrolling" && (has("scroll") || has("hscroll"))) this.scrolledInFist = true;
        if (this.scrolledInFist && f.state !== "scrolling") this.hit(s);
        break;
      case "clap":
        if (has("mediaToggle")) this.hit(s);
        break;
      case "frame":
        if (has("fullscreenToggle")) this.hit(s);
        break;
      case "swipe":
        if (has("swipe")) this.hit(s);
        break;
      case "zoom":
        if (has("zoom")) this.hit(s);
        break;
    }
    this.prevState = f.state;
    return out;
  }

  private hit(s: PracticeStep) {
    s.count++;
    if (s.count >= s.needed) {
      s.status = "done";
      this.next();
    }
  }

  private next() {
    this.index++;
    this.stepStart = null;
    this.scrolledInFist = false;
    const n = this.current;
    if (n) n.status = "active";
  }
}
