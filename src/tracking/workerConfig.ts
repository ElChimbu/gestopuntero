// Traduce las preferencias guardadas a la configuración del worker (motor, dos manos, mano).

import type { EngineConfig, ScreenLayout } from "../engine/types";
import type { ToWorker } from "./protocol";
import type { Settings } from "./settings";

/** Umbrales derivados: apertura = cierre + 0.16 (histéresis). */
export function pinchThresholds(close: number) {
  const open = close + 0.16;
  return { close, open, approach: Math.max(0.7, open + 0.15) };
}

export function wantsTwoHands(st: Settings): boolean {
  // la mano fija también necesita el reconocedor de dos manos para reencontrar la propia
  return st.clap || st.frame || st.zoom || st.handLock;
}

export function workerConfig(st: Settings, layout: ScreenLayout): Extract<ToWorker, { type: "config" }> {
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
  };
  return {
    type: "config",
    config: {
      engine,
      twoHand: { clap: st.clap, frame: st.frame, clapAudio: st.clapMic, zoom: st.zoom },
      controlHand: st.controlHand,
      handLock: st.handLock,
      adminOnly: st.adminOnly,
    },
  };
}
