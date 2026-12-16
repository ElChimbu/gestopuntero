// Puente con el proceso nativo (Rust). Fuera de Tauri (navegador, pruebas) usa un simulador
// para poder desarrollar la interfaz sin Windows.

import type { Action } from "../engine/types";
import type { MiniCamFrame } from "../tracking/miniCam";

export interface HotkeyStatus {
  id: string;
  label: string;
  registered: boolean;
  error: string | null;
}

export interface HotkeyOption {
  id: string;
  label: string;
}

export interface MonitorInfo {
  x: number;
  y: number;
  w: number;
  h: number;
  primary: boolean;
  name: string;
}

export interface AppSnapshot {
  enabled: boolean;
  hotkey: HotkeyStatus;
  hotkeyOptions: HotkeyOption[];
  monitors: MonitorInfo[];
  platformSupported: boolean;
  logPath: string | null;
  autostart: boolean;
  launchedMinimized: boolean;
}

export interface HudMessage {
  text: string;
  tone: "info" | "ok" | "warn" | "active" | "paused";
  overlay: boolean;
}

export interface Diagnostics {
  stats: {
    batches: number;
    events: number;
    injectionErrors: number;
    watchdogReleases: number;
    physicalDrops: number;
    leftDown: boolean;
    /** Alt apretado por el selector de ventanas (🤙) */
    switcherOpen?: boolean;
  };
  batchesPerSec: number;
  uptimeSec: number;
}

export interface ControlStateEvent {
  enabled: boolean;
  source: "ui" | "tray" | "hotkey" | "llave";
}

/** se pidió activar el control y hace falta la llave de gestos (unlock_control activa) */
export interface UnlockRequestEvent {
  source: "ui" | "tray" | "hotkey";
}

type Unlisten = () => void;

/** Rectángulo en el escritorio virtual (0..1). */
export interface ScreenRect01 {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Dónde está el teclado en pantalla (escritorio virtual 0..1); `rect` nulo si está cerrado. */
export interface KeyboardPlacement {
  rect: { x: number; y: number; w: number; h: number } | null;
  top: boolean;
}

export interface ForegroundApp {
  /** ejecutable sin «.exe», en minúsculas; "" si no se pudo averiguar (app desconocida) */
  exe: string;
  /** es la ventana de GestoPuntero */
  own: boolean;
}

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as object);

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** `emitTo` se resuelve una sola vez (la mini-cámara recibe varios cuadros por segundo). */
let emitToP: Promise<(typeof import("@tauri-apps/api/event"))["emitTo"]> | null = null;

async function tauriListen<T>(event: string, cb: (payload: T) => void): Promise<Unlisten> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (e) => cb(e.payload));
}

// ───────────────────────── simulador para navegador ─────────────────────────

const mockBus = new EventTarget();
const mock = {
  enabled: false,
  /** llave de gestos: como en Rust (control_lock.rs) */
  lockConfigured: false,
  locked: false,
  hotkey: {
    id: "ctrl_alt_g",
    label: "Ctrl + Alt + G",
    registered: false,
    error: "Modo navegador: el atajo global solo funciona en la app de Windows.",
  } as HotkeyStatus,
  batches: 0,
  actions: [] as Action[],
  foreground(app: ForegroundApp) {
    mockBus.dispatchEvent(new CustomEvent<ForegroundApp>("foreground", { detail: app }));
  },
};

function mockSnapshot(): AppSnapshot {
  const dpr = window.devicePixelRatio || 1;
  return {
    enabled: mock.enabled,
    hotkey: mock.hotkey,
    hotkeyOptions: [
      { id: "ctrl_alt_g", label: "Ctrl + Alt + G" },
      { id: "ctrl_shift_g", label: "Ctrl + Shift + G" },
    ],
    monitors: [{ x: 0, y: 0, w: window.screen.width * dpr, h: window.screen.height * dpr, primary: true, name: "DISPLAY1" }],
    platformSupported: false,
    logPath: null,
    autostart: false,
    launchedMinimized: false,
  };
}

// Las pruebas automatizadas en navegador leen lo que habría ejecutado Rust.
(globalThis as unknown as { __gpMock: typeof mock }).__gpMock = mock;

// ─────────────────────────────── API ───────────────────────────────

export const native = {
  executeActions(actions: Action[]): Promise<void> {
    if (!isTauri) {
      mock.batches++;
      if (actions.length) mock.actions.push(...actions);
      for (const a of actions) {
        if (a.type === "mediaToggle" || a.type === "fullscreenToggle") {
          const text = a.type === "mediaToggle" ? "Aplauso detectado" : "Marco detectado";
          mockBus.dispatchEvent(new CustomEvent<HudMessage>("hud", { detail: { text, tone: "ok", overlay: true } }));
        }
      }
      if (mock.actions.length > 2000) mock.actions.splice(0, mock.actions.length - 2000);
      return Promise.resolve();
    }
    return tauriInvoke("execute_actions", { actions });
  },

  setControlEnabled(enabled: boolean): Promise<AppSnapshot> {
    if (!isTauri) {
      if (enabled && mock.lockConfigured && mock.locked) {
        if (!mock.enabled)
          mockBus.dispatchEvent(new CustomEvent<UnlockRequestEvent>("unlock-request", { detail: { source: "ui" } }));
        return Promise.resolve(mockSnapshot());
      }
      mock.enabled = enabled;
      if (!enabled && mock.lockConfigured) mock.locked = true;
      mockBus.dispatchEvent(
        new CustomEvent<ControlStateEvent>("control-state", { detail: { enabled, source: "ui" } }),
      );
      return Promise.resolve(mockSnapshot());
    }
    return tauriInvoke("set_control_enabled", { enabled });
  },

  /** Avisa a Rust si hay llave de gestos: con llave, reactivar el control la pide. */
  setLockConfigured(configured: boolean): Promise<void> {
    if (!isTauri) {
      mock.lockConfigured = configured;
      mock.locked = configured && !mock.enabled;
      return Promise.resolve();
    }
    return tauriInvoke("set_lock_configured", { configured });
  },

  /** La llave o el PIN se comprobaron: activa el control. */
  unlockControl(): Promise<AppSnapshot> {
    if (!isTauri) {
      mock.locked = false;
      mock.enabled = true;
      mockBus.dispatchEvent(
        new CustomEvent<ControlStateEvent>("control-state", { detail: { enabled: true, source: "llave" } }),
      );
      return Promise.resolve(mockSnapshot());
    }
    return tauriInvoke("unlock_control");
  },

  onUnlockRequest(cb: (e: UnlockRequestEvent) => void): Promise<Unlisten> {
    if (!isTauri) {
      const h = (e: Event) => cb((e as CustomEvent<UnlockRequestEvent>).detail);
      mockBus.addEventListener("unlock-request", h);
      return Promise.resolve(() => mockBus.removeEventListener("unlock-request", h));
    }
    return tauriListen<UnlockRequestEvent>("unlock-request", cb);
  },

  getAppState(): Promise<AppSnapshot> {
    return isTauri ? tauriInvoke("get_app_state") : Promise.resolve(mockSnapshot());
  },

  setHotkey(id: string): Promise<HotkeyStatus> {
    if (!isTauri) return Promise.resolve(mock.hotkey);
    return tauriInvoke("set_hotkey", { id });
  },

  releaseAll(): Promise<void> {
    return isTauri ? tauriInvoke("release_all") : Promise.resolve();
  },

  hideToTray(): Promise<void> {
    return isTauri ? tauriInvoke("hide_to_tray") : Promise.resolve();
  },

  quitApp(): Promise<void> {
    if (!isTauri) {
      mockBus.dispatchEvent(new Event("app-quitting"));
      return Promise.resolve();
    }
    return tauriInvoke("quit_app");
  },

  logDiagnostic(line: string): Promise<void> {
    if (!isTauri) {
      console.debug("[diagnóstico]", line);
      return Promise.resolve();
    }
    return tauriInvoke("log_diagnostic", { line });
  },

  getDiagnostics(): Promise<Diagnostics | null> {
    return isTauri ? tauriInvoke("get_diagnostics") : Promise.resolve(null);
  },

  /**
   * Guarda las muestras del grabador en Documentos\GestoPuntero\muestras y devuelve la ruta.
   * Fuera de Tauri (desarrollo en el navegador) las descarga como archivo.
   */
  async saveSamples(name: string, json: string): Promise<string> {
    if (isTauri) return tauriInvoke<string>("save_samples", { name, json });
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return `${name}.json (descargas del navegador)`;
  },

  openSamplesFolder(): Promise<void> {
    return isTauri ? tauriInvoke("open_samples_folder") : Promise.resolve();
  },

  onControlState(cb: (e: ControlStateEvent) => void): Promise<Unlisten> {
    if (!isTauri) {
      const h = (e: Event) => cb((e as CustomEvent<ControlStateEvent>).detail);
      mockBus.addEventListener("control-state", h);
      return Promise.resolve(() => mockBus.removeEventListener("control-state", h));
    }
    return tauriListen<ControlStateEvent>("control-state", cb);
  },

  onAppQuitting(cb: () => void): Promise<Unlisten> {
    if (!isTauri) {
      mockBus.addEventListener("app-quitting", cb);
      return Promise.resolve(() => mockBus.removeEventListener("app-quitting", cb));
    }
    return tauriListen<null>("app-quitting", () => cb());
  },

  onWindowVisibility(cb: (visible: boolean) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<boolean>("window-visibility", cb);
  },

  onMonitorsChanged(cb: (m: MonitorInfo[]) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<MonitorInfo[]>("monitors-changed", cb);
  },

  onHud(cb: (m: HudMessage) => void): Promise<Unlisten> {
    if (!isTauri) {
      const h = (e: Event) => cb((e as CustomEvent<HudMessage>).detail);
      mockBus.addEventListener("hud", h);
      return Promise.resolve(() => mockBus.removeEventListener("hud", h));
    }
    return tauriListen<HudMessage>("hud", cb);
  },

  hudMessage(text: string, tone: HudMessage["tone"] = "info"): Promise<void> {
    if (!isTauri) {
      mockBus.dispatchEvent(new CustomEvent<HudMessage>("hud", { detail: { text, tone, overlay: true } }));
      return Promise.resolve();
    }
    return tauriInvoke("hud_message", { text, tone });
  },

  getForegroundApp(): Promise<ForegroundApp | null> {
    return isTauri ? tauriInvoke<ForegroundApp | null>("get_foreground_app") : Promise.resolve(null);
  },

  /** App al frente. En el navegador, las pruebas la simulan con `__gpMock.foreground(app)`. */
  onForegroundApp(cb: (app: ForegroundApp) => void): Promise<Unlisten> {
    if (!isTauri) {
      const h = (e: Event) => cb((e as CustomEvent<ForegroundApp>).detail);
      mockBus.addEventListener("foreground", h);
      return Promise.resolve(() => mockBus.removeEventListener("foreground", h));
    }
    return tauriListen<ForegroundApp>("foreground-app", cb);
  },

  /** Anillo del clic por permanencia alrededor del cursor (0 = oculto). */
  dwellIndicator(progress: number): Promise<void> {
    return isTauri ? tauriInvoke("dwell_indicator", { progress }) : Promise.resolve();
  },

  /**
   * Halo del cursor visible. `state`: hidden, point, press, scroll o lost; `approach` (0..1): qué
   * tan cerca está el clic; `size`: escala (0,5–2).
   */
  cursorHalo(state: string, approach: number, size: number): Promise<void> {
    return isTauri ? tauriInvoke("cursor_halo", { state, approach, size }) : Promise.resolve();
  },

  /**
   * Lupa de precisión (lupa de pantalla completa de Windows): zona del escritorio virtual (0..1) y
   * aumento; null la cierra. Mientras está abierta hay que repetirla cada cuadro: si deja de
   * llegar (worker trabado, app cerrada de golpe), Rust la cierra sola.
   */
  setMagnifier(view: { x: number; y: number; w: number; h: number; level: number } | null): Promise<void> {
    return isTauri ? tauriInvoke("set_magnifier", { view }) : Promise.resolve();
  },

  setMuteOthers(on: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_mute_others", { on }) : Promise.resolve();
  },
  setPhysicalPriority(on: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_physical_priority", { on }) : Promise.resolve();
  },

  setHudEnabled(on: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_hud_enabled", { on }) : Promise.resolve();
  },

  /** Muestra u oculta la mini-cámara flotante y la excluye (o no) de las capturas de pantalla. */
  setMiniCam(visible: boolean, excludeCapture: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_minicam", { visible, excludeCapture }) : Promise.resolve();
  },

  /** Cuadro para la mini-cámara (área calibrada y punto de la mano; nunca imagen). */
  async miniCamFrame(frame: MiniCamFrame): Promise<void> {
    if (!isTauri) return;
    emitToP ??= import("@tauri-apps/api/event").then((m) => m.emitTo);
    await (await emitToP)("minicam", "minicam", frame);
  },

  /** La X de la mini-cámara. */
  onMiniCamClosed(cb: () => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<null>("minicam-closed", () => cb());
  },

  /** «Mostrar u ocultar la mini-cámara» en el menú de la bandeja. */
  onMiniCamToggle(cb: () => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<null>("minicam-toggle", () => cb());
  },

  /** Muestra (en el monitor del cursor) u oculta el teclado en pantalla. */
  async keyboardShow(on: boolean): Promise<KeyboardPlacement> {
    if (!isTauri) return { rect: on ? { x: 0.04, y: 0.6, w: 0.92, h: 0.36 } : null, top: false };
    return tauriInvoke<KeyboardPlacement>("keyboard_show", { on });
  },

  /** Abre el teclado porque el foco entró en un campo de texto (en el monitor del campo, sin taparlo). */
  async keyboardShowForField(): Promise<KeyboardPlacement> {
    if (!isTauri) return { rect: { x: 0.04, y: 0.6, w: 0.92, h: 0.36 }, top: false };
    return tauriInvoke<KeyboardPlacement>("keyboard_show_for_field");
  },

  /** Prende o apaga el aviso de foco en campos de texto (UI Automation; nunca lee el texto). */
  setTextFocusWatch(on: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_text_focus_watch", { on }) : Promise.resolve();
  },

  /** Prende o apaga el imán universal (UI Automation; solo tipo de control y posición). */
  setUiMagnet(on: boolean): Promise<void> {
    return isTauri ? tauriInvoke("set_ui_magnet", { on }) : Promise.resolve();
  },

  /** Control tocable cerca del cursor (escritorio virtual 0..1), o null si no hay. */
  onUiMagnet(cb: (t: { rect: ScreenRect01; area: ScreenRect01 } | null) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<{ rect: ScreenRect01; area: ScreenRect01 } | null>("ui-magnet", cb);
  },

  /** El foco pasó a otro elemento de otra app: ¿es un campo de texto editable? */
  onTextFocus(cb: (editable: boolean) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<{ editable: boolean }>("text-focus", (p) => cb(p.editable));
  },

  /** Rust avisa dónde quedó el teclado (al abrirlo, moverlo con ⇅ o cerrarlo con ✕). */
  onKeyboardPlacement(cb: (p: KeyboardPlacement) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<KeyboardPlacement>("keyboard-placement", cb);
  },

  /** El teclado avisa dónde están sus teclas (fracciones de su ventana). */
  onKeyboardKeys(cb: (keys: { x: number; y: number; w: number; h: number }[]) => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<{ keys: { x: number; y: number; w: number; h: number }[] }>("keyboard-keys", (p) => cb(p.keys));
  },

  /** Le pide al teclado que vuelva a mandar dónde están sus teclas. */
  async keyboardRequestKeys(): Promise<void> {
    if (!isTauri) return;
    emitToP ??= import("@tauri-apps/api/event").then((m) => m.emitTo);
    await (await emitToP)("keyboard", "keyboard-report", null);
  },

  /** «Mostrar u ocultar el teclado» en el menú de la bandeja. */
  onKeyboardToggle(cb: () => void): Promise<Unlisten> {
    if (!isTauri) return Promise.resolve(() => {});
    return tauriListen<null>("keyboard-toggle", () => cb());
  },

  /** Escribe texto en la app con el foco (gestos dentro del teclado). */
  keyboardType(text: string): Promise<void> {
    return isTauri ? tauriInvoke("keyboard_type", { text }) : Promise.resolve();
  },

  keyboardKey(key: "backspace" | "wordBackspace" | "enter" | "tab" | "left" | "right"): Promise<void> {
    return isTauri ? tauriInvoke("keyboard_key", { key }) : Promise.resolve();
  },

  setAutostart(on: boolean): Promise<boolean> {
    return isTauri ? tauriInvoke("set_autostart", { on }) : Promise.resolve(false);
  },
};
