import { describe, expect, it } from "vitest";
import { QualityMonitor } from "../quality";

const hand = (palm: number, x = 0.5, y = 0.5) => ({ handVisible: true, palm, center: { x, y } });

describe("avisos de calidad", () => {
  it("poca luz y cámara lenta aparecen tras 3 s y se van al mejorar", () => {
    const q = new QualityMonitor();
    for (let s = 1; s <= 3; s++) q.stats({ cameraFps: 12, procFps: 12, luma: 30, idle: false }, s * 1000);
    expect(q.issues()).toEqual(["dark", "slowCamera"]);
    expect(q.takeNew()).toEqual(["dark", "slowCamera"]);
    for (let s = 4; s <= 6; s++) q.stats({ cameraFps: 30, procFps: 30, luma: 90, idle: false }, s * 1000);
    expect(q.issues()).toEqual([]);
  });

  it("con buena luz y 30 fps no hay avisos", () => {
    const q = new QualityMonitor();
    for (let s = 1; s <= 10; s++) q.stats({ cameraFps: 30, procFps: 30, luma: 120, idle: false }, s * 1000);
    for (let t = 0; t < 3000; t += 33) q.frame(hand(0.15), t);
    expect(q.issues()).toEqual([]);
  });

  it("una PC cargada (cámara a 30, reconocimiento a 9) avisa que el reconocimiento va lento, no la cámara", () => {
    const q = new QualityMonitor();
    for (let s = 1; s <= 6; s++) q.stats({ cameraFps: 30, procFps: 9, luma: 120, idle: false }, s * 1000);
    expect(q.issues()).toEqual(["slowProcessing"]);
    // con la ventana oculta no se mide la cámara: no se inventa el aviso
    const q2 = new QualityMonitor();
    for (let s = 1; s <= 6; s++) q2.stats({ cameraFps: null, procFps: 25, luma: 120, idle: false }, s * 1000);
    expect(q2.issues()).toEqual([]);
  });

  it("mano lejos y mano en el borde", () => {
    const q = new QualityMonitor();
    for (let t = 0; t < 1500; t += 33) q.frame(hand(0.06), t);
    expect(q.issues()).toContain("handFar");
    for (let t = 1500; t < 4000; t += 33) q.frame(hand(0.15, 0.97, 0.5), t);
    expect(q.issues()).toEqual(["edge"]);
  });

  it("un seguimiento que se corta seguido se avisa; el mismo aviso no se repite en 2 min", () => {
    const q = new QualityMonitor();
    let t = 0;
    for (let k = 0; k < 8; k++) {
      for (let i = 0; i < 20; i++) q.frame(hand(0.15), (t += 33));
      q.frame({ handVisible: false, palm: null, center: null }, (t += 33));
    }
    expect(q.issues()).toContain("unstable");
    expect(q.takeNew()).toEqual(["unstable"]);
    // se calma y vuelve a pasar enseguida: activo, pero no se vuelve a anunciar
    for (let i = 0; i < 1000; i++) q.frame(hand(0.15), (t += 33));
    for (let k = 0; k < 8; k++) {
      for (let i = 0; i < 20; i++) q.frame(hand(0.15), (t += 33));
      q.frame({ handVisible: false, palm: null, center: null }, (t += 33));
    }
    expect(q.issues()).toContain("unstable");
    expect(q.takeNew()).toEqual([]);
  });

  it("en reposo (pausa con la ventana oculta) no se evalúa", () => {
    const q = new QualityMonitor();
    for (let s = 1; s <= 5; s++) q.stats({ cameraFps: 5, procFps: 5, luma: 10, idle: true }, s * 1000);
    expect(q.issues()).toEqual([]);
  });
});
