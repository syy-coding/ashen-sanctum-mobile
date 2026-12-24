// Dual-thumb multi-touch controller for 《灰烬圣所：暗影地牢》 (Mobile ARPG)
// Implements Diablo Immortal / Torchlight Infinite style floating virtual joystick,
// press-and-hold primary attack, tap-vs-drag skill aiming with cancel zone,
// contextual interact button, quick potions, and subtle haptic feedback.

import { clamp } from '../core/utils.js';

const JOYSTICK_MAX_RADIUS = 46;
const JOYSTICK_DEADZONE = 0.12;
const SKILL_DRAG_THRESHOLD = 16;
const SKILL_DRAG_RANGE = 68;
const CANCEL_ZONE_PADDING = 12;

/**
 * Triggers a subtle haptic pulse on supported mobile browsers.
 */
export function vibrate(ms = 10) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore unsupported or blocked vibration calls
  }
}

function safeSetPointerCapture(el, pointerId) {
  try {
    el?.setPointerCapture?.(pointerId);
  } catch {
    // Pointer capture can throw if pointer is already released or synthetic
  }
}

function safeReleasePointerCapture(el, pointerId) {
  try {
    if (el?.hasPointerCapture?.(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore if already released
  }
}

/**
 * Detects whether a knob element relies on CSS `translate(-50%, -50%)` centering
 * so we preserve centering cleanly when applying dynamic offsets.
 */
function detectCenterTransform(el) {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  try {
    const cs = window.getComputedStyle(el);
    if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
    const tf = cs.transform;
    if (!tf || tf === 'none') return false;
    const match = tf.match(/matrix\(([^)]+)\)/);
    if (!match) return false;
    const parts = match[1].split(',').map((v) => parseFloat(v.trim()));
    if (parts.length < 6) return false;
    const tx = parts[4];
    const ty = parts[5];
    const w = el.offsetWidth || 44;
    const h = el.offsetHeight || 44;
    return tx <= -w * 0.25 && ty <= -h * 0.25;
  } catch {
    return false;
  }
}

export class TouchController {
  /**
   * @param {Object} callbacks
   * @param {Function} [callbacks.onAttackStart]
   * @param {Function} [callbacks.onAttackEnd]
   * @param {Function} [callbacks.onSkillTap]       (slotIdx) => void
   * @param {Function} [callbacks.onSkillDragStart] (slotIdx) => void
   * @param {Function} [callbacks.onSkillDragMove]  (slotIdx, dragInfo) => void
   * @param {Function} [callbacks.onSkillDragRelease] (slotIdx, dragInfo) => void
   * @param {Function} [callbacks.onInteract]
   * @param {Function} [callbacks.onPotion]         ('hp' | 'mp') => void
   * @param {Function} [callbacks.onUnlockAudio]
   */
  constructor(callbacks = {}) {
    this.callbacks = callbacks || {};

    // Joystick state (Left Thumb)
    this.maxRadius = JOYSTICK_MAX_RADIUS;
    this.deadzone = JOYSTICK_DEADZONE;
    this.joyPointerId = null;
    this.joyOriginX = 0;
    this.joyOriginY = 0;
    this.moveX = 0;
    this.moveY = 0;
    this.magnitude = 0;
    this._knobUsesCenterTransform = null;

    // Attack state (Right Thumb)
    this.attackPointerId = null;
    this.attackHeld = false;

    // Skill tap/drag aim state (Right Thumb)
    this.activeSkillDrag = null;

    // Cancel zone visibility mode
    this._cancelUsedHiddenClass = false;

    // Cleanup registry
    this._cleanups = [];

    // Resolve expected DOM nodes (all gracefully null-safe)
    const getEl = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);
    this.leftZone = getEl('touch-left-zone');
    this.joyBase = getEl('joystick-base');
    this.joyKnob = getEl('joystick-knob');
    this.btnAttack = getEl('btn-touch-attack');
    this.skillBtns = [
      getEl('touch-skill-0'),
      getEl('touch-skill-1'),
      getEl('touch-skill-2'),
      getEl('touch-skill-3'),
    ];
    this.cancelZone = getEl('touch-cancel-zone');
    this.btnInteract = getEl('btn-touch-interact');
    this.btnHp = getEl('btn-touch-hp');
    this.btnMp = getEl('btn-touch-mp');

    if (this.cancelZone) {
      this._cancelUsedHiddenClass = this.cancelZone.classList.contains('hidden');
    }

    this._bindEvents();
  }

  vibrate(ms = 10) {
    vibrate(ms);
  }

  _unlockAudio() {
    this.callbacks.onUnlockAudio?.();
  }

  _listen(target, type, handler, options) {
    if (!target) return;
    target.addEventListener(type, handler, options);
    this._cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  _bindEvents() {
    this._bindJoystickEvents();
    this._bindAttackEvents();
    this._bindSkillEvents();
    this._bindActionButton(this.btnInteract, () => this.callbacks.onInteract?.(), 10);
    this._bindActionButton(this.btnHp, () => this.callbacks.onPotion?.('hp'), 10);
    this._bindActionButton(this.btnMp, () => this.callbacks.onPotion?.('mp'), 10);

    // Guard against stuck inputs when browser loses focus or app is backgrounded
    if (typeof window !== 'undefined') {
      this._listen(window, 'blur', () => this.resetAll());
    }
    if (typeof document !== 'undefined') {
      this._listen(document, 'visibilitychange', () => {
        if (document.hidden) this.resetAll();
      });
    }
  }

  // --------------------------------------------------------------------------
  // Left Thumb: Dynamic Floating Joystick
  // --------------------------------------------------------------------------

  _bindJoystickEvents() {
    if (!this.leftZone) return;

    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.joyPointerId !== null) return;

      e.preventDefault();
      this._unlockAudio();

      this.joyPointerId = e.pointerId;
      safeSetPointerCapture(this.leftZone, e.pointerId);

      const zoneRect = this.leftZone.getBoundingClientRect();
      const baseW = this.joyBase?.offsetWidth || 112;
      const baseH = this.joyBase?.offsetHeight || 112;
      const padX = Math.min(baseW * 0.5, zoneRect.width * 0.45);
      const padY = Math.min(baseH * 0.5, zoneRect.height * 0.45);

      this.joyOriginX = clamp(e.clientX, zoneRect.left + padX, zoneRect.right - padX);
      this.joyOriginY = clamp(e.clientY, zoneRect.top + padY, zoneRect.bottom - padY);

      this._positionJoystickBase(this.joyOriginX, this.joyOriginY, baseW, baseH);
      this.joyBase?.classList.add('active');
      this.joyKnob?.classList.add('active');

      this._updateJoystickVector(e.clientX, e.clientY);
    };

    const onMove = (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      this._updateJoystickVector(e.clientX, e.clientY);
    };

    const onEnd = (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      this._resetJoystick();
    };

    this._listen(this.leftZone, 'pointerdown', onDown, { passive: false });
    this._listen(this.leftZone, 'pointermove', onMove, { passive: false });
    this._listen(this.leftZone, 'pointerup', onEnd, { passive: false });
    this._listen(this.leftZone, 'pointercancel', onEnd, { passive: false });
    this._listen(this.leftZone, 'lostpointercapture', onEnd);
  }

  _positionJoystickBase(centerX, centerY, baseW, baseH) {
    if (!this.joyBase) return;
    const parentEl = this.joyBase.offsetParent || this.leftZone;
    const parentRect = parentEl ? parentEl.getBoundingClientRect() : { left: 0, top: 0 };

    const leftPx = centerX - parentRect.left - baseW * 0.5;
    const topPx = centerY - parentRect.top - baseH * 0.5;

    this.joyBase.style.right = 'auto';
    this.joyBase.style.bottom = 'auto';
    this.joyBase.style.left = `${leftPx}px`;
    this.joyBase.style.top = `${topPx}px`;

    // Self-calibrate if CSS applies a centering transform (e.g. translate(-50%, -50%))
    const actualRect = this.joyBase.getBoundingClientRect();
    if (actualRect.width > 0 && actualRect.height > 0) {
      const errX = actualRect.left + actualRect.width * 0.5 - centerX;
      const errY = actualRect.top + actualRect.height * 0.5 - centerY;
      if (Math.abs(errX) > 1 || Math.abs(errY) > 1) {
        this.joyBase.style.left = `${leftPx - errX}px`;
        this.joyBase.style.top = `${topPx - errY}px`;
      }
    }
  }

  _setKnobOffset(kx, ky) {
    if (!this.joyKnob) return;
    if (this._knobUsesCenterTransform === null) {
      this._knobUsesCenterTransform = detectCenterTransform(this.joyKnob);
    }
    if (this._knobUsesCenterTransform) {
      this.joyKnob.style.transform = `translate(calc(-50% + ${kx.toFixed(1)}px), calc(-50% + ${ky.toFixed(1)}px))`;
    } else {
      this.joyKnob.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0)`;
    }
  }

  _updateJoystickVector(clientX, clientY) {
    const dx = clientX - this.joyOriginX;
    const dy = clientY - this.joyOriginY;
    const rawDist = Math.hypot(dx, dy);

    if (rawDist < 0.001) {
      this.moveX = 0;
      this.moveY = 0;
      this.magnitude = 0;
      this._setKnobOffset(0, 0);
      return;
    }

    const nx = dx / rawDist;
    const ny = dy / rawDist;
    const clampedDist = Math.min(rawDist, this.maxRadius);
    this._setKnobOffset(nx * clampedDist, ny * clampedDist);

    const rawMag = clamp(rawDist / this.maxRadius, 0, 1);
    if (rawMag <= this.deadzone) {
      this.moveX = 0;
      this.moveY = 0;
      this.magnitude = 0;
    } else {
      const scaledMag = clamp((rawMag - this.deadzone) / (1 - this.deadzone), 0, 1);
      this.magnitude = scaledMag;
      this.moveX = nx * scaledMag;
      this.moveY = ny * scaledMag;
    }
  }

  _resetJoystick() {
    if (this.joyPointerId !== null) {
      safeReleasePointerCapture(this.leftZone, this.joyPointerId);
    }
    this.joyPointerId = null;
    this.moveX = 0;
    this.moveY = 0;
    this.magnitude = 0;

    if (this.joyBase) {
      this.joyBase.classList.remove('active');
      this.joyBase.style.left = '';
      this.joyBase.style.top = '';
      this.joyBase.style.right = '';
      this.joyBase.style.bottom = '';
    }
    if (this.joyKnob) {
      this.joyKnob.classList.remove('active');
      this.joyKnob.style.transform = '';
    }
  }

  // --------------------------------------------------------------------------
  // Right Thumb: Primary Attack Button (Press & Hold Auto-Combo)
  // --------------------------------------------------------------------------

  _bindAttackEvents() {
    if (!this.btnAttack) return;

    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this.attackPointerId !== null) return;

      e.preventDefault();
      e.stopPropagation();
      this._unlockAudio();

      this.attackPointerId = e.pointerId;
      this.attackHeld = true;
      safeSetPointerCapture(this.btnAttack, e.pointerId);

      this.btnAttack.classList.add('pressed', 'active');
      this.vibrate(10);
      this.callbacks.onAttackStart?.();
    };

    const onEnd = (e) => {
      if (e.pointerId !== this.attackPointerId) return;
      e.preventDefault();
      this._resetAttack();
    };

    this._listen(this.btnAttack, 'pointerdown', onDown, { passive: false });
    this._listen(this.btnAttack, 'pointerup', onEnd, { passive: false });
    this._listen(this.btnAttack, 'pointercancel', onEnd, { passive: false });
    this._listen(this.btnAttack, 'lostpointercapture', onEnd);
  }

  _resetAttack() {
    if (this.attackPointerId !== null) {
      safeReleasePointerCapture(this.btnAttack, this.attackPointerId);
    }
    const wasHeld = this.attackHeld;
    this.attackPointerId = null;
    this.attackHeld = false;
    this.btnAttack?.classList.remove('pressed', 'active');
    if (wasHeld) {
      this.callbacks.onAttackEnd?.();
    }
  }

  // --------------------------------------------------------------------------
  // Right Thumb: 4 Arc Skill Buttons (Quick Tap vs Press-and-Drag Aiming)
  // --------------------------------------------------------------------------

  _bindSkillEvents() {
    for (let i = 0; i < this.skillBtns.length; i++) {
      const btn = this.skillBtns[i];
      if (!btn) continue;

      const slotIdx = i;

      const onDown = (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (this.activeSkillDrag !== null) return;

        e.preventDefault();
        e.stopPropagation();
        this._unlockAudio();

        safeSetPointerCapture(btn, e.pointerId);
        this.activeSkillDrag = {
          slotIdx,
          pointerId: e.pointerId,
          el: btn,
          originX: e.clientX,
          originY: e.clientY,
          isDragging: false,
          angle: 0,
          distFrac: 0,
          cancelled: false,
        };

        btn.classList.add('pressed');
        this.vibrate(8);
        this.callbacks.onSkillDragStart?.(slotIdx);
      };

      const onMove = (e) => {
        const drag = this.activeSkillDrag;
        if (!drag || drag.pointerId !== e.pointerId || drag.slotIdx !== slotIdx) return;

        e.preventDefault();
        const dx = e.clientX - drag.originX;
        const dy = e.clientY - drag.originY;
        const d = Math.hypot(dx, dy);

        if (!drag.isDragging && d >= SKILL_DRAG_THRESHOLD) {
          drag.isDragging = true;
          btn.classList.add('aiming');
          this._setCancelZoneVisible(true);
        }

        if (drag.isDragging) {
          if (d > 2) {
            drag.angle = Math.atan2(dy, dx);
          }
          drag.distFrac = clamp((d - SKILL_DRAG_THRESHOLD) / SKILL_DRAG_RANGE, 0, 1);

          const isOverCancel = this._isPointInCancelZone(e.clientX, e.clientY);
          if (isOverCancel && !drag.cancelled) {
            this.vibrate(14);
          }
          drag.cancelled = isOverCancel;
          this._setCancelZoneHovered(isOverCancel);
          btn.classList.toggle('cancelling', isOverCancel);

          this.callbacks.onSkillDragMove?.(slotIdx, {
            isDragging: true,
            angle: drag.angle,
            distFrac: drag.distFrac,
            cancelled: drag.cancelled,
          });
        }
      };

      const onEnd = (e) => {
        const drag = this.activeSkillDrag;
        if (!drag || drag.pointerId !== e.pointerId || drag.slotIdx !== slotIdx) return;

        e.preventDefault();
        this.activeSkillDrag = null;
        safeReleasePointerCapture(btn, e.pointerId);
        btn.classList.remove('pressed', 'aiming', 'cancelling');
        this._setCancelZoneVisible(false);
        this._setCancelZoneHovered(false);

        const abortedBySystem = e.type === 'pointercancel' || e.type === 'lostpointercapture';
        if (abortedBySystem || drag.cancelled) {
          this.callbacks.onSkillDragRelease?.(slotIdx, {
            cancelled: true,
            isDragging: drag.isDragging,
            angle: drag.angle,
            distFrac: drag.distFrac,
          });
        } else if (drag.isDragging) {
          this.vibrate(12);
          this.callbacks.onSkillDragRelease?.(slotIdx, {
            cancelled: false,
            isDragging: true,
            angle: drag.angle,
            distFrac: drag.distFrac,
          });
        } else {
          this.vibrate(10);
          this.callbacks.onSkillTap?.(slotIdx);
        }
      };

      this._listen(btn, 'pointerdown', onDown, { passive: false });
      this._listen(btn, 'pointermove', onMove, { passive: false });
      this._listen(btn, 'pointerup', onEnd, { passive: false });
      this._listen(btn, 'pointercancel', onEnd, { passive: false });
      this._listen(btn, 'lostpointercapture', onEnd);
    }
  }

  _setCancelZoneVisible(visible) {
    if (!this.cancelZone) return;
    if (visible) {
      if (this._cancelUsedHiddenClass) {
        this.cancelZone.classList.remove('hidden');
      }
      this.cancelZone.classList.add('visible', 'active');
    } else {
      this.cancelZone.classList.remove('visible', 'active', 'hovered', 'hover');
      if (this._cancelUsedHiddenClass) {
        this.cancelZone.classList.add('hidden');
      }
    }
  }

  _setCancelZoneHovered(hovered) {
    if (!this.cancelZone) return;
    this.cancelZone.classList.toggle('hovered', hovered);
    this.cancelZone.classList.toggle('hover', hovered);
  }

  _isPointInCancelZone(clientX, clientY) {
    if (!this.cancelZone) return false;
    const rect = this.cancelZone.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      clientX >= rect.left - CANCEL_ZONE_PADDING &&
      clientX <= rect.right + CANCEL_ZONE_PADDING &&
      clientY >= rect.top - CANCEL_ZONE_PADDING &&
      clientY <= rect.bottom + CANCEL_ZONE_PADDING
    );
  }

  _resetSkillDrag() {
    const drag = this.activeSkillDrag;
    this.activeSkillDrag = null;
    this._setCancelZoneVisible(false);
    this._setCancelZoneHovered(false);

    for (const btn of this.skillBtns) {
      btn?.classList.remove('pressed', 'aiming', 'cancelling');
    }

    if (drag) {
      safeReleasePointerCapture(drag.el, drag.pointerId);
      this.callbacks.onSkillDragRelease?.(drag.slotIdx, {
        cancelled: true,
        isDragging: drag.isDragging,
        angle: drag.angle,
        distFrac: drag.distFrac,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Contextual Interact & Quick Potion Buttons
  // --------------------------------------------------------------------------

  _bindActionButton(btn, actionFn, hapticMs = 10) {
    if (!btn) return;

    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this._unlockAudio();
      btn.classList.add('pressed');
      this.vibrate(hapticMs);
      actionFn();
    };

    const onRelease = () => {
      btn.classList.remove('pressed');
    };

    this._listen(btn, 'pointerdown', onDown, { passive: false });
    this._listen(btn, 'pointerup', onRelease);
    this._listen(btn, 'pointercancel', onRelease);
    this._listen(btn, 'pointerleave', onRelease);
  }

  // --------------------------------------------------------------------------
  // Public API
  // --------------------------------------------------------------------------

  /**
   * Returns normalized movement vector from the left-thumb floating joystick.
   * @returns {{ x: number, y: number, magnitude: number, active: boolean }}
   */
  getMoveVector() {
    return {
      x: this.moveX,
      y: this.moveY,
      magnitude: this.magnitude,
      active: this.joyPointerId !== null && this.magnitude > 0,
    };
  }

  /**
   * Returns true while the primary attack button is pressed and held.
   * @returns {boolean}
   */
  isAttackHeld() {
    return this.attackHeld;
  }

  /**
   * Clears all active touches, drag previews, and visual states.
   * Call when opening modal panels, switching zones, or on player death.
   */
  resetAll() {
    this._resetJoystick();
    this._resetAttack();
    this._resetSkillDrag();
    this.btnInteract?.classList.remove('pressed');
    this.btnHp?.classList.remove('pressed');
    this.btnMp?.classList.remove('pressed');
  }

  /**
   * Removes all registered DOM event listeners.
   */
  destroy() {
    this.resetAll();
    for (const cleanup of this._cleanups) {
      cleanup();
    }
    this._cleanups.length = 0;
  }
}
