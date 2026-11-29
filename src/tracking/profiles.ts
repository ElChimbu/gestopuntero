import type { CalibrationRect } from "../engine/types";
import { loadCalibration, type StoredCalibration } from "./settings";

/**
 * Perfiles de calibración por cámara: "Escritorio" y "Sillón". Desde el sillón la mano se ve
 * más chica y recorre menos imagen, así que cada lugar necesita su propio alcance. En modo
 * automático se elige el perfil cuyo tamaño de mano (medido al calibrar) se parece más al actual.
 */

export type ProfileId = "desk" | "sofa";
export type ProfileMode = "auto" | ProfileId;

export const PROFILE_IDS: ProfileId[] = ["desk", "sofa"];
export const PROFILE_NAMES: Record<ProfileId, string> = { desk: "Escritorio", sofa: "Sillón" };

export interface Profile extends StoredCalibration {
  /** largo de palma (alto de imagen) medido durante la calibración */
  palm?: number;
}

export interface CameraProfiles {
  profiles: Partial<Record<ProfileId, Profile>>;
  mode: ProfileMode;
}

const KEY = "gp.profiles.v1.";

function key(deviceId: string | null, label: string) {
  return KEY + (deviceId || "label:" + label);
}

function get(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

function set(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* sin almacenamiento */
  }
}

/** Carga los perfiles; la calibración única de versiones anteriores pasa a ser "Escritorio". */
export function loadProfiles(deviceId: string | null, label: string): CameraProfiles {
  const raw = get(key(deviceId, label)) ?? (label ? get(key(null, label)) : null);
  if (raw) {
    try {
      const p = JSON.parse(raw) as CameraProfiles;
      if (p && p.profiles) return { profiles: p.profiles, mode: p.mode ?? "auto" };
    } catch {
      /* se ignora */
    }
  }
  const old = loadCalibration(deviceId, label);
  return { profiles: old ? { desk: old } : {}, mode: "auto" };
}

export function saveProfiles(deviceId: string | null, label: string, p: CameraProfiles): void {
  const v = JSON.stringify(p);
  set(key(deviceId, label), v);
  if (label) set(key(null, label), v);
}

export function makeProfile(
  rect: CalibrationRect,
  label: string,
  aspect: number | null,
  palm: number | null,
): Profile {
  return { rect, savedAt: Date.now(), cameraLabel: label, aspect: aspect ?? undefined, palm: palm ?? undefined };
}

/** Elige el perfil en uso. En automático compara el tamaño de la mano con el de cada perfil. */
export class ProfileSelector {
  private samples: { t: number; palm: number }[] = [];
  private candidate: { id: ProfileId; since: number } | null = null;
  current: ProfileId | null = null;

  /** Olvida la elección (cambio de cámara). */
  reset(): void {
    this.samples = [];
    this.candidate = null;
    this.current = null;
  }

  /**
   * @param palm largo de palma de la mano que controla (null si no hay mano)
   * @param calm la mano está solo apuntando (no se cambia de perfil en medio de un gesto)
   * @returns el perfil nuevo si cambió, o null
   */
  update(cp: CameraProfiles, palm: number | null, t: number, calm: boolean): ProfileId | null {
    const available = PROFILE_IDS.filter((id) => cp.profiles[id]);
    const before = this.current;
    if (palm !== null && palm > 0) this.samples.push({ t, palm });
    while (this.samples.length && this.samples[0].t < t - 1500) this.samples.shift();

    if (!available.length) {
      this.current = null;
    } else if (cp.mode !== "auto") {
      this.current = cp.profiles[cp.mode] ? cp.mode : available[0];
    } else if (available.length === 1) {
      this.current = available[0];
    } else {
      this.current = this.autoPick(cp, available, t, calm);
    }
    return this.current !== before ? this.current : null;
  }

  private autoPick(cp: CameraProfiles, available: ProfileId[], t: number, calm: boolean): ProfileId {
    const fallback = this.current ?? (cp.profiles.desk ? "desk" : available[0]);
    const withPalm = available.filter((id) => cp.profiles[id]!.palm);
    if (withPalm.length < 2 || this.samples.length < 10) return fallback;
    const sorted = this.samples.map((s) => s.palm).sort((a, b) => a - b);
    const palm = sorted[Math.floor(sorted.length / 2)];
    const dist = (id: ProfileId) => Math.abs(Math.log(palm / cp.profiles[id]!.palm!));
    const best = withPalm.reduce((a, b) => (dist(a) <= dist(b) ? a : b));
    if (this.current === null) return best; // primera elección: inmediata
    if (best === this.current) {
      this.candidate = null;
      return this.current;
    }
    // Cambiar solo si es claramente mejor (15 %), sostenido 1,5 s y sin un gesto en curso.
    if (dist(best) > dist(this.current) - Math.log(1.15)) {
      this.candidate = null;
      return this.current;
    }
    if (!this.candidate || this.candidate.id !== best) {
      this.candidate = { id: best, since: t };
      return this.current;
    }
    if (calm && t - this.candidate.since >= 1500) {
      this.candidate = null;
      return best;
    }
    return this.current;
  }
}
