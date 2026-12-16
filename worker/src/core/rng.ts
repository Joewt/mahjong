// Random number generators: crypto-backed for production, deterministic for tests/seeds.

export interface Rng {
  /** Uniform integer in [0, n). Returns 0 if n <= 1. */
  intn(n: number): number;
  /** Uniform float in [0, 1). */
  float64(): number;
  /** Spawn an independent child RNG (deterministic when parent is seeded). */
  fork(): Rng;
}

/** Cryptographically seeded RNG using Web Crypto API (native in Workers). */
export class CryptoRng implements Rng {
  intn(n: number): number {
    if (n <= 1) return 0;
    const max = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    while (true) {
      crypto.getRandomValues(buf);
      const v = buf[0]!;
      if (v < max) return v % n;
    }
  }

  float64(): number {
    const buf = new Uint32Array(2);
    crypto.getRandomValues(buf);
    // 53 bits of precision in [0, 1)
    const hi = buf[0]! >>> 5; // 27 bits
    const lo = buf[1]! >>> 6; // 26 bits
    return (hi * 67108864 + lo) / 9007199254740992;
  }

  fork(): Rng {
    return new CryptoRng();
  }
}

/** Deterministic PRNG (Mulberry32) for reproducible tests and MAHJONG_SEED. */
export class SeededRng implements Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  private nextUint32(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  intn(n: number): number {
    if (n <= 1) return 0;
    const max = Math.floor(0x100000000 / n) * n;
    while (true) {
      const v = this.nextUint32();
      if (v < max) return v % n;
    }
  }

  float64(): number {
    return this.nextUint32() / 0x100000000;
  }

  fork(): Rng {
    return new SeededRng(this.nextUint32());
  }
}

export function createRng(seed?: number): Rng {
  if (seed !== undefined && seed !== 0 && Number.isFinite(seed)) {
    return new SeededRng(seed);
  }
  return new CryptoRng();
}
