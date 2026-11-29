// Indicador flotante: una píldora breve abajo al centro del monitor principal. La ventana es
// transparente, no toma el foco y deja pasar los clics; solo se ve mientras hay un mensaje.
import { native, type HudMessage } from "../native/bridge";
import "./hud.css";

const root = document.getElementById("hud")!;
const pill = document.createElement("div");
pill.className = "pill";
const dot = document.createElement("span");
dot.className = "dot";
const text = document.createElement("span");
text.className = "text";
pill.append(dot, text);
root.append(pill);

let timer: number | undefined;

function show(m: HudMessage) {
  if (!m.overlay) return;
  text.textContent = m.text;
  pill.dataset.tone = m.tone;
  pill.classList.add("visible");
  clearTimeout(timer);
  timer = window.setTimeout(() => pill.classList.remove("visible"), m.tone === "warn" ? 3200 : 1900);
}

void native.onHud(show);
