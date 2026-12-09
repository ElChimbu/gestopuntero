import type { HandFeatures } from "./features";
import type { Action, Vec2 } from "./types";

/**
 * Gestos con las dos manos:
 *  - Aplauso → `mediaToggle` (pausar/reanudar la multimedia).
 *  - Marco (dos "L" en diagonal, como encuadrar una foto) → `fullscreenToggle`.
 *  - Zoom: los dos puños cerrados a la vez (no un puño que ya estaba haciendo scroll o en reposo);
 *    separarlos acerca y juntarlos aleja → `zoom` (Ctrl + rueda, a lo sumo dos pasos por cuadro).
 *    Con puños y no con pinzas: una pinza de la mano que controla ya presiona el botón.
 *
 * El aplauso es un movimiento muy rápido: a 30 fps la cámara ve dos o tres cuadros borrosos y
 * MediaPipe suele perder las manos justo en el choque. Por eso se reconoce de dos formas:
 *  1. Por sonido (micrófono): un golpe corto y fuerte, confirmado porque la cámara vio dos manos
 *     poco antes. La música que suena por los parlantes no alcanza sin manos levantadas.
 *  2. Solo por video: acercamiento rápido seguido de contacto o de la desaparición de una mano.
 */
export interface TwoHandConfig {
  clap: boolean;
  frame: boolean;
  /** usar los golpes de sonido del micrófono para el aplauso */
  clapAudio: boolean;
  clapApartPalms: number;
  clapContactPalms: number;
  clapWindowMs: number;
  clapCooldownMs: number;
  /** ventana en la que la cámara debe haber visto dos manos alrededor del sonido */
  clapAudioHandsWindowMs: number;
  frameHoldMs: number;
  frameCooldownMs: number;
  zoom: boolean;
  /** cambio de distancia entre las manos (en logaritmo) por cada paso de zoom: 0,1 ≈ 10 % */
  zoomStepLn: number;
  /** los dos puños tienen que verse este tiempo antes de empezar */
  zoomHoldMs: number;
  /** para empezar el zoom, el segundo puño se cierra a lo sumo esto después del primero */
  zoomPairWindowMs: number;
  /** tope de pasos de zoom por cuadro */
  zoomMaxStepsPerFrame: number;
}

export const DEFAULT_TWO_HAND: TwoHandConfig = {
  clap: true,
  frame: true,
  clapAudio: true,
  clapApartPalms: 1.5,
  clapContactPalms: 0.9,
  clapWindowMs: 500,
  clapCooldownMs: 1000,
  clapAudioHandsWindowMs: 1500,
  frameHoldMs: 300,
  frameCooldownMs: 1500,
  zoom: true,
  zoomStepLn: 0.1,
  zoomHoldMs: 150,
  zoomPairWindowMs: 300,
  zoomMaxStepsPerFrame: 2,
};

interface PairSample {
  t: number;
  d: number;
  dy: number;
  ok: boolean;
}

export type TwoHandEvent = "clap" | "frame" | "zoom";

/**
 * Sin marco este tiempo, cuenta como deshecho y puede volver a alternar. Con manos reales, entre
 * un marco y otro se deshace unos 400 ms; el enfriamiento (frameCooldownMs) evita que un parpadeo
 * largo de las «L» mientras se sostiene vuelva a alternar enseguida.
 */
const FRAME_RELEASE_MS = 350;

/** Espera para decidir un sonido: deja ver si coincidió con un chasquido de la mano que controla. */
const AUDIO_DECIDE_MS = 250;

export class TwoHandGestures {
  private cfg: TwoHandConfig;
  private samples: PairSample[] = [];
  private twoHandTimes: number[] = [];
  private pendingAudio: number[] = [];
  private clapCooldownUntil = 0;
  private clapNeedsApart = false;
  private lastTwoT = -Infinity;
  private frameAccum = 0;
  private frameLastT: number | null = null;
  private frameLastSeen = -Infinity;
  private frameLatched = false;
  private frameCooldownUntil = 0;
  /** motivo por el que no hay marco (para el diagnóstico en pantalla) */
  frameStatus = "";
  private busyUntil = -Infinity;
  private zoomSince: number | null = null;
  private zoomRef: number | null = null;
  private zoomLastSeen = -Infinity;
  private firstFistAt: number | null = null;
  /** pasos de zoom enviados en el gesto actual (para la práctica y el diagnóstico) */
  zoomSteps = 0;

  constructor(cfg: Partial<TwoHandConfig> = {}) {
    this.cfg = { ...DEFAULT_TWO_HAND, ...cfg };
  }

  setConfig(partial: Partial<TwoHandConfig>): void {
    this.cfg = { ...this.cfg, ...partial };
  }

  reset(): void {
    this.samples = [];
    this.pendingAudio = [];
    this.frameAccum = 0;
    this.frameLastT = null;
    this.frameLatched = false;
    this.zoomSince = null;
    this.zoomRef = null;
    this.firstFistAt = null;
  }

  /** ¿Hay un zoom con los puños en curso? */
  zooming(): boolean {
    return this.zoomRef !== null;
  }

  /** Avance del gesto de marco (0..1). */
  frameProgress(): number {
    return Math.min(this.frameAccum / this.cfg.frameHoldMs, 1);
  }

  /** Golpe de sonido detectado por el micrófono (en el mismo reloj que `update`). */
  audioTransient(t: number): void {
    if (this.cfg.clap && this.cfg.clapAudio) this.pendingAudio.push(t);
  }

  /**
   * @param snapAt momento del último chasquido de la mano que controla (para no confundirlo
   *               con un aplauso: los dos suenan).
   * @param scrolling la mano que controla está haciendo scroll con el puño: no arranca el zoom.
   */
  update(
    hands: HandFeatures[],
    t: number,
    snapAt = -Infinity,
    scrolling = false,
  ): { actions: Action[]; events: TwoHandEvent[]; busy: boolean } {
    const actions: Action[] = [];
    const events: TwoHandEvent[] = [];
    const cfg = this.cfg;
    let busy = false;

    if (hands.length >= 2) {
      this.twoHandTimes.push(t);
    }
    while (this.twoHandTimes.length && this.twoHandTimes[0] < t - 4000) this.twoHandTimes.shift();

    if (cfg.clap) {
      // 1) sonido + manos vistas
      const ready = this.pendingAudio.filter((a) => t - a >= AUDIO_DECIDE_MS);
      this.pendingAudio = this.pendingAudio.filter((a) => t - a < AUDIO_DECIDE_MS);
      for (const a of ready) {
        const seen = this.twoHandTimes.filter(
          (x) => x >= a - cfg.clapAudioHandsWindowMs && x <= a + AUDIO_DECIDE_MS,
        ).length;
        const isSnap = Math.abs(snapAt - a) < 350;
        // Dos puños que chocan durante el zoom también suenan: eso no es un aplauso.
        const zoomingNow = this.zoomRef !== null || t - this.zoomLastSeen < 500;
        if (seen >= 2 && !isSnap && !zoomingNow && t >= this.clapCooldownUntil) this.fireClap(t, actions, events);
      }

      // 2) solo video
      if (hands.length >= 2) {
        const [a, b] = hands;
        const L = (a.palmLength + b.palmLength) / 2;
        const dx = (a.palmCenter.x - b.palmCenter.x) * a.aspect;
        const dy = a.palmCenter.y - b.palmCenter.y;
        const s: PairSample = { t, d: Math.hypot(dx, dy) / L, dy: Math.abs(dy) / L, ok: !a.fist && !b.fist };
        // Dos detecciones casi superpuestas suelen ser la misma mano detectada dos veces.
        if (s.d >= 0.35) {
          const prev = this.samples[this.samples.length - 1];
          if (prev && t - prev.t < 120 && (prev.d - s.d) / Math.max((t - prev.t) / 1000, 1e-3) > 2) {
            busy = true; // las manos se acercan rápido: probable aplauso
          }
          this.samples.push(s);
          this.lastTwoT = t;
          if (s.d > cfg.clapApartPalms) this.clapNeedsApart = false;
          if (s.d < cfg.clapContactPalms && this.isClap(t, s.d)) this.fireClap(t, actions, events);
        }
      } else if (t - this.lastTwoT < 160 && this.samples.length >= 2) {
        const last = this.samples[this.samples.length - 1];
        const prev = this.samples[this.samples.length - 2];
        const closing = (prev.d - last.d) / Math.max((last.t - prev.t) / 1000, 1e-3);
        // tras el último cuadro visto las manos siguieron hasta tocarse (distancia ≈ 0)
        if (last.d < cfg.clapContactPalms * 1.8 && closing > 2.5 && this.isClap(t, 0)) {
          this.fireClap(t, actions, events);
        }
      }
      while (this.samples.length && this.samples[0].t < t - 1000) this.samples.shift();
    }

    if (cfg.frame) {
      this.updateFrame(hands, t, actions, events);
      if (hands.length >= 2 && hands[0].lPose && hands[1].lPose) busy = true; // armando el marco
    }
    if (cfg.zoom && this.updateZoom(hands, t, actions, events, scrolling)) busy = true;
    if (actions.some((a) => a.type !== "zoom")) this.busyUntil = t + 400;
    return { actions, events, busy: busy || t < this.busyUntil };
  }

  private updateFrame(hands: HandFeatures[], t: number, actions: Action[], events: TwoHandEvent[]) {
    const cfg = this.cfg;
    const dt = this.frameLastT === null ? 33 : Math.min(t - this.frameLastT, 100);
    this.frameLastT = t;
    const status = hands.length >= 2 ? framePoseStatus(hands[0], hands[1]) : "falta la segunda mano";
    this.frameStatus = status;
    if (status === "ok") {
      this.frameLastSeen = t;
      this.frameAccum += dt;
      if (!this.frameLatched && t >= this.frameCooldownUntil && this.frameAccum >= cfg.frameHoldMs) {
        actions.push({ type: "fullscreenToggle" });
        events.push("frame");
        this.frameLatched = true;
        this.frameCooldownUntil = t + cfg.frameCooldownMs;
      }
    } else if (t - this.frameLastSeen > 250) {
      // se toleran cuadros dudosos (la "L" parpadea) sin cortar el gesto
      this.frameAccum = 0;
      if (t - this.frameLastSeen > FRAME_RELEASE_MS) this.frameLatched = false;
    }
  }

  /** Devuelve true mientras los dos puños están cerrados (el puntero espera). */
  private updateZoom(
    hands: HandFeatures[],
    t: number,
    actions: Action[],
    events: TwoHandEvent[],
    scrolling: boolean,
  ): boolean {
    const cfg = this.cfg;
    let fists = 0;
    for (let i = 0; i < hands.length; i++) if (hands[i].fist) fists++;
    // Cuándo apareció el primer puño de esta tanda: un puño que ya estaba cerrado (en reposo o
    // haciendo scroll) no arranca el zoom cuando se cierra el otro.
    if (fists === 0) this.firstFistAt = null;
    else this.firstFistAt ??= t;
    const both = hands.length >= 2 && hands[0].fist && hands[1].fist;
    if (!both) {
      // un par de cuadros dudosos no cortan el gesto
      // (tampoco durante la espera inicial: si no, al volver el par el chequeo «tarde» lo bloquea)
      if ((this.zoomRef !== null || this.zoomSince !== null) && t - this.zoomLastSeen < 200) return true;
      this.zoomSince = null;
      this.zoomRef = null;
      return false;
    }
    if (this.zoomRef === null && this.zoomSince === null) {
      // Para empezar, los dos puños se cierran casi juntos y no hay un scroll en curso.
      const late = this.firstFistAt !== null && t - this.firstFistAt > cfg.zoomPairWindowMs;
      if (scrolling || late) return false;
    }
    this.zoomLastSeen = t;
    const [a, b] = hands;
    const L = (a.palmLength + b.palmLength) / 2;
    const d = Math.hypot((a.palmCenter.x - b.palmCenter.x) * a.aspect, a.palmCenter.y - b.palmCenter.y) / L;
    const ln = Math.log(Math.max(d, 0.2));
    if (this.zoomRef === null) {
      this.zoomSince ??= t;
      if (t - this.zoomSince >= cfg.zoomHoldMs) {
        this.zoomRef = ln;
        this.zoomSteps = 0;
      }
      return true;
    }
    const raw = Math.trunc((ln - this.zoomRef) / cfg.zoomStepLn);
    // Tope por cuadro: un salto de la detección no manda una ráfaga de Ctrl + rueda. La referencia
    // avanza solo lo enviado y el resto se recupera en los cuadros siguientes si la distancia sigue.
    const steps = Math.max(-cfg.zoomMaxStepsPerFrame, Math.min(cfg.zoomMaxStepsPerFrame, raw));
    if (steps !== 0) {
      actions.push({ type: "zoom", steps });
      this.zoomRef += steps * cfg.zoomStepLn;
      if (this.zoomSteps === 0) events.push("zoom");
      this.zoomSteps += steps;
    }
    return true;
  }

  private isClap(t: number, dNow: number): boolean {
    const cfg = this.cfg;
    if (t < this.clapCooldownUntil || this.clapNeedsApart) return false;
    const recent = this.samples.filter((s) => s.t >= t - cfg.clapWindowMs && s.t < t);
    const apart = recent.find((s) => s.d > cfg.clapApartPalms && s.ok && s.dy < 1.5);
    if (!apart) return false;
    // Tiene que verse el acercamiento: al menos un cuadro intermedio después de estar separadas.
    const between = recent.some(
      (s) => s.t > apart.t && s.d < cfg.clapApartPalms && s.d > dNow + 0.15,
    );
    if (!between) return false;
    const speed = (apart.d - dNow) / Math.max((t - apart.t) / 1000, 1e-3);
    return speed > 2.5;
  }

  private fireClap(t: number, actions: Action[], events: TwoHandEvent[]) {
    actions.push({ type: "mediaToggle" });
    events.push("clap");
    this.clapCooldownUntil = t + this.cfg.clapCooldownMs;
    this.clapNeedsApart = true;
    this.samples = [];
    this.pendingAudio = [];
  }
}

/** Un brazo de la "L" apunta hacia la otra mano en el eje indicado. */
function points(v: Vec2, axis: "x" | "y", sign: number): boolean {
  const c = axis === "x" ? v.x : v.y;
  return Math.abs(c) > 0.55 && Math.sign(c) === sign;
}

/**
 * Dos "L" que forman las esquinas opuestas de un rectángulo: en cada mano un brazo (índice o
 * pulgar) va en horizontal hacia la otra mano y el otro en vertical hacia la otra mano. Sirve
 * tanto para la foto de referencia (índices horizontales) como para el gesto de "director"
 * (índices verticales).
 */
export function framePoseStatus(a: HandFeatures, b: HandFeatures): string {
  if (!a.lPose && !b.lPose) return "ninguna mano en L";
  if (!a.lPose || !b.lPose) return "una sola mano en L";
  const L = (a.palmLength + b.palmLength) / 2;
  const dx = ((b.palmCenter.x - a.palmCenter.x) * a.aspect) / L;
  const dy = (b.palmCenter.y - a.palmCenter.y) / L;
  if (Math.abs(dx) < 1.0 || Math.abs(dy) < 0.5) return "manos poco separadas en diagonal";
  const corner = (h: HandFeatures, sx: number, sy: number) =>
    (points(h.indexDir, "x", sx) && points(h.thumbDir, "y", sy)) ||
    (points(h.thumbDir, "x", sx) && points(h.indexDir, "y", sy));
  if (!corner(a, Math.sign(dx), Math.sign(dy)) || !corner(b, -Math.sign(dx), -Math.sign(dy))) {
    return "las L no apuntan una hacia la otra";
  }
  return "ok";
}
