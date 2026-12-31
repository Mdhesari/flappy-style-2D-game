# Emberkite

**Emberkite** is an original Flappy-style twilight origami glider arcade game whose entire simulation engine runs in **Blood** compiled to freestanding WebAssembly (`wasm32-unknown-unknown`), paired with a thin JavaScript Canvas 2D renderer and input bridge.

## Setup

### Prerequisites
- **Blood `0.0.26`** (pinned in `blood/workspace.blood`):
  ```sh
  curl -fsSL https://blood-lang.org/install.sh | sh
  export PATH="$HOME/.blood/bin:$PATH"
  blood --version
  ```
- **Clang 16+ and LLD (`wasm-ld`)** on `PATH` (required by `blood build --target wasm32-unknown-unknown --emit cdylib`).
- **Node.js 20+** and npm dependencies (`npm install`).

### Build & Run Commands
- **Check, lint, and run all Blood engine & game unit tests:**
  ```sh
  npm run test:blood
  # or directly inside blood/:
  # blood check && blood test && blood lint
  ```
- **Compile Blood to freestanding WebAssembly (`public/emberkite.wasm`):**
  ```sh
  npm run build:wasm
  # blood build emberkite.wasm_root --target wasm32-unknown-unknown --emit cdylib -o ../public/emberkite.wasm
  ```
- **Run TypeScript viewport & fixed-timestep accumulator unit tests:**
  ```sh
  npm run test:js
  ```
- **Start the web dev server (port 3000):**
  ```sh
  npm run dev
  ```
- **Production web bundle:**
  ```sh
  npm run build
  ```

## Architecture

### Separation of Reusable Engine, Game Logic, and Renderer
```
blood/
├── workspace.blood          # Pins Blood toolchain "0.0.26"
├── engine/                  # Reusable 2D simulation engine (zero game-specific logic)
│   ├── math.blood           # Vec2, Rect, clamp, lerp, AABB & circle-vs-rect collision
│   ├── rng.blood            # Deterministic SeededRng over std.rand.Rng
│   ├── sim.blood            # Fixed 60 Hz constants (TICK_HZ, FIXED_DT) & Phase enum
│   ├── replay.blood         # ReplayLog & ReplayPlayer (seed + sparse flap tick timeline)
│   └── engine_tests.blood   # Unit tests for math, collision, RNG, and replay player
└── game/                    # Emberkite game rules + WASM C-ABI
    ├── config.blood         # Fixed 480x640 world coordinates, gravity, flap, pipe tuning
    ├── bird.blood           # Bird physics, hover bob, flap impulse, pitch smoothing
    ├── world.blood          # GameWorld: pipe pool, collision, scoring, replay & FNV-1a hash
    ├── wasm_api.blood       # Small @export("ek_*") boundary using std.hot handle
    └── game_tests.blood     # End-to-end physics, pipe, scoring & bit-for-bit replay tests

src/
├── wasm/bridge.ts           # Thin WASM loader, scratch buffer marshalling & snapshot view
├── game/viewport.ts         # Responsive aspect-preserving transform, 60 Hz accumulator, replay codec
├── game/renderer.ts         # Pure Canvas 2D geometric shapes & visual-only spark pool
├── game/audio.ts            # Procedural Web Audio API sound effects (zero external assets)
├── components/TitleEmblem.tsx
└── App.tsx                  # Full-viewport Game Shell (Title, Playing HUD, Game Over & Replay)
```

### JS / WASM Boundary (`blood/game/wasm_api.blood` <-> `src/wasm/bridge.ts`)
The compiled `public/emberkite.wasm` module is **freestanding** (`WebAssembly.Module.imports(mod).length === 0`, ~37 KB) and uses zero `unsafe`. Because Blood forbids mutable globals, simulation state lives inside `std.hot` behind an opaque `u64` handle.

| Export | Signature | Purpose |
| --- | --- | --- |
| `ek_create` | `(seed: u64) -> u64` | Allocates a `GameWorld` and returns an opaque handle |
| `ek_destroy` | `(handle: u64) -> u32` | Releases the handle |
| `ek_start_run` | `(handle: u64, seed: u64, flap_now: u32) -> u32` | Starts or instantly restarts a live run with `seed` |
| `ek_start_replay` | `(handle: u64) -> u32` | Replays the last completed run from tick 0 |
| `ek_load_replay` | `(handle: u64, seed: u64, total_ticks: u64, ticks: [u32]) -> u32` | Loads an external replay code (seed + flap tick list) |
| `ek_step` | `(handle: u64, flap_pressed: u32) -> u32` | Advances simulation by exactly one `1/60s` tick; returns `Phase` |
| `ek_snapshot` | `(handle: u64, mut out: [f32]) -> u32` | Writes 40 floats (header + up to 6 pipes) into caller scratch memory |
| `ek_replay_meta` | `(handle: u64, mut out: [u64]) -> u32` | Writes `[seed, total_ticks, flap_count]` of the last run |
| `ek_replay_ticks` | `(handle: u64, mut out: [u32]) -> u32` | Copies recorded flap tick indices into caller scratch memory |
| `ek_state_hash` | `(handle: u64) -> u64` | Deterministic FNV-1a checksum over phase, tick, score, bird, and pipes |
| `ek_root` | `(flag: u32) -> u32` | Keep-alive root anchor ensuring all `@export`s stay linked in cdylib |

Runtime helpers exported by Blood's freestanding runtime: `memory`, `__wasm_call_ctors`, `blood_alloc(len, align)`, and `blood_free(ptr, len)`.

### Deterministic Replay
Every live run seeds `engine.SeededRng` with a 64-bit seed and records each 60 Hz `run_tick` on which a flap executes (`engine.ReplayLog`). Clicking **Watch Replay** (or pasting a copied `EK1:<seedHex>:<totalTicks>:<flapTicks>` code) resets `GameWorld` to that exact seed and feeds recorded flaps via `engine.ReplayPlayer`, ignoring live keyboard/pointer presses. Both `blood test` and the browser verify identical tick-by-tick `ek_state_hash` output.

## Blood Pre-Alpha Limitations & Notes Hit
1. **No mutable globals**: Cross-call WASM state cannot be kept in module globals. Blood's `std.hot.try_box_new` / `try_with_box_mut` / `try_box_drop` solves this cleanly behind an opaque `u64` handle without `std.Unsafe`.
2. **CDylib reachability pruning**: `blood build <entry> --target wasm32-unknown-unknown --emit cdylib` only retains functions reachable from the entry root. A small `ek_root` keep-alive function referencing each `@export` (following Blood's own `bench/wasm/blood/bench.blood` pattern) keeps the entire export table intact.
3. **FFI symbol allowlist required for `@export`**: Even for pure WebAssembly exports with zero C imports, `package.blood` must declare `ffi: Ffi { symbols: ["ek_*"] }`.
4. **Checked `Vec.replace` failure**: `std.Vec.replace` raises `std.NotFound` and must be handled explicitly (`?? Pipe.empty()` or `?` in tests) rather than silently discarding the return value.
5. **Typed-array views & `memory.grow`**: Calling `blood_alloc` can grow WebAssembly linear memory, detaching older `Float32Array` / `Uint32Array` views, so `bridge.ts` creates fresh views on `exports.memory.buffer` right after each call.
6. **External Clang 16+ & `wasm-ld` dependency**: Blood's release archive does not bundle Clang or `wasm-ld`; both must be present on `PATH` (or pointed to via `BLOOD_CC` / `BLOOD_WASM_LD`) to link native tests and `wasm32` targets (`blood test --engine vm` can still run tests without Clang).
