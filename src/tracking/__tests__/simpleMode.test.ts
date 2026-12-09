import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, loadSettings } from "../settings";
import { effectiveSettings, HALO_LOST_MS, HaloTracker } from "../simpleMode";
import { wantsTwoHands, workerConfig } from "../workerConfig";
import { applyAppProfile } from "../appProfiles";
import { layoutFromPixels } from "../../engine/screens";

const layout = layoutFromPixels([{ x: 0, y: 0, w: 1920, h: 1080, primary: true }]);

describe("modo simple", () => {
  const all = {
    ...DEFAULT_SETTINGS,
    simpleMode: true,
    clickMode: "both" as const,
    middleClick: true,
    rightClick: true,
    clap: true,
    frame: true,
    zoom: true,
    swipe: true,
    windowSwitch: true,
    volumeKnob: true,
  };

  it("deja solo apuntar, la pinza y el puño", () => {
    const e = effectiveSettings(all);
    expect(e.clickMode).toBe("pinch");
    for (const k of ["middleClick", "rightClick", "clap", "frame", "zoom", "swipe", "windowSwitch", "volumeKnob"] as const) {
      expect(e[k]).toBe(false);
    }
    expect(e.customGestures).toEqual([]);
  });

  it("no toca lo que eligió el usuario: al apagarlo vuelve todo", () => {
    effectiveSettings(all);
    expect(all.clap).toBe(true);
    expect(effectiveSettings({ ...all, simpleMode: false })).toEqual({ ...all, simpleMode: false });
  });

  it("la configuración del motor sale simple aunque un perfil de app pida el chasquido", () => {
    const withProfile = applyAppProfile(all, { exe: "x", clickMode: "snap" });
    const eng = workerConfig(withProfile, layout).config.engine!;
    expect(eng.clickMode).toBe("pinch");
    expect(eng.rightClick).toBe(false);
    expect(eng.swipe).toBe(false);
    expect(workerConfig(withProfile, layout).config.twoHand!.clap).toBe(false);
  });

  it("con solo los gestos de una mano no se buscan dos manos", () => {
    expect(wantsTwoHands({ ...all, timeOut: false })).toBe(false);
    expect(wantsTwoHands({ ...all, simpleMode: false, timeOut: false })).toBe(true);
  });

  describe("ajustes guardados", () => {
    const stub = (data: Record<string, string>) =>
      vi.stubGlobal("localStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) });
    afterEach(() => vi.unstubAllGlobals());

    it("una instalación nueva arranca en modo simple y con el cursor visible", () => {
      stub({});
      const s = loadSettings();
      expect(s.simpleMode).toBe(true);
      expect(s.cursorHalo).toBe(true);
      expect(s.cursorHaloSize).toBe(1);
    });

    it("quien ya usaba la app sigue con sus gestos", () => {
      const old = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
      delete old.simpleMode;
      delete old.cursorHalo;
      delete old.cursorHaloSize;
      stub({ "gp.settings.v1": JSON.stringify(old) });
      const s = loadSettings();
      expect(s.simpleMode).toBe(false);
      expect(s.cursorHalo).toBe(true);
      expect(s.cursorHaloSize).toBe(1);
    });

    it("un tamaño de halo fuera de rango se acota", () => {
      stub({ "gp.settings.v1": JSON.stringify({ ...DEFAULT_SETTINGS, cursorHaloSize: 9 }) });
      expect(loadSettings().cursorHaloSize).toBe(2);
    });
  });
});

describe("halo del cursor", () => {
  it("sigue el estado del control", () => {
    const h = new HaloTracker();
    expect(h.update(0, false, "pointing", true)).toBe("hidden");
    expect(h.update(10, true, "pointing", true)).toBe("point");
    expect(h.update(20, true, "pinching", true)).toBe("press");
    expect(h.update(30, true, "dragging", true)).toBe("press");
    expect(h.update(40, true, "scrolling", true)).toBe("scroll");
  });

  it("al perder la mano queda gris un momento y después se oculta", () => {
    const h = new HaloTracker();
    h.update(0, true, "pointing", true);
    expect(h.update(100, true, "searching", false)).toBe("lost");
    expect(h.update(HALO_LOST_MS, true, "searching", false)).toBe("lost");
    expect(h.update(HALO_LOST_MS + 100, true, "searching", false)).toBe("hidden");
  });

  it("sin haber visto la mano no aparece; en pausa se oculta enseguida", () => {
    const h = new HaloTracker();
    expect(h.update(0, true, "searching", false)).toBe("hidden");
    h.update(10, true, "pointing", true);
    expect(h.update(20, false, "paused", false)).toBe("hidden");
    // al reactivar no vuelve el gris de antes de la pausa
    expect(h.update(30, true, "searching", false)).toBe("hidden");
  });
});
