// Gestos propios (Mis gestos): de las muestras grabadas a una plantilla, con avisos si la postura
// choca con un gesto del motor o con otro gesto propio. Puro, sin DOM.

import {
  buildTemplate,
  poseDescriptor,
  templateDistance,
  type CustomGesture,
  type Hotkey,
  type PoseTemplate,
} from "../engine/customPose";
import { computeFeatures } from "../engine/features";
import { POSES, ruleLabel, toVec3, type Sample } from "./recorder";

/** cuántos gestos propios se guardan como mucho (cada uno pesa unos 7 KB en la configuración) */
export const MAX_CUSTOM_GESTURES = 8;
/** cuadros mínimos para armar la plantilla */
export const MIN_CUSTOM_FRAMES = 15;

export interface TemplateResult {
  template: PoseTemplate | null;
  /** por qué no se pudo, o null */
  error: string | null;
  /** avisos (la plantilla igual se guarda) */
  warnings: string[];
}

const RULE_NAMES: Record<string, string> = {
  ...Object.fromEntries(POSES.map((p) => [p.id, p.title])),
  open: "Palma abierta",
};

export function templateFromSamples(
  samples: readonly Sample[],
  existing: readonly CustomGesture[],
  th: { pinchClose: number; triggerClose: number; tipWeight: number },
): TemplateResult {
  const descs: Float32Array[] = [];
  const labels: string[] = [];
  for (const s of samples) {
    const lm = toVec3(s.lm);
    const world = s.world ? toVec3(s.world) : null;
    const d = poseDescriptor(lm, world, s.aspect, s.hand);
    const f = computeFeatures({ landmarks: lm, world, aspect: s.aspect, handedness: s.hand }, th.tipWeight);
    if (!d || !f) continue;
    descs.push(d);
    labels.push(ruleLabel(f, th));
  }
  const template = buildTemplate(descs, labels, MIN_CUSTOM_FRAMES);
  if (!template) {
    return {
      template: null,
      error: "Se vio muy poco tu mano. Probá de nuevo con la mano bien a la vista y más luz.",
      warnings: [],
    };
  }
  const warnings: string[] = [];
  if (template.conflict) {
    warnings.push(
      `Se parece a «${RULE_NAMES[template.conflict] ?? template.conflict}», un gesto del motor: puede chocar con ese gesto. Si molesta, grabá una postura más distinta.`,
    );
  }
  for (const g of existing) {
    // la mitad de lo grabado cae dentro del umbral del otro: son casi la misma postura
    const close = template.frames.filter((f) => templateDistance(g.template, f) < g.template.threshold).length;
    if (close > template.frames.length / 2) warnings.push(`Se parece mucho a tu gesto «${g.name}»: puede confundirlos.`);
  }
  return { template, error: null, warnings };
}

export function newCustomGesture(name: string, hotkey: Hotkey, template: PoseTemplate, now = Date.now()): CustomGesture {
  return { id: now.toString(36), name: name.trim() || "Mi gesto", hotkey, template, enabled: true };
}

/** Lo guardado en la configuración (de otra versión o editado a mano) que no sirve se descarta. */
export function sanitizeCustomGestures(v: unknown): CustomGesture[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (g): g is CustomGesture =>
        g &&
        typeof g.id === "string" &&
        typeof g.name === "string" &&
        g.hotkey &&
        typeof g.hotkey.vk === "number" &&
        g.template &&
        Array.isArray(g.template.frames) &&
        g.template.frames.length > 0 &&
        g.template.frames.every((f: unknown) => Array.isArray(f) && f.length === 60) &&
        typeof g.template.threshold === "number",
    )
    .slice(0, MAX_CUSTOM_GESTURES)
    .map((g) => ({ ...g, enabled: g.enabled !== false, template: { ...g.template, conflict: g.template.conflict ?? null } }));
}
