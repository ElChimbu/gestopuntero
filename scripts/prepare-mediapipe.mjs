// Copia los archivos WASM de MediaPipe y descarga los modelos de manos y de caras a public/ para
// que la aplicación instalada funcione sin conexión (Vite los incluye en dist/ y Tauri en el .exe).
// El de caras se usa solo para reconocer al admin con la mano fija (ver src/engine/faceId.ts).
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const outDir = join(root, "public", "mediapipe");
const outWasm = join(outDir, "wasm");

const MODELS = [
  {
    name: "manos",
    file: "hand_landmarker.task",
    env: "HAND_MODEL_PATH",
    url: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  },
  {
    name: "caras",
    file: "face_landmarker.task",
    env: "FACE_MODEL_PATH",
    url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
  },
];

await mkdir(outWasm, { recursive: true });
for (const f of ["vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"]) {
  await copyFile(join(src, f), join(outWasm, f));
  console.log("✓ wasm", f);
}

async function validModel(p) {
  try {
    const s = await stat(p);
    if (s.size < 1_000_000) return false;
    // el .task es un zip (con un pequeño prefijo) que contiene los modelos TFLite
    const head = (await readFile(p)).subarray(0, 64).toString("latin1");
    return head.includes("PK\x03\x04");
  } catch {
    return false;
  }
}

for (const m of MODELS) {
  const modelPath = join(outDir, m.file);
  if (await validModel(modelPath)) {
    console.log(`✓ modelo de ${m.name} ya presente:`, modelPath);
    continue;
  }
  const custom = process.env[m.env];
  if (custom) {
    await copyFile(custom, modelPath);
  } else {
    console.log(`↓ descargando modelo oficial de ${m.name} de MediaPipe…`);
    const res = await fetch(m.url);
    if (!res.ok)
      throw new Error(
        `No se pudo descargar el modelo de ${m.name} (${res.status}). Descargalo de ${m.url} y guardalo en ${modelPath}, o definí ${m.env}.`,
      );
    await writeFile(modelPath, Buffer.from(await res.arrayBuffer()));
  }
  if (!(await validModel(modelPath))) throw new Error(`El modelo de ${m.name} descargado no es válido.`);
  console.log(`✓ modelo de ${m.name} guardado:`, modelPath);
}
