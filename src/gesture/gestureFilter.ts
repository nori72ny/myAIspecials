/**
 * One Euro cursor smoothing (integration candidate, 2026-12-15).
 * Tuned defaults from synthetic measurement: mincutoff 0.8Hz,
 * beta 0.005, dcutoff 1.0Hz. Coordinates are screen px; t is
 * monotonic ms. Real-hand optimality is UNVERIFIED.
 */
export interface GesturePoint { x: number; y: number }
export interface OneEuroOptions { mincutoff?: number; beta?: number; dcutoff?: number }

function alphaFor(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

export class OneEuroFilter2D {
  private readonly mincutoff: number;
  private readonly beta: number;
  private readonly dcutoff: number;
  private prev: { t: number; x: number; y: number; dx: number; dy: number } | undefined;

  constructor(options: OneEuroOptions = {}) {
    this.mincutoff = options.mincutoff ?? 0.8;
    this.beta = options.beta ?? 0.005;
    this.dcutoff = options.dcutoff ?? 1.0;
  }

  reset(): void { this.prev = undefined; }

  step(sample: { t: number; x: number; y: number }): GesturePoint {
    const { t, x, y } = sample;
    if (!this.prev) {
      this.prev = { t, x, y, dx: 0, dy: 0 };
      return { x, y };
    }
    const dt = Math.max(1, t - this.prev.t) / 1000;
    const aD = alphaFor(this.dcutoff, dt);
    const dx = aD * ((x - this.prev.x) / dt) + (1 - aD) * this.prev.dx;
    const dy = aD * ((y - this.prev.y) / dt) + (1 - aD) * this.prev.dy;
    const ax = alphaFor(this.mincutoff + this.beta * Math.abs(dx), dt);
    const ay = alphaFor(this.mincutoff + this.beta * Math.abs(dy), dt);
    const fx = ax * x + (1 - ax) * this.prev.x;
    const fy = ay * y + (1 - ay) * this.prev.y;
    this.prev = { t, x: fx, y: fy, dx, dy };
    return { x: fx, y: fy };
  }
}
