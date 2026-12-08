// Reconocimiento del admin dentro del worker de seguimiento: carga el FaceLandmarker de MediaPipe
// solo cuando hace falta (registro o reclamo de la mano fija con «solo el admin») y lo corre
// únicamente en esos momentos, nunca en cada cuadro. Nada de imagen sale de acá: solo números.

import { FaceLandmarker } from "@mediapipe/tasks-vision";
import {
  AdminVote,
  FaceEnrollment,
  faceBox,
  faceDistance,
  faceSignature,
  pickFaceForHand,
  type FaceBox,
  type FaceTemplate,
  type GateVerdict,
} from "../engine/faceId";
import type { Vec2 } from "../engine/types";

type Fileset = Parameters<typeof FaceLandmarker.createFromOptions>[0];
type Frame = VideoFrame | ImageBitmap;

/** con la palma sostenida, desde qué avance del reclamo se empieza a mirar la cara */
const GATE_FROM = 0.2;
/** durante el reclamo, la cara se mira uno de cada tantos cuadros */
const GATE_EVERY = 2;
/** el registro se corta si no junta las muestras en este tiempo */
const ENROLL_TIMEOUT_MS = 20_000;

interface Face {
  sig: Float32Array | null;
  box: FaceBox;
}

export interface EnrollUpdate {
  progress: number;
  message: string | null;
  template: FaceTemplate | null;
  failed: string | null;
}

export class AdminFace {
  template: FaceTemplate | null = null;
  adminOnly = false;
  /** último parecido medido en un reclamo */
  lastScore: number | null = null;
  /** error al cargar el modelo (se muestra en lugar de rechazar en silencio) */
  loadError: string | null = null;

  private lm: FaceLandmarker | null = null;
  private loading: Promise<void> | null = null;
  private lastTs = 0;
  private vote = new AdminVote();
  private voteId = -1;
  private calls = 0;
  private enroll: FaceEnrollment | null = null;
  private enrollFrom: number | null = null;
  private enrollMsg: string | null = null;

  /** ¿Hay que pedir la cara al reclamar la mano fija? */
  get gating(): boolean {
    return this.adminOnly && this.template !== null;
  }

  get enrolling(): boolean {
    return this.enroll !== null;
  }

  /** Carga el modelo si todavía no está (una sola vez aunque se pida varias). */
  ensure(fileset: Fileset | null, url: string | null, delegate: "GPU" | "CPU" | null): void {
    if (this.lm || this.loading || !fileset || !url || !delegate) return;
    this.loading = FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: url, delegate },
      runningMode: "VIDEO",
      numFaces: 3,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    })
      .then((lm) => {
        this.lm = lm;
        this.loadError = null;
      })
      .catch((e) => {
        this.loadError = `No se pudo cargar el modelo de caras: ${String(e)}`;
      })
      .finally(() => {
        this.loading = null;
      });
  }

  /** Cierra el modelo (recuperación del reconocimiento o ya no hace falta). */
  close(): void {
    try {
      this.lm?.close();
    } catch {
      /* ya cerrado */
    }
    this.lm = null;
  }

  private detect(frame: Frame, t: number, aspect: number): Face[] | null {
    if (!this.lm) return null;
    const ts = Math.max(t, this.lastTs + 0.01);
    this.lastTs = ts;
    try {
      const res = this.lm.detectForVideo(frame, ts);
      return (res.faceLandmarks ?? []).map((pts) => ({ sig: faceSignature(pts, aspect), box: faceBox(pts) }));
    } catch {
      // un error del modelo de caras no tiene que tirar abajo el seguimiento de manos
      return null;
    }
  }

  /** Portero del reclamo: ¿la mano candidata es del admin? */
  gate(hand: Vec2, progress: number, claimId: number, t: number, frame: Frame, aspect: number): GateVerdict {
    if (claimId !== this.voteId) {
      this.voteId = claimId;
      this.vote.reset();
      this.calls = 0;
    }
    if (progress >= GATE_FROM && this.calls++ % GATE_EVERY === 0 && this.template) {
      const faces = this.detect(frame, t, aspect);
      if (faces) {
        const i = pickFaceForHand(
          faces.map((f) => f.box),
          hand,
        );
        const sig = i >= 0 ? faces[i].sig : null;
        const d = sig ? faceDistance(sig, this.template) : null;
        this.vote.add(d);
        if (d !== null) this.lastScore = Math.round(d * 100) / 100;
      }
    }
    return this.vote.verdict(progress, t);
  }

  startEnroll(): void {
    this.enroll = new FaceEnrollment();
    this.enrollFrom = null;
    this.enrollMsg = null;
  }

  cancelEnroll(): void {
    this.enroll = null;
  }

  /** Un cuadro del registro; devuelve qué informar (o null si no hay registro en curso). */
  enrollFrame(frame: Frame, t: number, aspect: number): EnrollUpdate | null {
    const e = this.enroll;
    if (!e) return null;
    if (!this.lm) {
      if (this.loadError) {
        this.enroll = null;
        return { progress: 0, message: null, template: null, failed: this.loadError };
      }
      return { progress: 0, message: "Cargando el reconocimiento de caras…", template: null, failed: null };
    }
    this.enrollFrom ??= t;
    const faces = this.detect(frame, t, aspect);
    if (faces) this.enrollMsg = e.add(faces.length, faces.length === 1 ? faces[0].sig : null);
    const template = e.done(Date.now());
    if (template) {
      this.enroll = null;
      return { progress: 1, message: null, template, failed: null };
    }
    if (t - this.enrollFrom > ENROLL_TIMEOUT_MS) {
      this.enroll = null;
      return {
        progress: e.progress,
        message: null,
        template: null,
        failed: `No pude registrar tu cara${this.enrollMsg ? `: ${this.enrollMsg.toLowerCase()}` : ""}. Probá de nuevo.`,
      };
    }
    return { progress: e.progress, message: this.enrollMsg, template: null, failed: null };
  }
}
