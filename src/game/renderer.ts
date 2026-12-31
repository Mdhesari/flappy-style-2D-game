/**
 * Pure Canvas 2D renderer for Emberkite.
 *
 * Draws ONLY simple geometric shapes (polygons, arcs, rectangles, gradients) —
 * no external images or sprites, and ZERO game logic. All positions, velocities,
 * pipe coordinates, scores, and phases come directly from Blood WASM snapshots.
 */

import {
  GROUND_Y,
  PIPE_WIDTH,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  type FrameSnapshot,
  type PipeSnapshot,
} from '../wasm/bridge';
import { computeViewportTransform, type ViewportTransform } from './viewport';

interface Spark {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
}

const SPARK_POOL_SIZE = 48;

export class EmberkiteRenderer {
  private readonly sparks: Spark[];
  private sparkCursor = 0;
  private lastFlapEvents = 0;
  private lastScore = 0;
  private lastPhase: FrameSnapshot['phase'] = 'title';
  private shake = 0;
  private cachedSkyGrad: CanvasGradient | null = null;
  private cachedHaloGrad: CanvasGradient | null = null;
  private cachedGradKey = '';

  constructor() {
    this.sparks = Array.from({ length: SPARK_POOL_SIZE }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      size: 3,
      life: 0,
      maxLife: 1,
      color: '#ffd166',
    }));
  }

  resetVisualFx(): void {
    for (let i = 0; i < this.sparks.length; i++) {
      this.sparks[i].active = false;
    }
    this.lastFlapEvents = 0;
    this.lastScore = 0;
    this.shake = 0;
  }

  private emitSpark(
    x: number,
    y: number,
    vx: number,
    vy: number,
    size: number,
    maxLife: number,
    color: string,
  ): void {
    const s = this.sparks[this.sparkCursor];
    this.sparkCursor = (this.sparkCursor + 1) % SPARK_POOL_SIZE;
    s.active = true;
    s.x = x;
    s.y = y;
    s.vx = vx;
    s.vy = vy;
    s.size = size;
    s.life = maxLife;
    s.maxLife = maxLife;
    s.color = color;
  }

  /** Updates purely visual particles / camera shake in real frame dt. */
  syncFxFromSnapshot(snap: FrameSnapshot, frameDt: number): void {
    if (snap.flapEvents > this.lastFlapEvents) {
      for (let i = 0; i < 6; i++) {
        const angle = Math.PI * 0.72 + (i - 2.5) * 0.24;
        const speed = 55 + (i % 3) * 28;
        this.emitSpark(
          snap.birdX - 10,
          snap.birdY + 4,
          Math.cos(angle) * speed,
          Math.sin(angle) * speed + 24,
          3.2 + (i % 2) * 1.4,
          0.34,
          i % 2 === 0 ? '#ffd166' : '#f4845f',
        );
      }
    }
    this.lastFlapEvents = snap.flapEvents;

    if (snap.score > this.lastScore) {
      for (let i = 0; i < 10; i++) {
        const angle = (Math.PI * 2 * i) / 10;
        const speed = 75 + (i % 2) * 35;
        this.emitSpark(
          snap.birdX + 8,
          snap.birdY - 8,
          Math.cos(angle) * speed,
          Math.sin(angle) * speed,
          3.4,
          0.42,
          '#ffe6a3',
        );
      }
    }
    this.lastScore = snap.score;

    if (snap.phase === 'gameover' && this.lastPhase === 'playing') {
      this.shake = 1.0;
      for (let i = 0; i < 16; i++) {
        const angle = (Math.PI * 2 * i) / 16;
        const speed = 80 + (i % 4) * 45;
        this.emitSpark(
          snap.birdX,
          snap.birdY,
          Math.cos(angle) * speed,
          Math.sin(angle) * speed,
          4.0,
          0.55,
          i % 2 === 0 ? '#f06438' : '#ffd166',
        );
      }
    }
    this.lastPhase = snap.phase;

    const dt = Math.min(frameDt, 0.05);
    this.shake = Math.max(0, this.shake - dt * 4.5);

    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.active = false;
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 220 * dt;
    }
  }

  private ensureSkyGradients(ctx: CanvasRenderingContext2D, vp: ViewportTransform): void {
    const key = `${Math.round(vp.viewWidth)}x${Math.round(vp.viewHeight)}`;
    if (this.cachedGradKey === key && this.cachedSkyGrad && this.cachedHaloGrad) {
      return;
    }
    const horizonY = vp.offsetY + GROUND_Y * vp.scale;
    const skyGrad = ctx.createLinearGradient(0, 0, 0, Math.max(1, horizonY));
    skyGrad.addColorStop(0.0, '#13162a');
    skyGrad.addColorStop(0.38, '#282040');
    skyGrad.addColorStop(0.74, '#a64a3b');
    skyGrad.addColorStop(1.0, '#f0b666');

    const sunX = vp.offsetX + 356 * vp.scale;
    const sunY = vp.offsetY + 372 * vp.scale;
    const sunR = 50 * vp.scale;
    const halo = ctx.createRadialGradient(sunX, sunY, sunR * 0.25, sunX, sunY, sunR * 2.4);
    halo.addColorStop(0, 'rgba(255, 224, 152, 0.34)');
    halo.addColorStop(1, 'rgba(255, 190, 110, 0)');

    this.cachedSkyGrad = skyGrad;
    this.cachedHaloGrad = halo;
    this.cachedGradKey = key;
  }

  render(
    ctx: CanvasRenderingContext2D,
    viewWidth: number,
    viewHeight: number,
    snap: FrameSnapshot,
  ): ViewportTransform {
    const vp = computeViewportTransform(viewWidth, viewHeight);
    ctx.save();

    // 1. Full-bleed twilight sky + sun + parallax clouds & canyon mesas.
    this.drawSky(ctx, vp, snap.scrollX);

    // 2. Enter fixed logical 480x640 world coordinates with subtle impact shake.
    const shakeMag = this.shake * this.shake * 7.0;
    const sx = shakeMag > 0.1 ? Math.sin(snap.runTick * 1.9) * shakeMag : 0;
    const sy = shakeMag > 0.1 ? Math.cos(snap.runTick * 2.4) * shakeMag : 0;

    ctx.save();
    ctx.translate(vp.offsetX + sx * vp.scale, vp.offsetY + sy * vp.scale);
    ctx.scale(vp.scale, vp.scale);

    // 3. Brass & lacquer wind towers (pipes), clipped cleanly by vertical bounds & side rails.
    for (let i = 0; i < snap.pipes.length; i++) {
      const p = snap.pipes[i];
      if (p.x + PIPE_WIDTH < -12 || p.x > WORLD_WIDTH + 12) continue;
      this.drawWindTower(ctx, p);
    }

    // 4. Visual-only sparks/embers.
    this.drawSparks(ctx);

    // 5. Origami Emberkite glider.
    this.drawEmberkite(ctx, snap);

    // Subtle framed playfield rails on wide desktop screens (also masks pipe entry/exit).
    if (vp.offsetX > 18) {
      const railW = vp.offsetX / vp.scale + 2;
      ctx.fillStyle = 'rgba(20, 21, 38, 0.22)';
      ctx.fillRect(-railW, 0, railW, GROUND_Y);
      ctx.fillRect(WORLD_WIDTH, 0, railW, GROUND_Y);
      ctx.strokeStyle = 'rgba(255, 214, 145, 0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, GROUND_Y);
      ctx.moveTo(WORLD_WIDTH, 0);
      ctx.lineTo(WORLD_WIDTH, GROUND_Y);
      ctx.stroke();
    }

    // 6. Crisp foreground canyon basalt ground (drawn in world coordinates, extended full width).
    this.drawGround(ctx, vp, snap.scrollX);

    // 7. Brief warm impact flash overlay inside playfield.
    if (snap.flashTicks > 0) {
      const alpha = (snap.flashTicks / 16) * 0.34;
      ctx.fillStyle = `rgba(255, 236, 199, ${alpha.toFixed(3)})`;
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    }

    ctx.restore();
    ctx.restore();
    return vp;
  }

  private drawSky(ctx: CanvasRenderingContext2D, vp: ViewportTransform, scrollX: number): void {
    this.ensureSkyGradients(ctx, vp);
    const horizonY = vp.offsetY + GROUND_Y * vp.scale;

    ctx.fillStyle = this.cachedSkyGrad ?? '#13162a';
    ctx.fillRect(0, 0, vp.viewWidth, vp.viewHeight);

    // Setting golden twilight sun positioned near the lower-right horizon,
    // leaving upper indigo sky completely calm behind the title & score HUD.
    const sunX = vp.offsetX + 356 * vp.scale;
    const sunY = vp.offsetY + 372 * vp.scale;
    const sunR = 50 * vp.scale;
    if (this.cachedHaloGrad) {
      ctx.fillStyle = this.cachedHaloGrad;
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#ffe5a8';
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
    ctx.fill();

    // Crisp geometric twilight stars in upper indigo zenith.
    ctx.fillStyle = 'rgba(255, 240, 210, 0.55)';
    const starCoords = [
      [0.08, 0.11, 1.8],
      [0.19, 0.07, 1.4],
      [0.31, 0.15, 2.0],
      [0.44, 0.09, 1.5],
      [0.62, 0.06, 1.9],
      [0.76, 0.13, 1.4],
      [0.89, 0.09, 2.1],
      [0.94, 0.18, 1.3],
    ];
    for (let i = 0; i < starCoords.length; i++) {
      const [fx, fy, r] = starCoords[i];
      ctx.beginPath();
      ctx.arc(fx * vp.viewWidth, fy * horizonY, r * Math.max(0.85, vp.scale * 0.8), 0, Math.PI * 2);
      ctx.fill();
    }

    // Slow drifting geometric cloud ribbons.
    const cloudSpan = 560 * vp.scale;
    const cloudOffset = ((scrollX * 0.14 * vp.scale) % cloudSpan + cloudSpan) % cloudSpan;
    ctx.fillStyle = 'rgba(255, 214, 165, 0.13)';
    for (let x = -cloudOffset - cloudSpan; x < vp.viewWidth + cloudSpan; x += cloudSpan) {
      this.drawCloudRibbon(ctx, x + 40 * vp.scale, vp.offsetY + 186 * vp.scale, 132 * vp.scale, 13 * vp.scale);
      this.drawCloudRibbon(ctx, x + 280 * vp.scale, vp.offsetY + 252 * vp.scale, 164 * vp.scale, 11 * vp.scale);
    }

    // Far parallax canyon mesas (slowest layer).
    const farSpan = 420 * vp.scale;
    const farOff = ((scrollX * 0.18 * vp.scale) % farSpan + farSpan) % farSpan;
    ctx.fillStyle = '#482943';
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    for (let x = -farOff - farSpan; x < vp.viewWidth + farSpan; x += farSpan) {
      ctx.lineTo(x, horizonY - 76 * vp.scale);
      ctx.lineTo(x + 70 * vp.scale, horizonY - 122 * vp.scale);
      ctx.lineTo(x + 152 * vp.scale, horizonY - 122 * vp.scale);
      ctx.lineTo(x + 205 * vp.scale, horizonY - 68 * vp.scale);
      ctx.lineTo(x + 275 * vp.scale, horizonY - 96 * vp.scale);
      ctx.lineTo(x + 350 * vp.scale, horizonY - 96 * vp.scale);
      ctx.lineTo(x + farSpan, horizonY - 76 * vp.scale);
    }
    ctx.lineTo(vp.viewWidth, horizonY);
    ctx.closePath();
    ctx.fill();

    // Near parallax canyon ridge silhouette.
    const nearSpan = 340 * vp.scale;
    const nearOff = ((scrollX * 0.36 * vp.scale) % nearSpan + nearSpan) % nearSpan;
    ctx.fillStyle = '#2d1e36';
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    for (let x = -nearOff - nearSpan; x < vp.viewWidth + nearSpan; x += nearSpan) {
      ctx.lineTo(x, horizonY - 38 * vp.scale);
      ctx.lineTo(x + 48 * vp.scale, horizonY - 66 * vp.scale);
      ctx.lineTo(x + 124 * vp.scale, horizonY - 66 * vp.scale);
      ctx.lineTo(x + 162 * vp.scale, horizonY - 28 * vp.scale);
      ctx.lineTo(x + 220 * vp.scale, horizonY - 52 * vp.scale);
      ctx.lineTo(x + 292 * vp.scale, horizonY - 52 * vp.scale);
      ctx.lineTo(x + nearSpan, horizonY - 38 * vp.scale);
    }
    ctx.lineTo(vp.viewWidth, horizonY);
    ctx.closePath();
    ctx.fill();
  }

  private drawCloudRibbon(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    const r = h * 0.5;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(x + w * 0.24, y - h * 0.65, w * 0.48, h * 0.9, r);
    ctx.fill();
  }

  private drawWindTower(ctx: CanvasRenderingContext2D, pipe: PipeSnapshot): void {
    const topH = Math.max(0, pipe.gapY - pipe.gapH * 0.5);
    const botY = pipe.gapY + pipe.gapH * 0.5;
    const botH = Math.max(0, GROUND_Y - botY);

    if (topH > 0) {
      this.drawTowerSegment(ctx, pipe.x, 0, PIPE_WIDTH, topH, true, pipe.scored);
    }
    if (botH > 0) {
      this.drawTowerSegment(ctx, pipe.x, botY, PIPE_WIDTH, botH, false, pipe.scored);
    }
  }

  private drawTowerSegment(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    isTop: boolean,
    scored: boolean,
  ): void {
    const capH = 22;
    const capOverhang = 5;

    // Main slate-teal lacquer shaft.
    ctx.fillStyle = '#1b313d';
    ctx.fillRect(x, y, w, h);

    // Sunlit left chamfer highlight.
    ctx.fillStyle = '#2d4e5e';
    ctx.fillRect(x + 4, y, 13, h);

    // Deep shadow edge on right.
    ctx.fillStyle = '#102029';
    ctx.fillRect(x + w - 11, y, 11, h);

    // Subtle vertical lantern slits along tower body.
    const bodyStart = isTop ? y + 14 : y + capH + 14;
    const bodyEnd = isTop ? y + h - capH - 12 : y + h - 12;
    ctx.fillStyle = scored ? 'rgba(255, 224, 130, 0.72)' : 'rgba(242, 166, 90, 0.44)';
    for (let sy = bodyStart; sy + 16 < bodyEnd; sy += 34) {
      ctx.fillRect(x + w * 0.5 - 3, sy, 6, 16);
    }

    // Crisp dark architectural outline.
    ctx.strokeStyle = '#0e1722';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, Math.max(0, h - 2));

    // Golden-brass cornice cap bordering the passable gap.
    const capY = isTop ? Math.max(y, y + h - capH) : y;
    const capActualH = Math.min(capH, h);
    ctx.fillStyle = scored ? '#e2ad52' : '#c98c39';
    ctx.fillRect(x - capOverhang, capY, w + capOverhang * 2, capActualH);

    // Sunlit brass rim highlight.
    ctx.fillStyle = '#f8da91';
    ctx.fillRect(x - capOverhang + 3, capY + 3, w + capOverhang * 2 - 6, 4);

    // Lower brass shadow bar.
    ctx.fillStyle = '#8b5b1e';
    ctx.fillRect(x - capOverhang + 2, capY + capActualH - 5, w + capOverhang * 2 - 4, 3);

    // Brass cap border.
    ctx.strokeStyle = '#121826';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - capOverhang, capY, w + capOverhang * 2, capActualH);
  }

  private drawEmberkite(ctx: CanvasRenderingContext2D, snap: FrameSnapshot): void {
    const flapNorm = snap.birdFlapTimer / 14; // 1 right on flap -> 0 gliding
    const wingLift = -14 + Math.sin(flapNorm * Math.PI) * 24;

    ctx.save();
    ctx.translate(snap.birdX, snap.birdY);
    ctx.rotate(snap.birdPitch);

    // Subtle trailing kite ribbon tail (purely geometric).
    const tailWave = Math.sin(snap.scrollX * 0.12 + snap.birdFlapTimer * 0.5) * 4;
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-16, 2);
    ctx.lineTo(-27, 4 + tailWave);
    ctx.lineTo(-35, 1 - tailWave * 0.7);
    ctx.stroke();

    // Back paper wing (deep crimson-terracotta).
    ctx.fillStyle = '#b93122';
    ctx.beginPath();
    ctx.moveTo(-6, -3);
    ctx.lineTo(7, -14 - wingLift * 0.35);
    ctx.lineTo(-14, -7 - wingLift * 0.2);
    ctx.closePath();
    ctx.fill();

    // Main folded origami body (warm cream lower facet).
    ctx.fillStyle = '#fff3de';
    ctx.beginPath();
    ctx.moveTo(22, 0); // nose tip
    ctx.lineTo(-4, 12); // belly keel
    ctx.lineTo(-18, 2); // tail notch
    ctx.lineTo(-2, -1); // spine fold
    ctx.closePath();
    ctx.fill();

    // Upper vermilion kite hull facet.
    ctx.fillStyle = '#f06438';
    ctx.beginPath();
    ctx.moveTo(22, 0);
    ctx.lineTo(-2, -11);
    ctx.lineTo(-18, 2);
    ctx.lineTo(-2, -1);
    ctx.closePath();
    ctx.fill();

    // Articulated foreground origami wing driven by Blood's flap_timer.
    ctx.fillStyle = '#ff8c42';
    ctx.beginPath();
    ctx.moveTo(6, -1);
    ctx.lineTo(-10, -2);
    ctx.lineTo(-5, wingLift);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#141526';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    // Crisp origami outline.
    ctx.beginPath();
    ctx.moveTo(22, 0);
    ctx.lineTo(-2, -11);
    ctx.lineTo(-18, 2);
    ctx.lineTo(-4, 12);
    ctx.closePath();
    ctx.stroke();

    // Golden beak accent.
    ctx.fillStyle = '#ffd166';
    ctx.beginPath();
    ctx.moveTo(23, 0);
    ctx.lineTo(14, -4);
    ctx.lineTo(15, 3.5);
    ctx.closePath();
    ctx.fill();

    // Dark ink eye with crisp glint.
    ctx.fillStyle = '#141526';
    ctx.beginPath();
    ctx.arc(9.5, -2.5, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff8ec';
    ctx.beginPath();
    ctx.arc(10.3, -3.3, 0.9, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  private drawSparks(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      const alpha = Math.max(0, s.life / s.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = s.color;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(alpha * Math.PI);
      const half = s.size * 0.5;
      ctx.fillRect(-half, -half, s.size, s.size);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  private drawGround(ctx: CanvasRenderingContext2D, vp: ViewportTransform, scrollX: number): void {
    const leftEdge = -vp.offsetX / vp.scale - 8;
    const fullW = vp.viewWidth / vp.scale + 16;
    const bottomH = Math.max(WORLD_HEIGHT - GROUND_Y, (vp.viewHeight - vp.offsetY) / vp.scale - GROUND_Y + 8);

    // Basalt earth body.
    ctx.fillStyle = '#181426';
    ctx.fillRect(leftEdge, GROUND_Y, fullW, bottomH);

    // Warm terracotta canyon rim cap.
    ctx.fillStyle = '#c97141';
    ctx.fillRect(leftEdge, GROUND_Y, fullW, 8);

    // Sunlit top bevel.
    ctx.fillStyle = '#f2b866';
    ctx.fillRect(leftEdge, GROUND_Y, fullW, 2.5);

    // Scrolling diagonal strata marks to anchor forward velocity.
    const tileW = 36;
    const offset = ((scrollX % tileW) + tileW) % tileW;
    ctx.fillStyle = '#261e38';
    for (let x = leftEdge - offset - tileW; x < leftEdge + fullW + tileW; x += tileW) {
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y + 14);
      ctx.lineTo(x + 16, GROUND_Y + 14);
      ctx.lineTo(x + 6, GROUND_Y + 34);
      ctx.lineTo(x - 10, GROUND_Y + 34);
      ctx.closePath();
      ctx.fill();
    }
  }
}
