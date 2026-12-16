import { describe, expect, it } from "vitest";
import { checkKey, checkPin, makeLock, sanitizeLock, validPin, validSequence } from "../lock";

describe("llave de gestos: guardado", () => {
  it("guarda solo hashes, y la llave y el PIN correctos coinciden", async () => {
    const lock = await makeLock(["fist", "v", "call", "open"], "4821");
    const json = JSON.stringify(lock);
    expect(json).not.toMatch(/fist|call|4821/);
    expect(lock.length).toBe(4);
    expect(await checkKey(lock, ["fist", "v", "call", "open"])).toBe(true);
    expect(await checkPin(lock, "4821")).toBe(true);
  });

  it("otra secuencia, otro orden u otro PIN no coinciden", async () => {
    const lock = await makeLock(["fist", "v", "call"], "123456");
    expect(await checkKey(lock, ["v", "fist", "call"])).toBe(false);
    expect(await checkKey(lock, ["fist", "v", "call", "open"])).toBe(false);
    expect(await checkPin(lock, "123457")).toBe(false);
    expect(await checkPin(lock, "abc")).toBe(false);
  });

  it("cada llave lleva su propia sal: la misma secuencia da otro hash", async () => {
    const a = await makeLock(["fist", "v", "open"], "1111");
    const b = await makeLock(["fist", "v", "open"], "1111");
    expect(a.salt).not.toBe(b.salt);
    expect(a.keyHash).not.toBe(b.keyHash);
  });

  it("rechaza llaves y PIN fuera de rango", async () => {
    expect(validPin("123")).toBe(false);
    expect(validPin("1234")).toBe(true);
    expect(validPin("123456789")).toBe(false);
    expect(validPin("12a4")).toBe(false);
    expect(validSequence(["fist", "v"])).toBe(false);
    expect(validSequence(["fist", "v", "pinch"])).toBe(false);
    await expect(makeLock(["fist", "v"], "1234")).rejects.toThrow();
    await expect(makeLock(["fist", "v", "open"], "12")).rejects.toThrow();
  });

  it("lo guardado roto cuenta como sin llave", async () => {
    const ok = await makeLock(["fist", "v", "open"], "1234");
    expect(sanitizeLock(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
    expect(sanitizeLock(null)).toBeNull();
    expect(sanitizeLock({ ...ok, v: 2 })).toBeNull();
    expect(sanitizeLock({ ...ok, keyHash: "zz" })).toBeNull();
    expect(sanitizeLock({ ...ok, length: 9 })).toBeNull();
  });
});
