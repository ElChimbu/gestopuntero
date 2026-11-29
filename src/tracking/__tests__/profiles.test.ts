import { beforeEach, describe, expect, it } from "vitest";
import { loadProfiles, makeProfile, ProfileSelector, saveProfiles, type CameraProfiles } from "../profiles";

const rect = { left: 0.3, top: 0.3, right: 0.7, bottom: 0.7 };
const both = (mode: CameraProfiles["mode"] = "auto"): CameraProfiles => ({
  mode,
  profiles: { desk: makeProfile(rect, "c", 4 / 3, 0.2), sofa: makeProfile(rect, "c", 4 / 3, 0.09) },
});

function feed(sel: ProfileSelector, cp: CameraProfiles, palm: number, from: number, ms: number, calm = true) {
  const changes: string[] = [];
  for (let t = from; t < from + ms; t += 33) {
    const c = sel.update(cp, palm, t, calm);
    if (c) changes.push(c);
  }
  return changes;
}

describe("perfiles Escritorio / Sillón", () => {
  it("en automático elige el perfil por el tamaño de la mano", () => {
    const sel = new ProfileSelector();
    expect(feed(sel, both(), 0.19, 0, 1000)).toContain("desk");
    expect(sel.current).toBe("desk");
    const later = feed(sel, both(), 0.095, 1000, 3000);
    expect(later).toEqual(["sofa"]);
  });

  it("no cambia por una variación chica ni en medio de un gesto", () => {
    const sel = new ProfileSelector();
    feed(sel, both(), 0.2, 0, 1000);
    expect(feed(sel, both(), 0.17, 1000, 4000)).toEqual([]); // 15 % más chica: sigue Escritorio
    expect(feed(sel, both(), 0.09, 5000, 4000, false)).toEqual([]); // haciendo un gesto
    expect(sel.current).toBe("desk");
  });

  it("con un perfil fijo no se mira el tamaño", () => {
    const sel = new ProfileSelector();
    feed(sel, both("sofa"), 0.2, 0, 3000);
    expect(sel.current).toBe("sofa");
  });

  it("con un solo perfil se usa ese, y sin perfiles ninguno", () => {
    const sel = new ProfileSelector();
    sel.update({ mode: "auto", profiles: { sofa: makeProfile(rect, "c", null, null) } }, 0.2, 0, true);
    expect(sel.current).toBe("sofa");
    sel.update({ mode: "auto", profiles: {} }, 0.2, 40, true);
    expect(sel.current).toBeNull();
  });
});

describe("guardado de perfiles", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    };
  });

  it("la calibración de versiones anteriores pasa a ser el perfil Escritorio", () => {
    store.set("gp.calibration.v1.cam1", JSON.stringify({ rect, savedAt: 1, cameraLabel: "Webcam" }));
    const p = loadProfiles("cam1", "Webcam");
    expect(p.profiles.desk?.rect).toEqual(rect);
    expect(p.profiles.sofa).toBeUndefined();
    expect(p.mode).toBe("auto");
  });

  it("guarda y vuelve a leer ambos perfiles y el modo", () => {
    saveProfiles("cam1", "Webcam", both("desk"));
    const p = loadProfiles("cam1", "Webcam");
    expect(p.mode).toBe("desk");
    expect(p.profiles.sofa?.palm).toBe(0.09);
  });
});
