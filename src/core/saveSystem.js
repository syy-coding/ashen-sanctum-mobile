// Multi-Slot Local Save / Load System (4 Character Slots, Local-Only via localStorage)

export const SLOT_COUNT = 4;

const LEGACY_SAVE_KEY = 'ashen_sanctum_mobile_legacy_v0';
const MULTI_SAVE_KEY = 'ashen_sanctum_mobile_slots_v1';

function createEmptyStore() {
  return {
    version: 2,
    lastActiveSlot: 0,
    slots: Array.from({ length: SLOT_COUNT }, () => null),
  };
}

function normalizeSlotIndex(slotIndex) {
  const idx = Number(slotIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= SLOT_COUNT) return 0;
  return idx;
}

function readStore() {
  try {
    const raw = localStorage.getItem(MULTI_SAVE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.slots)) {
        const slots = Array.from({ length: SLOT_COUNT }, (_, i) => parsed.slots[i] || null);
        return {
          version: 2,
          lastActiveSlot: normalizeSlotIndex(parsed.lastActiveSlot ?? 0),
          slots,
        };
      }
    }

    // Automatic one-time migration from legacy v1 single-slot save into Slot 0
    const legacyRaw = localStorage.getItem(LEGACY_SAVE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      if (legacy && legacy.player && legacy.player.classId) {
        const store = createEmptyStore();
        store.slots[0] = legacy;
        store.lastActiveSlot = 0;
        writeStore(store);
        return store;
      }
    }
  } catch (err) {
    console.warn('Failed to read multi-slot save store:', err);
  }
  return createEmptyStore();
}

function writeStore(store) {
  try {
    localStorage.setItem(MULTI_SAVE_KEY, JSON.stringify(store));
    return true;
  } catch (err) {
    console.warn('Failed to write multi-slot save store:', err);
    return false;
  }
}

export function buildSavePayload(state) {
  return {
    version: 2,
    savedAt: Date.now(),
    player: {
      classId: state.player.classId,
      name: state.player.name,
      level: state.player.level,
      xp: state.player.xp,
      statPoints: state.player.statPoints,
      skillPoints: state.player.skillPoints,
      baseStats: state.player.baseStats,
      skillLevels: state.player.skillLevels,
      equipment: state.player.equipment,
      backpack: state.player.backpack,
      stash: state.player.stash,
      backpackLevel: state.player.backpackLevel || 0,
      stashLevel: state.player.stashLevel || 0,
      currencies: state.player.currencies,
      potions: state.player.potions,
    },
    bounties: state.bounties,
    stats: state.stats,
    guide: state.guide ?? { claimedIds: [], flags: {}, collapsed: false },
    highestTierUnlocked: Math.max(state.highestTierUnlocked || 1, state.maxUnlockedTier || 1),
    settings: state.settings ?? { muted: false, volume: 0.45, autoPickup: true, autoSalvageMode: 'off' },
  };
}

export function listSaveSlots() {
  const store = readStore();
  return store.slots.map((data, slotIndex) => {
    if (!data || !data.player || !data.player.classId) return null;
    return {
      slotIndex,
      classId: data.player.classId,
      name: data.player.name || '无名冒险者',
      level: data.player.level || 1,
      gold: data.player.currencies?.gold ?? 0,
      waystones: data.player.currencies?.waystones ?? 0,
      dungeonsCleared: data.stats?.dungeonsCleared ?? 0,
      kills: data.stats?.totalKills ?? data.stats?.kills ?? 0,
      highestTierUnlocked: data.highestTierUnlocked ?? 1,
      savedAt: data.savedAt ?? Date.now(),
    };
  });
}

export function getLastActiveSlot() {
  const store = readStore();
  return normalizeSlotIndex(store.lastActiveSlot);
}

export function findFirstEmptySlot() {
  const store = readStore();
  return store.slots.findIndex((s) => !s || !s.player);
}

export function hasSavedGame() {
  return listSaveSlots().some(Boolean);
}

export function getSaveSummary(slotIndex = null) {
  const slots = listSaveSlots();
  if (slotIndex !== null && slotIndex !== undefined) {
    return slots[normalizeSlotIndex(slotIndex)] || null;
  }
  const last = getLastActiveSlot();
  return slots[last] || slots.find(Boolean) || null;
}

export function saveGameState(state, slotIndex = null) {
  if (!state || !state.player) return { ok: false, savedAt: 0 };
  const idx = normalizeSlotIndex(slotIndex ?? state.slotIndex ?? 0);
  const store = readStore();
  const payload = buildSavePayload(state);
  store.slots[idx] = payload;
  store.lastActiveSlot = idx;
  const ok = writeStore(store);
  return { ok, savedAt: payload.savedAt, slotIndex: idx };
}

export function loadGameState(slotIndex = null) {
  const store = readStore();
  const idx = slotIndex !== null && slotIndex !== undefined
    ? normalizeSlotIndex(slotIndex)
    : store.lastActiveSlot;
  const data = store.slots[idx];
  if (!data || !data.player) return null;
  store.lastActiveSlot = idx;
  writeStore(store);
  return { ...data, slotIndex: idx };
}

export function deleteSaveSlot(slotIndex) {
  const idx = normalizeSlotIndex(slotIndex);
  const store = readStore();
  store.slots[idx] = null;
  if (store.lastActiveSlot === idx) {
    const fallback = store.slots.findIndex((s) => s && s.player);
    store.lastActiveSlot = fallback >= 0 ? fallback : 0;
  }
  writeStore(store);
  // Also clear legacy key if all slots are now empty so it doesn't resurrect
  if (!store.slots.some(Boolean)) {
    try {
      localStorage.removeItem(LEGACY_SAVE_KEY);
    } catch {
      // ignore
    }
  }
  return true;
}

export function deleteSavedGame() {
  deleteSaveSlot(getLastActiveSlot());
}

export function exportSaveJson(slotIndex = null) {
  const store = readStore();
  const idx = slotIndex !== null && slotIndex !== undefined
    ? normalizeSlotIndex(slotIndex)
    : store.lastActiveSlot;
  const data = store.slots[idx];
  return data ? JSON.stringify(data) : '';
}

export function importSaveJson(jsonStr, slotIndex = null) {
  try {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || !parsed.player || !parsed.player.classId) return false;
    const store = readStore();
    const idx = slotIndex !== null && slotIndex !== undefined
      ? normalizeSlotIndex(slotIndex)
      : store.lastActiveSlot;
    parsed.savedAt = Date.now();
    store.slots[idx] = parsed;
    store.lastActiveSlot = idx;
    return writeStore(store);
  } catch {
    return false;
  }
}
