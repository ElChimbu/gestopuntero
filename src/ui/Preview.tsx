import { useEffect, useRef } from "react";
import { DEFAULT_CALIBRATION } from "../engine/types";
import { DEFAULT_FACE_RECT, type FaceGesture } from "../engine/faceEngine";
import { live, pipeline, Pipeline, type PipelineState } from "../tracking/pipeline";
import { QUALITY_TEXT } from "../tracking/quality";

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

interface Props {
  s: PipelineState;
}

const FACE_GESTURE_TEXT: Record<FaceGesture, string> = {
  click: "Sonrisa: clic",
  right: "Cejas: clic derecho",
  drag: "Boca abierta: arrastrar",
  scroll: "Beso: scroll",
};

/**
 * Vista previa espejada con superposición. El dibujo corre en requestAnimationFrame leyendo
 * `live` directamente: no pasa por el ciclo de renderizado de React y se detiene solo cuando
 * la ventana está oculta (el seguimiento sigue en el worker).
 */
export function Preview({ s }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const meterFillRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef(s);
  stateRef.current = s;

  useEffect(() => {
    pipeline.attachPreview(videoRef.current);
    return () => pipeline.attachPreview(null);
  }, [s.camera]);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(rect.width * dpr);
      const H = Math.round(rect.height * dpr);
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, W, H);
      const st = stateRef.current;
      const fresh = performance.now() - live.updatedAt < 400;
      const face = st.settings.inputMode === "face";

      // Área calibrada (en modo cara: hasta dónde girar la cabeza; el punto es la nariz)
      const calibrated = face ? !!st.settings.faceRect : !!st.calibration;
      const cal = face ? (st.settings.faceRect ?? DEFAULT_FACE_RECT) : (st.calibration?.rect ?? DEFAULT_CALIBRATION);
      ctx.save();
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash(calibrated ? [] : [8 * dpr, 6 * dpr]);
      ctx.strokeStyle = calibrated ? "rgba(45, 212, 191, 0.85)" : "rgba(255,255,255,0.45)";
      ctx.strokeRect(cal.left * W, cal.top * H, (cal.right - cal.left) * W, (cal.bottom - cal.top) * H);
      ctx.restore();

      // Indicaciones de calibración
      if (st.calibPhase === "corner1" || st.calibPhase === "corner2") {
        const target = st.calibPhase === "corner1" ? { x: 0.12, y: 0.14 } : { x: 0.88, y: 0.86 };
        ctx.save();
        ctx.fillStyle = "rgba(250, 204, 21, 0.9)";
        ctx.font = `${13 * dpr}px "Segoe UI Variable Text", "Segoe UI", sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(
          st.calibPhase === "corner1" ? "↖ esquina superior izquierda" : "esquina inferior derecha ↘",
          target.x * W + (st.calibPhase === "corner1" ? 70 : -70) * dpr,
          target.y * H,
        );
        ctx.restore();
      }

      if (face) {
        if (fresh && live.pointer) {
          ctx.save();
          ctx.fillStyle = live.face?.holding ? "#facc15" : "#2dd4bf";
          ctx.strokeStyle = "#042f2e";
          ctx.lineWidth = 2 * dpr;
          ctx.beginPath();
          ctx.arc(live.pointer.x * W, live.pointer.y * H, 7 * dpr, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        return;
      }
      if (!fresh || !live.landmarks) return;
      const all = live.landmarks;
      const handsN = Math.floor(all.length / 42);
      // Esqueletos: la mano que controla en blanco, la otra atenuada.
      ctx.save();
      ctx.lineCap = "round";
      for (let k = 0; k < handsN; k++) {
        const hl = all.subarray(k * 42, k * 42 + 42);
        const isControl = k === live.controlIndex;
        ctx.lineWidth = (isControl ? 2.5 : 2) * dpr;
        ctx.strokeStyle = isControl ? "rgba(255,255,255,0.8)" : "rgba(147,163,168,0.55)";
        ctx.beginPath();
        for (const [a, b] of BONES) {
          ctx.moveTo(hl[a * 2] * W, hl[a * 2 + 1] * H);
          ctx.lineTo(hl[b * 2] * W, hl[b * 2 + 1] * H);
        }
        ctx.stroke();
        ctx.fillStyle = isControl ? "rgba(255,255,255,0.9)" : "rgba(147,163,168,0.6)";
        for (let i = 0; i < 21; i++) {
          ctx.beginPath();
          ctx.arc(hl[i * 2] * W, hl[i * 2 + 1] * H, 3 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Diagnóstico: qué ve el motor en cada mano y estado del marco.
      if (live.debug) {
        ctx.save();
        ctx.font = `600 ${12 * dpr}px "Segoe UI Variable Text", "Segoe UI", sans-serif`;
        ctx.textAlign = "center";
        for (const d of live.debug) {
          const text = d.labels.join(" · ");
          if (!text) continue;
          const x = d.x * W;
          const y = Math.min(d.y * H + 34 * dpr, H - 8 * dpr);
          const w = ctx.measureText(text).width + 12 * dpr;
          ctx.fillStyle = "rgba(6,9,9,0.72)";
          ctx.fillRect(x - w / 2, y - 14 * dpr, w, 20 * dpr);
          ctx.fillStyle = "#e8eef0";
          ctx.fillText(text, x, y);
        }
        if (handsN >= 2 && st.settings.frame && live.frameStatus) {
          const ok = live.frameStatus === "ok";
          const text = ok ? "Marco: sostené…" : `Marco: ${live.frameStatus}`;
          ctx.textAlign = "left";
          const w = ctx.measureText(text).width + 14 * dpr;
          ctx.fillStyle = "rgba(6,9,9,0.72)";
          ctx.fillRect(10 * dpr, H - 34 * dpr, w, 22 * dpr);
          ctx.fillStyle = ok ? "#2dd4bf" : "#facc15";
          ctx.fillText(text, 17 * dpr, H - 18 * dpr);
        }
        ctx.restore();
      }

      if (live.controlIndex < 0 || live.controlIndex >= handsN) return;
      const lm = all.subarray(live.controlIndex * 42, live.controlIndex * 42 + 42);
      ctx.save();
      // Pulgar e índice resaltados según la pinza
      const th = Pipeline.pinchThresholds(st.settings.pinchClose);
      const r = live.pinchRatio ?? 9;
      const pinchColor = r < th.close ? "#f97316" : r < th.open ? "#facc15" : "#2dd4bf";
      ctx.strokeStyle = pinchColor;
      ctx.lineWidth = 3 * dpr;
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.moveTo(lm[8] * W, lm[9] * H);
      ctx.lineTo(lm[16] * W, lm[17] * H);
      ctx.stroke();
      ctx.setLineDash([]);
      // Punto de apuntado
      if (live.pointer) {
        ctx.fillStyle = "#2dd4bf";
        ctx.strokeStyle = "#042f2e";
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.arc(live.pointer.x * W, live.pointer.y * H, 7 * dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // Medidor de pinza (DOM, sin React)
      if (meterFillRef.current && meterRef.current) {
        const max = 1.2;
        const pct = Math.min(Math.max(r / max, 0), 1) * 100;
        meterFillRef.current.style.width = `${pct}%`;
        meterFillRef.current.style.background = pinchColor;
        meterRef.current.style.setProperty("--close", `${(th.close / max) * 100}%`);
        meterRef.current.style.setProperty("--open", `${(th.open / max) * 100}%`);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  const calibrating = s.calibPhase === "corner1" || s.calibPhase === "corner2";
  const face = s.settings.inputMode === "face";
  const holding = face && s.enabled ? s.faceHolding : null;
  return (
    <div className="preview-wrap">
      <div className="preview" ref={boxRef}>
        <video
          ref={videoRef}
          className="preview-video"
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => {
            // La superposición usa coordenadas normalizadas: el recuadro adopta el aspecto real del video.
            const v = e.currentTarget;
            if (boxRef.current && v.videoWidth && v.videoHeight) {
              boxRef.current.style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
            }
          }}
        />
        <canvas ref={canvasRef} className="preview-canvas" />

        {s.camera === "starting" && <div className="preview-overlay">Abriendo cámara…</div>}
        {s.camera === "idle" && <div className="preview-overlay">Elegí una cámara</div>}
        {s.camera === "error" && s.cameraError && (
          <div className="preview-overlay error" role="alert">
            <strong>
              {s.cameraError.kind === "denied"
                ? "Sin permiso de cámara"
                : s.cameraError.kind === "busy"
                  ? "Cámara ocupada"
                  : s.cameraError.kind === "disconnected"
                    ? "Cámara desconectada"
                    : "Problema con la cámara"}
            </strong>
            <p>{s.cameraError.message}</p>
            <button className="btn" onClick={() => pipeline.retryCamera()}>
              Reintentar
            </button>
          </div>
        )}
        {s.camera === "running" && (face ? s.model === "loading" || s.faceModel === "loading" : s.model === "loading") && (
          <div className="preview-badge">{face ? "Cargando modelo de caras…" : "Cargando modelo de manos…"}</div>
        )}
        {face && s.faceModel === "error" && (
          <div className="preview-overlay error" role="alert">
            <strong>No se pudo iniciar el modo cara</strong>
            <p>{s.faceModelError}</p>
          </div>
        )}
        {face && s.enabled && s.engineState === "scrolling" && (
          <div className="preview-badge right">Scroll: bajá o subí la cabeza · relajá los labios para terminar</div>
        )}
        {face && s.enabled && s.engineState === "dragging" && (
          <div className="preview-badge right">Arrastrando: cerrá la boca para soltar</div>
        )}
        {holding && <div className="preview-badge right">{`${FACE_GESTURE_TEXT[holding.gesture]}… ${Math.round(holding.progress * 100)} %`}</div>}
        {face && s.faceEyes > 0 && (
          <div className="preview-badge">{`Ojos cerrados: ${s.enabled ? "pausa" : "reactiva"}… ${Math.round(s.faceEyes * 100)} %`}</div>
        )}
        {face && s.faceCalib && <div className="preview-badge right">Calibrando expresiones: el mouse no se mueve</div>}
        {!face && s.enabled && s.engineState === "scrolling" && <div className="preview-badge right">Scroll con el puño</div>}
        {s.enabled && s.switcherOpen && (
          <div className="preview-badge right">Ventanas: bajá el pulgar pasa · abrí la mano elige · puño cancela · la otra mano apunta</div>
        )}
        {s.enabled && s.engineState === "knob" && (
          <div className="preview-badge right">Volumen: girá la mano · abrí para soltar</div>
        )}
        {(s.practice || s.tutorial) && <div className="preview-badge right">Práctica: el mouse no se mueve</div>}
        {s.faceProbe && <div className="preview-badge right">Prueba del modo cara: el mouse no se mueve</div>}
        {!face && s.camera === "running" && s.model === "ready" && s.quality.length > 0 && (
          <ul className="quality">
            {s.quality.map((q) => (
              <li key={q}>{QUALITY_TEXT[q]}</li>
            ))}
          </ul>
        )}
        {s.customRecording && (
          <div className="preview-badge">
            {`«${s.customRecording.name}»: ${s.customRecording.hint}`}
            {s.customRecording.counting && " ✓"}
          </div>
        )}
        {s.customTest && !s.customRecording && (
          <div className="preview-badge">
            {(() => {
              const hit = s.customTest.items.find((i) => i.score !== null && i.score < 1 && !i.blocked);
              return hit ? `Mis gestos (prueba): reconoce «${hit.name}»` : "Mis gestos (prueba): ninguno";
            })()}
          </div>
        )}
        {s.enabled && s.customHolding && (
          <div className="preview-badge right">
            {`«${s.customHolding.name}» ${Math.round(s.customHolding.progress * 100)} %`}
          </div>
        )}
        {!face && s.timeOutProgress > 0 && (
          <div className="preview-badge">
            {`Tiempo fuera: sostené la «T»… ${Math.round(s.timeOutProgress * 100)} % (${s.tutorial ? "práctica" : s.enabled ? "pausa" : "reactiva"})`}
          </div>
        )}
        {s.enabled && s.frameProgress > 0 && s.frameProgress < 1 && (
          <div className="preview-badge right">Marco… sostené</div>
        )}
        {s.model === "error" && (
          <div className="preview-overlay error" role="alert">
            <strong>No se pudo iniciar el reconocimiento</strong>
            <p>{s.modelError}</p>
          </div>
        )}
        {calibrating && (
          <div className="calib-hud">
            <div className="calib-ring" style={{ ["--p" as string]: s.calibProgress }}>
              <span>{s.calibPhase === "corner1" ? "1" : "2"}</span>
            </div>
            <p>{s.calibMessage}</p>
            <small>
              {s.handVisible
                ? "Quedate quieto ~1 s · Espacio marca ya · Esc cancela"
                : face
                  ? "No veo tu cara"
                  : "No veo tu mano"}
            </small>
          </div>
        )}
      </div>
      <div className="pinch-meter" ref={meterRef} aria-hidden hidden={face}>
        <div className="pinch-fill" ref={meterFillRef} />
        <span className="mark close" />
        <span className="mark open" />
        <label>
          Distancia pulgar–índice <em>(cierra en la marca naranja, abre en la verde)</em>
        </label>
      </div>
    </div>
  );
}
