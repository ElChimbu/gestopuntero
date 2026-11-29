import { describe, expect, it } from "vitest";
import { chooseControlHand } from "../handSelect";

const R = { handedness: "Right" as const, anchor: { x: 0.7, y: 0.5 } };
const L = { handedness: "Left" as const, anchor: { x: 0.3, y: 0.5 } };

describe("mano que controla", () => {
  it("en automático empieza por la derecha y después sigue a la que controlaba", () => {
    expect(chooseControlHand([L, R], "auto", null)).toBe(1);
    expect(chooseControlHand([L, R], "auto", { x: 0.32, y: 0.5 })).toBe(0);
  });

  it("con preferencia usa esa mano aunque la otra esté más cerca", () => {
    expect(chooseControlHand([L, R], "Left", { x: 0.7, y: 0.5 })).toBe(0);
  });

  it("si la etiqueta se confunde en una perspectiva rara, conserva la mano por continuidad", () => {
    const mislabeled = { ...L, handedness: "Right" as const };
    expect(chooseControlHand([mislabeled], "Left", { x: 0.31, y: 0.5 })).toBe(0);
    expect(chooseControlHand([mislabeled], "Left", { x: 0.7, y: 0.5 })).toBe(-1);
  });

  it("sin manos no hay control", () => {
    expect(chooseControlHand([], "auto", null)).toBe(-1);
  });
});
