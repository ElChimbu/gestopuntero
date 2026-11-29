// Anillo de progreso del clic por permanencia. Rust mueve la ventana para que quede centrada en
// el cursor y le manda el avance (0..1); con 0 no se dibuja nada.

const ring = document.getElementById("ring")!;
const bar = document.getElementById("bar")!;

function show(p: number) {
  const on = p > 0;
  ring.classList.toggle("on", on);
  bar.setAttribute("stroke-dasharray", `${Math.round(Math.min(p, 1) * 100)} 100`);
}

if ("__TAURI_INTERNALS__" in window) {
  void import("@tauri-apps/api/event").then(({ listen }) => listen<number>("dwell", (e) => show(e.payload)));
} else {
  // vista previa en el navegador: ?p=0.6
  show(Number(new URLSearchParams(location.search).get("p") ?? 0.6));
}
