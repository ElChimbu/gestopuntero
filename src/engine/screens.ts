import type { MonitorMode, ScreenLayout, ScreenRect, Vec2 } from "./types";

const FULL: ScreenRect = { x: 0, y: 0, w: 1, h: 1 };
const EDGE = 1e-4;

/** Monitores en píxeles (como los entrega Windows) → layout normalizado al escritorio virtual. */
export function layoutFromPixels(
  monitors: { x: number; y: number; w: number; h: number; primary: boolean }[],
): ScreenLayout {
  if (!monitors.length) return { monitors: [FULL], primary: 0, aspect: 16 / 9 };
  const minX = Math.min(...monitors.map((m) => m.x));
  const minY = Math.min(...monitors.map((m) => m.y));
  const maxX = Math.max(...monitors.map((m) => m.x + m.w));
  const maxY = Math.max(...monitors.map((m) => m.y + m.h));
  const W = Math.max(maxX - minX, 1);
  const H = Math.max(maxY - minY, 1);
  return {
    monitors: monitors.map((m) => ({ x: (m.x - minX) / W, y: (m.y - minY) / H, w: m.w / W, h: m.h / H })),
    primary: Math.max(monitors.findIndex((m) => m.primary), 0),
    aspect: W / H,
  };
}

/** Rectángulo al que se mapea el alcance calibrado de la mano. */
export function targetRect(layout: ScreenLayout, mode: MonitorMode): ScreenRect {
  if (mode === "primary" || layout.monitors.length <= 1) return layout.monitors[layout.primary] ?? FULL;
  return FULL;
}

function clampInto(p: Vec2, r: ScreenRect): Vec2 {
  return {
    x: Math.min(Math.max(p.x, r.x), r.x + r.w - EDGE),
    y: Math.min(Math.max(p.y, r.y), r.y + r.h - EDGE),
  };
}

/**
 * Lleva un punto al monitor más cercano. Con monitores de distinto tamaño o desalineados,
 * el rectángulo que los envuelve tiene zonas sin pantalla: el cursor se pega al borde real
 * más próximo en lugar de quedar "en el vacío".
 */
export function constrainToScreens(p: Vec2, layout: ScreenLayout, mode: MonitorMode): Vec2 {
  if (mode === "primary" || layout.monitors.length <= 1) {
    return clampInto(p, layout.monitors[layout.primary] ?? FULL);
  }
  let best: Vec2 = clampInto(p, layout.monitors[0]);
  let bestD = Infinity;
  for (const m of layout.monitors) {
    const q = clampInto(p, m);
    const d = Math.hypot((q.x - p.x) * layout.aspect, q.y - p.y);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}
