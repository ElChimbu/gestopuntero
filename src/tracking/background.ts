// Prueba de segundo plano: mientras la ventana está oculta se juntan las estadísticas del worker y,
// al volver, se evalúa si el seguimiento mantuvo el ritmo.

import type { WorkerStats } from "./protocol";

export const BG_TEST_MIN_SEC = 60;

export interface BackgroundTestResult {
  durationSec: number;
  avgFps: number;
  minFps: number;
  avgProcMs: number;
  rustBatchesPerSec: number | null;
  enabledWhileHidden: boolean;
  passed: boolean;
  finishedAt: number;
  note: string;
}

export class HiddenSession {
  readonly samples: WorkerStats[] = [];

  constructor(
    readonly start: number,
    public enabled: boolean,
  ) {}

  add(s: WorkerStats): void {
    this.samples.push(s);
    if (s.enabled) this.enabled = true;
  }

  seconds(now: number): number {
    return Math.round((now - this.start) / 1000);
  }
}

/** Evalúa una sesión oculta. `rustBps`: lotes por segundo que llegaron a Rust (null si no se sabe). */
export function evaluateBackground(s: HiddenSession, now: number, rustBps: number | null): BackgroundTestResult {
  const durationSec = (now - s.start) / 1000;
  const active = s.samples.filter((x) => !x.idle);
  const fpsList = active.map((x) => x.fps);
  const avgFps = fpsList.length ? fpsList.reduce((a, b) => a + b, 0) / fpsList.length : 0;
  // el primer y último segundo pueden ser parciales
  const inner = fpsList.length > 2 ? fpsList.slice(1, -1) : fpsList;
  const minFps = inner.length ? Math.min(...inner) : 0;
  const avgProcMs = active.length ? active.reduce((a, b) => a + b.procMs, 0) / active.length : 0;
  let passed = false;
  let note: string;
  if (!s.enabled) {
    note = "El control estaba en pausa: con la ventana oculta la detección se suspende para ahorrar CPU. Activá el control antes de ocultar para probar.";
  } else if (durationSec < BG_TEST_MIN_SEC) {
    note = `Faltó tiempo: la prueba pide al menos ${BG_TEST_MIN_SEC} s en la bandeja.`;
  } else if (avgFps >= 15 && minFps >= 10 && (rustBps === null || rustBps >= 10)) {
    passed = true;
    note = "El seguimiento siguió a buen ritmo con la ventana oculta.";
  } else {
    note =
      "El ritmo bajó con la ventana oculta. Revisá el registro de diagnóstico y si Windows aplica «modo eficiencia» a GestoPuntero en el Administrador de tareas.";
  }
  return {
    durationSec,
    avgFps,
    minFps,
    avgProcMs,
    rustBatchesPerSec: rustBps,
    enabledWhileHidden: s.enabled,
    passed,
    finishedAt: now,
    note,
  };
}

export function backgroundLogLine(r: BackgroundTestResult): string {
  return (
    `prueba de segundo plano: ${r.durationSec.toFixed(0)} s, fps medio ${r.avgFps.toFixed(1)}, mínimo ${r.minFps.toFixed(1)}, ` +
    `inferencia ${r.avgProcMs.toFixed(1)} ms, lotes a Rust ${r.rustBatchesPerSec?.toFixed(1) ?? "n/d"}/s → ${r.passed ? "OK" : "NO OK"}`
  );
}
