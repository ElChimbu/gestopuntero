// Traduce las preferencias guardadas a la configuración del worker (motor, dos manos, mano).

import type { EngineConfig, ScreenLayout } from "../engine/types";
import type { ToWorker } from "./protocol";
import type { Settings } from "./settings";
import { effectiveSettings } from "./simpleMode";

/** Umbrales derivados: apertura = cierre + 0.16 (histéresis). */
export function pinchThresholds(close: number) {
  const open = close + 0.16;
  return { close, open, approach: Math.max(0.7, open + 0.15) };
}

export function wantsTwoHands(settings: Settings): boolean {
  const st = effectiveSettings(settings);
  // la «T» de tiempo fuera es de dos manos, y con 🤙 la otra mano apunta
  // y cambiar de ventana: mientras una mano sostiene 🤙, la otra apunta
  return st.clap || st.frame || st.zoom || st.timeOut || st.windowSwitch;
}

export function workerConfig(settings: Settings, layout: ScreenLayout): Extract<ToWorker, { type: "config" }> {
  // el modo simple manda sobre los perfiles por aplicación (un perfil no vuelve a prender el chasquido)
  const st = effectiveSettings(settings);
  const th = pinchThresholds(st.pinchClose);
  const engine: Partial<EngineConfig> = {
    smoothing: st.smoothing,
    precisionGain: st.precisionGain,
    pinchCloseRatio: th.close,
    pinchOpenRatio: th.open,
    pinchApproachRatio: th.approach,
    tipWeight: st.tipWeight,
    layout,
    monitorMode: st.monitorMode,
    pointerMode: st.pointerMode,
    scrollNotchesPerPalm: st.scrollSpeed,
    scrollInvert: st.scrollInvert,
    scrollHorizontal: st.scrollHorizontal,
    scrollInertia: st.scrollInertia,
    rightClick: st.rightClick,
    middleClick: st.middleClick,
    clickMode: st.clickMode,
    swipe: st.swipe,
    windowSwitch: st.windowSwitch,
    volumeKnob: st.volumeKnob,
    swipeTarget: st.swipeTarget,
    dwellClick: st.dwellClick,
    dwellMs: st.dwellMs,
    magnifier: st.magnifier,
    magnifierLevel: st.magnifierLevel,
  };
  return {
    type: "config",
    config: {
      engine,
      twoHand: { clap: st.clap, frame: st.frame, clapAudio: st.clapMic, zoom: st.zoom },
      controlHand: st.controlHand,
      timeOut: st.timeOut,
      customGestures: st.customGestures,
      adminOnly: st.adminOnly,
    },
  };
}
