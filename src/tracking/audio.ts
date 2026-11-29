// Detector de golpes de sonido (aplausos) con el micrófono. Corre en un AudioWorklet: hilo de
// audio, sin depender de que la ventana esté visible. No graba ni guarda audio: solo mide la
// energía de bloques de ~3 ms y avisa cuando aparece un golpe corto y fuerte.

import { ClapCore } from "./clapCore";

// El worklet no puede importar módulos de la app: se le inyecta el código de ClapCore.
const WORKLET = `
const ClapCore = ${ClapCore.toString()};
class ClapDetector extends AudioWorkletProcessor {
  constructor() { super(); this.core = new ClapCore(sampleRate); }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      const r = this.core.push(ch);
      if (r) this.port.postMessage(r);
    }
    return true;
  }
}
registerProcessor("clap-detector", ClapDetector);
`;

export interface Transient {
  /** momento del golpe: performance.timeOrigin + performance.now() */
  at: number;
  peak: number;
}

export class ClapListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private starting: Promise<void> | null = null;

  get running(): boolean {
    return this.ctx !== null;
  }

  /** Abre el micrófono (sin cancelación de eco ni supresión de ruido: borran los golpes). */
  async start(onTransient: (t: Transient) => void): Promise<void> {
    if (this.ctx || this.starting) return this.starting ?? undefined;
    this.starting = (async () => {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      const ctx = new AudioContext({ latencyHint: "interactive" });
      try {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        const src = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, "clap-detector", { numberOfOutputs: 1 });
        node.port.onmessage = (ev: MessageEvent<{ peak: number; ageMs: number }>) => {
          onTransient({ at: performance.timeOrigin + performance.now() - ev.data.ageMs, peak: ev.data.peak });
        };
        // El nodo tiene que estar conectado a la salida para que el navegador lo procese;
        // con ganancia 0 no se escucha nada.
        const mute = ctx.createGain();
        mute.gain.value = 0;
        src.connect(node).connect(mute).connect(ctx.destination);
        if (ctx.state === "suspended") await ctx.resume();
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        await ctx.close().catch(() => {});
        throw e;
      }
      this.ctx = ctx;
      this.stream = stream;
    })();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

/** Mensaje para el usuario cuando no se puede abrir el micrófono. */
export function micErrorMessage(e: unknown): string {
  const name = (e as { name?: string })?.name ?? "";
  return name === "NotAllowedError"
    ? "Windows no permite usar el micrófono (Configuración → Privacidad y seguridad → Micrófono). El aplauso sigue funcionando solo con la cámara, con menos precisión."
    : `No se pudo abrir el micrófono (${name || String(e)}). El aplauso usa solo la cámara.`;
}
