// Gestos propios (Mis gestos): de lo registrado por zonas a una plantilla, con avisos si la postura
// choca con un gesto del motor, con el uso normal o con otro gesto propio. Puro, sin DOM.

import {
  buildTemplate,
  DESCRIPTOR_LEN,
  templateDistance,
  templateSamples,
  type CustomGesture,
  type Hotkey,
  type NegativeSample,
  type PoseSample,
  type PoseTemplate,
} from "../engine/customPose";
import { MAX_NEGATIVES } from "./enrollment";
import { POSES } from "./recorder";

/** cuántos gestos propios se guardan como mucho (cada uno pesa unos 20 KB en la configuración) */
export const MAX_CUSTOM_GESTURES = 8;
/** cuadros mínimos para armar la plantilla */
export const MIN_CUSTOM_FRAMES = 15;

export interface TemplateResult {
  template: PoseTemplate | null;
  /** por qué no se pudo, o null */
  error: string | null;
  /** avisos (la plantilla igual se guarda) */
  warnings: string[];
  /** zonas (perspectivas) que reconoce */
  zones: number;
}

const RULE_NAMES: Record<string, string> = {
  ...Object.fromEntries(POSES.map((p) => [p.id, p.title])),
  open: "Palma abierta",
  // las reglas todavía leen estas posturas aunque ya no se graben ni sean un modo de clic
  pistol: "Pistola cargada",
  trigger: "Gatillo abajo",
};

/** Nombre visible de una lectura de las reglas. */
export function ruleName(label: string): string {
  return RULE_NAMES[label] ?? (label === "other" ? "otra postura" : label);
}

/** Cuántas perspectivas (zonas) tiene guardadas un gesto. */
export function zoneCount(t: PoseTemplate): number {
  return t.views ? new Set(t.views).size : 1;
}

/**
 * Arma la plantilla. `base`: el gesto que se está mejorando (sus zonas se conservan y se suman las
 * nuevas). `others`: los demás gestos propios, para avisar si se parecen.
 */
export function templateFromEnrollment(
  samples: readonly PoseSample[],
  negatives: readonly NegativeSample[],
  others: readonly CustomGesture[],
  base?: PoseTemplate,
): TemplateResult {
  const all = base ? [...templateSamples(base), ...samples] : samples;
  const built = buildTemplate(all, {
    minFrames: MIN_CUSTOM_FRAMES,
    negatives,
    keepConflicts: base?.conflicts,
  });
  if (!built) {
    return {
      template: null,
      error: "Se vio muy poco tu mano. Probá de nuevo con la mano bien a la vista y más luz.",
      warnings: [],
      zones: 0,
    };
  }
  const { template } = built;
  const warnings: string[] = [];
  const named = template.conflicts.filter((c) => c !== "open").map((c) => `«${RULE_NAMES[c] ?? c}»`);
  if (named.length) {
    warnings.push(
      `Desde algún ángulo se parece a ${named.join(", ")}, un gesto del motor: puede chocar con ese gesto. Si molesta, grabá una postura más distinta.`,
    );
  }
  if (built.nearNegatives) {
    warnings.push("Se parece a cómo usás la mano normalmente: para que no se dispare solo, va a pedir la postura bien exacta.");
  }
  for (const g of others) {
    // la mitad de lo grabado cae dentro del umbral del otro: son casi la misma postura
    const close = template.frames.filter((f) => templateDistance(g.template, f) < g.template.threshold).length;
    if (close > template.frames.length / 2) warnings.push(`Se parece mucho a tu gesto «${g.name}»: puede confundirlos.`);
  }
  return { template, error: null, warnings, zones: built.zones };
}

/** zona libre para una perspectiva agregada a mano */
export function nextExtraZone(t: PoseTemplate): number {
  return Math.max(5, ...(t.views ?? [0])) + 1;
}

export function newCustomGesture(name: string, hotkey: Hotkey, template: PoseTemplate, now = Date.now()): CustomGesture {
  return { id: now.toString(36), name: name.trim() || "Mi gesto", hotkey, template, enabled: true };
}

const isVec = (f: unknown): f is number[] =>
  Array.isArray(f) && f.length === DESCRIPTOR_LEN && f.every((v) => typeof v === "number" && Number.isFinite(v));

/**
 * Lo guardado en la configuración (de otra versión o editado a mano) que no sirve se descarta. Los
 * gestos de antes de las zonas (un solo `conflict`, sin `views`) siguen valiendo tal cual.
 */
export function sanitizeCustomGestures(v: unknown): CustomGesture[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (g): g is CustomGesture & { template: { conflict?: string | null } } =>
        g &&
        typeof g.id === "string" &&
        typeof g.name === "string" &&
        g.hotkey &&
        typeof g.hotkey.vk === "number" &&
        g.template &&
        Array.isArray(g.template.frames) &&
        g.template.frames.length > 0 &&
        g.template.frames.every(isVec) &&
        typeof g.template.threshold === "number",
    )
    .slice(0, MAX_CUSTOM_GESTURES)
    .map((g) => {
      const t = g.template;
      const conflicts = Array.isArray(t.conflicts)
        ? t.conflicts.filter((c): c is string => typeof c === "string")
        : typeof t.conflict === "string"
          ? [t.conflict]
          : [];
      const views =
        Array.isArray(t.views) && t.views.length === t.frames.length && t.views.every((z) => typeof z === "number")
          ? t.views
          : undefined;
      const weights = isVec(t.weights) ? t.weights : undefined;
      const template: PoseTemplate = { frames: t.frames, threshold: t.threshold, conflicts };
      if (views) template.views = views;
      if (weights) template.weights = weights;
      return { id: g.id, name: g.name, hotkey: g.hotkey, enabled: g.enabled !== false, template };
    });
}

export function sanitizeNegatives(v: unknown): NegativeSample[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((n): n is { d: number[]; label: string } => n && isVec(n.d) && typeof n.label === "string")
    .slice(0, MAX_NEGATIVES)
    .map((n) => ({ d: n.d, label: n.label }));
}
