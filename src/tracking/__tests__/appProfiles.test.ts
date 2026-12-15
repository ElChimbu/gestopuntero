import { describe, expect, it } from "vitest";
import {
  addProfile,
  appName,
  applyAppProfile,
  findProfile,
  removeProfile,
  sanitizeProfiles,
  updateProfile,
  workingApp,
} from "../appProfiles";
import { DEFAULT_SETTINGS } from "../settings";

describe("perfiles por aplicación", () => {
  it("cambia solo lo que el perfil define", () => {
    const st = applyAppProfile(DEFAULT_SETTINGS, { exe: "excel", scrollInertia: false });
    expect(st.scrollInertia).toBe(false);
    expect(st.scrollSpeed).toBe(DEFAULT_SETTINGS.scrollSpeed);
    expect(st.smoothing).toBe(DEFAULT_SETTINGS.smoothing);
    expect(applyAppProfile(DEFAULT_SETTINGS, null)).toBe(DEFAULT_SETTINGS);
  });

  it("encuentra el perfil sin importar mayúsculas ni «.exe»", () => {
    const list = addProfile([], "Chrome.EXE");
    expect(list).toEqual([{ exe: "chrome" }]);
    expect(findProfile(list, "CHROME")).toEqual({ exe: "chrome" });
    expect(findProfile(list, "msedge")).toBeNull();
    expect(addProfile(list, "chrome")).toHaveLength(1);
  });

  it("volver a «general» borra el campo; quitar elimina el perfil", () => {
    let list = updateProfile(addProfile([], "chrome"), "chrome", { scrollSpeed: 14, pause: true });
    expect(list[0]).toEqual({ exe: "chrome", scrollSpeed: 14, pause: true });
    list = updateProfile(list, "chrome", { scrollSpeed: undefined });
    expect(list[0]).toEqual({ exe: "chrome", pause: true });
    expect(removeProfile(list, "chrome")).toEqual([]);
  });

  it("descarta datos guardados rotos", () => {
    const list = sanitizeProfiles([
      { exe: "Chrome", scrollSpeed: 12, clickMode: "snap" },
      { exe: "chrome", scrollSpeed: 3 }, // duplicado
      { exe: 5 },
      null,
      { exe: "excel", scrollSpeed: 999, smoothing: "alto", scrollInertia: false },
    ]);
    expect(list).toEqual([
      { exe: "chrome", scrollSpeed: 12 }, // el modo de clic de antes se descarta
      { exe: "excel", scrollInertia: false },
    ]);
    expect(sanitizeProfiles("nada")).toEqual([]);
  });

  it("con GestoPuntero al frente se mantiene la app de la que venías", () => {
    const chrome = { exe: "chrome", own: false };
    const own = { exe: "gestopuntero", own: true };
    expect(workingApp(null, chrome)).toBe(chrome);
    expect(workingApp(chrome, own)).toBe(chrome);
    expect(appName("msedge")).toBe("Edge");
    expect(appName("miapp")).toBe("Miapp");
  });

  it("exe vacío (el nativo no pudo leer el proceso) es una app desconocida: sin perfil ni pausa", () => {
    // un perfil roto con exe vacío no debería existir, pero aunque esté no se aplica
    const list = [{ exe: "", pause: true }, { exe: "chrome", pause: true, scrollSpeed: 20 }];
    const unknown = { exe: "", own: false };
    expect(findProfile(list, unknown.exe)).toBeNull();
    expect(findProfile(list, "  ")).toBeNull();
    expect(findProfile(list, ".exe")).toBeNull();
    expect(applyAppProfile(DEFAULT_SETTINGS, findProfile(list, unknown.exe))).toBe(DEFAULT_SETTINGS);
    // pasar de Chrome a una app desconocida deja de usar el perfil de Chrome
    expect(workingApp({ exe: "chrome", own: false }, unknown)).toBe(unknown);
    expect(appName("")).toBe("una app desconocida");
    expect(addProfile([], "")).toEqual([]);
  });
});
