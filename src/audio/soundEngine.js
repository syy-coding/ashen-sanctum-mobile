// Zero-Dependency Procedural Web Audio SFX & Ambient Engine for Ashen Sanctum (灰烬圣所)
// Synthesizes crisp, punchy retro-dark-fantasy audio with soft compression,
// polyphony throttling, graceful gesture unlock, and smooth ambient zone drones.

import { RARITY, ZONE_TYPE } from '../core/constants.js';
import { clamp } from '../core/utils.js';

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.ambientGain = null;
    this.compressor = null;
    this.noiseBuffer = null;

    this.muted = false;
    this.volume = 0.65;
    this.unlocked = false;

    // Rate limiter map: tag -> last timestamp (ms)
    this._lastPlayed = new Map();

    // Ambient drone nodes
    this._ambientZone = null;
    this._ambientNodes = null;

    this._bindUnlockListeners();
  }

  _bindUnlockListeners() {
    if (typeof window === 'undefined') return;
    const onGesture = () => {
      this.unlock();
      if (this.unlocked) {
        window.removeEventListener('pointerdown', onGesture);
        window.removeEventListener('keydown', onGesture);
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
  }

  _ensureContext() {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.knee.value = 18;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : this.volume;

    const sfxGain = ctx.createGain();
    sfxGain.gain.value = 1.0;

    const ambientGain = ctx.createGain();
    ambientGain.gain.value = 0.0;

    sfxGain.connect(masterGain);
    ambientGain.connect(masterGain);
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    // Pre-generate 1.5s reusable white-noise buffer
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * 1.5);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    this.ctx = ctx;
    this.compressor = compressor;
    this.masterGain = masterGain;
    this.sfxGain = sfxGain;
    this.ambientGain = ambientGain;
    this.noiseBuffer = buffer;
    return ctx;
  }

  unlock() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        this.unlocked = true;
        if (this._ambientZone) this._startAmbientDrone(this._ambientZone);
      }).catch(() => {});
    } else {
      this.unlocked = true;
      if (this._ambientZone && !this._ambientNodes) {
        this._startAmbientDrone(this._ambientZone);
      }
    }
  }

  isMuted() {
    return this.muted;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, now, 0.03);
    }
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  getVolume() {
    return this.volume;
  }

  setVolume(vol) {
    this.volume = clamp(Number(vol) || 0, 0, 1);
    if (this.masterGain && this.ctx && !this.muted) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.volume, now, 0.03);
    }
  }

  _canPlay(tag, minIntervalMs = 35) {
    if (this.muted) return false;
    const ctx = this._ensureContext();
    if (!ctx || ctx.state === 'suspended') return false;
    const nowMs = performance.now();
    const prev = this._lastPlayed.get(tag) || 0;
    if (nowMs - prev < minIntervalMs) return false;
    this._lastPlayed.set(tag, nowMs);
    return true;
  }

  // ==========================================================================
  // Primitive Synth Helpers
  // ==========================================================================

  _tone({
    type = 'sine',
    freq = 440,
    freqEnd = null,
    startOffset = 0,
    duration = 0.15,
    gain = 0.2,
    attack = 0.005,
    filterFreq = null,
    filterType = 'lowpass',
    detune = 0,
  }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + startOffset;
    const t1 = t0 + duration;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (detune) osc.detune.setValueAtTime(detune, t0);
    if (freqEnd !== null && freqEnd !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t1);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gain, t0 + Math.min(attack, duration * 0.4));
    env.gain.exponentialRampToValueAtTime(0.0001, t1);

    if (filterFreq) {
      const flt = ctx.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(filterFreq, t0);
      osc.connect(flt);
      flt.connect(env);
    } else {
      osc.connect(env);
    }

    env.connect(this.sfxGain);
    osc.start(t0);
    osc.stop(t1 + 0.02);
  }

  _noise({
    startOffset = 0,
    duration = 0.12,
    gain = 0.18,
    attack = 0.005,
    filterType = 'bandpass',
    freq = 1200,
    freqEnd = null,
    q = 1.2,
  }) {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const t0 = ctx.currentTime + startOffset;
    const t1 = t0 + duration;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.Q.value = q;
    flt.frequency.setValueAtTime(Math.max(40, freq), t0);
    if (freqEnd !== null && freqEnd !== freq) {
      flt.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t1);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gain, t0 + Math.min(attack, duration * 0.35));
    env.gain.exponentialRampToValueAtTime(0.0001, t1);

    src.connect(flt);
    flt.connect(env);
    env.connect(this.sfxGain);
    src.start(t0, Math.random() * 0.4, duration + 0.02);
  }

  // ==========================================================================
  // Combat & Gameplay Sound Effects
  // ==========================================================================

  playSwing(heavy = false) {
    if (!this._canPlay('swing', 42)) return;
    const pitchJitter = 0.92 + Math.random() * 0.16;
    // Sharp air-cut whoosh
    this._noise({
      duration: heavy ? 0.21 : 0.14,
      gain: heavy ? 0.30 : 0.24,
      filterType: 'bandpass',
      freq: (heavy ? 760 : 1220) * pitchJitter,
      freqEnd: (heavy ? 190 : 310) * pitchJitter,
      q: 1.25,
    });
    // Steel weight resonance
    this._tone({
      type: 'sawtooth',
      freq: (heavy ? 210 : 280) * pitchJitter,
      freqEnd: 70,
      duration: heavy ? 0.15 : 0.10,
      gain: heavy ? 0.16 : 0.12,
      filterFreq: 750,
    });
  }

  playArrow() {
    if (!this._canPlay('arrow', 45)) return;
    const j = 0.94 + Math.random() * 0.12;
    // Bowstring twang
    this._tone({
      type: 'triangle',
      freq: 290 * j,
      freqEnd: 130 * j,
      duration: 0.09,
      gain: 0.16,
      attack: 0.002,
    });
    // Crisp feathered air zip
    this._noise({
      duration: 0.1,
      gain: 0.14,
      filterType: 'highpass',
      freq: 2200 * j,
      freqEnd: 900,
      q: 0.9,
    });
  }

  playCast(type = 'arcane') {
    if (!this._canPlay(`cast_${type}`, 65)) return;
    if (type === 'fire') {
      this._noise({ duration: 0.28, gain: 0.24, filterType: 'bandpass', freq: 520, freqEnd: 180, q: 1.1 });
      this._tone({ type: 'sawtooth', freq: 190, freqEnd: 85, duration: 0.22, gain: 0.14, filterFreq: 680 });
      this._tone({ type: 'triangle', freq: 420, freqEnd: 160, duration: 0.16, gain: 0.09 });
    } else if (type === 'cold') {
      // Crystalline frost chime burst
      this._tone({ type: 'sine', freq: 1180, freqEnd: 1640, duration: 0.18, gain: 0.13 });
      this._tone({ type: 'triangle', freq: 1760, freqEnd: 2340, startOffset: 0.025, duration: 0.2, gain: 0.1 });
      this._noise({ duration: 0.22, gain: 0.12, filterType: 'highpass', freq: 3400, freqEnd: 1600 });
    } else if (type === 'lightning') {
      // Electric snap + crackle
      this._noise({ duration: 0.16, gain: 0.22, filterType: 'bandpass', freq: 3200, freqEnd: 750, q: 2.2 });
      this._tone({ type: 'sawtooth', freq: 920, freqEnd: 180, duration: 0.14, gain: 0.15, filterFreq: 2400 });
      this._tone({ type: 'square', freq: 480, freqEnd: 110, startOffset: 0.03, duration: 0.11, gain: 0.08, filterFreq: 1400 });
    } else if (type === 'poison') {
      this._noise({ duration: 0.25, gain: 0.16, filterType: 'bandpass', freq: 900, freqEnd: 380, q: 3.0 });
      this._tone({ type: 'sine', freq: 240, freqEnd: 460, duration: 0.14, gain: 0.12 });
      this._tone({ type: 'sine', freq: 310, freqEnd: 540, startOffset: 0.06, duration: 0.12, gain: 0.09 });
    } else if (type === 'physical') {
      // Warcry / heavy slam
      this._tone({ type: 'sawtooth', freq: 140, freqEnd: 55, duration: 0.26, gain: 0.2, filterFreq: 480 });
      this._noise({ duration: 0.18, gain: 0.18, filterType: 'lowpass', freq: 650, freqEnd: 180 });
    } else {
      // Arcane / Void mystical chord sweep
      this._tone({ type: 'sine', freq: 380, freqEnd: 760, duration: 0.24, gain: 0.15 });
      this._tone({ type: 'triangle', freq: 570, freqEnd: 1140, startOffset: 0.02, duration: 0.24, gain: 0.11, detune: 8 });
      this._noise({ duration: 0.18, gain: 0.1, filterType: 'bandpass', freq: 1800, freqEnd: 2600, q: 2.0 });
    }
  }

  playHit(isCrit = false) {
    if (!this._canPlay(isCrit ? 'crit' : 'hit', isCrit ? 24 : 30)) return;
    const j = 0.9 + Math.random() * 0.2;
    // Heavy sub-bass body punch
    this._tone({
      type: 'sine',
      freq: (isCrit ? 195 : 155) * j,
      freqEnd: 36,
      duration: isCrit ? 0.17 : 0.11,
      gain: isCrit ? 0.38 : 0.30,
      attack: 0.001,
    });
    // Sharp upper-mid snap transient (makes click hits feel visceral!)
    this._tone({
      type: 'triangle',
      freq: (isCrit ? 520 : 360) * j,
      freqEnd: 95,
      duration: isCrit ? 0.09 : 0.06,
      gain: isCrit ? 0.24 : 0.18,
      attack: 0.001,
    });
    // Crisp impact crunch noise
    this._noise({
      duration: isCrit ? 0.13 : 0.08,
      gain: isCrit ? 0.30 : 0.22,
      filterType: 'bandpass',
      freq: (isCrit ? 1850 : 1250) * j,
      freqEnd: 280,
      q: 0.95,
    });

    if (isCrit) {
      // Crisp metallic crit ring!
      this._tone({
        type: 'triangle',
        freq: 1046 * j,
        freqEnd: 1568 * j,
        duration: 0.18,
        gain: 0.20,
        attack: 0.001,
      });
      this._tone({
        type: 'sine',
        freq: 2093 * j,
        duration: 0.20,
        gain: 0.12,
        attack: 0.002,
      });
    }
  }

  playWaypoint() {
    if (!this._canPlay('waypoint', 180)) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, idx) => {
      this._tone({
        type: 'sine',
        freq: f,
        freqEnd: f * 1.01,
        startOffset: idx * 0.055,
        duration: 0.34,
        gain: 0.14,
      });
    });
    this._noise({
      duration: 0.25,
      gain: 0.08,
      filterType: 'bandpass',
      freq: 2200,
      freqEnd: 3800,
      q: 2.0,
    });
  }

  playAltarDescend() {
    if (!this._canPlay('altar', 350)) return;
    // Deep majestic pedestal impact + ascending radiant bell chord
    this._tone({ type: 'sine', freq: 110, freqEnd: 55, duration: 0.55, gain: 0.30, attack: 0.01 });
    const chord = [392.0, 493.88, 587.33, 783.99, 1174.66];
    chord.forEach((f, idx) => {
      this._tone({
        type: 'triangle',
        freq: f,
        startOffset: 0.04 + idx * 0.06,
        duration: 0.65,
        gain: 0.14,
      });
    });
  }

  playPlayerHurt() {
    if (!this._canPlay('playerHurt', 120)) return;
    // Dull armor impact + low thud
    this._tone({ type: 'triangle', freq: 135, freqEnd: 48, duration: 0.18, gain: 0.26, attack: 0.003 });
    this._tone({ type: 'sawtooth', freq: 210, freqEnd: 95, duration: 0.12, gain: 0.12, filterFreq: 520 });
    this._noise({ duration: 0.1, gain: 0.16, filterType: 'lowpass', freq: 720, freqEnd: 220 });
  }

  playEnemyDeath() {
    if (!this._canPlay('enemyDeath', 45)) return;
    const j = 0.88 + Math.random() * 0.24;
    this._tone({ type: 'sawtooth', freq: 210 * j, freqEnd: 52, duration: 0.22, gain: 0.14, filterFreq: 640 });
    this._noise({ duration: 0.19, gain: 0.17, filterType: 'bandpass', freq: 880 * j, freqEnd: 200, q: 1.4 });
  }

  playLootDrop(rarity = RARITY.COMMON) {
    if (!this._canPlay(`loot_${rarity}`, rarity === RARITY.COMMON ? 60 : 40)) return;

    if (rarity === RARITY.UNIQUE) {
      // Iconic Diablo-inspired deep dark-fantasy bell + resonant golden chord!
      this._tone({ type: 'sine', freq: 293.66, duration: 1.0, gain: 0.24, attack: 0.004 }); // D4
      this._tone({ type: 'triangle', freq: 587.33, duration: 0.9, gain: 0.18, attack: 0.004 }); // D5
      this._tone({ type: 'sine', freq: 880.0, startOffset: 0.05, duration: 0.85, gain: 0.15 }); // A5
      this._tone({ type: 'sine', freq: 1174.66, startOffset: 0.1, duration: 0.95, gain: 0.14 }); // D6
      this._tone({ type: 'sine', freq: 1479.98, startOffset: 0.16, duration: 0.85, gain: 0.1 }); // F#6 shimmer
    } else if (rarity === RARITY.SET) {
      // Resonant emerald dual-tone bell chord
      this._tone({ type: 'sine', freq: 392.0, duration: 0.78, gain: 0.2, attack: 0.004 }); // G4
      this._tone({ type: 'triangle', freq: 587.33, startOffset: 0.04, duration: 0.72, gain: 0.16 }); // D5
      this._tone({ type: 'sine', freq: 783.99, startOffset: 0.09, duration: 0.75, gain: 0.14 }); // G5
      this._tone({ type: 'sine', freq: 1174.66, startOffset: 0.14, duration: 0.65, gain: 0.09 }); // D6
    } else if (rarity === RARITY.RARE) {
      // Crisp two-note golden chime
      this._tone({ type: 'triangle', freq: 659.25, duration: 0.34, gain: 0.16, attack: 0.003 }); // E5
      this._tone({ type: 'sine', freq: 987.77, startOffset: 0.06, duration: 0.42, gain: 0.15, attack: 0.003 }); // B5
    } else if (rarity === RARITY.MAGIC) {
      // Soft crystalline clink
      this._tone({ type: 'sine', freq: 784, freqEnd: 880, duration: 0.18, gain: 0.12, attack: 0.003 });
    } else {
      // Light common item tap
      this._tone({ type: 'triangle', freq: 320, freqEnd: 200, duration: 0.06, gain: 0.09, attack: 0.002 });
    }
  }

  playPickup(kind = 'gold') {
    if (!this._canPlay(`pickup_${kind}`, 40)) return;
    if (kind === 'gold') {
      const j = 0.96 + Math.random() * 0.08;
      this._tone({ type: 'sine', freq: 1318 * j, duration: 0.09, gain: 0.13, attack: 0.002 });
      this._tone({ type: 'sine', freq: 1760 * j, startOffset: 0.045, duration: 0.12, gain: 0.12, attack: 0.002 });
    } else if (kind === 'potion') {
      this._tone({ type: 'sine', freq: 880, freqEnd: 1120, duration: 0.1, gain: 0.12 });
      this._tone({ type: 'triangle', freq: 1320, startOffset: 0.04, duration: 0.12, gain: 0.08 });
    } else if (kind === 'waystone' || kind === 'abyss_seal') {
      this._tone({ type: 'sine', freq: 523.25, duration: 0.25, gain: 0.14 });
      this._tone({ type: 'triangle', freq: 783.99, startOffset: 0.06, duration: 0.3, gain: 0.12 });
    } else {
      // Equip / item metallic leather snap
      this._noise({ duration: 0.055, gain: 0.14, filterType: 'bandpass', freq: 1400, freqEnd: 600 });
      this._tone({ type: 'triangle', freq: 440, freqEnd: 280, duration: 0.07, gain: 0.14, attack: 0.002 });
    }
  }

  playPotion() {
    if (!this._canPlay('potion', 120)) return;
    // Bubbling gulp
    this._tone({ type: 'sine', freq: 260, freqEnd: 520, duration: 0.09, gain: 0.16 });
    this._tone({ type: 'sine', freq: 340, freqEnd: 680, startOffset: 0.07, duration: 0.1, gain: 0.15 });
    // Restorative chime
    this._tone({ type: 'triangle', freq: 659.25, startOffset: 0.14, duration: 0.28, gain: 0.12 });
    this._tone({ type: 'sine', freq: 987.77, startOffset: 0.19, duration: 0.3, gain: 0.11 });
  }

  playLevelUp() {
    if (!this._canPlay('levelUp', 300)) return;
    // Triumphant dark-fantasy harmonic fanfare (D minor -> D major heroic lift!)
    this._tone({ type: 'triangle', freq: 146.83, duration: 0.95, gain: 0.22, attack: 0.01 }); // D3 bass
    const notes = [
      { f: 293.66, t: 0.0, d: 0.32, g: 0.18 },   // D4
      { f: 440.0, t: 0.09, d: 0.34, g: 0.17 },   // A4
      { f: 587.33, t: 0.18, d: 0.42, g: 0.18 },  // D5
      { f: 739.99, t: 0.28, d: 0.65, g: 0.16 },  // F#5
      { f: 880.0, t: 0.36, d: 0.72, g: 0.16 },   // A5
      { f: 1174.66, t: 0.44, d: 0.85, g: 0.14 }, // D6
    ];
    for (const n of notes) {
      this._tone({ type: 'triangle', freq: n.f, startOffset: n.t, duration: n.d, gain: n.g, attack: 0.01 });
      this._tone({ type: 'sine', freq: n.f * 2, startOffset: n.t + 0.02, duration: n.d * 0.85, gain: n.g * 0.32 });
    }
  }

  playPortal() {
    if (!this._canPlay('portal', 250)) return;
    // Ethereal swirling portal hum/whoosh
    this._tone({ type: 'sine', freq: 220, freqEnd: 520, duration: 0.55, gain: 0.16, attack: 0.06 });
    this._tone({ type: 'triangle', freq: 330, freqEnd: 780, duration: 0.55, gain: 0.12, detune: 12, attack: 0.06 });
    this._noise({ duration: 0.48, gain: 0.14, filterType: 'bandpass', freq: 600, freqEnd: 2200, q: 2.5 });
  }

  playUiClick() {
    if (!this._canPlay('uiClick', 35)) return;
    this._tone({ type: 'triangle', freq: 680, freqEnd: 420, duration: 0.04, gain: 0.11, attack: 0.002 });
  }

  playCraft() {
    if (!this._canPlay('craft', 120)) return;
    // Authentic blacksmith anvil strike: sharp metallic ring + harmonic overtones + spark hiss
    this._tone({ type: 'triangle', freq: 1120, duration: 0.45, gain: 0.22, attack: 0.002 });
    this._tone({ type: 'sine', freq: 2480, duration: 0.38, gain: 0.14, attack: 0.002 });
    this._tone({ type: 'sine', freq: 3360, duration: 0.28, gain: 0.09, attack: 0.002 });
    this._tone({ type: 'sine', freq: 180, freqEnd: 70, duration: 0.1, gain: 0.2, attack: 0.002 });
    this._noise({ duration: 0.12, gain: 0.16, filterType: 'highpass', freq: 2800, freqEnd: 1200 });
  }

  playBossRoar() {
    if (!this._canPlay('bossRoar', 400)) return;
    // Deep sub-bass rumble + menacing filtered growl
    this._tone({ type: 'sine', freq: 78, freqEnd: 34, duration: 0.95, gain: 0.32, attack: 0.04 });
    this._tone({ type: 'sawtooth', freq: 112, freqEnd: 46, duration: 0.85, gain: 0.22, filterFreq: 320, attack: 0.05 });
    this._tone({ type: 'sawtooth', freq: 116, freqEnd: 49, duration: 0.85, gain: 0.18, filterFreq: 280, detune: -18, attack: 0.05 });
    this._noise({ duration: 0.78, gain: 0.2, filterType: 'lowpass', freq: 480, freqEnd: 140, q: 1.5 });
  }

  // ==========================================================================
  // Subtle Atmospheric Ambient Drone
  // ==========================================================================

  setAmbientZone(zoneType) {
    if (this._ambientZone === zoneType && this._ambientNodes) return;
    this._ambientZone = zoneType;

    const ctx = this._ensureContext();
    if (!ctx || ctx.state === 'suspended') return;
    this._startAmbientDrone(zoneType);
  }

  _stopAmbientDrone() {
    if (!this._ambientNodes) return;
    const { osc1, osc2, lfo } = this._ambientNodes;
    try {
      osc1.stop();
      osc2.stop();
      lfo.stop();
    } catch (_) {
      // Ignore already stopped oscillators
    }
    this._ambientNodes = null;
  }

  _startAmbientDrone(zoneType) {
    const ctx = this.ctx;
    if (!ctx || !this.ambientGain) return;

    this._stopAmbientDrone();
    if (!zoneType) {
      this.ambientGain.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
      return;
    }

    const isTown = zoneType === ZONE_TYPE.TOWN || zoneType === 'town';
    const baseFreq = isTown ? 110.0 : (zoneType === ZONE_TYPE.OUTSKIRTS ? 82.41 : 65.41); // A2 town, E2 outskirts, C2 dungeon
    const fifthFreq = isTown ? 164.81 : (zoneType === ZONE_TYPE.OUTSKIRTS ? 123.47 : 98.0);

    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(fifthFreq, now);
    osc2.detune.setValueAtTime(isTown ? 4 : -9, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(isTown ? 260 : 190, now);

    // Slow breathing LFO on filter cutoff
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(isTown ? 0.14 : 0.1, now);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(isTown ? 45 : 55, now);
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.45, now);

    osc1.connect(filter);
    osc2.connect(subGain);
    subGain.connect(filter);
    filter.connect(this.ambientGain);

    osc1.start(now);
    osc2.start(now);
    lfo.start(now);

    this._ambientNodes = { osc1, osc2, lfo, filter };

    // Very subtle atmospheric presence so it never fatigues ears
    const targetGain = isTown ? 0.045 : 0.055;
    this.ambientGain.gain.cancelScheduledValues(now);
    this.ambientGain.gain.setTargetAtTime(targetGain, now, 0.6);
  }
}

export const soundEngine = new SoundEngine();
