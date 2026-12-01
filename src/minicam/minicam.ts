// Mini-cámara flotante: dibuja el cuadro de la cámara, el área calibrada y el punto con el que
// apunta la mano. La configuración le manda un cuadro cada vez que algo visible cambia (ver
// src/tracking/miniCam.ts); no recibe imagen. Recuerda dónde la dejaste.

import type { MiniCamFrame, MiniCamMode } from "../tracking/miniCam";

const cv = document.getElementById("cv") as HTMLCanvasElement;
const dot = document.getElementById("dot")!;
const label = document.getElementById("label")!;
const note = document.getElementById("note")!;
const closeBtn = document.getElementById("close")!;

const LABEL: Record<MiniCamMode, string> = {
  off: "En pausa",
  search: "Buscando mano",
  point: "Apuntando",
  press: "Clic / arrastre",
  scroll: "Scroll",
};
/** sin noticias de la configuración durante esto: la cámara o la app se detuvieron */
const STALE_MS = 3000;
const POS_KEY = "gp.minicam.pos.v1";

let frame: MiniCamFrame | null = null;
let lastAt = 0;
let raf = 0;

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function draw() {
  raf = 0;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const stale = !frame || performance.now() - lastAt > STALE_MS;
  const f = frame;
  const mode: MiniCamMode = stale || !f ? "off" : f.mode;
  dot.className = `dot ${mode}`;
  label.textContent = stale ? "Sin seguimiento" : LABEL[mode];

  // Cuadro de la cámara (espejado, como en la vista previa), ajustado al espacio disponible.
  const aspect = f?.aspect ?? 4 / 3;
  const bw = Math.min(w, h * aspect);
  const bh = bw / aspect;
  const bx = (w - bw) / 2;
  const by = (h - bh) / 2;
  g.fillStyle = "rgba(255,255,255,0.04)";
  g.fillRect(bx, by, bw, bh);
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
  if (!f) {
    note.textContent = "Esperando a la cámara…";
    note.className = "";
    return;
  }

  // Área calibrada: lo que la mano recorre para cubrir las pantallas.
  const r = f.rect;
  const rx = bx + r.left * bw;
  const ry = by + r.top * bh;
  const rw = (r.right - r.left) * bw;
  const rh = (r.bottom - r.top) * bh;
  g.fillStyle = "rgba(45,212,191,0.10)";
  g.fillRect(rx, ry, rw, rh);
  g.setLineDash([4, 3]);
  g.strokeStyle = css("--accent");
  g.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
  g.setLineDash([]);

  // Punto de la mano.
  if (f.p && !stale) {
    const px = bx + Math.min(Math.max(f.p.x, 0), 1) * bw;
    const py = by + Math.min(Math.max(f.p.y, 0), 1) * bh;
    const color = f.out ? css("--warn") : mode === "press" ? css("--press") : mode === "off" ? css("--muted") : css("--accent");
    g.beginPath();
    g.arc(px, py, mode === "press" ? 7 : 5, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = "rgba(0,0,0,0.55)";
    g.stroke();
  }

  if (stale) {
    note.textContent = "La cámara o el seguimiento están detenidos";
    note.className = "warn";
  } else if (f.out) {
    note.textContent = "Mano fuera del área calibrada";
    note.className = "warn";
  } else if (mode === "search") {
    note.textContent = "Mostrá la mano frente a la cámara";
    note.className = "";
  } else {
    note.textContent = f.hands > 1 ? "Dos manos a la vista" : "Mano dentro del área";
    note.className = "";
  }
}

function schedule() {
  if (!raf) raf = requestAnimationFrame(draw);
}

function show(f: MiniCamFrame) {
  frame = f;
  lastAt = performance.now();
  schedule();
}

// Si deja de llegar información (cámara cerrada, app en pausa larga), se avisa.
setInterval(() => {
  if (frame && performance.now() - lastAt > STALE_MS) schedule();
}, 1000);
window.addEventListener("resize", schedule);

/** Vuelve a donde la dejaste, solo si ese lugar sigue cayendo en algún monitor conectado. */
async function restorePosition() {
  const { getCurrentWindow, availableMonitors } = await import("@tauri-apps/api/window");
  const { PhysicalPosition } = await import("@tauri-apps/api/dpi");
  const win = getCurrentWindow();
  try {
    const raw = localStorage.getItem(POS_KEY);
    const saved = raw ? (JSON.parse(raw) as { x: number; y: number }) : null;
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      const size = await win.outerSize();
      // el centro de la barra de arriba tiene que quedar adentro de un monitor (para poder agarrarla)
      const cx = saved.x + size.width / 2;
      const cy = saved.y + 12;
      const mons = await availableMonitors();
      const fits = mons.some(
        (m) => cx >= m.position.x && cx < m.position.x + m.size.width && cy >= m.position.y && cy < m.position.y + m.size.height,
      );
      if (fits) await win.setPosition(new PhysicalPosition(saved.x, saved.y));
    }
  } catch {
    /* sin almacenamiento o sin permiso: queda en el lugar por defecto */
  }
  let timer = 0;
  await win.onMoved(({ payload }) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      try {
        localStorage.setItem(POS_KEY, JSON.stringify({ x: payload.x, y: payload.y }));
      } catch {
        /* nada */
      }
    }, 300);
  });
}

if ("__TAURI_INTERNALS__" in window) {
  void import("@tauri-apps/api/event").then(({ listen }) => listen<MiniCamFrame>("minicam", (e) => show(e.payload)));
  void import("@tauri-apps/api/core").then(({ invoke }) => {
    closeBtn.addEventListener("click", () => void invoke("minicam_close"));
  });
  void restorePosition();
} else {
  // vista previa en el navegador: un cuadro de ejemplo
  show({ p: { x: 0.58, y: 0.42 }, rect: { left: 0.3, top: 0.25, right: 0.72, bottom: 0.68 }, aspect: 16 / 9, mode: "point", out: false, hands: 1 });
}
draw();
