// Cursor visible: Rust mantiene esta ventana centrada en el cursor real y le manda el estado del
// halo y el avance del anillo de permanencia o de la perilla. Solo dibuja.

interface Halo {
  state: "hidden" | "point" | "press" | "scroll" | "lost";
  /** qué tan cerca está el clic (0..1) */
  approach: number;
  /** escala del halo (0,5–2) */
  size: number;
}

const $ = (id: string) => document.getElementById(id)!;
const halo = $("halo");
const ring = $("ring");
const bar = $("bar");
const circles = ["core", "edge", "main"].map($);
const near = $("near");
const up = $("up");
const down = $("down");
const track = $("track");

/** radio base del halo (escala 1) */
const BASE_R = 28;
let radius = BASE_R;

function showHalo(h: Halo) {
  radius = BASE_R * h.size;
  halo.setAttribute("class", h.state === "hidden" ? "" : `on ${h.state}`);
  for (const c of circles) c.style.setProperty("r", `${radius}px`);
  // el anillo interior se cierra a medida que los dedos se acercan al clic
  const a = h.state === "point" ? h.approach : 0;
  near.style.setProperty("r", `${radius * (1 - 0.6 * a)}px`);
  near.style.opacity = a > 0.05 ? String(0.35 + 0.65 * a) : "0";
  const off = radius + 14;
  up.setAttribute("transform", `translate(0 ${48 - off})`);
  down.setAttribute("transform", `translate(0 ${off - 48})`);
  // el anillo de permanencia va por fuera del halo
  for (const c of [track, bar]) c.style.setProperty("r", `${radius + 9}px`);
}

function showRing(p: number) {
  ring.classList.toggle("on", p > 0);
  bar.setAttribute("stroke-dasharray", `${Math.round(Math.min(p, 1) * 100)} 100`);
}

showHalo({ state: "hidden", approach: 0, size: 1 });

if ("__TAURI_INTERNALS__" in window) {
  void import("@tauri-apps/api/event").then(({ listen }) => {
    void listen<number>("dwell", (e) => showRing(e.payload));
    void listen<Halo>("halo", (e) => showHalo(e.payload));
  });
} else {
  // vista previa en el navegador: ?state=point&a=0.6&size=1.4&p=0.3
  const q = new URLSearchParams(location.search);
  showHalo({
    state: (q.get("state") as Halo["state"]) ?? "point",
    approach: Number(q.get("a") ?? 0.5),
    size: Number(q.get("size") ?? 1),
  });
  showRing(Number(q.get("p") ?? 0));
}
