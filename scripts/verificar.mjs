// Corre todos los chequeos del proyecto y muestra un resumen corto.
// Uso: npm run verificar            (todo)
//      npm run verificar -- ts      (solo TypeScript)
//      npm run verificar -- rust    (solo Rust)
// Si un paso falla, se muestran las últimas líneas útiles de su salida.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = join(root, "src-tauri");
const exec = join(tauri, "crates", "input-exec");

const steps = [
  { grupo: "ts", nombre: "typecheck", cmd: "npx tsc --noEmit", cwd: root },
  { grupo: "ts", nombre: "vitest", cmd: "npx vitest run", cwd: root, conteo: /Tests\s+(.+?)\s*$/m },
  { grupo: "rust", nombre: "input-exec test", cmd: "cargo test --quiet", cwd: exec, conteo: /test result: (ok\. \d+ passed[^;]*;[^;]*failed)/ },
  { grupo: "rust", nombre: "input-exec clippy", cmd: "cargo clippy --quiet --all-targets -- -D warnings", cwd: exec },
  { grupo: "rust", nombre: "app test", cmd: "cargo test --quiet --lib", cwd: tauri, conteo: /test result: (ok\. \d+ passed[^;]*;[^;]*failed)/ },
  { grupo: "rust", nombre: "app clippy", cmd: "cargo clippy --quiet --all-targets -- -D warnings", cwd: tauri },
];

const filtro = process.argv[2];
const elegidos = filtro ? steps.filter((s) => s.grupo === filtro) : steps;
if (elegidos.length === 0) {
  console.error(`Grupo desconocido: ${filtro} (usá ts o rust)`);
  process.exit(2);
}

// Descarta ruido de cargo/rustdoc (líneas -L/--extern gigantes, "Compiling ...").
const util = (texto) =>
  texto
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\s*(Compiling|Checking|Downloaded|Blocking)\b/.test(l))
    .map((l) => (l.length > 300 ? l.slice(0, 300) + " …" : l));

let fallas = 0;
const filas = [];
for (const s of elegidos) {
  const t0 = Date.now();
  const r = spawnSync(s.cmd, { cwd: s.cwd, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const salida = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const ok = r.status === 0;
  const seg = ((Date.now() - t0) / 1000).toFixed(1);
  const detalle = s.conteo ? (salida.match(s.conteo)?.[1] ?? "") : "";
  filas.push(`${ok ? "OK  " : "FALLA"} ${s.nombre.padEnd(18)} ${seg.padStart(6)} s  ${detalle}`);
  if (!ok) {
    fallas++;
    const lineas = util(salida);
    const errores = lineas.filter((l) => /error|FAIL|panicked|warning:|expected|received|-->/i.test(l));
    const muestra = (errores.length ? errores : lineas).slice(-40);
    filas.push(...muestra.map((l) => `      ${l}`));
  }
}

console.log(filas.join("\n"));
console.log(fallas ? `\n${fallas} paso(s) fallaron.` : "\nTodo OK.");
process.exit(fallas ? 1 : 0);
