// Almacén mínimo compatible con useSyncExternalStore. Solo guarda estado que cambia pocas
// veces por segundo; los datos por frame viven en `live` (pipeline.ts) y los dibuja un canvas.

export class Store<T extends object> {
  private state: T;
  private listeners = new Set<() => void>();

  constructor(initial: T) {
    this.state = initial;
  }

  get = (): T => this.state;

  set(patch: Partial<T>): void {
    let changed = false;
    for (const k in patch) {
      if (!Object.is(this.state[k], patch[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}
