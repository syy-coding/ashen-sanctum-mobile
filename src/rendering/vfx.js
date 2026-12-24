// High-craft Pixel-Art VFX System for Ashen Sanctum (灰烬圣所)
// Manages particles, melee slashes, whirlwinds, expanding novas, jagged lightning,
// boss telegraphs, level-up pillars, loot beams, floating combat text, screen shake, and hitstop.

import { clamp, lerp, randFloat, randInt } from '../core/utils.js';

const MAX_PARTICLES = 650;
const MAX_EFFECTS = 140;
const MAX_FLOATING_TEXTS = 90;

const PRESET_CONFIGS = {
  blood: {
    color: '#dc2626',
    colorAlt: '#991b1b',
    speedMin: 45,
    speedMax: 135,
    lifeMin: 0.25,
    lifeMax: 0.5,
    sizeMin: 2,
    sizeMax: 4,
    gravityZ: 340,
    vzMin: 60,
    vzMax: 140,
    drag: 3.5,
    shape: 'pixel',
  },
  ichor: {
    color: '#84cc16',
    colorAlt: '#4d7c0f',
    speedMin: 40,
    speedMax: 120,
    lifeMin: 0.28,
    lifeMax: 0.55,
    sizeMin: 2,
    sizeMax: 4,
    gravityZ: 300,
    vzMin: 55,
    vzMax: 120,
    drag: 3.2,
    shape: 'bubble',
  },
  sparks: {
    color: '#fde047',
    colorAlt: '#fb923c',
    speedMin: 90,
    speedMax: 220,
    lifeMin: 0.16,
    lifeMax: 0.34,
    sizeMin: 2,
    sizeMax: 3,
    drag: 4.5,
    shape: 'spark',
    glow: true,
  },
  fire: {
    color: '#f97316',
    colorAlt: '#fef08a',
    speedMin: 25,
    speedMax: 85,
    lifeMin: 0.3,
    lifeMax: 0.65,
    sizeMin: 2,
    sizeMax: 4,
    vyBias: -45,
    drag: 2.0,
    shape: 'pixel',
    glow: true,
    flicker: true,
  },
  frost: {
    color: '#67e8f9',
    colorAlt: '#e0f2fe',
    speedMin: 45,
    speedMax: 130,
    lifeMin: 0.28,
    lifeMax: 0.55,
    sizeMin: 2,
    sizeMax: 4,
    drag: 3.5,
    shape: 'diamond',
    glow: true,
  },
  poison: {
    color: '#86efac',
    colorAlt: '#22c55e',
    speedMin: 18,
    speedMax: 65,
    lifeMin: 0.4,
    lifeMax: 0.85,
    sizeMin: 2,
    sizeMax: 5,
    vyBias: -32,
    drag: 1.8,
    shape: 'bubble',
    glow: true,
  },
  arcane: {
    color: '#c084fc',
    colorAlt: '#f0abfc',
    speedMin: 35,
    speedMax: 115,
    lifeMin: 0.3,
    lifeMax: 0.65,
    sizeMin: 2,
    sizeMax: 4,
    vyBias: -18,
    drag: 2.4,
    shape: 'diamond',
    glow: true,
    flicker: true,
  },
  wood: {
    color: '#9c663b',
    colorAlt: '#5c3721',
    speedMin: 55,
    speedMax: 145,
    lifeMin: 0.3,
    lifeMax: 0.55,
    sizeMin: 2,
    sizeMax: 4,
    gravityZ: 380,
    vzMin: 80,
    vzMax: 150,
    drag: 2.8,
    shape: 'pixel',
  },
  gold: {
    color: '#facc15',
    colorAlt: '#fef08a',
    speedMin: 30,
    speedMax: 95,
    lifeMin: 0.35,
    lifeMax: 0.7,
    sizeMin: 2,
    sizeMax: 4,
    vyBias: -38,
    drag: 2.2,
    shape: 'cross',
    glow: true,
    flicker: true,
  },
  levelup: {
    color: '#fde047',
    colorAlt: '#fef9c3',
    speedMin: 20,
    speedMax: 75,
    lifeMin: 0.6,
    lifeMax: 1.2,
    sizeMin: 2,
    sizeMax: 4,
    vyBias: -75,
    drag: 1.2,
    shape: 'cross',
    glow: true,
    flicker: true,
  },
};

function buildLightningPoints(x1, y1, x2, y2, segments = 8, jitter = 14) {
  const pts = [{ x: x1, y: y1 }];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 1; i < segments; i++) {
    const t = i / segments;
    const falloff = Math.sin(t * Math.PI);
    const offset = randFloat(-jitter, jitter) * falloff;
    pts.push({
      x: x1 + dx * t + nx * offset,
      y: y1 + dy * t + ny * offset,
    });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}

export class VfxManager {
  constructor() {
    this.particles = [];
    this.effects = [];
    this.floatingTexts = [];

    // Screen shake state
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this.shakeTimer = 0;
    this.shakeOffset = { x: 0, y: 0 };

    // Punchy hitstop freeze-frame timer
    this.hitstopTimer = 0;
    this.elapsed = 0;
  }

  clear() {
    this.particles.length = 0;
    this.effects.length = 0;
    this.floatingTexts.length = 0;
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this.shakeTimer = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.hitstopTimer = 0;
  }

  // ==========================================================================
  // Screen Shake & Hitstop
  // ==========================================================================

  addShake(intensity = 5, duration = 0.2) {
    if (intensity >= this.shakeIntensity || this.shakeTimer <= 0) {
      this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
      this.shakeDuration = Math.max(this.shakeDuration, duration);
      this.shakeTimer = Math.max(this.shakeTimer, duration);
    }
  }

  getShakeOffset() {
    return { x: this.shakeOffset.x, y: this.shakeOffset.y };
  }

  triggerHitstop(seconds = 0.035) {
    const clamped = clamp(seconds, 0, 0.08);
    if (clamped > this.hitstopTimer) {
      this.hitstopTimer = clamped;
    }
  }

  isHitstopped() {
    return this.hitstopTimer > 0;
  }

  // ==========================================================================
  // Spawners
  // ==========================================================================

  /**
   * Spawn a burst of particles.
   * Supports both:
   *   spawnBurst(x, y, { preset, color, count, speed, ... })
   *   spawnBurst(x, y, colorOrPreset, count, extraOptions)
   */
  spawnBurst(x, y, colorOrOpts = {}, countArg = null, extraOpts = null) {
    let opts;
    if (typeof colorOrOpts === 'string') {
      const isPreset = Boolean(PRESET_CONFIGS[colorOrOpts]);
      opts = {
        ...(extraOpts || {}),
        ...(isPreset ? { preset: colorOrOpts } : { color: colorOrOpts }),
        ...(countArg != null ? { count: countArg } : {}),
      };
    } else {
      opts = colorOrOpts || {};
    }

    const base = PRESET_CONFIGS[opts.preset] || PRESET_CONFIGS.sparks;
    const count = opts.count ?? 10;
    const spread = opts.spread ?? Math.PI * 2;
    const baseAngle = opts.angle ?? 0;
    const radius = opts.radius ?? 4;

    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles.shift();
      }
      const ang = spread >= Math.PI * 2
        ? randFloat(0, Math.PI * 2)
        : baseAngle + randFloat(-spread * 0.5, spread * 0.5);
      const speedMin = opts.speedMin ?? (opts.speed ? opts.speed * 0.5 : base.speedMin);
      const speedMax = opts.speedMax ?? (opts.speed ? opts.speed * 1.25 : base.speedMax);
      const spd = randFloat(speedMin, speedMax);
      const life = randFloat(opts.lifeMin ?? base.lifeMin, opts.lifeMax ?? base.lifeMax);
      const size = randInt(opts.sizeMin ?? base.sizeMin, opts.sizeMax ?? base.sizeMax);
      const col = opts.color
        ? (opts.colorAlt && Math.random() < 0.4 ? opts.colorAlt : opts.color)
        : (Math.random() < 0.45 && base.colorAlt ? base.colorAlt : base.color);

      const spawnR = radius > 0 ? randFloat(0, radius) : 0;
      const spawnAng = randFloat(0, Math.PI * 2);

      this.particles.push({
        x: x + Math.cos(spawnAng) * spawnR,
        y: y + Math.sin(spawnAng) * spawnR,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd + (opts.vyBias ?? base.vyBias ?? 0),
        z: opts.z ?? (base.gravityZ ? randFloat(2, 8) : 0),
        vz: base.gravityZ ? randFloat(base.vzMin ?? 50, base.vzMax ?? 120) : 0,
        gravityZ: opts.gravityZ ?? base.gravityZ ?? 0,
        drag: opts.drag ?? base.drag ?? 2.5,
        size,
        color: col,
        shape: opts.shape ?? base.shape ?? 'pixel',
        glow: opts.glow ?? Boolean(base.glow),
        flicker: opts.flicker ?? Boolean(base.flicker),
        life,
        maxLife: life,
      });
    }
  }

  spawnSlash(x, y, angle = 0, options = {}) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    const isWhirl = Boolean(options.whirlwind || options.type === 'whirlwind');
    const duration = options.duration ?? (isWhirl ? 0.34 : 0.2);
    this.effects.push({
      type: isWhirl ? 'whirlwind' : 'slash',
      layer: 'overlay',
      x,
      y,
      target: options.target || null,
      angle,
      radius: options.radius ?? (isWhirl ? 52 : 42),
      arc: options.arc ?? Math.PI * 0.78,
      color: options.color ?? '#f8fafc',
      colorSecondary: options.colorSecondary ?? '#ef4444',
      lineWidth: options.lineWidth ?? (isWhirl ? 5 : 7),
      spinSpeed: options.spinSpeed ?? 16,
      life: duration,
      maxLife: duration,
    });
  }

  /**
   * Expanding shockwave / nova ring.
   * Supports spawnRing(x, y, options) OR spawnRing(x, y, maxRadius, color, duration, options)
   */
  spawnRing(x, y, radiusOrOpts = {}, colorArg = null, durationArg = null, extraOpts = null) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    let opts;
    if (typeof radiusOrOpts === 'number') {
      opts = {
        ...(extraOpts || {}),
        endRadius: radiusOrOpts,
        ...(colorArg ? { color: colorArg } : {}),
        ...(durationArg ? { duration: durationArg } : {}),
      };
    } else {
      opts = radiusOrOpts || {};
    }

    const duration = opts.duration ?? 0.38;
    this.effects.push({
      type: 'ring',
      layer: opts.layer ?? 'world',
      x,
      y,
      startRadius: opts.startRadius ?? 8,
      endRadius: opts.endRadius ?? opts.radius ?? 72,
      color: opts.color ?? '#67e8f9',
      fillColor: opts.fillColor ?? null,
      lineWidth: opts.lineWidth ?? 3,
      dashed: Boolean(opts.dashed),
      life: duration,
      maxLife: duration,
    });
  }

  spawnLightning(x1, y1, x2, y2, options = {}) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    const duration = options.duration ?? 0.22;
    const segments = options.segments ?? Math.max(5, Math.min(14, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 22)));
    const jitter = options.jitter ?? 14;
    const mainPts = buildLightningPoints(x1, y1, x2, y2, segments, jitter);

    // Optional small fork branches
    const branches = [];
    const branchCount = options.branches ?? 2;
    for (let b = 0; b < branchCount && mainPts.length > 3; b++) {
      const idx = randInt(1, mainPts.length - 2);
      const origin = mainPts[idx];
      const ang = Math.atan2(y2 - y1, x2 - x1) + randFloat(-0.9, 0.9);
      const blen = randFloat(18, 42);
      branches.push(buildLightningPoints(
        origin.x,
        origin.y,
        origin.x + Math.cos(ang) * blen,
        origin.y + Math.sin(ang) * blen,
        3,
        7,
      ));
    }

    this.effects.push({
      type: 'lightning',
      layer: 'overlay',
      x1,
      y1,
      x2,
      y2,
      segments,
      jitter,
      points: mainPts,
      branches,
      color: options.color ?? '#fde047',
      coreColor: options.coreColor ?? '#ffffff',
      lineWidth: options.lineWidth ?? 3,
      life: duration,
      maxLife: duration,
      reseedTimer: 0.055,
    });
  }

  /**
   * Growing boss/elite warning telegraph on ground before impact.
   * Supports spawnTelegraph(x, y, options) OR spawnTelegraph(x, y, radius, duration, color, options)
   */
  spawnTelegraph(x, y, radiusOrOpts = {}, durationArg = null, colorArg = null, extraOpts = null) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    let opts;
    if (typeof radiusOrOpts === 'number') {
      opts = {
        ...(extraOpts || {}),
        radius: radiusOrOpts,
        ...(durationArg ? { duration: durationArg } : {}),
        ...(colorArg ? { color: colorArg } : {}),
      };
    } else {
      opts = radiusOrOpts || {};
    }

    const duration = opts.duration ?? 0.9;
    this.effects.push({
      type: 'telegraph',
      layer: 'world',
      x,
      y,
      shape: opts.shape ?? 'circle', // 'circle' | 'cone' | 'line'
      radius: opts.radius ?? 64,
      angle: opts.angle ?? 0,
      arc: opts.arc ?? Math.PI * 0.45,
      length: opts.length ?? 140,
      width: opts.width ?? 36,
      color: opts.color ?? '#ef4444',
      life: duration,
      maxLife: duration,
    });
  }

  spawnLevelUp(x, y, options = {}) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    const duration = options.duration ?? 1.5;
    this.effects.push({
      type: 'levelup',
      layer: 'overlay',
      x,
      y,
      target: options.target || null,
      color: options.color ?? '#facc15',
      life: duration,
      maxLife: duration,
    });
    this.spawnRing(x, y, {
      startRadius: 10,
      endRadius: 96,
      color: '#fde047',
      fillColor: 'rgba(250, 204, 21, 0.14)',
      lineWidth: 3,
      duration: 0.7,
    });
    this.spawnBurst(x, y, { preset: 'levelup', count: 28, radius: 18 });
  }

  spawnBeam(x, y, color = '#ffd84d', options = {}) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    const duration = options.duration ?? 1.2;
    this.effects.push({
      type: 'beam',
      layer: 'world',
      x,
      y,
      color,
      height: options.height ?? 120,
      width: options.width ?? 14,
      life: duration,
      maxLife: duration,
    });
  }

  /**
   * Razor-sharp cross-slash impact flash on struck enemy for crisp tactile hit confirmation.
   */
  spawnHitCross(x, y, angle = 0, color = '#ffffff', isCrit = false) {
    if (this.effects.length >= MAX_EFFECTS) this.effects.shift();
    const duration = isCrit ? 0.19 : 0.13;
    this.effects.push({
      type: 'hit_cross',
      layer: 'overlay',
      x,
      y,
      angle,
      size: isCrit ? 22 : 14,
      color,
      isCrit,
      life: duration,
      maxLife: duration,
    });
  }

  /**
   * Fast ground ripple pulse when clicking on the canvas so every click has instant visual feedback.
   */
  spawnClickRipple(x, y, color = '#fde68a') {
    this.spawnRing(x, y, {
      startRadius: 3,
      endRadius: 20,
      color,
      lineWidth: 2,
      duration: 0.18,
    });
  }

  spawnFloatingText(x, y, text, color = '#f8fafc', options = {}) {
    if (this.floatingTexts.length >= MAX_FLOATING_TEXTS) {
      this.floatingTexts.shift();
    }
    const isCrit = Boolean(options.isCrit);
    const isBanner = Boolean(options.isBanner);
    const duration = options.duration ?? (isBanner ? 1.65 : isCrit ? 1.05 : 0.78);
    this.floatingTexts.push({
      x: x + randFloat(-10, 10),
      y: y + randFloat(-6, 2),
      vx: options.vx ?? randFloat(-14, 14),
      vy: options.vy ?? (isBanner ? -28 : isCrit ? -62 : -44),
      text: String(text),
      color,
      isCrit,
      isBanner,
      size: options.size ?? (isBanner ? 16 : isCrit ? 15 : 12),
      life: duration,
      maxLife: duration,
    });
  }

  // ==========================================================================
  // Update Loop
  // ==========================================================================

  update(dt) {
    if (dt <= 0) return;
    this.elapsed += dt;

    // Hitstop decay (runs at real dt so freeze-frame ends cleanly)
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
    }

    // Screen shake decay
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      const frac = this.shakeDuration > 0 ? (this.shakeTimer / this.shakeDuration) : 0;
      const mag = this.shakeIntensity * frac * frac;
      this.shakeOffset.x = randFloat(-mag, mag);
      this.shakeOffset.y = randFloat(-mag, mag);
      if (this.shakeTimer <= 0) {
        this.shakeIntensity = 0;
        this.shakeDuration = 0;
        this.shakeOffset.x = 0;
        this.shakeOffset.y = 0;
      }
    }

    // Slow particle/effect simulation gently during hitstop for punchy impact feel
    const simDt = this.hitstopTimer > 0 ? dt * 0.2 : dt;

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= simDt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-p.drag * simDt);
      p.vx *= damp;
      p.vy *= damp;
      p.x += p.vx * simDt;
      p.y += p.vy * simDt;

      if (p.gravityZ > 0) {
        p.vz -= p.gravityZ * simDt;
        p.z += p.vz * simDt;
        if (p.z < 0) {
          p.z = 0;
          p.vz = -p.vz * 0.35;
          p.vx *= 0.6;
          p.vy *= 0.6;
        }
      }
    }

    // Update timed geometric/pixel effects
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const e = this.effects[i];
      e.life -= simDt;
      if (e.life <= 0) {
        this.effects.splice(i, 1);
        continue;
      }
      if (e.target && typeof e.target.x === 'number' && typeof e.target.y === 'number') {
        e.x = e.target.x;
        e.y = e.target.y;
      }
      if (e.type === 'whirlwind') {
        e.angle += e.spinSpeed * simDt;
      } else if (e.type === 'lightning') {
        e.reseedTimer -= simDt;
        if (e.reseedTimer <= 0) {
          e.reseedTimer = 0.055;
          e.points = buildLightningPoints(e.x1, e.y1, e.x2, e.y2, e.segments, e.jitter);
        }
      }
    }

    // Update floating texts
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      if (ft.life <= 0) {
        this.floatingTexts.splice(i, 1);
        continue;
      }
      ft.x += ft.vx * dt;
      ft.y += ft.vy * dt;
      ft.vx *= Math.exp(-3.5 * dt);
      ft.vy *= Math.exp(-2.2 * dt);
    }
  }

  // ==========================================================================
  // Rendering (World Layer & Overlay Layer)
  // ==========================================================================

  _runInWorldSpace(ctx, camera, fn) {
    let translated = false;
    if (camera && typeof camera.x === 'number' && typeof camera.y === 'number') {
      const t = ctx.getTransform ? ctx.getTransform() : null;
      const isIdentity = !t || (Math.abs(t.e) < 0.5 && Math.abs(t.f) < 0.5);
      if (isIdentity && (camera.x !== 0 || camera.y !== 0)) {
        ctx.save();
        ctx.translate(-Math.round(camera.x), -Math.round(camera.y));
        translated = true;
      }
    }
    fn();
    if (translated) ctx.restore();
  }

  _inView(x, y, pad, camera) {
    if (!camera) return true;
    const vw = camera.width ?? camera.w ?? camera.viewW ?? 0;
    const vh = camera.height ?? camera.h ?? camera.viewH ?? 0;
    if (vw <= 0 || vh <= 0) return true;
    return (
      x >= camera.x - pad &&
      x <= camera.x + vw + pad &&
      y >= camera.y - pad &&
      y <= camera.y + vh + pad
    );
  }

  /**
   * Renders ground-level world VFX (telegraphs, expanding nova rings, loot beams).
   * Call BEFORE drawing entities so telegraphs & rings appear cleanly beneath feet.
   */
  renderWorld(ctx, camera = null) {
    this._runInWorldSpace(ctx, camera, () => {
      for (let i = 0; i < this.effects.length; i++) {
        const e = this.effects[i];
        if (e.layer !== 'world') continue;
        if (!this._inView(e.x, e.y, (e.endRadius || e.radius || 140) + 20, camera)) continue;

        if (e.type === 'telegraph') {
          this._drawTelegraph(ctx, e);
        } else if (e.type === 'ring') {
          this._drawRing(ctx, e);
        } else if (e.type === 'beam') {
          this._drawBeam(ctx, e);
        }
      }
    });
  }

  /**
   * Renders above-entity VFX (slashes, whirlwinds, lightning, level-up pillars,
   * particles, and crisp floating combat numbers).
   * Call AFTER drawing entities.
   */
  renderOverlay(ctx, camera = null) {
    this._runInWorldSpace(ctx, camera, () => {
      // 1. Overlay timed effects
      for (let i = 0; i < this.effects.length; i++) {
        const e = this.effects[i];
        if (e.layer !== 'overlay') continue;
        const rx = e.x ?? e.x1 ?? 0;
        const ry = e.y ?? e.y1 ?? 0;
        if (!this._inView(rx, ry, 220, camera)) continue;

        if (e.type === 'slash') {
          this._drawSlash(ctx, e);
        } else if (e.type === 'whirlwind') {
          this._drawWhirlwind(ctx, e);
        } else if (e.type === 'lightning') {
          this._drawLightning(ctx, e);
        } else if (e.type === 'levelup') {
          this._drawLevelUp(ctx, e);
        } else if (e.type === 'hit_cross') {
          this._drawHitCross(ctx, e);
        }
      }

      // 2. Particles
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        if (!this._inView(p.x, p.y, 24, camera)) continue;
        this._drawParticle(ctx, p);
      }

      // 3. Floating Combat Texts
      if (this.floatingTexts.length > 0) {
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < this.floatingTexts.length; i++) {
          const ft = this.floatingTexts[i];
          if (!this._inView(ft.x, ft.y, 80, camera)) continue;
          this._drawFloatingText(ctx, ft);
        }
        ctx.restore();
      }
    });
  }

  /**
   * Helper for persistent rare/set/unique loot ground shimmer beams.
   */
  renderLootBeam(ctx, x, y, color, time = this.elapsed) {
    if (!color) return;
    ctx.save();
    const pulse = 0.72 + Math.sin(time * 5.2 + x * 0.1) * 0.22;
    const beamH = 74 + Math.sin(time * 3.1) * 8;

    const grad = ctx.createLinearGradient(x, y, x, y - beamH);
    grad.addColorStop(0, `${color}99`);
    grad.addColorStop(0.45, `${color}44`);
    grad.addColorStop(1, `${color}00`);
    ctx.fillStyle = grad;
    ctx.globalAlpha = pulse;
    ctx.fillRect(Math.round(x - 5), Math.round(y - beamH), 10, Math.round(beamH));

    // Crisp bright center pixel thread
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.55 * pulse;
    ctx.fillRect(Math.round(x - 1), Math.round(y - beamH * 0.72), 2, Math.round(beamH * 0.72));

    // Ground glow ellipse
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.28 * pulse;
    ctx.beginPath();
    ctx.ellipse(x, y, 14, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Rising shimmer motes
    for (let i = 0; i < 3; i++) {
      const prog = ((time * 0.8 + i * 0.33 + (x * 0.01)) % 1);
      const my = y - prog * beamH * 0.85;
      const mx = x + Math.sin(time * 4 + i * 2.1) * 5;
      ctx.globalAlpha = (1 - prog) * 0.9;
      ctx.fillStyle = i === 0 ? '#ffffff' : color;
      ctx.fillRect(Math.round(mx), Math.round(my), 2, 2);
    }
    ctx.restore();
  }

  // ==========================================================================
  // Individual Effect Drawers
  // ==========================================================================

  _drawParticle(ctx, p) {
    const frac = clamp(p.life / p.maxLife, 0, 1);
    let alpha = frac < 0.35 ? frac / 0.35 : 1;
    if (p.flicker) alpha *= 0.65 + 0.35 * Math.sin(this.elapsed * 32 + p.x);

    const drawX = Math.round(p.x);
    const drawY = Math.round(p.y - p.z);
    const sz = Math.max(1, Math.round(p.size * (0.55 + 0.45 * frac)));

    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);

    if (p.glow) {
      ctx.fillStyle = p.color;
      ctx.globalAlpha = alpha * 0.28;
      ctx.fillRect(drawX - sz, drawY - sz, sz * 2, sz * 2);
      ctx.globalAlpha = alpha;
    }

    ctx.fillStyle = p.color;
    if (p.shape === 'spark') {
      const tx = drawX - Math.round(p.vx * 0.025);
      const ty = drawY - Math.round(p.vy * 0.025);
      ctx.strokeStyle = p.color;
      ctx.lineWidth = Math.max(1, sz - 1);
      ctx.beginPath();
      ctx.moveTo(drawX, drawY);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(drawX, drawY, 2, 2);
    } else if (p.shape === 'diamond') {
      ctx.beginPath();
      ctx.moveTo(drawX, drawY - sz);
      ctx.lineTo(drawX + sz, drawY);
      ctx.lineTo(drawX, drawY + sz);
      ctx.lineTo(drawX - sz, drawY);
      ctx.closePath();
      ctx.fill();
    } else if (p.shape === 'bubble') {
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(drawX, drawY, sz * 0.7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(drawX - 1, drawY - 1, 1, 1);
    } else if (p.shape === 'cross') {
      ctx.fillRect(drawX - sz, drawY, sz * 2 + 1, 1);
      ctx.fillRect(drawX, drawY - sz, 1, sz * 2 + 1);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(drawX, drawY, 1, 1);
    } else {
      ctx.fillRect(drawX - Math.floor(sz / 2), drawY - Math.floor(sz / 2), sz, sz);
    }

    ctx.restore();
  }

  _drawSlash(ctx, e) {
    const progress = 1 - e.life / e.maxLife;
    const alpha = clamp(1 - progress * progress, 0, 1);
    const sweepStart = e.angle - e.arc * 0.5 + progress * e.arc * 0.2;
    const sweepEnd = e.angle + e.arc * 0.5;
    const r = e.radius * (0.9 + progress * 0.14);

    ctx.save();
    ctx.translate(e.x, e.y);

    // Outer colored trail
    ctx.globalAlpha = alpha * 0.55;
    ctx.strokeStyle = e.colorSecondary;
    ctx.lineWidth = e.lineWidth * (1.4 - progress * 0.5);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 0, r - 3, sweepStart, sweepEnd);
    ctx.stroke();

    // Crisp bright steel/energy crescent edge
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = e.color;
    ctx.lineWidth = Math.max(2, e.lineWidth * 0.55 * (1 - progress * 0.4));
    ctx.beginPath();
    ctx.arc(0, 0, r, sweepStart + 0.08, sweepEnd);
    ctx.stroke();

    ctx.restore();
  }

  _drawWhirlwind(ctx, e) {
    const progress = 1 - e.life / e.maxLife;
    const alpha = clamp(1 - Math.pow(progress, 1.8), 0, 1);

    ctx.save();
    ctx.translate(e.x, e.y);

    for (let i = 0; i < 2; i++) {
      const a0 = e.angle + i * Math.PI;
      const a1 = a0 + Math.PI * 0.72;
      ctx.globalAlpha = alpha * 0.48;
      ctx.strokeStyle = e.colorSecondary;
      ctx.lineWidth = e.lineWidth + 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * 0.88, a0, a1);
      ctx.stroke();

      ctx.globalAlpha = alpha * 0.95;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = Math.max(2, e.lineWidth * 0.55);
      ctx.beginPath();
      ctx.arc(0, 0, e.radius, a0 + 0.1, a1);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawRing(ctx, e) {
    const progress = 1 - e.life / e.maxLife;
    const eased = 1 - Math.pow(1 - progress, 2.2);
    const r = lerp(e.startRadius, e.endRadius, eased);
    const alpha = clamp(1 - progress, 0, 1);

    ctx.save();
    if (e.fillColor) {
      ctx.globalAlpha = alpha * 0.75;
      ctx.fillStyle = e.fillColor;
      ctx.beginPath();
      ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalAlpha = alpha;
    ctx.strokeStyle = e.color;
    ctx.lineWidth = Math.max(1.5, e.lineWidth * (1 - progress * 0.5));
    if (e.dashed) ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
    ctx.stroke();

    // Inner highlight echo ring
    ctx.globalAlpha = alpha * 0.45;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(e.x, e.y, Math.max(2, r - 4), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _drawLightning(ctx, e) {
    const alpha = clamp(e.life / e.maxLife, 0, 1);
    const strokePts = (pts, width, color, a) => {
      if (!pts || pts.length < 2) return;
      ctx.globalAlpha = a;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      ctx.moveTo(Math.round(pts[0].x), Math.round(pts[0].y));
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(Math.round(pts[i].x), Math.round(pts[i].y));
      }
      ctx.stroke();
    };

    ctx.save();
    // Outer electric aura
    strokePts(e.points, e.lineWidth + 4, e.color, alpha * 0.4);
    // Mid bright bolt
    strokePts(e.points, e.lineWidth, e.color, alpha * 0.9);
    // White-hot core
    strokePts(e.points, Math.max(1, e.lineWidth * 0.45), e.coreColor, alpha);

    // Fork branches
    for (const br of e.branches) {
      strokePts(br, Math.max(1, e.lineWidth * 0.7), e.color, alpha * 0.75);
      strokePts(br, 1, e.coreColor, alpha * 0.85);
    }
    ctx.restore();
  }

  _drawTelegraph(ctx, e) {
    const progress = clamp(1 - e.life / e.maxLife, 0, 1);
    const pulse = 0.7 + 0.3 * Math.sin(this.elapsed * 18);

    ctx.save();
    ctx.translate(e.x, e.y);

    if (e.shape === 'cone') {
      const a0 = e.angle - e.arc * 0.5;
      const a1 = e.angle + e.arc * 0.5;
      // Outer warning area
      ctx.fillStyle = e.color;
      ctx.globalAlpha = 0.14;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, e.radius, a0, a1);
      ctx.closePath();
      ctx.fill();

      // Inner expanding countdown fill
      ctx.globalAlpha = 0.34;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, e.radius * progress, a0, a1);
      ctx.closePath();
      ctx.fill();

      // Crisp border
      ctx.globalAlpha = 0.85 * pulse;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, e.radius, a0, a1);
      ctx.closePath();
      ctx.stroke();
    } else if (e.shape === 'line') {
      ctx.rotate(e.angle);
      const hw = e.width * 0.5;
      ctx.fillStyle = e.color;
      ctx.globalAlpha = 0.15;
      ctx.fillRect(0, -hw, e.length, e.width);

      ctx.globalAlpha = 0.36;
      ctx.fillRect(0, -hw * progress, e.length, e.width * progress);

      ctx.globalAlpha = 0.88 * pulse;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(0, -hw, e.length, e.width);
    } else {
      // Circle telegraph
      ctx.fillStyle = e.color;
      ctx.globalAlpha = 0.15;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
      ctx.fill();

      // Growing countdown inner circle
      ctx.globalAlpha = 0.32;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * progress, 0, Math.PI * 2);
      ctx.fill();

      // Crisp pulsing danger border
      ctx.globalAlpha = 0.9 * pulse;
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  _drawHitCross(ctx, e) {
    const t = clamp(1 - e.life / e.maxLife, 0, 1);
    const alpha = clamp(1 - t * t, 0, 1);
    const len = e.size * (0.65 + t * 0.7);
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.rotate(e.angle);
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';

    // Outer colored flare
    ctx.strokeStyle = e.isCrit ? '#facc15' : e.color;
    ctx.lineWidth = e.isCrit ? 5 : 3.2;
    ctx.beginPath();
    ctx.moveTo(-len, 0);
    ctx.lineTo(len, 0);
    ctx.stroke();

    // Cross slash perpendicular
    const crossLen = len * (e.isCrit ? 0.78 : 0.55);
    ctx.beginPath();
    ctx.moveTo(0, -crossLen);
    ctx.lineTo(0, crossLen);
    ctx.stroke();

    // Bright white hot core
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = e.isCrit ? 2.4 : 1.5;
    ctx.beginPath();
    ctx.moveTo(-len * 0.72, 0);
    ctx.lineTo(len * 0.72, 0);
    ctx.stroke();
    ctx.restore();
  }

  _drawLevelUp(ctx, e) {
    const progress = 1 - e.life / e.maxLife;
    const alpha = progress < 0.2
      ? progress / 0.2
      : clamp(1 - (progress - 0.2) / 0.8, 0, 1);

    ctx.save();
    const colW = 36 * (1 - progress * 0.35);
    const colH = 170;
    const grad = ctx.createLinearGradient(e.x, e.y + 8, e.x, e.y - colH);
    grad.addColorStop(0, `${e.color}cc`);
    grad.addColorStop(0.55, `${e.color}55`);
    grad.addColorStop(1, `${e.color}00`);

    ctx.globalAlpha = alpha * 0.85;
    ctx.fillStyle = grad;
    ctx.fillRect(e.x - colW * 0.5, e.y - colH, colW, colH + 8);

    // Radiant inner white shaft
    ctx.globalAlpha = alpha * 0.7;
    ctx.fillStyle = '#fef9c3';
    ctx.fillRect(e.x - colW * 0.16, e.y - colH * 0.85, colW * 0.32, colH * 0.85 + 4);

    // Ground golden halo
    ctx.globalAlpha = alpha * 0.9;
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(e.x, e.y + 4, 24 + progress * 20, 9 + progress * 7, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Orbiting rising runes
    for (let i = 0; i < 6; i++) {
      const ang = this.elapsed * 4.5 + (i / 6) * Math.PI * 2;
      const rx = e.x + Math.cos(ang) * 20;
      const ry = e.y - ((progress * 120 + i * 22) % 130);
      ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#facc15';
      ctx.fillRect(Math.round(rx) - 1, Math.round(ry) - 1, 3, 3);
    }
    ctx.restore();
  }

  _drawBeam(ctx, e) {
    const progress = 1 - e.life / e.maxLife;
    const alpha = progress < 0.15 ? progress / 0.15 : clamp(1 - progress, 0, 1);
    const w = e.width * (1 - progress * 0.3);
    ctx.save();
    const grad = ctx.createLinearGradient(e.x, e.y, e.x, e.y - e.height);
    grad.addColorStop(0, `${e.color}cc`);
    grad.addColorStop(1, `${e.color}00`);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = grad;
    ctx.fillRect(e.x - w * 0.5, e.y - e.height, w, e.height);
    ctx.restore();
  }

  _drawFloatingText(ctx, ft) {
    const progress = 1 - ft.life / ft.maxLife;
    const alpha = progress > 0.68 ? clamp(1 - (progress - 0.68) / 0.32, 0, 1) : 1;

    // Crit pop-in bounce scale
    let scale = 1;
    if (ft.isCrit) {
      if (progress < 0.14) {
        scale = lerp(0.7, 1.55, progress / 0.14);
      } else if (progress < 0.32) {
        scale = lerp(1.55, 1.12, (progress - 0.14) / 0.18);
      } else {
        scale = 1.12;
      }
    } else if (ft.isBanner && progress < 0.18) {
      scale = lerp(0.85, 1.15, progress / 0.18);
    }

    ctx.save();
    ctx.translate(Math.round(ft.x), Math.round(ft.y));
    ctx.scale(scale, scale);
    ctx.globalAlpha = alpha;
    ctx.font = `bold ${ft.size}px "Courier New", "PingFang SC", "Microsoft YaHei", monospace`;

    // Crisp dark outline for legibility against dark/bright effects
    ctx.lineWidth = ft.isCrit || ft.isBanner ? 3.5 : 3;
    ctx.strokeStyle = '#120e16';
    ctx.lineJoin = 'round';
    ctx.strokeText(ft.text, 0, 0);

    ctx.fillStyle = ft.color;
    ctx.fillText(ft.text, 0, 0);
    ctx.restore();
  }
}
