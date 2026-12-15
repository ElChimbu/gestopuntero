// Modelo de caras con expresiones y orientación de la cabeza, dentro del worker de seguimiento.
// Lo usan el modo cara y su prueba de rendimiento; se carga al usarlo y se cierra al dejar de
// usarlo. Nada de imagen sale de acá: solo las expresiones, los ángulos y el puntero de la cabeza.

import { FaceLandmarker } from "@mediapipe/tasks-vision";
import { exprFromBlendshapes, facePointer, headAngles, headRoll, type FaceReading } from "../engine/faceExpr";

type Fileset = Parameters<typeof FaceLandmarker.createFromOptions>[0];
type Frame = VideoFrame | ImageBitmap;

export class FaceRunner {
  /** error al cargar el modelo */
  loadError: string | null = null;
  /** dónde corre el modelo cargado */
  delegate: "GPU" | "CPU" | null = null;
  private lm: FaceLandmarker | null = null;
  private loading: Promise<void> | null = null;
  private lastTs = 0;
  /** se pidió el modelo y no se cerró: si termina de cargar después de cerrar, se descarta */
  private wanted = false;

  get ready(): boolean {
    return this.lm !== null;
  }

  get busy(): boolean {
    return this.loading !== null;
  }

  /** Carga el modelo si todavía no está (una sola vez aunque se pida varias). */
  ensure(fileset: Fileset | null, url: string | null, delegate: "GPU" | "CPU" | null, beforeCreate: () => Promise<void>): void {
    this.wanted = true;
    if (this.lm || this.loading || !fileset || !url || !delegate) return;
    this.loadError = null;
    this.loading = beforeCreate()
      .then(() =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: url, delegate },
          runningMode: "VIDEO",
          // el modo cara sigue a una sola persona
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        }),
      )
      .then((lm) => {
        if (this.wanted) {
          this.lm = lm;
          this.delegate = delegate;
        } else lm.close();
      })
      .catch((e) => {
        this.loadError = `No se pudo cargar el modelo de caras: ${String(e)}`;
      })
      .finally(() => {
        this.loading = null;
      });
  }

  /** Un cuadro: lo que leyó (null si no vio cara) y cuánto tardó el modelo. */
  detect(frame: Frame, t: number, aspect = 4 / 3): { reading: FaceReading | null; ms: number } | null {
    if (!this.lm) return null;
    const ts = Math.max(t, this.lastTs + 0.01);
    this.lastTs = ts;
    const t0 = performance.now();
    const res = this.lm.detectForVideo(frame, ts);
    const ms = performance.now() - t0;
    const cats = res.faceBlendshapes?.[0]?.categories;
    if (!res.faceLandmarks?.length || !cats) return { reading: null, ms };
    const angles = headAngles(res.facialTransformationMatrixes?.[0]?.data);
    return {
      reading: {
        expr: exprFromBlendshapes(cats),
        yaw: angles?.yaw ?? null,
        pitch: angles?.pitch ?? null,
        roll: headRoll(res.faceLandmarks[0], aspect),
        pointer: facePointer(res.faceLandmarks[0], aspect),
      },
      ms,
    };
  }

  close(): void {
    this.wanted = false;
    try {
      this.lm?.close();
    } catch {
      /* ya cerrado */
    }
    this.lm = null;
    this.delegate = null;
  }
}
