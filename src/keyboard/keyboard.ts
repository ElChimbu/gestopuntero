// Teclado en pantalla. La ventana nunca toma el foco: las teclas se escriben en la app donde
// estás escribiendo (Rust las inyecta como Unicode). Se escribe al apretar (pointerdown), así una
// pinza que se corre un poco al soltar no pierde la tecla.
//
// Le avisa a la configuración dónde está cada tecla (en fracciones de la ventana) para el imán del
// motor: dentro del teclado el cursor se engancha al centro de la tecla.
//
// Privacidad: lo que se escribe no se guarda ni se registra.

import { KeyboardState, LAYOUT, type KeyDef, type PressResult } from "./layout";

const rowsEl = document.getElementById("rows")!;
const closeBtn = document.getElementById("close")!;
const flipBtn = document.getElementById("flip")!;

const state = new KeyboardState();
const isTauri = "__TAURI_INTERNALS__" in window;

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
let invoke: Invoke = async (cmd, args) => console.debug("[teclado]", cmd, args);
let emitTo: (target: string, event: string, payload: unknown) => Promise<void> = async () => {};

function keyLabel(k: KeyDef): string {
  switch (k.kind) {
    case "char":
      return state.label(k.value);
    case "space":
      return state.accent ? "´ espacio" : "espacio";
    case "edit":
    case "layer":
      return k.label;
    case "shift":
      return "⇧";
    case "accent":
      return "tilde";
  }
}

function keyClass(k: KeyDef): string {
  const cls = ["key"];
  if (k.kind !== "char" && k.kind !== "space") cls.push("mod");
  if (k.kind === "shift" && state.shift === "once") cls.push("on");
  if (k.kind === "shift" && state.shift === "lock") cls.push("lock");
  if (k.kind === "accent" && state.accent) cls.push("on");
  return cls.join(" ");
}

function render() {
  rowsEl.textContent = "";
  for (const row of LAYOUT[state.layer]) {
    const r = document.createElement("div");
    r.className = "row";
    for (const k of row) {
      const el = document.createElement("div");
      el.className = keyClass(k);
      el.style.flexGrow = String(k.w ?? 1);
      el.textContent = keyLabel(k);
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        press(k, el);
      });
      r.appendChild(el);
    }
    rowsEl.appendChild(r);
  }
  // después del dibujo: el imán necesita las posiciones reales
  requestAnimationFrame(reportKeys);
}

function press(k: KeyDef, el: HTMLElement) {
  el.classList.add("flash");
  setTimeout(() => el.classList.remove("flash"), 140);
  const r: PressResult = state.press(k, performance.now());
  if (r.text) void invoke("keyboard_type", { text: r.text });
  if (r.edit) void invoke("keyboard_key", { key: r.edit });
  if (r.redraw) render();
}

/** Rectángulos de las teclas y botones, en fracciones de la ventana, para el imán del motor. */
function reportKeys() {
  const W = window.innerWidth || 1;
  const H = window.innerHeight || 1;
  const els = [...document.querySelectorAll<HTMLElement>(".key, header button")];
  const keys = els.map((el) => {
    const b = el.getBoundingClientRect();
    return { x: b.left / W, y: b.top / H, w: b.width / W, h: b.height / H };
  });
  void emitTo("main", "keyboard-keys", { keys });
}

closeBtn.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  void invoke("keyboard_show", { on: false });
});
flipBtn.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  void invoke("keyboard_flip");
});
window.addEventListener("resize", () => requestAnimationFrame(reportKeys));

if (isTauri) {
  void Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]).then(([core, ev]) => {
    invoke = core.invoke;
    emitTo = ev.emitTo;
    // la configuración pide las posiciones cuando abre el teclado (o se recarga)
    void ev.listen("keyboard-report", () => requestAnimationFrame(reportKeys));
    render();
  });
} else {
  render();
}
