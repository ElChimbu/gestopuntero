// Perfiles por aplicación: ajustes que cambian solos según la app al frente (por ejemplo, scroll
// más rápido en el navegador, sin inercia en Excel, o gestos en pausa en un juego).

import { CLICK_MODES, type ClickMode } from "../engine/types";
import type { Settings } from "./settings";

export interface AppProfile {
  /** ejecutable sin «.exe», en minúsculas */
  exe: string;
  /** los gestos no mueven el mouse mientras esta app está al frente (útil en juegos) */
  pause?: boolean;
  scrollSpeed?: number;
  scrollInertia?: boolean;
  smoothing?: number;
  clickMode?: ClickMode;
}

/** Campos que un perfil puede cambiar (el resto sale de los ajustes generales). */
export const OVERRIDABLE = ["scrollSpeed", "scrollInertia", "smoothing", "clickMode"] as const;
export type Overridable = (typeof OVERRIDABLE)[number];

import type { ForegroundApp } from "../native/bridge";
export type { ForegroundApp };

const FRIENDLY: Record<string, string> = {
  chrome: "Chrome",
  msedge: "Edge",
  firefox: "Firefox",
  brave: "Brave",
  opera: "Opera",
  excel: "Excel",
  winword: "Word",
  powerpnt: "PowerPoint",
  outlook: "Outlook",
  explorer: "Explorador de archivos",
  code: "VS Code",
  spotify: "Spotify",
  vlc: "VLC",
  steam: "Steam",
  discord: "Discord",
  teams: "Teams",
  "ms-teams": "Teams",
  zoom: "Zoom",
  acrobat: "Acrobat",
  notepad: "Bloc de notas",
};

/** Nombre para mostrar. `exe` vacío: el nativo no pudo leer el proceso (app desconocida). */
export function appName(exe: string): string {
  const k = exe.toLowerCase();
  return FRIENDLY[k] ?? (k ? k[0].toUpperCase() + k.slice(1) : "una app desconocida");
}

export function normalizeExe(exe: string): string {
  const k = exe.trim().toLowerCase();
  return k.endsWith(".exe") ? k.slice(0, -4) : k;
}

/**
 * Perfil de la app al frente. Un `exe` vacío (el nativo no pudo leer el nombre del proceso) es
 * una app desconocida: sin perfil, o sea ajustes generales y sin pausa.
 */
export function findProfile(list: readonly AppProfile[], exe: string | null | undefined): AppProfile | null {
  if (!exe) return null;
  const k = normalizeExe(exe);
  if (!k) return null;
  return list.find((p) => p.exe === k) ?? null;
}

/** Ajustes efectivos: los generales con lo que cambie el perfil de la app. */
export function applyAppProfile(st: Settings, p: AppProfile | null): Settings {
  if (!p) return st;
  const out = { ...st };
  if (p.scrollSpeed !== undefined) out.scrollSpeed = p.scrollSpeed;
  if (p.scrollInertia !== undefined) out.scrollInertia = p.scrollInertia;
  if (p.smoothing !== undefined) out.smoothing = p.smoothing;
  if (p.clickMode !== undefined) out.clickMode = p.clickMode;
  return out;
}

/** Cambia un campo de un perfil (undefined = usar el ajuste general). Devuelve la lista nueva. */
export function updateProfile(
  list: readonly AppProfile[],
  exe: string,
  patch: Partial<Omit<AppProfile, "exe">>,
): AppProfile[] {
  return list.map((p) => {
    if (p.exe !== exe) return p;
    const next: AppProfile = { ...p, ...patch };
    for (const k of Object.keys(next) as (keyof AppProfile)[]) {
      if (next[k] === undefined) delete next[k];
    }
    return next;
  });
}

export function addProfile(list: readonly AppProfile[], exe: string): AppProfile[] {
  const k = normalizeExe(exe);
  if (!k || list.some((p) => p.exe === k)) return [...list];
  return [...list, { exe: k }];
}

export function removeProfile(list: readonly AppProfile[], exe: string): AppProfile[] {
  return list.filter((p) => p.exe !== exe);
}

/** Valida lo leído del almacenamiento: descarta entradas rotas. */
export function sanitizeProfiles(raw: unknown): AppProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: AppProfile[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object" || typeof (r as AppProfile).exe !== "string") continue;
    const p = r as AppProfile;
    const clean: AppProfile = { exe: normalizeExe(p.exe) };
    if (!clean.exe || out.some((o) => o.exe === clean.exe)) continue;
    if (typeof p.pause === "boolean") clean.pause = p.pause;
    if (typeof p.scrollSpeed === "number" && p.scrollSpeed >= 1 && p.scrollSpeed <= 40) clean.scrollSpeed = p.scrollSpeed;
    if (typeof p.scrollInertia === "boolean") clean.scrollInertia = p.scrollInertia;
    if (typeof p.smoothing === "number" && p.smoothing >= 0 && p.smoothing <= 1) clean.smoothing = p.smoothing;
    if (p.clickMode !== undefined && CLICK_MODES.includes(p.clickMode)) clean.clickMode = p.clickMode;
    out.push(clean);
  }
  return out;
}

/**
 * La app «de trabajo»: la última al frente que no sea GestoPuntero. Al abrir la ventana de
 * GestoPuntero para cambiar algo se mantiene el perfil de la app de la que venías.
 */
export function workingApp(prev: ForegroundApp | null, next: ForegroundApp): ForegroundApp | null {
  return next.own ? prev : next;
}
