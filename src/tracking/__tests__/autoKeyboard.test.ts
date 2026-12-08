import { describe, expect, it } from "vitest";
import { AUTO_HIDE_MS, AutoKeyboard } from "../autoKeyboard";

describe("teclado automático al tocar un campo de texto", () => {
  it("abre al entrar a un campo y cierra un rato después de salir", () => {
    const a = new AutoKeyboard();
    expect(a.onFocus(true, false, 0)).toBe("open");
    expect(a.onFocus(false, true, 1000)).toBeNull();
    expect(a.tick(true, 1000 + AUTO_HIDE_MS - 1)).toBeNull();
    expect(a.tick(true, 1000 + AUTO_HIDE_MS)).toBe("close");
  });

  it("pasar de un campo a otro (aunque el foco pase por otro elemento) no lo cierra", () => {
    const a = new AutoKeyboard();
    a.onFocus(true, false, 0);
    a.onFocus(false, true, 1000);
    expect(a.onFocus(true, true, 1100)).toBeNull();
    expect(a.tick(true, 1000 + AUTO_HIDE_MS)).toBeNull();
  });

  it("si lo abrió el usuario, salir del campo no lo cierra", () => {
    const a = new AutoKeyboard();
    a.manual();
    expect(a.onFocus(true, true, 0)).toBeNull();
    a.onFocus(false, true, 100);
    expect(a.tick(true, 100 + AUTO_HIDE_MS)).toBeNull();
  });

  it("si lo cerró con ✕, vuelve recién en el próximo campo", () => {
    const a = new AutoKeyboard();
    a.onFocus(true, false, 0);
    a.closed();
    expect(a.tick(false, 10_000)).toBeNull();
    expect(a.onFocus(true, false, 20_000)).toBe("open");
  });
});
