/**
 * Merkezî uygulama durumu.
 *
 * - Çizim nesneleri ve seçim
 * - Komut tabanlı geri al / ileri al (tam belge kopyası tutulmaz)
 * - Araç ayarları, ızgara, tema ve görünüm
 * - localStorage kalıcılığı
 * - Uzak güncellemelerin yalnızca değişen nesnelerle uygulanması
 */

import {
  APP_VERSION,
  DEFAULT_GRID,
  DEFAULT_TOOL_SETTINGS,
  MAX_HISTORY,
  STORAGE_KEYS,
  TOOL_IDS,
  TOOL_PANEL_SCHEMAS,
  SHAPE_TYPE_IDS,
} from "./config.js";
import {
  objectFingerprint,
  prepareObject,
  serializeObject,
  translateObject,
} from "./drawing.js";
import {
  clamp,
  debounce,
  deepClone,
  deepMerge,
  loadJSON,
  saveJSON,
  uid,
} from "./utils.js";

/* --------------------------------------------------------------------------
   Olay yolu (event bus)
   -------------------------------------------------------------------------- */

const listeners = new Map();

export function on(eventName, callback) {
  if (!listeners.has(eventName)) listeners.set(eventName, new Set());
  listeners.get(eventName).add(callback);
  return () => listeners.get(eventName)?.delete(callback);
}

export function emit(eventName, payload) {
  const set = listeners.get(eventName);
  if (!set) return;
  for (const callback of [...set]) {
    try {
      callback(payload);
    } catch (error) {
      console.error(`[cizim] "${eventName}" dinleyicisi hata verdi`, error);
    }
  }
}

/* --------------------------------------------------------------------------
   Başlangıç durumu
   -------------------------------------------------------------------------- */

function systemTheme() {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function defaultView() {
  return {
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
    scale: 1,
  };
}

export const state = {
  objects: [],
  view: defaultView(),
  theme: "light",
  activeTool: "pen",
  previousTool: "pen",
  toolSettings: deepClone(DEFAULT_TOOL_SETTINGS),
  grid: deepClone(DEFAULT_GRID),
  selectedIds: new Set(),
  history: { undo: [], redo: [] },
  sync: {
    token: "",
    gistId: "",
    autoSync: true,
  },
  /** Tek parmak dokunuşunun çizim yapıp yapmayacağı (cihaz bazlı). */
  fingerDrawing: false,
  pointerActive: false,
  docUpdatedAt: 0,
  lastSavedAt: 0,
  initialized: false,
  /** Geçici çizim/interaction verisi; kalıcı değildir. */
  transient: {
    activeStroke: null,
    shapeDraft: null,
    polygon: null,
    lasso: null,
    drag: null,
    eraser: { point: null, hits: new Set() },
    snapPoint: null,
    lasers: [],
    panning: false,
    hiddenIds: null,
    cursorWorld: null,
  },
};

/* --------------------------------------------------------------------------
   Doğrulama yardımcıları
   -------------------------------------------------------------------------- */

function isHexColor(value) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

function sanitizeToolSettings(tool, raw) {
  const defaults = deepClone(DEFAULT_TOOL_SETTINGS[tool]);
  const merged = deepMerge(defaults, raw && typeof raw === "object" ? raw : {});
  const schema = TOOL_PANEL_SCHEMAS[tool] || [];

  for (const field of schema) {
    if (field.type === "color") {
      if (!isHexColor(merged[field.key])) merged[field.key] = defaults[field.key];
    } else if (field.type === "range") {
      const number = Number(merged[field.key]);
      merged[field.key] = Number.isFinite(number)
        ? clamp(number, field.min, field.max)
        : defaults[field.key];
    } else if (field.type === "toggle") {
      merged[field.key] = Boolean(merged[field.key]);
    }
  }

  if (tool === "shapes") {
    if (!SHAPE_TYPE_IDS.includes(merged.type)) merged.type = "rect";
    if (!isHexColor(merged.fillColor)) merged.fillColor = defaults.fillColor;
    const opacity = Number(merged.fillOpacity);
    merged.fillOpacity = Number.isFinite(opacity) ? clamp(opacity, 0, 1) : defaults.fillOpacity;
  }

  return merged;
}

function sanitizeGrid(raw) {
  const merged = deepMerge(deepClone(DEFAULT_GRID), raw && typeof raw === "object" ? raw : {});
  merged.enabled = Boolean(merged.enabled);
  merged.snap = Boolean(merged.snap);
  const size = Number(merged.size);
  merged.size = Number.isFinite(size) ? clamp(Math.round(size), 8, 400) : DEFAULT_GRID.size;
  if (merged.type !== "square" && merged.type !== "dots") merged.type = "square";
  return merged;
}

function sanitizeView(raw) {
  if (!raw || typeof raw !== "object") return defaultView();
  const x = Number(raw.x);
  const y = Number(raw.y);
  const scale = Number(raw.scale);
  return {
    x: Number.isFinite(x) ? x : window.innerWidth / 2,
    y: Number.isFinite(y) ? y : window.innerHeight / 2,
    scale: Number.isFinite(scale) ? clamp(scale, 0.05, 20) : 1,
  };
}

function sanitizeSync(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    token: typeof source.token === "string" ? source.token.trim() : "",
    gistId: typeof source.gistId === "string" ? source.gistId.trim() : "",
    autoSync: source.autoSync === undefined ? true : Boolean(source.autoSync),
  };
}

const PERSISTENT_TOOLS = new Set(["pen", "fountain", "dotted", "highlighter", "shapes"]);

function prepareLoadedObject(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!PERSISTENT_TOOLS.has(raw.tool)) return null;
  if (!Array.isArray(raw.points) || raw.points.length === 0) return null;
  if (raw.tool === "shapes" && raw.points.length < 2) return null;
  const prepared = prepareObject(raw);
  if (!prepared) return null;
  if (prepared.points.length === 0) return null;
  if (prepared.tool === "shapes" && prepared.points.length < 2) return null;
  prepared._hash = objectFingerprint(prepared);
  return prepared;
}

/* --------------------------------------------------------------------------
   Kalıcılık
   -------------------------------------------------------------------------- */

let storageWarnings = [];

function persistDocNow() {
  const doc = {
    app: "cizim",
    version: APP_VERSION,
    updatedAt: state.docUpdatedAt || Date.now(),
    objects: state.objects.map(serializeObject),
  };
  const ok = saveJSON(STORAGE_KEYS.objects, doc);
  if (ok) {
    state.lastSavedAt = Date.now();
    emit("doc-saved", { at: state.lastSavedAt });
  } else {
    emit("toast", {
      message: "Çizimler tarayıcı depolamasına kaydedilemedi. Yer açıp tekrar deneyin.",
      tone: "error",
    });
  }
}

const persistDocSoon = debounce(persistDocNow, 350);

function persistToolSettings() {
  saveJSON(STORAGE_KEYS.toolSettings, state.toolSettings);
}

function persistGrid() {
  saveJSON(STORAGE_KEYS.grid, state.grid);
}

function persistTheme() {
  saveJSON(STORAGE_KEYS.theme, state.theme);
}

function persistSync() {
  saveJSON(STORAGE_KEYS.sync, state.sync);
}

function persistFingerDrawing() {
  saveJSON(STORAGE_KEYS.fingerDrawing, state.fingerDrawing);
}

const persistViewSoon = debounce(() => {
  saveJSON(STORAGE_KEYS.view, state.view);
}, 450);

export function saveViewNow() {
  persistViewSoon.cancel();
  saveJSON(STORAGE_KEYS.view, state.view);
}

export function saveAllNow() {
  persistDocSoon.cancel();
  persistViewSoon.cancel();
  persistDocNow();
  saveViewNow();
  persistToolSettings();
  persistGrid();
  persistTheme();
  persistSync();
  persistFingerDrawing();
}

/* --------------------------------------------------------------------------
   Yükleme
   -------------------------------------------------------------------------- */

export function initStore() {
  if (state.initialized) return { warnings: storageWarnings };

  // Tema
  const storedTheme = loadJSON(STORAGE_KEYS.theme, null);
  state.theme = storedTheme === "dark" || storedTheme === "light" ? storedTheme : systemTheme();

  // Görünüm
  const storedView = loadJSON(STORAGE_KEYS.view, null);
  state.view = sanitizeView(storedView);

  // Izgara
  state.grid = sanitizeGrid(loadJSON(STORAGE_KEYS.grid, null));

  // Araç ayarları (her araç bağımsız)
  const storedTools = loadJSON(STORAGE_KEYS.toolSettings, null);
  for (const tool of TOOL_IDS) {
    state.toolSettings[tool] = sanitizeToolSettings(tool, storedTools?.[tool]);
  }

  // Eşitleme yapılandırması
  state.sync = sanitizeSync(loadJSON(STORAGE_KEYS.sync, null));

  // Parmakla çizim tercihi (cihaz bazlı)
  state.fingerDrawing = loadJSON(STORAGE_KEYS.fingerDrawing, false) === true;

  // Çizim belgesi
  const rawDoc = loadJSON(STORAGE_KEYS.objects, null);
  const rawObjects = Array.isArray(rawDoc)
    ? rawDoc
    : Array.isArray(rawDoc?.objects)
      ? rawDoc.objects
      : [];

  const seenIds = new Set();
  const objects = [];
  for (const rawObject of rawObjects) {
    const object = prepareLoadedObject(rawObject);
    if (!object) continue;
    if (seenIds.has(object.id)) object.id = uid();
    seenIds.add(object.id);
    objects.push(object);
  }

  state.objects = objects;
  state.docUpdatedAt = Number.isFinite(Number(rawDoc?.updatedAt))
    ? Number(rawDoc.updatedAt)
    : 0;

  if (!Array.isArray(rawDoc) && rawDoc && typeof rawDoc === "object" && !Array.isArray(rawDoc.objects)) {
    storageWarnings.push("Kayıtlı çizim dosyası okunamadı; boş bir tuval açıldı.");
  }

  state.initialized = true;

  // İlk yüklemede bir kez kaydet (kaynak biçimini normalize etmek için).
  if (state.objects.length > 0) {
    persistDocSoon();
  }

  return { warnings: storageWarnings };
}

/* --------------------------------------------------------------------------
   Belge değişikliği
   -------------------------------------------------------------------------- */

export function markDocChanged(source = "local") {
  // Saat farkı olan cihazlarda bile yerel düzenlemelerin monoton ilerlemesi
  // için son zaman damgasından en az 1 ms ileri git.
  state.docUpdatedAt = Math.max(Date.now(), (state.docUpdatedAt || 0) + 1);
  persistDocSoon();
  emit("doc-changed", { source, updatedAt: state.docUpdatedAt });
}

export function getDocObject() {
  return {
    app: "cizim",
    version: APP_VERSION,
    updatedAt: state.docUpdatedAt || Date.now(),
    objects: state.objects.map(serializeObject),
  };
}

export function getDocJSON() {
  return JSON.stringify(getDocObject());
}

export function setDocUpdatedAt(value) {
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) state.docUpdatedAt = number;
}

/* --------------------------------------------------------------------------
   Görünüm, tema, ızgara, araç ve ayarlar
   -------------------------------------------------------------------------- */

export function setView(next, { persist = false } = {}) {
  state.view = {
    x: Number.isFinite(Number(next.x)) ? Number(next.x) : state.view.x,
    y: Number.isFinite(Number(next.y)) ? Number(next.y) : state.view.y,
    scale: Number.isFinite(Number(next.scale)) ? clamp(Number(next.scale), 0.05, 20) : state.view.scale,
  };
  if (persist) saveViewNow();
  emit("view-changed", state.view);
}

export function updateView(patch, { persist = false } = {}) {
  setView({ ...state.view, ...patch }, { persist });
}

export function saveViewSoon() {
  persistViewSoon();
}

export function setTheme(theme) {
  if (theme !== "light" && theme !== "dark") return;
  if (state.theme === theme) return;
  state.theme = theme;
  persistTheme();
  emit("theme-changed", theme);
  emit("invalidate", { scene: true, overlay: true });
}

export function toggleTheme() {
  setTheme(state.theme === "dark" ? "light" : "dark");
}

export function setFingerDrawing(enabled) {
  const next = Boolean(enabled);
  if (state.fingerDrawing === next) return;
  state.fingerDrawing = next;
  persistFingerDrawing();
  emit("finger-drawing-changed", next);
}

export function toggleFingerDrawing() {
  setFingerDrawing(!state.fingerDrawing);
}

export function updateToolSetting(tool, key, value) {
  if (!state.toolSettings[tool]) return;
  state.toolSettings[tool][key] = value;
  persistToolSettings();
  emit("settings-changed", { tool, key, value });
  // Seçim rengi / silgi yarıçapı gibi yalnızca üst katmanı etkileyen ayarlar.
  emit("invalidate", { scene: false, overlay: true });
}

export function setToolSettings(tool, patch) {
  if (!state.toolSettings[tool]) return;
  state.toolSettings[tool] = { ...state.toolSettings[tool], ...patch };
  persistToolSettings();
  emit("settings-changed", { tool });
}

export function updateGrid(patch) {
  state.grid = sanitizeGrid({ ...state.grid, ...patch });
  persistGrid();
  emit("grid-changed", state.grid);
  emit("invalidate", { scene: true, overlay: false });
}

export function toggleGrid() {
  updateGrid({ enabled: !state.grid.enabled });
}

export function setSyncConfig(patch) {
  state.sync = sanitizeSync({ ...state.sync, ...patch });
  persistSync();
  emit("sync-config-changed", state.sync);
}

export function setActiveTool(tool) {
  if (!TOOL_IDS.includes(tool) || state.activeTool === tool) return;
  if (tool === "eraser") {
    if (state.activeTool !== "eraser") state.previousTool = state.activeTool;
  } else {
    state.previousTool = tool;
  }
  state.activeTool = tool;
  if (tool !== "lasso") state.selectedIds.clear();
  emit("tool-changed", { tool, previous: state.previousTool });
  emit("selection-changed", state.selectedIds);
  emit("invalidate", { overlay: true });
}

export function restorePreviousTool() {
  const target = state.previousTool || "pen";
  setActiveTool(target);
  return target;
}

export function setPointerActive(active) {
  const next = Boolean(active);
  if (state.pointerActive === next) return;
  state.pointerActive = next;
  emit("interaction-change", { active: next });
}

/* --------------------------------------------------------------------------
   Seçim
   -------------------------------------------------------------------------- */

export function setSelection(ids) {
  state.selectedIds = new Set(ids);
  emit("selection-changed", state.selectedIds);
  emit("invalidate", { scene: false, overlay: true });
}

export function clearSelection() {
  if (state.selectedIds.size === 0) return;
  state.selectedIds.clear();
  emit("selection-changed", state.selectedIds);
  emit("invalidate", { scene: false, overlay: true });
}

export function selectedObjects() {
  if (state.selectedIds.size === 0) return [];
  return state.objects.filter((object) => state.selectedIds.has(object.id));
}

/* --------------------------------------------------------------------------
   Nesne işlemleri
   -------------------------------------------------------------------------- */

function refreshFingerprint(object) {
  object._hash = objectFingerprint(object);
}

export function addObject(object, { history = true, source = "local" } = {}) {
  refreshFingerprint(object);
  const index = state.objects.length;
  state.objects.push(object);
  if (history) {
    pushHistory({ type: "add", entries: [{ object, index }] });
  }
  markDocChanged(source);
  emit("invalidate", { scene: true, overlay: true });
  return object;
}

export function deleteObjects(ids, { history = true, source = "local" } = {}) {
  const idSet = new Set(ids);
  const entries = [];
  for (let index = state.objects.length - 1; index >= 0; index -= 1) {
    const object = state.objects[index];
    if (idSet.has(object.id)) {
      entries.push({ object, index });
      state.objects.splice(index, 1);
      state.selectedIds.delete(object.id);
    }
  }
  if (entries.length === 0) return 0;

  if (history) {
    pushHistory({ type: "delete", entries });
  }
  markDocChanged(source);
  emit("selection-changed", state.selectedIds);
  emit("invalidate", { scene: true, overlay: true });
  return entries.length;
}

export function moveObjects(ids, dx, dy, { history = true, source = "local" } = {}) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return 0;
  const idSet = new Set(ids);
  const moved = [];
  for (const object of state.objects) {
    if (idSet.has(object.id)) {
      translateObject(object, dx, dy);
      refreshFingerprint(object);
      moved.push(object.id);
    }
  }
  if (moved.length === 0) return 0;

  if (history) {
    pushHistory({ type: "move", ids: moved, dx, dy });
  }
  markDocChanged(source);
  emit("invalidate", { scene: true, overlay: true });
  return moved.length;
}

export function findObject(id) {
  return state.objects.find((object) => object.id === id) || null;
}

/* --------------------------------------------------------------------------
   Komut tabanlı geçmiş
   -------------------------------------------------------------------------- */

function pushHistory(command) {
  state.history.undo.push(command);
  if (state.history.undo.length > MAX_HISTORY) {
    state.history.undo.shift();
  }
  state.history.redo.length = 0;
  emit("history-changed", getHistoryState());
}

export function getHistoryState() {
  return {
    canUndo: state.history.undo.length > 0,
    canRedo: state.history.redo.length > 0,
    undoCount: state.history.undo.length,
    redoCount: state.history.redo.length,
  };
}

function insertEntries(entries) {
  const sorted = [...entries].sort((a, b) => a.index - b.index);
  for (const entry of sorted) {
    const index = clamp(entry.index, 0, state.objects.length);
    state.objects.splice(index, 0, entry.object);
    refreshFingerprint(entry.object);
  }
}

function removeEntryObjects(entries) {
  const ids = new Set(entries.map((entry) => entry.object.id));
  state.objects = state.objects.filter((object) => !ids.has(object.id));
  for (const id of ids) state.selectedIds.delete(id);
}

function applyInverse(command) {
  if (command.type === "add") {
    removeEntryObjects(command.entries);
  } else if (command.type === "delete") {
    insertEntries(command.entries);
  } else if (command.type === "move") {
    for (const id of command.ids) {
      const object = findObject(id);
      if (object) {
        translateObject(object, -command.dx, -command.dy);
        refreshFingerprint(object);
      }
    }
  }
}

function applyForward(command) {
  if (command.type === "add") {
    insertEntries(command.entries);
  } else if (command.type === "delete") {
    removeEntryObjects(command.entries);
  } else if (command.type === "move") {
    for (const id of command.ids) {
      const object = findObject(id);
      if (object) {
        translateObject(object, command.dx, command.dy);
        refreshFingerprint(object);
      }
    }
  }
}

export function undo() {
  if (state.history.undo.length === 0 || state.pointerActive) return false;
  const command = state.history.undo.pop();
  applyInverse(command);
  state.history.redo.push(command);
  state.selectedIds.clear();
  markDocChanged("local");
  emit("selection-changed", state.selectedIds);
  emit("history-changed", getHistoryState());
  emit("invalidate", { scene: true, overlay: true });
  return true;
}

export function redo() {
  if (state.history.redo.length === 0 || state.pointerActive) return false;
  const command = state.history.redo.pop();
  applyForward(command);
  state.history.undo.push(command);
  state.selectedIds.clear();
  markDocChanged("local");
  emit("selection-changed", state.selectedIds);
  emit("history-changed", getHistoryState());
  emit("invalidate", { scene: true, overlay: true });
  return true;
}

/* --------------------------------------------------------------------------
   Uzak belge uygulama (yalnızca gerçekten değişen nesneler)
   -------------------------------------------------------------------------- */

export function applyRemoteDocument(remoteObjects, remoteUpdatedAt = 0) {
  if (!Array.isArray(remoteObjects)) {
    return { applied: false, changed: 0, reason: "invalid" };
  }

  const incoming = [];
  const seen = new Set();
  for (const raw of remoteObjects) {
    const prepared = prepareLoadedObject(raw);
    if (!prepared) continue;
    if (seen.has(prepared.id)) prepared.id = uid();
    seen.add(prepared.id);
    prepared._hash = objectFingerprint(prepared);
    incoming.push(prepared);
  }

  // Uzak dosyada nesne var ama hiçbiri geçerli değilse yerel çizimi silme.
  if (remoteObjects.length > 0 && incoming.length === 0) {
    return { applied: false, changed: 0, reason: "invalid" };
  }

  const localById = new Map(state.objects.map((object) => [object.id, object]));
  const merged = [];
  let changed = 0;

  for (const remoteObject of incoming) {
    const local = localById.get(remoteObject.id);
    if (local && local._hash === remoteObject._hash) {
      // Değişmeyen nesnenin kimliğini ve önbelleğini koru.
      merged.push(local);
    } else {
      merged.push(remoteObject);
      changed += 1;
    }
  }

  // Yerelde olup uzakta olmayan nesneler kaldırılır.
  const incomingIds = new Set(incoming.map((object) => object.id));
  for (const local of state.objects) {
    if (!incomingIds.has(local.id)) changed += 1;
  }

  if (changed === 0) {
    if (remoteUpdatedAt) setDocUpdatedAt(remoteUpdatedAt);
    return { applied: false, changed: 0, reason: "same" };
  }

  state.objects = merged;
  state.selectedIds.clear();
  if (remoteUpdatedAt) setDocUpdatedAt(remoteUpdatedAt);
  persistDocSoon();
  emit("selection-changed", state.selectedIds);
  emit("remote-applied", { changed, updatedAt: state.docUpdatedAt });
  emit("invalidate", { scene: true, overlay: true });
  return { applied: true, changed, reason: "applied" };
}
