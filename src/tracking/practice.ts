import type { Action, ClickMode, EngineState, Vec2 } from "../engine/types";

/**
 * Práctica guiada: pide cada gesto, muestra si salió y ajusta la sensibilidad de la pinza a la
 * mano del usuario. Durante la práctica el motor corre igual que siempre, pero sus acciones no
 * llegan a Windows: así se prueba exactamente lo que después va a pasar al usarlo.
 */

export type StepId =
  | "open"
  | "pinchHold"
  | "pinchClick"
  | "pistol"
  | "snap"
  | "middle"
  | "right"
  | "fist"
  | "swipe"
  | "window"
  | "volume"
  | "clap"
  | "frame"
  | "zoom"
  | "precision";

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
  windowSwitch?: boolean;
  volumeKnob?: boolean;
  zoom?: boolean;
  /** practicar solo estos pasos (por ejemplo, solo la prueba de precisión) */
  only?: StepId[];
  /** tamaño en píxeles del escritorio virtual (para medir la precisión en píxeles reales) */
  desktopPx?: { w: number; h: number };
}

export interface PracticeFrame {
  t: number;
  handVisible: boolean;
  /** relación pulgar-índice cruda de la mano que controla */
  pinch: number | null;
  state: EngineState;
  actions: Action[];
  /** cursor del motor en el escritorio virtual (0..1); en la práctica no llega a Windows */
  cursor?: Vec2 | null;
}

/** Resultado de la prueba de precisión, en píxeles del escritorio. */
export interface PrecisionResult {
  clicks: number;
  /** distancia típica (mediana) entre el clic y el punto donde el cursor estaba quieto */
  medianPx: number;
  worstPx: number;
  /** temblor del cursor quieto (p90 de la distancia a su centro) */
  jitterPx: number;
  /** lado del ícono más chico en el que el clic cae adentro 4 de cada 5 veces */
  targetPx: number;
}

export interface PracticeMeasure {
  openMedian?: number;
  closedP90?: number;
  /** sensibilidad de pinza sugerida (umbral de cierre) */
  suggestedClose?: number;
  precision?: PrecisionResult;
}

const SAMPLES_OPEN = 40;
const SAMPLES_CLOSED = 35;
const HINT_AFTER_MS = 15_000;
/**
 * Precisión: «dónde apuntabas» = mediana del cursor entre 1 s y 0,4 s antes del clic. A 14 fps el
 * gesto entero (del primer movimiento de los dedos a la pulsación) dura ~0,35 s.
 */
const AIM_FROM_MS = 1000;
const AIM_TO_MS = 400;
const AIM_MIN_SAMPLES = 4;
const CURSOR_KEEP_MS = 1200;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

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
  /** con el selector de ventanas abierto, ya recorrió al menos una ventana */
  private switchedStep = false;
  /** con la perilla agarrada, ya giró al menos un paso */
  private turnedKnob = false;
  private readonly desktopPx: { w: number; h: number };
  private cursors: { t: number; x: number; y: number }[] = [];
  private precisionErrors: number[] = [];
  private precisionJitters: number[] = [];

  constructor(o: PracticeOptions) {
    this.desktopPx = o.desktopPx && o.desktopPx.w > 0 && o.desktopPx.h > 0 ? o.desktopPx : { w: 1920, h: 1080 };
    const pinchMode = o.clickMode === "pinch" || o.clickMode === "both";
    const snapMode = o.clickMode === "snap" || o.clickMode === "both";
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
        when: o.clickMode !== "pistol",
        title: "Pinza sostenida",
        instruction: "Juntá la punta del pulgar con la del índice y mantenelas juntas un par de segundos.",
        hint: "Tocá punta con punta, de frente a la cámara: si el índice tapa al pulgar, la cámara no los ve juntos.",
        needed: 1,
      },
      {
        id: "pinchClick",
        when: pinchMode,
        title: "Clic con pinza",
        instruction: "Hacé dos clics: juntá pulgar e índice y separalos enseguida, dos veces.",
        hint: "Abrí bien los dedos entre un clic y otro.",
        needed: 2,
      },
      {
        id: "pistol",
        when: o.clickMode === "pistol",
        title: "Gatillo",
        instruction:
          "Apuntá con el índice y el pulgar levantado, como una pistola. Bajá el pulgar contra el costado del índice y volvé a levantarlo, dos veces.",
        hint: "Mové solo el pulgar, con el índice quieto. Si el pulgar ya estaba apoyado, levantalo primero: así se carga.",
        needed: 2,
      },
      {
        id: "snap",
        when: snapMode,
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
        id: "window",
        when: !!o.windowSwitch,
        title: "Cambiar de ventana",
        instruction:
          "Hacé 🤙 (pulgar y meñique estirados) y sostenelo: se abre Alt + Tab. Con el meñique estirado, bajá el pulgar contra los dedos para pasar a la siguiente ventana y abrí la mano para elegir.",
        hint: "Índice, medio y anular bien cerrados; el meñique no se baja. Un toque del pulgar es una ventana: levantalo antes del siguiente. El puño cancela.",
        needed: 1,
      },
      {
        id: "volume",
        when: !!o.volumeKnob,
        title: "Perilla de volumen",
        instruction:
          "Curvá los dedos como agarrando una perilla grande y quedate quieto hasta que se llene el anillo. Girá la mano y después abrila para soltar.",
        hint: "Dedos a medio cerrar y separados del pulgar (sin tocarlo). Para recorrer más, soltá y volvé a agarrar enseguida, como una perilla real.",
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
      {
        id: "precision",
        // solo cuando se pide (botón «Probar precisión»): son varios clics
        when: false,
        title: "Precisión del clic",
        instruction:
          "Dejá la mano quieta un segundo, como si apuntaras a un ícono chico, y hacé clic con tu gesto de siempre. Cinco veces, en lugares distintos.",
        hint: "Quedate quieto antes de cada clic: se mide cuánto corre el gesto al cursor.",
        needed: 5,
      },
    ];
    const only = o.only;
    this.steps = all
      .filter((s) => (only ? only.includes(s.id) : s.when))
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
      case "pistol":
        if (f.state === "pinching" && this.prevState !== "pinching" && this.prevState !== "dragging") this.hit(s);
        break;
      case "precision":
        this.precisionFrame(s, f);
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
      case "window":
        // abrir, recorrer al menos una ventana y elegir (en la práctica nada llega a Windows)
        if (has("switcherOpen")) this.switchedStep = false;
        if (has("switcherStep")) this.switchedStep = true;
        if (this.switchedStep && f.actions.some((a) => a.type === "switcherClose" && a.accept)) this.hit(s);
        break;
      case "volume":
        // agarrar, girar al menos un paso y soltar (en la práctica el volumen no cambia de verdad)
        if (f.state === "knob" && has("volume")) this.turnedKnob = true;
        if (this.turnedKnob && this.prevState === "knob" && f.state !== "knob") this.hit(s);
        break;
      case "zoom":
        if (has("zoom")) this.hit(s);
        break;
    }
    this.prevState = f.state;
    return out;
  }

  /**
   * Un clic de la prueba: lo compara con dónde estaba quieto el cursor antes del gesto. Un clic
   * sin cursor quieto antes (mano recién aparecida) no cuenta.
   */
  private precisionFrame(s: PracticeStep, f: PracticeFrame) {
    const press = f.actions.find((a) => a.type === "leftDown");
    if (press && press.type === "leftDown") {
      const from = f.t - AIM_FROM_MS;
      const to = f.t - AIM_TO_MS;
      const xs: number[] = [];
      const ys: number[] = [];
      for (const c of this.cursors) {
        if (c.t >= from && c.t <= to) {
          xs.push(c.x);
          ys.push(c.y);
        }
      }
      if (xs.length >= AIM_MIN_SAMPLES) {
        const { w, h } = this.desktopPx;
        const ax = median(xs);
        const ay = median(ys);
        this.precisionErrors.push(Math.hypot((press.x - ax) * w, (press.y - ay) * h));
        // temblor: dispersión alrededor del promedio (la mediana puede caer en un extremo)
        const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
        const my = ys.reduce((a, b) => a + b, 0) / ys.length;
        this.precisionJitters.push(quantile(xs.map((x, i) => Math.hypot((x - mx) * w, (ys[i] - my) * h)), 0.9));
        this.measure.precision = this.precisionResult();
        this.hit(s);
      }
      // tras un clic, el cursor de antes ya no es «apuntar»: se empieza de nuevo
      this.cursors = [];
      return;
    }
    if (f.handVisible && f.cursor && f.state === "pointing") {
      this.cursors.push({ t: f.t, x: f.cursor.x, y: f.cursor.y });
    }
    while (this.cursors.length && this.cursors[0].t < f.t - CURSOR_KEEP_MS) this.cursors.shift();
  }

  private precisionResult(): PrecisionResult {
    const e = this.precisionErrors;
    const r = (v: number) => Math.round(v * 10) / 10;
    // un ícono de lado L centrado donde apuntabas recibe el clic si el error es menor que L/2
    const target = Math.max(4, Math.ceil((2 * quantile(e, 0.8)) / 2) * 2);
    return {
      clicks: e.length,
      medianPx: r(median(e)),
      worstPx: r(Math.max(...e)),
      jitterPx: r(median(this.precisionJitters)),
      targetPx: target,
    };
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
