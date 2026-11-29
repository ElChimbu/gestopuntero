// Cámara: apertura con mensajes de error en castellano, envío de cuadros al worker (flujo, pista
// o, como último recurso, imágenes copiadas de la vista previa), vista previa y medición de fps.

import type { ToWorker } from "./protocol";

export type CameraErrorKind = "denied" | "busy" | "notfound" | "disconnected" | "unsupported" | "other";

export interface CameraError {
  kind: CameraErrorKind;
  message: string;
}

export type CaptureMode = "flujo en worker" | "pista en worker" | "imágenes desde la interfaz";

export interface CameraInfo {
  deviceId: string;
  label: string;
}

declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack; maxBufferSize?: number });
  readonly readable: ReadableStream<VideoFrame>;
}

export const CAMERA_LOST: CameraError = {
  kind: "disconnected",
  message:
    "Se perdió la cámara (desconectada o tomada por otra aplicación). Se liberó el botón del mouse. Al reconectarla se reanuda sola; también podés tocar Reintentar.",
};

export function describeCameraError(e: unknown): CameraError {
  const name = (e as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return {
      kind: "denied",
      message:
        "Windows no permite usar la cámara. Abrí Configuración → Privacidad y seguridad → Cámara y activá «Acceso a la cámara» y «Permitir que las aplicaciones de escritorio accedan a la cámara». Después tocá Reintentar.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return {
      kind: "busy",
      message:
        "La cámara está ocupada por otra aplicación (Teams, Zoom, Cámara de Windows, un navegador…). Cerrala o elegí otra cámara y tocá Reintentar.",
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
    return {
      kind: "notfound",
      message: "No se encontró la cámara seleccionada. Conectala o elegí otra de la lista.",
    };
  }
  return { kind: "other", message: `No se pudo abrir la cámara (${name || String(e)}).` };
}

export async function listCameras(): Promise<CameraInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === "videoinput")
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Cámara ${i + 1}` }));
}

export type OpenResult =
  | { ok: true; track: MediaStreamTrack; deviceId: string | null; label: string; aspect: number | null }
  | { ok: false; error: CameraError };

export interface CameraHooks {
  send(msg: ToWorker, transfer?: Transferable[]): void;
  /** la pista terminó (cámara desconectada o tomada por otra app) */
  onEnded(track: MediaStreamTrack): void;
  onCaptureMode(mode: CaptureMode): void;
}

export class Camera {
  private stream: MediaStream | null = null;
  private current: MediaStreamTrack | null = null;
  private preview: HTMLVideoElement | null = null;
  private bitmapLoopActive = false;
  private fps = 0;
  private fpsAt = 0;
  private fpsLoop: HTMLVideoElement | null = null;

  constructor(private readonly hooks: CameraHooks) {}

  get track(): MediaStreamTrack | null {
    return this.current;
  }

  /** Abre la cámara pidiendo ~640 px de ancho y la proporción indicada. */
  async open(deviceId: string | null, aspect: number): Promise<OpenResult> {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      return { ok: false, error: { kind: "unsupported", message: "Este entorno no permite acceder a cámaras." } };
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          width: { ideal: 640 },
          height: { ideal: Math.round(640 / aspect) },
          aspectRatio: { ideal: aspect },
          frameRate: { ideal: 30, max: 60 },
        },
      });
    } catch (e) {
      return { ok: false, error: describeCameraError(e) };
    }
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    this.current = track;
    track.addEventListener("ended", () => {
      if (track === this.current) this.hooks.onEnded(track);
    });
    const ts = track.getSettings();
    if (this.preview) this.attachPreview(this.preview);
    return {
      ok: true,
      track,
      deviceId: ts.deviceId ?? deviceId ?? null,
      label: track.label || "Cámara",
      aspect: ts.width && ts.height ? ts.width / ts.height : null,
    };
  }

  /** Libera la webcam y corta el envío de cuadros. */
  stop(): void {
    this.bitmapLoopActive = false;
    this.hooks.send({ type: "stopStream" });
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.current = null;
    if (this.preview) this.preview.srcObject = null;
  }

  /** Conecta los cuadros de la pista actual al worker, con el mejor método disponible. */
  connectToWorker(): void {
    const track = this.current;
    if (!track) return;
    // 1) Preferido: flujo de VideoFrames transferido al worker (no depende del hilo de la UI).
    if (typeof MediaStreamTrackProcessor !== "undefined") {
      try {
        const proc = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 });
        this.hooks.send({ type: "stream", readable: proc.readable }, [proc.readable as unknown as Transferable]);
        this.hooks.onCaptureMode("flujo en worker");
        return;
      } catch (e) {
        console.warn("MediaStreamTrackProcessor en ventana falló", e);
      }
    }
    // 2) Transferir la pista al worker.
    try {
      const clone = track.clone();
      this.hooks.send({ type: "track", track: clone }, [clone as unknown as Transferable]);
      this.hooks.onCaptureMode("pista en worker");
      return;
    } catch {
      /* el WebView no transfiere pistas */
    }
    this.startBitmapLoop();
  }

  /** Último recurso: copiar frames del <video> (depende de que la ventana esté visible). */
  startBitmapLoop(): void {
    this.hooks.onCaptureMode("imágenes desde la interfaz");
    if (this.bitmapLoopActive) return;
    this.bitmapLoopActive = true;
    const loop = async () => {
      const v = this.preview;
      if (!this.bitmapLoopActive || !this.current) return;
      if (v && v.readyState >= 2) {
        try {
          const bmp = await createImageBitmap(v);
          this.hooks.send({ type: "bitmap", bitmap: bmp }, [bmp]);
        } catch {
          /* frame no disponible */
        }
      }
      if (v && "requestVideoFrameCallback" in v) v.requestVideoFrameCallback(() => void loop());
      else setTimeout(() => void loop(), 33);
    };
    void loop();
  }

  attachPreview(video: HTMLVideoElement | null): void {
    this.preview = video;
    if (video) this.watchFps(video);
    if (video && this.stream && video.srcObject !== this.stream) {
      video.srcObject = this.stream;
      video.muted = true;
      void video.play().catch(() => {});
    }
  }

  /**
   * Cuadros por segundo que entrega la cámara, contando los que muestra la vista previa. No se
   * mide en el worker: si el reconocimiento va lento, el worker recibe menos cuadros aunque la
   * cámara mande 30. null si no hay una medición reciente (por ejemplo, con la ventana oculta).
   */
  videoFps(now = performance.now()): number | null {
    return now - this.fpsAt < 2500 ? this.fps : null;
  }

  private watchFps(video: HTMLVideoElement) {
    if (this.fpsLoop === video || !("requestVideoFrameCallback" in video)) return;
    this.fpsLoop = video;
    let last: { t: number; n: number } | null = null;
    const cb = (now: number, meta: { presentedFrames: number }) => {
      if (this.fpsLoop !== video) return;
      if (!last) last = { t: now, n: meta.presentedFrames };
      else if (now - last.t >= 1000) {
        this.fps = ((meta.presentedFrames - last.n) * 1000) / (now - last.t);
        this.fpsAt = performance.now();
        last = { t: now, n: meta.presentedFrames };
      }
      video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  }
}
