/**
 * Thin JS/WASM boundary for Emberkite.
 *
 * All simulation state, fixed 60 Hz physics, seeded pipe generation, collision,
 * scoring, and deterministic replay playback execute inside Blood WebAssembly
 * (`blood/engine` + `blood/game`). This module only marshals calls and reads
 * the flat 40-float render snapshot.
 */

export const WORLD_WIDTH = 480;
export const WORLD_HEIGHT = 640;
export const GROUND_Y = 576;
export const PIPE_WIDTH = 66;
export const BIRD_RADIUS = 15;
export const FIXED_HZ = 60;
export const FIXED_DT = 1 / FIXED_HZ;

export const PHASE_TITLE = 0;
export const PHASE_PLAYING = 1;
export const PHASE_GAME_OVER = 2;

export type GamePhase = 'title' | 'playing' | 'gameover';

export interface PipeSnapshot {
  x: number;
  gapY: number;
  gapH: number;
  scored: boolean;
}

export interface FrameSnapshot {
  phase: GamePhase;
  isReplay: boolean;
  score: number;
  bestScore: number;
  runTick: number;
  scrollX: number;
  birdX: number;
  birdY: number;
  birdVy: number;
  birdPitch: number;
  birdFlapTimer: number;
  flapEvents: number;
  flashTicks: number;
  scorePulseTicks: number;
  replayTotalTicks: number;
  pipes: PipeSnapshot[];
}

export interface ReplayData {
  seed: bigint;
  totalTicks: number;
  flapTicks: number[];
}

interface BloodExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (len: number, align: number) => number;
  blood_free: (ptr: number, len: number) => void;
  ek_create: (seed: bigint) => bigint;
  ek_destroy: (handle: bigint) => number;
  ek_start_run: (handle: bigint, seed: bigint, flapNow: number) => number;
  ek_start_replay: (handle: bigint) => number;
  ek_load_replay: (
    handle: bigint,
    seed: bigint,
    totalTicks: bigint,
    ticksPtr: number,
    ticksLen: number,
  ) => number;
  ek_step: (handle: bigint, flapPressed: number) => number;
  ek_snapshot: (handle: bigint, outPtr: number, outLen: number) => number;
  ek_replay_meta: (handle: bigint, outPtr: number, outLen: number) => number;
  ek_replay_ticks: (handle: bigint, outPtr: number, outLen: number) => number;
  ek_state_hash: (handle: bigint) => bigint;
}

const SNAPSHOT_FLOATS = 40;
const SNAPSHOT_BYTES = SNAPSHOT_FLOATS * 4;
const META_U64S = 3;
const META_BYTES = META_U64S * 8;

function decodePhase(raw: number): GamePhase {
  if (raw === PHASE_PLAYING) return 'playing';
  if (raw === PHASE_GAME_OVER) return 'gameover';
  return 'title';
}

export class EmberkiteWasm {
  private readonly exports: BloodExports;
  private readonly handle: bigint;
  private readonly snapPtr: number;
  private readonly metaPtr: number;
  private readonly pipePool: PipeSnapshot[];
  private readonly snapshot: FrameSnapshot;
  private destroyed = false;

  private constructor(exports: BloodExports, initialSeed: bigint) {
    this.exports = exports;
    this.handle = exports.ek_create(initialSeed);
    if (this.handle === 0n) {
      throw new Error('Blood WASM failed to allocate GameWorld handle');
    }
    this.snapPtr = exports.blood_alloc(SNAPSHOT_BYTES, 4) >>> 0;
    this.metaPtr = exports.blood_alloc(META_BYTES, 8) >>> 0;
    if (this.snapPtr === 0 || this.metaPtr === 0) {
      throw new Error('Blood WASM failed to allocate scratch buffers');
    }
    this.pipePool = Array.from({ length: 6 }, () => ({
      x: 0,
      gapY: 0,
      gapH: 0,
      scored: false,
    }));
    this.snapshot = {
      phase: 'title',
      isReplay: false,
      score: 0,
      bestScore: 0,
      runTick: 0,
      scrollX: 0,
      birdX: 136,
      birdY: 286,
      birdVy: 0,
      birdPitch: 0,
      birdFlapTimer: 0,
      flapEvents: 0,
      flashTicks: 0,
      scorePulseTicks: 0,
      replayTotalTicks: 0,
      pipes: [],
    };
  }

  static async load(url: string, initialSeed: bigint): Promise<EmberkiteWasm> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
    }
    const bytes = await response.arrayBuffer();
    const module = await WebAssembly.compile(bytes);
    const instance = await WebAssembly.instantiate(module, {});
    const exports = instance.exports as unknown as BloodExports;
    if (typeof exports.__wasm_call_ctors === 'function') {
      exports.__wasm_call_ctors();
    }
    return new EmberkiteWasm(exports, initialSeed);
  }

  startRun(seed: bigint, flapNow: boolean): GamePhase {
    const p = this.exports.ek_start_run(this.handle, seed, flapNow ? 1 : 0);
    return decodePhase(p);
  }

  startLastReplay(): boolean {
    return this.exports.ek_start_replay(this.handle) === 1;
  }

  loadReplay(data: ReplayData): boolean {
    const count = data.flapTicks.length;
    const allocBytes = Math.max(1, count) * 4;
    const ptr = this.exports.blood_alloc(allocBytes, 4) >>> 0;
    if (ptr === 0) return false;
    try {
      const view = new Uint32Array(this.exports.memory.buffer, ptr, count);
      for (let i = 0; i < count; i++) {
        view[i] = data.flapTicks[i] >>> 0;
      }
      return (
        this.exports.ek_load_replay(
          this.handle,
          data.seed,
          BigInt(data.totalTicks),
          ptr,
          count,
        ) === 1
      );
    } finally {
      this.exports.blood_free(ptr, allocBytes);
    }
  }

  step(flapPressed: boolean): GamePhase {
    const p = this.exports.ek_step(this.handle, flapPressed ? 1 : 0);
    return decodePhase(p);
  }

  /**
   * Reads the current simulation state into a reused zero-GC FrameSnapshot object.
   * Re-creates the typed view each call so WebAssembly memory growth stays safe.
   */
  readSnapshot(): FrameSnapshot {
    this.exports.ek_snapshot(this.handle, this.snapPtr, SNAPSHOT_FLOATS);
    const f = new Float32Array(this.exports.memory.buffer, this.snapPtr, SNAPSHOT_FLOATS);

    const snap = this.snapshot;
    snap.phase = decodePhase(Math.round(f[0]));
    snap.isReplay = f[1] >= 0.5;
    snap.score = Math.round(f[2]);
    snap.bestScore = Math.round(f[3]);
    snap.runTick = Math.round(f[4]);
    snap.scrollX = f[5];
    snap.birdX = f[6];
    snap.birdY = f[7];
    snap.birdVy = f[8];
    snap.birdPitch = f[9];
    snap.birdFlapTimer = f[10];
    snap.flapEvents = Math.round(f[11]);
    snap.flashTicks = Math.round(f[12]);
    snap.scorePulseTicks = Math.round(f[13]);
    snap.replayTotalTicks = Math.round(f[15]);

    const pipeCount = Math.min(6, Math.max(0, Math.round(f[14])));
    snap.pipes.length = pipeCount;
    for (let i = 0; i < pipeCount; i++) {
      const base = 16 + i * 4;
      const slot = this.pipePool[i];
      slot.x = f[base];
      slot.gapY = f[base + 1];
      slot.gapH = f[base + 2];
      slot.scored = f[base + 3] >= 0.5;
      snap.pipes[i] = slot;
    }
    return snap;
  }

  readLastReplay(): ReplayData | null {
    this.exports.ek_replay_meta(this.handle, this.metaPtr, META_U64S);
    const meta = new BigUint64Array(this.exports.memory.buffer, this.metaPtr, META_U64S);
    const seed = meta[0];
    const totalTicks = Number(meta[1]);
    const flapCount = Number(meta[2]);
    if (totalTicks <= 0) return null;

    const flapTicks: number[] = [];
    if (flapCount > 0) {
      const bytes = flapCount * 4;
      const ptr = this.exports.blood_alloc(bytes, 4) >>> 0;
      if (ptr !== 0) {
        try {
          const written = this.exports.ek_replay_ticks(this.handle, ptr, flapCount);
          const view = new Uint32Array(this.exports.memory.buffer, ptr, written);
          for (let i = 0; i < written; i++) {
            flapTicks.push(view[i]);
          }
        } finally {
          this.exports.blood_free(ptr, bytes);
        }
      }
    }
    return { seed, totalTicks, flapTicks };
  }

  stateHashHex(): string {
    const raw = BigInt.asUintN(64, this.exports.ek_state_hash(this.handle));
    return raw.toString(16).padStart(16, '0');
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.exports.blood_free(this.snapPtr, SNAPSHOT_BYTES);
    this.exports.blood_free(this.metaPtr, META_BYTES);
    this.exports.ek_destroy(this.handle);
  }
}
