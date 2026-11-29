import { describe, expect, it } from "vitest";
import { aspectMismatch, aspectName } from "../settings";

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
