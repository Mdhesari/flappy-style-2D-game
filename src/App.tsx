import { useCallback, useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, RotateCcw, Play, Film, Copy, Check } from 'lucide-react';
import {
  EmberkiteWasm,
  type GamePhase,
  type ReplayData,
} from './wasm/bridge';
import { EmberkiteRenderer } from './game/renderer';
import { SoundEffects } from './game/audio';
import {
  formatReplayCode,
  makeRunSeed,
  parseReplayCode,
  stepAccumulator,
} from './game/viewport';
import { TitleEmblem } from './components/TitleEmblem';

const BEST_STORAGE_KEY = 'emberkite_best_score_v1';

interface HudSnapshot {
  phase: GamePhase;
  isReplay: boolean;
  score: number;
  bestScore: number;
  runTick: number;
  replayTotalTicks: number;
  scorePulse: boolean;
  lastReplay: ReplayData | null;
  lastHash: string;
}

function readStoredBest(): number {
  try {
    const raw = window.localStorage.getItem(BEST_STORAGE_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function writeStoredBest(score: number): void {
  try {
    window.localStorage.setItem(BEST_STORAGE_KEY, String(score));
  } catch {
    // Ignore storage errors in private contexts
  }
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wasmRef = useRef<EmberkiteWasm | null>(null);
  const rendererRef = useRef<EmberkiteRenderer | null>(null);
  const audioRef = useRef<SoundEffects | null>(null);
  const flapQueuedRef = useRef<boolean>(false);
  const phaseRef = useRef<GamePhase>('title');
  const isReplayRef = useRef<boolean>(false);
  const storedBestRef = useRef<number>(readStoredBest());
  const replayBarRef = useRef<HTMLDivElement | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [showReplayImport, setShowReplayImport] = useState<boolean>(false);
  const [replayInput, setReplayInput] = useState<string>('');
  const [replayError, setReplayError] = useState<string | null>(null);

  const [hud, setHud] = useState<HudSnapshot>({
    phase: 'title',
    isReplay: false,
    score: 0,
    bestScore: storedBestRef.current,
    runTick: 0,
    replayTotalTicks: 0,
    scorePulse: false,
    lastReplay: null,
    lastHash: '',
  });

  const syncBodyState = useCallback((phase: GamePhase) => {
    document.body.dataset.state = phase;
  }, []);

  const startFreshRun = useCallback(
    (flapNow = true) => {
      const wasm = wasmRef.current;
      if (!wasm) return;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      const seed = makeRunSeed();
      rendererRef.current?.resetVisualFx();
      wasm.startRun(seed, flapNow);
      if (flapNow) {
        audioRef.current?.playFlap();
      }
      flapQueuedRef.current = false;
      phaseRef.current = 'playing';
      isReplayRef.current = false;
      syncBodyState('playing');
      setShowReplayImport(false);
      setReplayError(null);
      setCopiedCode(false);
      setHud((prev) => ({
        ...prev,
        phase: 'playing',
        isReplay: false,
        score: 0,
        runTick: 0,
        replayTotalTicks: 0,
        scorePulse: false,
      }));
    },
    [syncBodyState],
  );

  const startReplay = useCallback(() => {
    const wasm = wasmRef.current;
    if (!wasm) return;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    rendererRef.current?.resetVisualFx();
    const ok = wasm.startLastReplay();
    if (!ok) return;
    const snap = wasm.readSnapshot();
    if (snap.flapEvents > 0) {
      audioRef.current?.playFlap();
    }
    flapQueuedRef.current = false;
    phaseRef.current = 'playing';
    isReplayRef.current = true;
    syncBodyState('playing');
    setShowReplayImport(false);
    setReplayError(null);
    setHud((prev) => ({
      ...prev,
      phase: 'playing',
      isReplay: true,
      score: 0,
      runTick: 0,
      replayTotalTicks: snap.replayTotalTicks,
      scorePulse: false,
    }));
  }, [syncBodyState]);

  const handleLoadReplayCode = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const parsed = parseReplayCode(replayInput);
      if (!parsed) {
        setReplayError('Invalid replay code. Expected format EK1:<seed>:<ticks>:<flaps>.');
        return;
      }
      const wasm = wasmRef.current;
      if (!wasm) return;
      rendererRef.current?.resetVisualFx();
      const ok = wasm.loadReplay(parsed);
      if (!ok) {
        setReplayError('Could not load replay into WASM engine.');
        return;
      }
      const snap = wasm.readSnapshot();
      flapQueuedRef.current = false;
      phaseRef.current = 'playing';
      isReplayRef.current = true;
      syncBodyState('playing');
      setShowReplayImport(false);
      setReplayError(null);
      setHud((prev) => ({
        ...prev,
        phase: 'playing',
        isReplay: true,
        score: 0,
        runTick: 0,
        replayTotalTicks: snap.replayTotalTicks,
        scorePulse: false,
      }));
    },
    [replayInput, syncBodyState],
  );

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audioRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const triggerPrimaryAction = useCallback(() => {
    const phase = phaseRef.current;
    if (phase === 'title') {
      startFreshRun(true);
    } else if (phase === 'playing') {
      if (!isReplayRef.current) {
        flapQueuedRef.current = true;
      }
    } else if (phase === 'gameover') {
      startFreshRun(true);
    }
  }, [startFreshRun]);

  // Boot Blood WASM once and run fixed 60 Hz simulation + Canvas 2D loop.
  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let yieldTimerId = 0;
    const renderer = new EmberkiteRenderer();
    const audio = new SoundEffects();
    rendererRef.current = renderer;
    audioRef.current = audio;

    const autostart =
      new URLSearchParams(window.location.search).get('autostart') === '1';

    syncBodyState('title');

    EmberkiteWasm.load('/emberkite.wasm', makeRunSeed())
      .then((wasm) => {
        if (cancelled) {
          wasm.destroy();
          return;
        }
        wasmRef.current = wasm;
        setReady(true);

        // Expose minimal read-only inspection hook for automated verification.
        (window as unknown as Record<string, unknown>).__emberkite = {
          getSnapshot: () => ({ ...wasm.readSnapshot() }),
          getStateHash: () => wasm.stateHashHex(),
          getLastReplay: () => wasm.readLastReplay(),
          loadReplayCode: (code: string) => {
            const parsed = parseReplayCode(code);
            if (!parsed) return false;
            renderer.resetVisualFx();
            const ok = wasm.loadReplay(parsed);
            if (ok) {
              phaseRef.current = 'playing';
              isReplayRef.current = true;
              syncBodyState('playing');
            }
            return ok;
          },
        };

        if (autostart) {
          wasm.startRun(makeRunSeed(), true);
          phaseRef.current = 'playing';
          isReplayRef.current = false;
          syncBodyState('playing');
          setHud((prev) => ({
            ...prev,
            phase: 'playing',
            isReplay: false,
            score: 0,
            runTick: 0,
          }));
        }

        let lastTime = performance.now();
        let accumulator = 0;
        let prevScore = 0;
        let prevFlapEvents = 0;
        let prevPhase: GamePhase = phaseRef.current;
        let prevIsReplay = isReplayRef.current;
        let prevPulse = false;

        const frame = (now: number) => {
          if (cancelled) return;
          const rawDt = (now - lastTime) / 1000;
          lastTime = now;

          const { steps, remainder } = stepAccumulator(accumulator, rawDt);
          accumulator = remainder;

          for (let i = 0; i < steps; i++) {
            const flap = flapQueuedRef.current;
            flapQueuedRef.current = false;
            wasm.step(flap);
          }

          const snap = wasm.readSnapshot();

          // Audio triggers from Blood's authoritative state transitions.
          if (snap.flapEvents > prevFlapEvents) {
            audio.playFlap();
          }
          prevFlapEvents = snap.flapEvents;

          if (snap.score > prevScore) {
            audio.playScore(snap.score);
          }

          if (snap.phase === 'gameover' && prevPhase === 'playing') {
            audio.playCrash();
          }

          // Update replay progress bar directly via DOM ref (zero React re-renders at 60Hz).
          if (snap.isReplay && replayBarRef.current && snap.replayTotalTicks > 0) {
            const pct = Math.min(100, (snap.runTick / snap.replayTotalTicks) * 100);
            replayBarRef.current.style.width = `${pct.toFixed(1)}%`;
          }

          // Update React HUD ONLY on discrete state changes (never 60Hz setState!).
          const pulseNow = snap.scorePulseTicks > 0;
          const effectiveBest = Math.max(storedBestRef.current, snap.bestScore);
          if (effectiveBest > storedBestRef.current) {
            storedBestRef.current = effectiveBest;
            writeStoredBest(effectiveBest);
          }

          if (
            snap.phase !== prevPhase ||
            snap.score !== prevScore ||
            snap.isReplay !== prevIsReplay ||
            pulseNow !== prevPulse
          ) {
            phaseRef.current = snap.phase;
            isReplayRef.current = snap.isReplay;
            if (snap.phase !== prevPhase) {
              syncBodyState(snap.phase);
            }

            const lastReplay =
              snap.phase === 'gameover' ? wasm.readLastReplay() : null;
            const lastHash =
              snap.phase === 'gameover' ? wasm.stateHashHex() : '';

            setHud((prev) => ({
              phase: snap.phase,
              isReplay: snap.isReplay,
              score: snap.score,
              bestScore: Math.max(prev.bestScore, effectiveBest),
              runTick: snap.runTick,
              replayTotalTicks: snap.replayTotalTicks,
              scorePulse: pulseNow,
              lastReplay: lastReplay ?? prev.lastReplay,
              lastHash: lastHash || prev.lastHash,
            }));

            prevPhase = snap.phase;
            prevScore = snap.score;
            prevIsReplay = snap.isReplay;
            prevPulse = pulseNow;
          }

          // Render Canvas 2D at full devicePixelRatio.
          let renderMs = 0;
          const canvas = canvasRef.current;
          if (canvas) {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const rect = canvas.getBoundingClientRect();
            const targetW = Math.max(1, Math.round(rect.width * dpr));
            const targetH = Math.max(1, Math.round(rect.height * dpr));
            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
            }
            const ctx = canvas.getContext('2d');
            if (ctx) {
              const t0 = performance.now();
              ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
              renderer.syncFxFromSnapshot(snap, rawDt);
              renderer.render(ctx, rect.width, rect.height, snap);
              renderMs = performance.now() - t0;
            }
          }

          // On GPU displays renderMs is <2ms and runs pure native rAF; on slow software
          // rasterizers, yield briefly so input and compositor stay responsive while the
          // fixed 60 Hz accumulator keeps physics speed identical.
          if (renderMs > 10) {
            yieldTimerId = window.setTimeout(() => {
              if (!cancelled) {
                rafId = requestAnimationFrame(frame);
              }
            }, 16);
          } else {
            rafId = requestAnimationFrame(frame);
          }
        };

        rafId = requestAnimationFrame(frame);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(yieldTimerId);
      wasmRef.current?.destroy();
      wasmRef.current = null;
    };
  }, [syncBodyState]);

  // Unified keyboard listener (Space/ArrowUp/W to flap, Enter to start, R to restart, M to mute).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.repeat) return;

      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
        e.preventDefault();
        triggerPrimaryAction();
      } else if (e.code === 'Enter') {
        if (phaseRef.current !== 'playing') {
          e.preventDefault();
          startFreshRun(true);
        }
      } else if (e.code === 'KeyR') {
        e.preventDefault();
        startFreshRun(true);
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        toggleMute();
      }
    };

    const onBlur = () => {
      flapQueuedRef.current = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [startFreshRun, toggleMute, triggerPrimaryAction]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (phaseRef.current === 'playing' || phaseRef.current === 'title') {
      e.preventDefault();
      triggerPrimaryAction();
    }
  };

  const handleCopyReplay = () => {
    if (!hud.lastReplay) return;
    const code = formatReplayCode(hud.lastReplay);
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const replayCode = hud.lastReplay ? formatReplayCode(hud.lastReplay) : '';

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#141526]">
      {/* Isolated full-bleed responsive Canvas 2D surface */}
      <canvas
        ref={canvasRef}
        data-testid="game-canvas"
        onPointerDown={handleCanvasPointerDown}
        className="block w-full h-full cursor-pointer"
        aria-label="Emberkite game canvas"
      />

      {/* Load error fallback */}
      {loadError && (
        <div
          role="alert"
          className="fixed inset-0 flex items-center justify-center p-6 bg-[#141526]/90"
        >
          <div className="max-w-md w-full rounded-2xl border border-[#e2ad52]/30 bg-[#1c2036] p-6 text-center shadow-2xl">
            <h2 className="font-display text-2xl font-bold text-[#fff3de]">
              Engine failed to start
            </h2>
            <p className="mt-2 text-sm text-[#d9c7b8]">{loadError}</p>
          </div>
        </div>
      )}

      {/* Top-right compact world-matched utility controls (pointer-events only on buttons) */}
      {ready && !loadError && (
        <div className="fixed top-4 right-4 z-20 flex items-center gap-2 pointer-events-none">
          {hud.phase === 'playing' && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                startFreshRun(true);
              }}
              aria-label="Restart run (R)"
              title="Restart (R)"
              className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[#f5cf7f]/25 bg-[#161a2e]/85 text-[#fff3de] shadow-md transition-transform hover:scale-105 hover:border-[#f5cf7f]/60 active:scale-95 focus-visible:outline-2 focus-visible:outline-[#ffd166]"
            >
              <RotateCcw className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              toggleMute();
            }}
            aria-label={muted ? 'Unmute audio (M)' : 'Mute audio (M)'}
            title={muted ? 'Unmute (M)' : 'Mute (M)'}
            className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[#f5cf7f]/25 bg-[#161a2e]/85 text-[#fff3de] shadow-md transition-transform hover:scale-105 hover:border-[#f5cf7f]/60 active:scale-95 focus-visible:outline-2 focus-visible:outline-[#ffd166]"
          >
            {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </button>
        </div>
      )}

      {/* Playing HUD: unobstructed central playfield, bold tabular score anchored at top */}
      {ready && !loadError && hud.phase === 'playing' && (
        <div className="fixed inset-x-0 top-5 z-10 flex flex-col items-center pointer-events-none">
          <div
            data-testid="live-score"
            aria-live="polite"
            className={`font-display font-extrabold text-6xl sm:text-7xl leading-none text-[#fff7e6] hud-score-stroke tabular-nums transition-transform duration-150 ${
              hud.scorePulse ? 'scale-115' : 'scale-100'
            }`}
          >
            {hud.score}
          </div>

          {hud.isReplay && (
            <div className="mt-3 flex flex-col items-center gap-1.5 pointer-events-auto">
              <div className="flex items-center gap-3 text-xs font-medium tracking-wide text-[#ffe6a3]">
                <span>Deterministic Replay</span>
                <button
                  type="button"
                  onClick={() => startFreshRun(true)}
                  className="underline decoration-[#ffd166]/60 underline-offset-4 hover:text-white cursor-pointer"
                >
                  Take Control
                </button>
              </div>
              <div className="h-1.5 w-36 overflow-hidden rounded-full bg-[#141526]/75 border border-[#f5cf7f]/25">
                <div
                  ref={replayBarRef}
                  className="h-full bg-[#ffd166]"
                  style={{ width: '0%' }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Title Screen Overlay: floats cleanly over upper negative sky space */}
      {ready && !loadError && hud.phase === 'title' && (
        <div className="fixed inset-0 z-10 flex flex-col items-center justify-between pt-12 sm:pt-16 pb-4 sm:pb-5 px-6 pointer-events-none">
          <div className="flex flex-col items-center gap-6 mt-2 sm:mt-4">
            <TitleEmblem />
            <div className="flex items-center gap-3 pointer-events-auto">
              <button
                type="button"
                data-start="true"
                onClick={() => startFreshRun(true)}
                className="inline-flex items-center gap-2.5 rounded-xl bg-[#f06438] px-8 py-3.5 font-display text-lg font-bold text-[#fff8ec] border-2 border-[#141526] shadow-[0_5px_0_#141526] transition-transform hover:-translate-y-0.5 active:translate-y-0.5 cursor-pointer whitespace-nowrap"
              >
                <Play className="h-5 w-5 fill-current" />
                Play
              </button>
              {hud.bestScore > 0 && (
                <div className="text-sm font-medium text-[#fff3de]/90 drop-shadow-[0_2px_4px_rgba(20,21,38,0.8)]">
                  Best <span className="font-mono-tabular font-semibold text-[#ffd166]">{hud.bestScore}</span>
                </div>
              )}
            </div>
          </div>

          <p className="text-xs sm:text-sm font-medium text-[#e9d7c5] tracking-wide">
            Space, click, or tap to glide · R to restart · M to mute
          </p>
        </div>
      )}

      {/* Game Over Modal Card */}
      {ready && !loadError && hud.phase === 'gameover' && (
        <div className="fixed inset-0 z-20 flex items-center justify-center p-5 bg-[#141526]/45">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="gameover-heading"
            className="w-full max-w-sm rounded-2xl border-2 border-[#e2ad52]/40 bg-[#1a1d32] p-6 sm:p-7 shadow-[0_20px_50px_rgba(10,10,22,0.75)]"
          >
            <div className="flex items-baseline justify-between gap-4">
              <h2
                id="gameover-heading"
                className="font-display text-3xl font-extrabold text-[#fff4e0]"
              >
                {hud.isReplay ? 'Replay Complete' : 'Flight Ended'}
              </h2>
              {hud.lastReplay && (
                <span className="font-mono-tabular text-xs text-[#cbb8a4]">
                  Seed #{BigInt.asUintN(32, hud.lastReplay.seed).toString(16).padStart(8, '0')}
                </span>
              )}
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-[#f5cf7f]/18 bg-[#121526] px-4 py-3">
                <div className="text-xs text-[#cbb8a4]">Score</div>
                <div
                  data-testid="final-score"
                  className="mt-0.5 font-display text-4xl font-extrabold text-[#fff7e6] tabular-nums"
                >
                  {hud.score}
                </div>
              </div>
              <div className="rounded-xl border border-[#f5cf7f]/18 bg-[#121526] px-4 py-3">
                <div className="text-xs text-[#cbb8a4]">Best</div>
                <div
                  data-testid="best-score"
                  className="mt-0.5 font-display text-4xl font-extrabold text-[#ffd166] tabular-nums"
                >
                  {hud.bestScore}
                </div>
              </div>
            </div>

            {hud.lastReplay && (
              <div className="mt-4 flex items-center justify-between gap-2 text-xs text-[#cbb8a4] border-t border-[#f5cf7f]/12 pt-3">
                <span data-testid="replay-summary" className="font-mono-tabular truncate">
                  {hud.lastReplay.totalTicks} ticks · {hud.lastReplay.flapTicks.length} flaps · #{hud.lastHash.slice(0, 8)}
                </span>
                <button
                  type="button"
                  onClick={handleCopyReplay}
                  className="inline-flex items-center gap-1 text-[#ffd166] hover:text-[#fff3de] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedCode ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}

            <div className="mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                data-start="true"
                onClick={() => startFreshRun(true)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f06438] px-5 py-3 font-display text-base font-bold text-[#fff8ec] border-2 border-[#121526] shadow-[0_4px_0_#121526] transition-transform hover:-translate-y-0.5 active:translate-y-0.5 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-current" />
                Play Again
              </button>

              {hud.lastReplay && (
                <button
                  type="button"
                  onClick={startReplay}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#f5cf7f]/35 bg-[#232844] px-5 py-2.5 text-sm font-semibold text-[#fff3de] transition-colors hover:bg-[#2c3357] cursor-pointer"
                >
                  <Film className="h-4 w-4 text-[#ffd166]" />
                  Watch Replay
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowReplayImport((v) => !v);
                  setReplayError(null);
                  if (!replayInput && replayCode) {
                    setReplayInput(replayCode);
                  }
                }}
                className="mt-0.5 text-xs text-[#cbb8a4] hover:text-[#fff3de] underline underline-offset-4 cursor-pointer self-center"
              >
                {showReplayImport ? 'Hide replay loader' : 'Load replay code'}
              </button>
            </div>

            {showReplayImport && (
              <form onSubmit={handleLoadReplayCode} className="mt-3 flex flex-col gap-2">
                <label htmlFor="replay-code-input" className="sr-only">
                  Replay code
                </label>
                <input
                  id="replay-code-input"
                  type="text"
                  value={replayInput}
                  onChange={(e) => setReplayInput(e.target.value)}
                  placeholder="EK1:seed:ticks:flaps"
                  className="w-full rounded-lg border border-[#f5cf7f]/25 bg-[#121526] px-3 py-2 font-mono-tabular text-xs text-[#fff3de] focus:border-[#ffd166] focus:outline-none"
                />
                {replayError && (
                  <p role="alert" className="text-xs text-[#ff8b7b]">
                    {replayError}
                  </p>
                )}
                <button
                  type="submit"
                  className="rounded-lg bg-[#e2ad52] px-3 py-2 text-xs font-semibold text-[#141526] hover:bg-[#f5cf7f] cursor-pointer"
                >
                  Run Replay Code
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
