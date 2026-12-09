// Registro de un gesto propio por zonas, como registrar una huella: la app pide la postura de
// frente, girada a cada costado, inclinada, rotada y más lejos, y va llenando cada zona con lo que
// ve. Al final (si hace falta) graba unos segundos de «uso normal» para que el umbral no los
// alcance. Puro, sin DOM: recibe la mano cruda de cada cuadro.

import {
  angleDiff,
  descriptorDistance,
  GUIDED_ZONES,
  handView,
  poseDescriptor,
  type HandView,
  type NegativeSample,
  type PoseSample,
} from "../engine/customPose";
import { computeFeatures } from "../engine/features";
import type { Vec3 } from "../engine/types";
import { ruleLabel, type RawHand } from "./recorder";

export const PREP_MS = 2000;
/** muestras para dar por llena una zona */
export const ZONE_NEED = 10;
/** muestras que se juntan por zona como mucho */
const ZONE_MAX = 16;
/** cuadros de frente que fijan la referencia de ángulos y tamaño */
const REF_FRAMES = 4;
/** sin terminar en este tiempo, se guarda lo que haya (si alcanza) */
export const ZONES_MAX_MS = 60_000;
/** «uso normal»: cuánto se graba */
export const NEGATIVES_MS = 5000;
export const MAX_NEGATIVES = 40;
/** perspectiva agregada: cuánto se graba */
export const EXTRA_MS = 1500;
const EXTRA_MIN = 8;
/** para terminar antes: de frente y al menos estas zonas más */
export const MIN_OTHER_ZONES = 2;

// Una muestra cuenta si se parece a lo de frente o viene en cadena de lo recién aceptado (al girar
// la mano cambia de a poco); un salto (otra postura, la mano bajando) no cuenta.
const ANCHOR_DIST = 0.8;
const CHAIN_DIST = 0.6;
const CHAIN_LEN = 12;
/** sin mano este tiempo, la cadena se corta (hay que volver a pasar por algo parecido a lo de frente) */
const CHAIN_GAP_MS = 1000;

export interface ZoneDef {
  id: number;
  title: string;
}

export const ZONES: readonly ZoneDef[] = [
  { id: 0, title: "De frente" },
  { id: 1, title: "Girada a un costado" },
  { id: 2, title: "Girada al otro" },
  { id: 3, title: "Inclinada" },
  { id: 4, title: "Rotada" },
  { id: 5, title: "Más lejos" },
];

/** En qué zona cae la mano según su diferencia con la referencia; −1 si en ninguna (de paso). */
export function zoneOf(v: HandView, ref: HandView): number {
  const yaw = angleDiff(v.yaw, ref.yaw);
  const pitch = angleDiff(v.pitch, ref.pitch);
  const roll = angleDiff(v.roll, ref.roll);
  const ay = Math.abs(yaw);
  const ap = Math.abs(pitch);
  const ar = Math.abs(roll);
  const size = v.size / Math.max(ref.size, 1e-6);
  if (size < 0.75 && ay < 15 && ap < 15) return 5;
  if (ay >= 22) return yaw > 0 ? 1 : 2;
  if (ap >= 20) return 3;
  if (ar >= 25) return 4;
  if (ay < 12 && ap < 12 && ar < 15 && size >= 0.8) return 0;
  return -1;
}

export type EnrollMode = "zones" | "extra";
export type EnrollPhase = "prep" | "zones" | "extra" | "negatives" | "done" | "failed";

export interface EnrollView {
  mode: EnrollMode;
  phase: EnrollPhase;
  /** avance de la fase con tiempo (preparación, uso normal, perspectiva agregada), 0..1 */
  progress: number;
  /** muestras por zona (solo en el modo por zonas) */
  zones: { id: number; title: string; count: number; need: number }[];
  /** qué pedirle al usuario ahora */
  hint: string;
  handVisible: boolean;
  /** el último cuadro sumó a alguna zona */
  counting: boolean;
  /** ya se puede terminar con lo que hay */
  canFinish: boolean;
}

export interface EnrollResult {
  samples: PoseSample[];
  negatives: NegativeSample[];
}

export type Th = { pinchClose: number; triggerClose: number; tipWeight: number };

function vec(a: Float32Array | null): Vec3[] | null {
  if (!a) return null;
  const out: Vec3[] = [];
  for (let i = 0; i + 2 < a.length; i += 3) out.push({ x: a[i], y: a[i + 1], z: a[i + 2] });
  return out;
}

export interface HandRead {
  d: Float32Array;
  view: HandView;
  label: string;
}

/** La mano cruda de un cuadro: descriptor, hacia dónde mira y cómo la leen las reglas. */
export function readRaw(raw: RawHand, th: Th): HandRead | null {
  const lm = vec(raw.lm)!;
  const world = vec(raw.world);
  const d = poseDescriptor(lm, world, raw.aspect, raw.handedness);
  const view = handView(lm, world, raw.aspect);
  const f = computeFeatures({ landmarks: lm, world, aspect: raw.aspect, handedness: raw.handedness }, th.tipWeight);
  if (!d || !view || !f) return null;
  return { d, view, label: ruleLabel(f, th) };
}

export class GestureEnrollment {
  phase: EnrollPhase = "prep";
  private phaseT: number;
  private ref: HandView | null = null;
  private refBuf: { view: HandView; d: Float32Array; label: string }[] = [];
  private readonly zones: PoseSample[][] = Array.from({ length: GUIDED_ZONES }, () => []);
  private readonly extra: PoseSample[] = [];
  private chain: Float32Array[] = [];
  private lastSeen = -Infinity;
  private readonly negatives: NegativeSample[] = [];
  private negTick = 0;
  private handVisible = false;
  private counting = false;
  /** motivo si falló */
  error: string | null = null;

  /**
   * `mode`: «zones» = registro guiado completo; «extra» = agregar una perspectiva suelta (la zona
   * `extraZone`). `withNegatives`: al final grabar unos segundos de uso normal.
   */
  constructor(
    t: number,
    private readonly th: Th,
    readonly mode: EnrollMode = "zones",
    private readonly withNegatives = false,
    private readonly extraZone = GUIDED_ZONES,
  ) {
    this.phaseT = t;
  }

  get done(): boolean {
    return this.phase === "done" || this.phase === "failed";
  }

  frame(raw: RawHand | null, t: number): void {
    if (this.done) return;
    this.handVisible = raw !== null;
    this.counting = false;
    const read = raw ? readRaw(raw, this.th) : null;
    if (read) {
      // sin mano un rato, la cadena se corta: hay que volver a pasar por algo parecido a lo de frente
      if (t - this.lastSeen > CHAIN_GAP_MS) this.chain = [];
      this.lastSeen = t;
    }

    switch (this.phase) {
      case "prep":
        if (t - this.phaseT >= PREP_MS) this.next(this.mode === "zones" ? "zones" : "extra", t);
        break;
      case "zones":
        if (read) this.zoneFrame(read);
        if (this.zonesComplete()) this.finishZones(t);
        else if (t - this.phaseT >= ZONES_MAX_MS) {
          if (this.canFinish) this.finishZones(t);
          else this.fail("No se llegaron a grabar suficientes perspectivas. Probá de nuevo con la mano bien a la vista y más luz.");
        }
        break;
      case "extra":
        if (read) {
          this.extra.push({ d: read.d, zone: this.extraZone, label: read.label });
          this.counting = true;
        }
        if (t - this.phaseT >= EXTRA_MS && this.extra.length >= EXTRA_MIN) this.next("done", t);
        else if (t - this.phaseT >= EXTRA_MS * 3) this.fail("Se vio muy poco tu mano. Probá de nuevo con más luz.");
        break;
      case "negatives":
        // uno de cada dos cuadros: más variedad en el mismo tiempo
        if (read && this.negatives.length < MAX_NEGATIVES && this.negTick++ % 2 === 0) {
          this.negatives.push({ d: Array.from(read.d, (v) => Math.round(v * 1000) / 1000), label: read.label });
        }
        if (t - this.phaseT >= NEGATIVES_MS) this.next("done", t);
        break;
      default:
        break;
    }
  }

  /** Terminar con lo que hay (zonas) o saltear el uso normal. */
  finishNow(t: number): void {
    if (this.phase === "zones" && this.canFinish) this.finishZones(t);
    else if (this.phase === "negatives") this.next("done", t);
  }

  get canFinish(): boolean {
    if (this.mode !== "zones") return false;
    const full = this.zones.map((z) => z.length >= ZONE_NEED);
    return full[0] && full.slice(1).filter(Boolean).length >= MIN_OTHER_ZONES;
  }

  result(): EnrollResult {
    const samples = this.mode === "zones" ? this.zones.flat() : [...this.extra];
    return { samples, negatives: [...this.negatives] };
  }

  view(t: number): EnrollView {
    const el = t - this.phaseT;
    const progress =
      this.phase === "prep"
        ? el / PREP_MS
        : this.phase === "negatives"
          ? el / NEGATIVES_MS
          : this.phase === "extra"
            ? el / EXTRA_MS
            : 0;
    return {
      mode: this.mode,
      phase: this.phase,
      progress: Math.min(Math.max(progress, 0), 1),
      zones:
        this.mode === "zones"
          ? ZONES.map((z) => ({ id: z.id, title: z.title, count: Math.min(this.zones[z.id].length, ZONE_NEED), need: ZONE_NEED }))
          : [],
      hint: this.hint(),
      handVisible: this.handVisible,
      counting: this.counting,
      canFinish: this.canFinish,
    };
  }

  // ───────────────────────────── interno ─────────────────────────────

  private zoneFrame(r: HandRead): void {
    if (!this.ref) {
      // la referencia: los primeros cuadros, tal como la persona hace el gesto de frente
      this.refBuf.push(r);
      if (this.refBuf.length < REF_FRAMES) return;
      const base = this.refBuf[0].view;
      const avg = (k: "yaw" | "pitch" | "roll") =>
        base[k] + this.refBuf.reduce((a, x) => a + angleDiff(x.view[k], base[k]), 0) / this.refBuf.length;
      this.ref = {
        yaw: avg("yaw"),
        pitch: avg("pitch"),
        roll: avg("roll"),
        size: this.refBuf.reduce((a, x) => a + x.view.size, 0) / this.refBuf.length,
      };
      for (const x of this.refBuf) this.add(0, x);
      this.refBuf = [];
      return;
    }
    const near = (pool: readonly ArrayLike<number>[], lim: number) => pool.some((p) => descriptorDistance(p, r.d) < lim);
    const ok = near(this.zones[0].map((x) => x.d), ANCHOR_DIST) || near(this.chain, CHAIN_DIST);
    if (!ok) return;
    this.chain.push(r.d);
    if (this.chain.length > CHAIN_LEN) this.chain.shift();
    const z = zoneOf(r.view, this.ref);
    if (z >= 0) this.add(z, r);
  }

  private add(zone: number, r: { d: Float32Array; label: string }): void {
    const list = this.zones[zone];
    if (list.length >= ZONE_MAX) return;
    list.push({ d: r.d, zone, label: r.label });
    this.counting = true;
  }

  private zonesComplete(): boolean {
    return this.zones.every((z) => z.length >= ZONE_NEED);
  }

  private finishZones(t: number): void {
    this.next(this.withNegatives ? "negatives" : "done", t);
  }

  private next(p: EnrollPhase, t: number): void {
    this.phase = p;
    this.phaseT = t;
  }

  private fail(msg: string): void {
    this.phase = "failed";
    this.error = msg;
  }

  private hint(): string {
    switch (this.phase) {
      case "prep":
        return this.mode === "zones"
          ? "Poné la mano en tu gesto, de frente a la cámara, como lo harías siempre."
          : "Poné la mano en tu gesto tal como no lo reconoció.";
      case "extra":
        return "Sostenelo así…";
      case "negatives":
        return "Ahora usá la mano como siempre: apuntá, hacé pinza, cerrá el puño y abrila. Así no se confunde.";
      case "zones": {
        if (!this.ref || this.zones[0].length < ZONE_NEED) return "De frente, como lo harías siempre. Sostenelo.";
        const need = (z: number) => this.zones[z].length < ZONE_NEED;
        if (need(1) && need(2)) return "Sin cambiar el gesto, girá la mano hacia un costado, como abriendo una puerta.";
        if (need(1) || need(2)) return "Ahora girala hacia el otro costado.";
        if (need(3)) return "Inclinala: los dedos hacia la cámara, o hacia arriba.";
        if (need(4)) return "Rotala de costado, como girando una perilla.";
        if (need(5)) return "Alejala de la cámara (o echate un poco para atrás).";
        return "¡Listo!";
      }
      default:
        return "";
    }
  }
}
