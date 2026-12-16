// Llave de gestos (fase 2): guardado y comprobación. La secuencia de posturas y el PIN de respaldo
// se guardan solo como hash (PBKDF2-SHA-256 con sal), en el almacenamiento local de la app; nunca
// en claro. La llave solo se pide para reactivar el control. **No es seguridad fuerte**: con
// acceso a la PC se puede borrar la configuración; sirve para que nadie reactive el control sin
// querer o sin saber la llave.

import { KEY_MAX_LENGTH, KEY_MIN_LENGTH, KEY_POSES, type KeyPose } from "../engine/gestureKey";

const STORE_KEY = "gp.lock.v1";
/** vueltas del hash: lento a propósito para probar combinaciones, imperceptible para una sola */
export const HASH_ITERATIONS = 120_000;
export const PIN_MIN = 4;
export const PIN_MAX = 8;

export interface StoredLock {
  v: 1;
  /** sal en hexadecimal (16 bytes) */
  salt: string;
  /** largo de la secuencia, para pedir esa cantidad de posturas */
  length: number;
  keyHash: string;
  pinHash: string;
}

export function validPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(pin);
}

export function validSequence(seq: readonly string[]): seq is KeyPose[] {
  return (
    seq.length >= KEY_MIN_LENGTH &&
    seq.length <= KEY_MAX_LENGTH &&
    seq.every((p) => (KEY_POSES as readonly string[]).includes(p))
  );
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Hash de un secreto con la sal (cada tipo lleva su prefijo: la llave y el PIN nunca coinciden). */
export async function hashSecret(kind: "key" | "pin", secret: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(`${kind}:${secret}`), "PBKDF2", false, ["deriveBits"]);
  const salt = unhex(saltHex);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: HASH_ITERATIONS },
    base,
    256,
  );
  return hex(new Uint8Array(bits));
}

const keyText = (seq: readonly KeyPose[]) => seq.join(",");

/** Crea la llave (con sal nueva) a partir de la secuencia y el PIN. */
export async function makeLock(seq: readonly KeyPose[], pin: string): Promise<StoredLock> {
  if (!validSequence(seq)) throw new Error("La llave tiene que tener entre 3 y 6 posturas.");
  if (!validPin(pin)) throw new Error(`El PIN tiene que tener entre ${PIN_MIN} y ${PIN_MAX} números.`);
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return {
    v: 1,
    salt,
    length: seq.length,
    keyHash: await hashSecret("key", keyText(seq), salt),
    pinHash: await hashSecret("pin", pin, salt),
  };
}

/** Compara sin cortar en el primer carácter distinto. */
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function checkKey(lock: StoredLock, seq: readonly KeyPose[]): Promise<boolean> {
  if (seq.length !== lock.length) return false;
  return sameHash(await hashSecret("key", keyText(seq), lock.salt), lock.keyHash);
}

export async function checkPin(lock: StoredLock, pin: string): Promise<boolean> {
  if (!validPin(pin)) return false;
  return sameHash(await hashSecret("pin", pin, lock.salt), lock.pinHash);
}

/** Lo guardado, si tiene la forma correcta (si no, como si no hubiera llave). */
export function sanitizeLock(x: unknown): StoredLock | null {
  if (!x || typeof x !== "object") return null;
  const l = x as StoredLock;
  const isHex = (s: unknown, n: number) => typeof s === "string" && s.length === n && /^[0-9a-f]+$/.test(s);
  if (l.v !== 1 || !isHex(l.salt, 32) || !isHex(l.keyHash, 64) || !isHex(l.pinHash, 64)) return null;
  if (!Number.isInteger(l.length) || l.length < KEY_MIN_LENGTH || l.length > KEY_MAX_LENGTH) return null;
  return { v: 1, salt: l.salt, length: l.length, keyHash: l.keyHash, pinHash: l.pinHash };
}

export function loadLock(): StoredLock | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? sanitizeLock(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveLock(lock: StoredLock | null): void {
  try {
    if (lock) localStorage.setItem(STORE_KEY, JSON.stringify(lock));
    else localStorage.removeItem(STORE_KEY);
  } catch {
    /* sin almacenamiento: la llave dura hasta cerrar la app */
  }
}
