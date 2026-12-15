// Fase 0 del modo cara: medir si el reconocimiento de caras (con expresiones y orientación de la
// cabeza) entra en el presupuesto de esta PC. Durante la prueba el worker corre SOLO el modelo de
// caras, como lo haría el modo cara (no se suma al de manos). Acá están las cuentas (puras, con
// pruebas); el modelo lo corre `faceRunner.ts` dentro del worker. No envía nada a Windows.
//
// «Simular PC sin placa de video»: el modelo de caras corre en la CPU aunque haya placa, como en la
// PC objetivo (2 núcleos, sin GPU). Ahí no se compara con las manos (que corren en la placa): vale
// solo el presupuesto de 13 cuadros por segundo.

import { EXPR_KEYS, ZERO_EXPR, type FaceExpr, type FaceReading } from "../engine/faceExpr";

/** los primeros cuadros son más lentos (el modelo se prepara): no cuentan */
export const PROBE_WARMUP_MS = 1500;
/** cuánto dura la medición (después del calentamiento): da para probar cada gesto */
export const PROBE_MEASURE_MS = 25_000;
/** lo que se necesita para el modo cara: unos 13 cuadros por segundo, como las manos */
export const TARGET_FPS = 13;

export type ProbeVerdict = "ok" | "tight" | "slow";

export interface FaceProbeSummary {
  /** cuadros medidos */
  frames: number;
  /** tiempo del modelo de caras por cuadro (mediana y percentil 90), en ms */
  medianMs: number;
  p90Ms: number;
  /** cuadros por segundo que se procesaron durante la medición */
  fps: number;
  /** en qué parte de los cuadros se vio una cara (0..100) */
  facePct: number;
  /** lo más alto que llegó cada expresión (para saber si se pueden distinguir) */
  peak: FaceExpr;
  /** giro e inclinación de la cabeza: el rango recorrido, en grados */
  yawRange: [number, number] | null;
  pitchRange: [number, number] | null;
  /** cabeza inclinada hacia los hombros: el rango recorrido, en grados */
  rollRange: [number, number] | null;
  /** tiempo de las manos antes de la prueba (ms), para comparar (null al simular sin placa) */
  handMs: number | null;
  /** dónde corrió el modelo de caras */
  delegate: "GPU" | "CPU" | null;
  /** se forzó la CPU para simular una PC sin placa de video */
  simulated: boolean;
  verdict: ProbeVerdict;
}

/**
 * ¿Alcanza? Con el modelo de caras solo en lugar del de manos, el cuadro tiene que entrar en el
 * mismo presupuesto: 1000 / 13 ≈ 77 ms. Si las manos ya andan, alcanza con no ser mucho más lento.
 */
export function probeVerdict(medianMs: number, fps: number, handMs: number | null): ProbeVerdict {
  const budget = 1000 / TARGET_FPS;
  const ref = handMs && handMs > 0 ? Math.max(budget, handMs * 1.2) : budget;
  if (medianMs <= ref && fps >= TARGET_FPS * 0.85) return "ok";
  if (medianMs <= ref * 1.5) return "tight";
  return "slow";
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

export class FaceProbeStats {
  private ms: number[] = [];
  private seen = 0;
  private frames = 0;
  private first: number | null = null;
  private last: number | null = null;
  private peak: FaceExpr = { ...ZERO_EXPR };
  private yaw: [number, number] | null = null;
  private pitch: [number, number] | null = null;
  private roll: [number, number] | null = null;

  /** @param startAt primer cuadro de la prueba (el calentamiento se cuenta desde acá) */
  constructor(private readonly startAt: number) {}

  /** cuánto lleva midiendo (0..1); 0 durante el calentamiento */
  progress(t: number): number {
    return Math.min(Math.max((t - this.startAt - PROBE_WARMUP_MS) / PROBE_MEASURE_MS, 0), 1);
  }

  get warmingUp(): boolean {
    return this.frames === 0;
  }

  done(t: number): boolean {
    return this.progress(t) >= 1;
  }

  /** Un cuadro: tiempo del modelo y lo que leyó (null si no vio cara). */
  add(t: number, ms: number, reading: FaceReading | null) {
    if (t - this.startAt < PROBE_WARMUP_MS || this.done(t)) return;
    this.first ??= t;
    this.last = t;
    this.frames++;
    if (Number.isFinite(ms) && ms >= 0) this.ms.push(ms);
    if (!reading) return;
    this.seen++;
    for (const k of EXPR_KEYS) this.peak[k] = Math.max(this.peak[k], reading.expr[k]);
    if (reading.yaw !== null) this.yaw = widen(this.yaw, reading.yaw);
    if (reading.pitch !== null) this.pitch = widen(this.pitch, reading.pitch);
    if (reading.roll != null) this.roll = widen(this.roll, reading.roll);
  }

  summary(handMs: number | null, delegate: "GPU" | "CPU" | null = null, simulated = false): FaceProbeSummary {
    // al simular sin placa, las manos (en la placa) no son una referencia justa
    if (simulated) handMs = null;
    const sorted = [...this.ms].sort((a, b) => a - b);
    const medianMs = round1(quantile(sorted, 0.5));
    const span = this.first !== null && this.last !== null ? (this.last - this.first) / 1000 : 0;
    const fps = span > 0 ? round1((this.frames - 1) / span) : 0;
    const peak = { ...this.peak };
    for (const k of EXPR_KEYS) peak[k] = Math.round(peak[k] * 100) / 100;
    return {
      frames: this.frames,
      medianMs,
      p90Ms: round1(quantile(sorted, 0.9)),
      fps,
      facePct: this.frames ? Math.round((100 * this.seen) / this.frames) : 0,
      peak,
      yawRange: this.yaw && [Math.round(this.yaw[0]), Math.round(this.yaw[1])],
      pitchRange: this.pitch && [Math.round(this.pitch[0]), Math.round(this.pitch[1])],
      rollRange: this.roll && [Math.round(this.roll[0]), Math.round(this.roll[1])],
      handMs: handMs && handMs > 0 ? round1(handMs) : null,
      delegate,
      simulated,
      verdict: probeVerdict(medianMs, fps, handMs),
    };
  }
}

/** Línea para el registro de diagnóstico (local): solo números. */
export function probeLogLine(r: FaceProbeSummary): string {
  const p = r.peak;
  const range = (x: [number, number] | null) => (x ? `${x[0]}..${x[1]}°` : "sin dato");
  return (
    `prueba del modo cara${r.simulated ? " (simulando PC sin placa de video)" : ""}: ${r.medianMs} ms mediana, ${r.p90Ms} ms p90, ${r.fps} fps, cara en ${r.facePct} % de ${r.frames} cuadros` +
    `, en ${r.delegate ?? "?"}, manos ${r.handMs ?? "sin dato"} ms, veredicto ${r.verdict}; máximos: cejas ${p.brows}, boca ${p.jawOpen}, sonrisa ${p.smile}` +
    `, beso ${p.pucker}, ojos ${p.blinkL}/${p.blinkR}, guiños ${p.winkL}/${p.winkR}, cachetes ${p.cheekPuff}` +
    `, boca de costado ${p.mouthL}/${p.mouthR}, nariz ${p.sneer}, ceño ${p.frown}` +
    `; giro ${range(r.yawRange)}, inclinación ${range(r.pitchRange)}, hacia los hombros ${range(r.rollRange)}`
  );
}

function widen(r: [number, number] | null, v: number): [number, number] {
  return r ? [Math.min(r[0], v), Math.max(r[1], v)] : [v, v];
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
