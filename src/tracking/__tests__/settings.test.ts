import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aspectMismatch,
  aspectName,
  clearAdminFace,
  DEFAULT_SETTINGS,
  loadAdminFace,
  loadSettings,
  saveAdminFace,
} from "../settings";
import { SIGNATURE_DIMS } from "../../engine/faceId";
import { DEFAULT_CONFIG } from "../../engine/types";

const cal = (aspect?: number) => ({ rect: { left: 0.3, top: 0.3, right: 0.7, bottom: 0.7 }, savedAt: 0, cameraLabel: "c", aspect });

describe("calibración y proporción de la imagen", () => {
  it("detecta que la cámara pasó de 4:3 a 16:9", () => {
    expect(aspectMismatch(cal(4 / 3), 16 / 9)).toBe(true);
    expect(aspectName(4 / 3)).toBe("4:3");
    expect(aspectName(1280 / 720)).toBe("16:9");
  });

  it("la misma proporción con otra resolución no es un cambio", () => {
    expect(aspectMismatch(cal(640 / 480), 1024 / 768)).toBe(false);
  });

  it("las calibraciones viejas sin proporción se siguen usando", () => {
    expect(aspectMismatch(cal(undefined), 16 / 9)).toBe(false);
    expect(aspectMismatch(null, 16 / 9)).toBe(false);
  });
});

describe("deslizar con dos dedos: apagado por defecto", () => {
  const fakeStorage = (data: Record<string, string>) => ({
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
  });
  afterEach(() => vi.unstubAllGlobals());

  it("los valores por defecto del motor y de los ajustes coinciden: apagado", () => {
    expect(DEFAULT_SETTINGS.swipe).toBe(false);
    expect(DEFAULT_CONFIG.swipe).toBe(false);
  });

  it("una configuración guardada vieja sin el campo queda apagada", () => {
    const old = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete old.swipe;
    vi.stubGlobal("localStorage", fakeStorage({ "gp.settings.v1": JSON.stringify(old) }));
    expect(loadSettings().swipe).toBe(false);
  });

  it("si el usuario lo había activado, se respeta", () => {
    vi.stubGlobal("localStorage", fakeStorage({ "gp.settings.v1": JSON.stringify({ ...DEFAULT_SETTINGS, swipe: true }) }));
    expect(loadSettings().swipe).toBe(true);
  });
});

describe("lupa de precisión guardada", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (v: unknown) =>
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(v), setItem: () => {} });

  it("una config vieja sin la lupa la deja apagada, con el aumento por defecto", () => {
    const old = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete old.magnifier;
    delete old.magnifierLevel;
    stub(old);
    const s = loadSettings();
    expect(s.magnifier).toBe(false);
    expect(s.magnifierLevel).toBe(2.5);
  });

  it("un aumento fuera de rango se acota", () => {
    stub({ ...DEFAULT_SETTINGS, magnifierLevel: 12 });
    expect(loadSettings().magnifierLevel).toBe(4);
    stub({ ...DEFAULT_SETTINGS, magnifierLevel: "x" });
    expect(loadSettings().magnifierLevel).toBe(2.5);
  });
});

describe("cara del admin guardada", () => {
  afterEach(() => vi.unstubAllGlobals());
  const store = (data: Record<string, string>) =>
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => void (data[k] = v),
      removeItem: (k: string) => void delete data[k],
    });
  const good = {
    v: 1,
    mean: new Array(SIGNATURE_DIMS).fill(1),
    std: new Array(SIGNATURE_DIMS).fill(0.02),
    samples: 30,
    savedAt: 5,
  } as const;

  it("se guarda, se lee y se borra", () => {
    const data: Record<string, string> = {};
    store(data);
    expect(loadAdminFace()).toBeNull();
    saveAdminFace({ ...good, mean: [...good.mean], std: [...good.std] });
    expect(loadAdminFace()?.savedAt).toBe(5);
    clearAdminFace();
    expect(loadAdminFace()).toBeNull();
  });

  it("una plantilla rota o de otra versión no se usa (hay que volver a registrarse)", () => {
    store({ "gp.admin.face.v1": "{no es json" });
    expect(loadAdminFace()).toBeNull();
    store({ "gp.admin.face.v1": JSON.stringify({ ...good, mean: good.mean.slice(3) }) });
    expect(loadAdminFace()).toBeNull();
    store({ "gp.admin.face.v1": JSON.stringify({ ...good, v: 2 }) });
    expect(loadAdminFace()).toBeNull();
  });
});

describe("mini-cámara y modo de clic en una configuración vieja", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stored = (o: Record<string, unknown>) =>
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k === "gp.settings.v1" ? JSON.stringify(o) : null),
      setItem: () => {},
    });

  it("sin los campos nuevos carga con la mini-cámara apagada y visible en capturas", () => {
    const old = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
    delete old.miniCam;
    delete old.miniCamHideInCapture;
    delete old.timeOut;
    delete old.precisionGain;
    delete old.adminOnly;
    stored(old);
    const s = loadSettings();
    expect(s.miniCam).toBe(false);
    expect(s.miniCamHideInCapture).toBe(false);
    expect(s.timeOut).toBe(true);
    expect(s.precisionGain).toBe(false);
    expect(s.adminOnly).toBe(false);
  });

  it("una config con la mano fija (0.4.1) carga con la «T» y sin el campo viejo", () => {
    stored({ ...DEFAULT_SETTINGS, timeOut: undefined, handLock: true });
    const s = loadSettings() as ReturnType<typeof loadSettings> & { handLock?: boolean };
    expect(s.handLock).toBeUndefined();
    expect(s.timeOut).toBe(true);
  });

  it("una config con modo de clic (chasquido, pistola: hasta la 0.5.1) carga sin el campo viejo", () => {
    for (const clickMode of ["snap", "both", "pistol", "pinch"]) {
      stored({ ...DEFAULT_SETTINGS, clickMode, scrollSpeed: 12 });
      const s = loadSettings() as ReturnType<typeof loadSettings> & { clickMode?: string };
      expect(s.clickMode).toBeUndefined();
      expect(s.scrollSpeed).toBe(12);
    }
  });

  it("el tutorial se ve una vez: también con una config de antes, y no vuelve después de verlo", () => {
    const { tutorialSeen: _, ...old } = DEFAULT_SETTINGS;
    stored({ ...old, scrollSpeed: 12 });
    expect(loadSettings().tutorialSeen).toBe(false);
    stored({ ...DEFAULT_SETTINGS, tutorialSeen: "sí" });
    expect(loadSettings().tutorialSeen).toBe(false);
    stored({ ...DEFAULT_SETTINGS, tutorialSeen: true });
    expect(loadSettings().tutorialSeen).toBe(true);
  });

  it("una config de antes queda en modo manos; el modo cara descarta lo que no sirve", () => {
    const { inputMode: _a, faceRect: _b, faceThresholds: _c, faceSmoothing: _d, faceClick: _e, ...old } = DEFAULT_SETTINGS;
    stored(old);
    const s = loadSettings();
    expect(s.inputMode).toBe("hands");
    expect(s.faceRect).toBeNull();
    expect(s.faceThresholds).toBeNull();
    expect(s.faceSmoothing).toBe(DEFAULT_SETTINGS.faceSmoothing);
    expect(s.faceClick).toBe(true);

    const th = { on: 0.6, off: 0.3 };
    const good = { smile: th, brows: th, jawOpen: th, pucker: th, eyes: th };
    stored({
      ...DEFAULT_SETTINGS,
      inputMode: "face",
      faceRect: { left: 0.3, right: 0.7, top: 0.4, bottom: 0.6 },
      faceThresholds: good,
      faceSmoothing: 3,
      faceDrag: false,
    });
    const f = loadSettings();
    expect(f.inputMode).toBe("face");
    expect(f.faceRect).toEqual({ left: 0.3, right: 0.7, top: 0.4, bottom: 0.6 });
    expect(f.faceThresholds).toEqual(good);
    expect(f.faceSmoothing).toBe(1);
    expect(f.faceDrag).toBe(false);

    stored({
      ...DEFAULT_SETTINGS,
      inputMode: "pies",
      faceRect: { left: 0.5, right: 0.5, top: 0.4, bottom: 0.6 },
      faceThresholds: { ...good, brows: { on: 0.2, off: 0.4 } },
      faceScroll: "sí",
    });
    const b = loadSettings();
    expect(b.inputMode).toBe("hands");
    expect(b.faceRect).toBeNull();
    expect(b.faceThresholds).toBeNull();
    expect(b.faceScroll).toBe(true);
  });
});
