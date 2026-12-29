/**
 * Coalescedor ligero por animation frame (con throttle/debounce opcional) para sliders
 * interactivos. Garantiza que:
 *  - Los eventos `input` a alta frecuencia (60–1000 Hz) se agrupen al valor más reciente
 *    por frame sin acumular colas ni provocar saltos en baches.
 *  - Al soltar el deslizador (`change` / `pointerup`) se puede llamar a `flush()` para
 *    aplicar de inmediato el valor final exacto.
 */

export interface ValueCoalescerOptions {
  /** Intervalo mínimo entre aplicaciones consecutivas en ms (0 = una por rAF). */
  minIntervalMs?: number;
  /** Espera trailing en ms antes de ejecutar operaciones muy costosas (p. ej. Leiden γ₁). */
  debounceMs?: number;
  /** Inyección opcional de reloj/planificador para tests deterministas. */
  now?: () => number;
  scheduleRaf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ValueCoalescer<T> {
  schedule(value: T): void;
  flush(): void;
  cancel(): void;
  hasPending(): boolean;
}

export function createValueCoalescer<T>(
  apply: (value: T) => void,
  options: ValueCoalescerOptions = {},
): ValueCoalescer<T> {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
  const debounceMs = Math.max(0, options.debounceMs ?? 0);
  const nowFn = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const setTimerFn = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimerFn = options.clearTimer ?? ((id) => clearTimeout(id));

  const hasNativeRaf =
    options.scheduleRaf !== undefined ||
    (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function');
  const scheduleRafFn =
    options.scheduleRaf ??
    ((cb: () => void) =>
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => cb())
        : (setTimerFn(cb, 16) as unknown as number));
  const cancelRafFn =
    options.cancelRaf ??
    ((id: number) => {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(id);
      } else {
        clearTimerFn(id as unknown as ReturnType<typeof setTimeout>);
      }
    });

  let pending = false;
  let pendingValue!: T;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let lastAppliedMs = -Infinity;

  const clearScheduled = (): void => {
    if (rafId !== null) {
      cancelRafFn(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimerFn(timerId);
      timerId = null;
    }
  };

  const commitNow = (): void => {
    if (!pending) return;
    const val = pendingValue;
    pending = false;
    lastAppliedMs = nowFn();
    apply(val);
  };

  const runRafStep = (): void => {
    rafId = null;
    if (!pending) return;
    const elapsed = nowFn() - lastAppliedMs;
    if (minIntervalMs > 0 && elapsed < minIntervalMs) {
      const remaining = Math.max(1, Math.ceil(minIntervalMs - elapsed));
      timerId = setTimerFn(() => {
        timerId = null;
        if (!pending) return;
        if (hasNativeRaf) {
          rafId = scheduleRafFn(runRafStep);
        } else {
          commitNow();
        }
      }, remaining);
      return;
    }
    commitNow();
  };

  return {
    schedule(value: T): void {
      pending = true;
      pendingValue = value;

      if (debounceMs > 0) {
        clearScheduled();
        timerId = setTimerFn(() => {
          timerId = null;
          commitNow();
        }, debounceMs);
        return;
      }

      if (rafId !== null || timerId !== null) return;
      rafId = scheduleRafFn(runRafStep);
    },

    flush(): void {
      clearScheduled();
      commitNow();
    },

    cancel(): void {
      clearScheduled();
      pending = false;
    },

    hasPending(): boolean {
      return pending;
    },
  };
}
