import { FIXED_DT, WORLD_HEIGHT, WORLD_WIDTH, type ReplayData } from '../wasm/bridge';

export interface ViewportTransform {
  viewWidth: number;
  viewHeight: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  playWidth: number;
  playHeight: number;
}

/**
 * Computes responsive viewport transform mapping the fixed 480x640 logical world
 * into any screen size while preserving aspect ratio and identical physics.
 */
export function computeViewportTransform(
  viewWidth: number,
  viewHeight: number,
): ViewportTransform {
  const safeW = Math.max(1, viewWidth);
  const safeH = Math.max(1, viewHeight);
  const scale = Math.min(safeW / WORLD_WIDTH, safeH / WORLD_HEIGHT);
  const playWidth = WORLD_WIDTH * scale;
  const playHeight = WORLD_HEIGHT * scale;
  const offsetX = (safeW - playWidth) * 0.5;
  const offsetY = (safeH - playHeight) * 0.5;
  return {
    viewWidth: safeW,
    viewHeight: safeH,
    scale,
    offsetX,
    offsetY,
    playWidth,
    playHeight,
  };
}

export interface AccumulatorResult {
  steps: number;
  remainder: number;
}

const MAX_FRAME_DT = 0.05;
const MAX_STEPS_PER_FRAME = 4;

/**
 * Fixed 60 Hz accumulator: clamps large frame gaps (e.g. tab switch) to 50 ms
 * and outputs the exact integer number of 1/60s simulation ticks to advance so
 * physics run identically at 30 Hz, 60 Hz, 120 Hz, and 144 Hz refresh rates.
 */
export function stepAccumulator(
  previousRemainder: number,
  rawDeltaSeconds: number,
): AccumulatorResult {
  const clamped = Math.max(0, Math.min(rawDeltaSeconds, MAX_FRAME_DT));
  let acc = previousRemainder + clamped;
  let steps = 0;
  while (acc >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
    acc -= FIXED_DT;
    steps += 1;
  }
  if (steps === MAX_STEPS_PER_FRAME && acc > FIXED_DT) {
    acc = 0;
  }
  return { steps, remainder: acc };
}

/** Compact shareable replay token: `<seedHex>:<totalTicks>:<t0,t1,...>` */
export function formatReplayCode(data: ReplayData): string {
  const seedHex = BigInt.asUintN(64, data.seed).toString(16);
  return `EK1:${seedHex}:${data.totalTicks}:${data.flapTicks.join(',')}`;
}

export function parseReplayCode(raw: string): ReplayData | null {
  const trimmed = raw.trim();
  const parts = trimmed.split(':');
  if (parts.length !== 4 || parts[0] !== 'EK1') return null;
  if (!/^[0-9a-fA-F]{1,16}$/.test(parts[1])) return null;
  const totalTicks = Number(parts[2]);
  if (!Number.isInteger(totalTicks) || totalTicks <= 0) return null;
  const flapTicks: number[] = [];
  if (parts[3].length > 0) {
    for (const token of parts[3].split(',')) {
      const n = Number(token);
      if (!Number.isInteger(n) || n < 0) return null;
      flapTicks.push(n);
    }
  }
  return {
    seed: BigInt('0x' + parts[1]),
    totalTicks,
    flapTicks,
  };
}

export function makeRunSeed(): bigint {
  const now = BigInt(Date.now()) & 0xffffffffn;
  const salt = BigInt(Math.floor(Math.random() * 0x100000000)) & 0xffffffffn;
  const mixed = ((now << 32n) | salt) ^ 0x9e3779b97f4a7c15n;
  return mixed === 0n ? 1n : mixed;
}
