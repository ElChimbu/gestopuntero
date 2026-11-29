// Copia los archivos WASM de MediaPipe y descarga el modelo de manos a public/ para que la
// aplicación instalada funcione sin conexión (Vite los incluye en dist/ y Tauri en el .exe).
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const outWasm = join(root, "public", "mediapipe", "wasm");
const modelPath = join(root, "public", "mediapipe", "hand_landmarker.task");
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

await mkdir(outWasm, { recursive: true });
for (const f of ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"]) {
  await copyFile(join(src, f), join(outWasm, f));
  console.log("✓ wasm", f);
}

async function validModel(p) {
  try {
    const s = await stat(p);
    if (s.size < 1_000_000) return false;
    // el .task es un zip (con un pequeño prefijo) que contiene los dos modelos TFLite
    const head = (await readFile(p)).subarray(0, 64).toString("latin1");
    return head.includes("PK\x03\x04");
  } catch {
    return false;
  }
}

if (await validModel(modelPath)) {
  console.log("✓ modelo ya presente:", modelPath);
} else {
  const custom = process.env.HAND_MODEL_PATH;
  if (custom) {
    await copyFile(custom, modelPath);
  } else {
    console.log("↓ descargando modelo oficial de MediaPipe…");
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`No se pudo descargar el modelo (${res.status}). Descargalo de ${MODEL_URL} y guardalo en ${modelPath}, o definí HAND_MODEL_PATH.`);
    await writeFile(modelPath, Buffer.from(await res.arrayBuffer()));
  }
  if (!(await validModel(modelPath))) throw new Error("El modelo descargado no es válido.");
  console.log("✓ modelo guardado:", modelPath);
}
