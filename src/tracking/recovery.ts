/**
 * Política de recuperación automática. Decide cuándo reiniciar la cámara o el worker de
 * seguimiento (por ejemplo al volver de la suspensión, cuando la cámara se congela sin avisar o
 * el reconocimiento deja de responder). Es pura y determinista: recibe el tiempo y devuelve
 * qué hacer, así se prueba sin cámara.
 */

export type RecoveryAction = "restartCamera" | "restartWorker" | "retryCamera";

/** Esperas crecientes entre intentos del mismo tipo (ms). */
const BACKOFF = [0, 10_000, 30_000, 60_000];
/** Reintentos de cámara con error (desconectada u ocupada). */
const RETRY_BACKOFF = [5_000, 10_000, 30_000, 60_000];
/** Segundos seguidos sin cuadros de la cámara para considerarla congelada. */
const STALL_STATS = 3;
/** Sin ningún mensaje del worker durante este tiempo: se lo da por colgado. */
const WORKER_SILENCE_MS = 6_000;
/** Tras este tiempo funcionando bien, se olvidan los intentos anteriores. */
const HEALTHY_RESET_MS = 60_000;

type Kind = "camera" | "worker" | "retry";

export class RecoveryPolicy {
  private stalled = 0;
  private lastWorkerMsg: number;
  private attempts: Record<Kind, number> = { camera: 0, worker: 0, retry: 0 };
  private nextAllowed: Record<Kind, number> = { camera: 0, worker: 0, retry: 0 };
  private healthySince: number | null = null;
  private errorSince: number | null = null;

  constructor(now: number) {
    this.lastWorkerMsg = now;
  }

  /** Cualquier mensaje del worker demuestra que sigue vivo. */
  workerMessage(now: number): void {
    this.lastWorkerMsg = now;
  }

  /** Estadísticas por segundo del worker. */
  stats(cameraFps: number, cameraRunning: boolean, now: number): RecoveryAction | null {
    this.lastWorkerMsg = now;
    if (!cameraRunning) {
      this.stalled = 0;
      return null;
    }
    if (cameraFps < 0.5) {
      this.stalled++;
      this.healthySince = null;
    } else {
      this.stalled = 0;
      this.healthySince ??= now;
      if (now - this.healthySince >= HEALTHY_RESET_MS) {
        this.attempts = { camera: 0, worker: 0, retry: 0 };
      }
    }
    if (this.stalled >= STALL_STATS && now >= this.nextAllowed.camera) {
      this.stalled = 0;
      return this.fire("camera", now, BACKOFF, "restartCamera");
    }
    return null;
  }

  /**
   * Revisión periódica (cada ~2 s).
   * @param cameraError la cámara está en error por desconexión u ocupación (no por permisos)
   */
  tick(now: number, workerStarted: boolean, cameraError: boolean): RecoveryAction | null {
    if (workerStarted && now - this.lastWorkerMsg > WORKER_SILENCE_MS && now >= this.nextAllowed.worker) {
      this.lastWorkerMsg = now;
      return this.fire("worker", now, BACKOFF, "restartWorker");
    }
    if (cameraError) {
      this.errorSince ??= now;
      const wait = RETRY_BACKOFF[Math.min(this.attempts.retry, RETRY_BACKOFF.length - 1)];
      if (now - this.errorSince >= wait && now >= this.nextAllowed.retry) {
        this.attempts.retry++;
        this.nextAllowed.retry = now + wait;
        return "retryCamera";
      }
    } else {
      this.errorSince = null;
      this.attempts.retry = 0;
      this.nextAllowed.retry = 0;
    }
    return null;
  }

  private fire(kind: Kind, now: number, backoff: number[], action: RecoveryAction): RecoveryAction {
    this.attempts[kind]++;
    this.nextAllowed[kind] = now + backoff[Math.min(this.attempts[kind], backoff.length - 1)];
    this.healthySince = null;
    return action;
  }
}
