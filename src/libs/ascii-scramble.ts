/**
 * Lightweight ASCII text-scramble micro-utility for crisp hover micro-interactions.
 * Zero dependencies, prefers-reduced-motion-safe, and cancellation-safe on rapid re-hover.
 */

const GLYPHS = ".:+-=#*@/";
const activeScrambles = new WeakMap<HTMLElement, () => void>();

/**
 * Progressively locks characters of `target` left-to-right over `durationMs`
 * while cycling unlocked non-whitespace characters through crisp ASCII glyphs.
 * Returns a cleanup function that cancels the animation and restores `target`.
 */
export function scrambleText(
  element: HTMLElement,
  target: string,
  durationMs = 160
): () => void {
  const prevCleanup = activeScrambles.get(element);
  if (prevCleanup) {
    prevCleanup();
  }

  if (
    durationMs <= 0 ||
    target.length === 0 ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    element.textContent = target;
    return () => {};
  }

  let rafId: number | null = null;
  let stopped = false;
  const startMs = performance.now();
  const seed = Math.floor(Math.random() * GLYPHS.length);

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (activeScrambles.get(element) === cleanup) {
      activeScrambles.delete(element);
    }
    element.textContent = target;
  };

  activeScrambles.set(element, cleanup);

  const frame = (nowMs: number) => {
    if (stopped) return;

    const elapsed = Math.max(0, nowMs - startMs);
    const progress = Math.min(1, elapsed / durationMs);

    if (progress >= 1) {
      stopped = true;
      rafId = null;
      if (activeScrambles.get(element) === cleanup) {
        activeScrambles.delete(element);
      }
      element.textContent = target;
      return;
    }

    const lockedCount = Math.floor(progress * target.length);
    const step = Math.floor(elapsed / 28);
    let output = target.slice(0, lockedCount);

    for (let i = lockedCount; i < target.length; i++) {
      const ch = target[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\u00a0") {
        output += ch;
      } else {
        output += GLYPHS[(seed + step + i * 5) % GLYPHS.length];
      }
    }

    element.textContent = output;
    rafId = requestAnimationFrame(frame);
  };

  rafId = requestAnimationFrame(frame);
  return cleanup;
}
