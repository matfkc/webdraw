/**
 * Girdi yönetimi (Pointer Events).
 *
 * Dokunmatik:
 *   - Tek parmak: kaydırma
 *   - İki parmak: yakınlaştırma + kaydırma
 *   - Kalem (stylus): çizim
 * Masaüstü:
 *   - Sol tuş: aktif araç
 *   - Orta tuş veya boşluk + sürükleme: kaydırma
 *   - Tekerlek: imleç merkezli yakınlaştırma
 *
 * Pointer örnekleri requestAnimationFrame kuyruğunda işlenir; her karede
 * en fazla bir çizim güncellemesi yapılır.
 */

import {
  addObject,
  clearSelection,
  deleteObjects,
  moveObjects,
  on,
  redo,
  restorePreviousTool,
  saveViewSoon,
  setActiveTool,
  setPointerActive,
  setSelection,
  setView,
  state,
  undo,
} from "./store.js";
import { TOOL_SHORTCUT_ORDER } from "./config.js";
import {
  beginPanSnapshot,
  endPanSnapshot,
  ensureLaserLoop,
  requestRender,
  renderNow,
  screenToWorld,
  worldToScreen,
} from "./renderer.js";
import { snapWorldPoint } from "./grid.js";
import {
  createShapeObject,
  createStrokeObject,
  hitTestObject,
  objectIntersectsPolygon,
  topmostSelectableAt,
} from "./drawing.js";
import {
  clamp,
  deepClone,
  distance,
  isEditableTarget,
  resamplePolyline,
  round2,
  simplifyPoints,
} from "./utils.js";

const MIN_SCALE = 0.05;
const MAX_SCALE = 20;
const TAP_TOLERANCE_SCREEN = 8;
const POLYGON_CLOSE_SCREEN = 14;

let canvas = null;
let canvasRect = null;

const pointers = new Map(); // pointerId -> { id, x, y, type }
let interaction = null;
let spaceDown = false;
let pendingSamples = [];
let drainRequest = 0;
let lastPolygonTap = { time: 0, x: 0, y: 0 };
let eraserSceneDirty = false;
let hoveringSelected = false;

/* --------------------------------------------------------------------------
   Yardımcılar
   -------------------------------------------------------------------------- */

function updateCanvasRect() {
  if (!canvas) return;
  canvasRect = canvas.getBoundingClientRect();
}

function canvasPoint(event) {
  if (!canvasRect) updateCanvasRect();
  return {
    x: event.clientX - (canvasRect?.left || 0),
    y: event.clientY - (canvasRect?.top || 0),
  };
}

function eventWorld(event) {
  const screen = canvasPoint(event);
  return screenToWorld(screen.x, screen.y);
}

function pointerPressure(event) {
  if (event.pointerType === "pen") {
    return Number.isFinite(event.pressure) && event.pressure > 0 ? event.pressure : 0.5;
  }
  return 0.5;
}

function activeTouches() {
  return [...pointers.values()].filter((pointer) => pointer.type === "touch");
}

function updatePointerActive() {
  setPointerActive(pointers.size > 0);
}

function updateCursor() {
  if (!canvas) return;
  const panning = Boolean(state.transient.panning);
  const movingSelection = Boolean(state.transient.drag);
  canvas.classList.toggle("is-grab", spaceDown && !panning);
  canvas.classList.toggle("is-grabbing", panning);
  canvas.classList.toggle("is-eraser", state.activeTool === "eraser" && !spaceDown && !panning);
  canvas.classList.toggle(
    "is-move",
    state.activeTool === "lasso" && hoveringSelected && !panning && !movingSelection && !spaceDown,
  );
  canvas.classList.toggle("is-moving-selection", movingSelection);
}

function setSnapPoint(worldPoint, snapped) {
  state.transient.snapPoint = snapped
    ? { x: round2(worldPoint.x), y: round2(worldPoint.y) }
    : null;
}

/**
 * Shift ile şekil çizerken eşit boyut (dörtgen/oval) veya 15° açı
 * (çizgi/ok) kısıtı uygular.
 */
function constrainShapeEnd(start, end, type, constrained) {
  if (!constrained) return { x: end.x, y: end.y };
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  if (type === "line" || type === "arrow") {
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) return { x: end.x, y: end.y };
    const step = Math.PI / 12; // 15°
    const angle = Math.round(Math.atan2(dy, dx) / step) * step;
    return {
      x: round2(start.x + Math.cos(angle) * length),
      y: round2(start.y + Math.sin(angle) * length),
    };
  }

  if (type === "rect" || type === "ellipse") {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return {
      x: round2(start.x + Math.sign(dx || 1) * size),
      y: round2(start.y + Math.sign(dy || 1) * size),
    };
  }

  return { x: end.x, y: end.y };
}

function clearTransientOverlays() {
  state.transient.activeStroke = null;
  state.transient.shapeDraft = null;
  state.transient.lasso = null;
  state.transient.drag = null;
  state.transient.snapPoint = null;
  state.transient.eraser.hits = new Set();
  state.transient.eraser.point = null;
  state.transient.cursorWorld = null;
  eraserSceneDirty = false;
}

const TOOL_INTERACTION_KINDS = new Set([
  "draw",
  "erase",
  "lasso",
  "move",
  "shape",
  "polygon-tap",
]);

function isToolInteraction(candidate) {
  return Boolean(candidate && TOOL_INTERACTION_KINDS.has(candidate.kind));
}

/**
 * İkinci parmak geldiğinde tek parmakla başlayan çizim/seçim işlemini
 * kalıcı hâle getirmeden geri alır ve pinch hareketine geçişe izin verir.
 */
function abortTouchToolInteraction() {
  if (!interaction || !isToolInteraction(interaction)) return;

  const kind = interaction.kind;
  if (kind === "draw") {
    state.transient.activeStroke = null;
  } else if (kind === "erase") {
    state.transient.eraser.hits = new Set();
    state.transient.eraser.point = null;
    eraserSceneDirty = false;
  } else if (kind === "lasso") {
    const previousSelection = state.transient.lasso?.previousSelection;
    state.transient.lasso = null;
    if (previousSelection) setSelection(previousSelection);
  } else if (kind === "move") {
    state.transient.drag = null;
  } else if (kind === "shape") {
    state.transient.shapeDraft = null;
    state.transient.snapPoint = null;
  }

  interaction = null;
  pendingSamples = [];
  updatePointerActive();
  updateCursor();
  requestRender({ scene: true, overlay: true });
}

function cancelAllPointerState() {
  pointers.clear();
  interaction = null;
  pendingSamples = [];
  state.transient.panning = false;
  eraserSceneDirty = false;
  updatePointerActive();
  updateCursor();
}

/* --------------------------------------------------------------------------
   Kare kuyruğu (coalesced pointer samples)
   -------------------------------------------------------------------------- */

function queueMoveSamples(event) {
  const samples =
    typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
  const list = samples.length > 0 ? samples : [event];
  for (const sample of list) {
    pendingSamples.push({
      clientX: sample.clientX,
      clientY: sample.clientY,
      pressure: sample.pressure,
      pointerType: sample.pointerType,
      shiftKey: sample.shiftKey,
    });
  }
  if (!drainRequest) {
    drainRequest = window.requestAnimationFrame(() => {
      drainRequest = 0;
      flushPointerSamples();
    });
  }
}

function flushPointerSamples() {
  if (!interaction || pendingSamples.length === 0) {
    pendingSamples = [];
    return;
  }

  const samples = pendingSamples;
  pendingSamples = [];
  const kind = interaction.kind;
  let overlayDirty = false;
  let sceneDirty = false;

  for (const sample of samples) {
    const screen = canvasPoint(sample);
    const world = screenToWorld(screen.x, screen.y);

    if (kind === "draw") {
      const stroke = state.transient.activeStroke;
      if (!stroke) continue;
      const last = stroke.points[stroke.points.length - 1];
      if (last) {
        const lastScreen = worldToScreen(last);
        if (Math.hypot(lastScreen.x - screen.x, lastScreen.y - screen.y) < 0.35) {
          continue;
        }
      }
      stroke.points.push({
        x: world.x,
        y: world.y,
        p: pointerPressure(sample),
      });
      overlayDirty = true;
    } else if (kind === "erase") {
      if (applyEraserAt(world)) sceneDirty = true;
      overlayDirty = true;
    } else if (kind === "lasso") {
      const lasso = state.transient.lasso;
      if (!lasso) continue;
      const last = lasso.points[lasso.points.length - 1];
      if (!last || distance(last, world) > 1.6 / state.view.scale) {
        lasso.points.push({ x: world.x, y: world.y });
        overlayDirty = true;
      }
    } else if (kind === "move") {
      const drag = state.transient.drag;
      if (!drag) continue;
      drag.dx = world.x - interaction.startWorld.x;
      drag.dy = world.y - interaction.startWorld.y;
      interaction.moved = Math.hypot(drag.dx, drag.dy) * state.view.scale > 1;
      overlayDirty = true;
    } else if (kind === "shape") {
      const draft = state.transient.shapeDraft;
      if (!draft) continue;
      const snapped = snapWorldPoint(world, state.grid, state.view);
      const constrained = constrainShapeEnd(
        draft.points[0],
        { x: snapped.x, y: snapped.y },
        draft.settings.type,
        Boolean(sample.shiftKey),
      );
      draft.points[1] = constrained;
      setSnapPoint(snapped, snapped.snapped && !sample.shiftKey);
      overlayDirty = true;
    }
  }

  if (overlayDirty || sceneDirty) {
    if (sceneDirty) eraserSceneDirty = true;
    requestRender({ scene: sceneDirty, overlay: overlayDirty });
  }
}

/* --------------------------------------------------------------------------
   Kaydırma
   -------------------------------------------------------------------------- */

function startPan(event) {
  state.transient.panning = true;
  beginPanSnapshot();
  interaction = {
    kind: "pan",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    startX: event.clientX,
    startY: event.clientY,
    startView: { ...state.view },
  };
  setPointerActive(true);
  updateCursor();
  requestRender({ scene: true, overlay: false });
}

function movePan(event) {
  if (!interaction || interaction.kind !== "pan") return;
  const next = {
    x: interaction.startView.x + (event.clientX - interaction.startX),
    y: interaction.startView.y + (event.clientY - interaction.startY),
    scale: interaction.startView.scale,
  };
  setView(next);
  requestRender({ scene: true, overlay: false });
}

function finishPan() {
  state.transient.panning = false;
  interaction = null;
  endPanSnapshot();
  saveViewSoon();
  updatePointerActive();
  updateCursor();
}

/* --------------------------------------------------------------------------
   Dokunmatik kaydırma / pinch
   -------------------------------------------------------------------------- */

function startTouchPan(pointer) {
  state.transient.panning = true;
  renderNow();
  beginPanSnapshot();
  interaction = {
    kind: "touch-pan",
    pointerId: pointer.id,
    pointerType: "touch",
    startX: pointer.x,
    startY: pointer.y,
    startView: { ...state.view },
  };
  setPointerActive(true);
  updateCursor();
}

function moveTouchPan() {
  if (!interaction || interaction.kind !== "touch-pan") return;
  const pointer = pointers.get(interaction.pointerId);
  if (!pointer) return;
  setView({
    x: interaction.startView.x + (pointer.x - interaction.startX),
    y: interaction.startView.y + (pointer.y - interaction.startY),
    scale: interaction.startView.scale,
  });
  requestRender({ scene: true, overlay: false });
}

function beginPinch() {
  const touches = activeTouches();
  if (touches.length < 2) return;

  if (state.transient.panning) {
    state.transient.panning = false;
    endPanSnapshot();
  }

  const [first, second] = touches;
  const midX = (first.x + second.x) / 2;
  const midY = (first.y + second.y) / 2;
  const distancePx = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
  const startView = { ...state.view };
  const anchor = screenToWorld(midX, midY, startView);

  interaction = {
    kind: "pinch",
    pointerType: "touch",
    startDist: distancePx,
    startMidX: midX,
    startMidY: midY,
    startView,
    anchor,
  };
  setPointerActive(true);
}

function movePinch() {
  if (!interaction || interaction.kind !== "pinch") return;
  const touches = activeTouches();
  if (touches.length < 2) return;

  const [first, second] = touches;
  const midX = (first.x + second.x) / 2;
  const midY = (first.y + second.y) / 2;
  const distancePx = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
  const scale = clamp(
    interaction.startView.scale * (distancePx / interaction.startDist),
    MIN_SCALE,
    MAX_SCALE,
  );

  setView({
    x: midX - interaction.anchor.x * scale,
    y: midY - interaction.anchor.y * scale,
    scale,
  });
  requestRender({ scene: true, overlay: true });
}

function finishTouchSession() {
  state.transient.panning = false;
  interaction = null;
  endPanSnapshot();
  saveViewSoon();
  updatePointerActive();
  updateCursor();
}

function handleTouchEnd() {
  const touches = activeTouches();
  if (touches.length === 0) {
    finishTouchSession();
    clearTransientOverlays();
    requestRender({ scene: false, overlay: true });
    return;
  }

  if (touches.length === 1) {
    if (state.fingerDrawing) {
      // Pinch bittikten sonra kalan parmak yeni bir çizim başlatmasın.
      interaction = null;
      updatePointerActive();
      updateCursor();
      return;
    }
    // Pinch bitti; kalan parmakla kaydırmaya devam et.
    startTouchPan(touches[0]);
    setPointerActive(true);
    return;
  }

  if (touches.length >= 2 && interaction?.kind === "pinch") {
    beginPinch();
  }
}

/* --------------------------------------------------------------------------
   Çizim araçları
   -------------------------------------------------------------------------- */

function startDraw(event, world) {
  const tool = state.activeTool;
  const settings = deepClone(state.toolSettings[tool]);
  clearSelection();
  state.transient.activeStroke = {
    tool,
    settings,
    points: [{ x: world.x, y: world.y, p: pointerPressure(event) }],
  };
  interaction = {
    kind: "draw",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    tool,
    startedAt: performance.now(),
  };
  setSnapPoint(world, false);
  setPointerActive(true);
  requestRender({ scene: false, overlay: true });
}

function finishDraw() {
  const stroke = state.transient.activeStroke;
  state.transient.activeStroke = null;
  if (!stroke || stroke.points.length === 0) return;

  // Dolma kalemde kontur kalitesi için merkez hattı daha sadık tut.
  const tolerance = stroke.tool === "fountain"
    ? Math.max(0.08, 0.18 / state.view.scale)
    : Math.max(0.2, 0.45 / state.view.scale);
  const points = simplifyPoints(stroke.points, tolerance);
  if (points.length === 1) {
    // Tek dokunuşta da bir nokta görünmesi için küçük bir uzantı ekle.
    points.push({ ...points[0], x: points[0].x + 0.02 });
  }

  if (stroke.tool === "laser") {
    // Sönüm başlangıçtan bitişe doğru ilerleyebilsin diye çizgi boyunca
    // eşit aralıklı örnekler tutulur. Lazer kalıcı değildir.
    const laserPoints = resamplePolyline(stroke.points, 90).map((point) => ({
      x: round2(point.x),
      y: round2(point.y),
    }));
    state.transient.lasers.push({
      points: laserPoints,
      settings: stroke.settings,
      releaseAt: performance.now(),
    });
    ensureLaserLoop();
    requestRender({ scene: false, overlay: true });
    return;
  }

  const object = createStrokeObject(stroke.tool, points, stroke.settings, 0.01);
  addObject(object);
}

/* --------------------------------------------------------------------------
   Silgi
   -------------------------------------------------------------------------- */

function applyEraserAt(world) {
  const eraser = state.transient.eraser;
  eraser.point = world;
  const tolerance = state.toolSettings.eraser.radius / state.view.scale;
  let changed = false;
  for (const object of state.objects) {
    if (eraser.hits.has(object.id)) continue;
    if (hitTestObject(object, world, tolerance)) {
      eraser.hits.add(object.id);
      changed = true;
    }
  }
  if (changed) eraserSceneDirty = true;
  return changed;
}

function startErase(event, world) {
  state.transient.eraser.hits = new Set();
  eraserSceneDirty = false;
  applyEraserAt(world);
  interaction = {
    kind: "erase",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
  };
  setPointerActive(true);
  requestRender({ scene: eraserSceneDirty, overlay: true });
}

function finishErase() {
  const hits = state.transient.eraser.hits;
  const ids = [...hits];
  const deleted = ids.length;
  state.transient.eraser.hits = new Set();
  state.transient.eraser.point = null;
  interaction = null;

  if (deleted > 0) {
    deleteObjects(ids);
    if (state.toolSettings.eraser.autoSwitch) {
      restorePreviousTool();
    }
  }
  updatePointerActive();
  requestRender({ scene: true, overlay: true });
}

/* --------------------------------------------------------------------------
   Kement
   -------------------------------------------------------------------------- */

function startLasso(event, world, additive = false) {
  const previousSelection = new Set(state.selectedIds);
  const baseSelection = additive ? new Set(state.selectedIds) : new Set();
  if (!additive) clearSelection();
  state.transient.lasso = {
    points: [{ x: world.x, y: world.y }],
    additive,
    baseSelection,
    previousSelection,
  };
  interaction = {
    kind: "lasso",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    startScreen: canvasPoint(event),
  };
  hoveringSelected = false;
  updateCursor();
  setPointerActive(true);
  requestRender({ scene: false, overlay: true });
}

function finishLasso(event) {
  const lasso = state.transient.lasso;
  state.transient.lasso = null;
  interaction = null;
  if (!lasso || lasso.points.length === 0) {
    updatePointerActive();
    return;
  }

  const screenPoints = lasso.points.map((point) => worldToScreen(point));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of screenPoints) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  const isTap = maxX - minX < 6 && maxY - minY < 6;
  const world = eventWorld(event);
  const base = lasso.baseSelection || new Set();

  if (isTap || lasso.points.length < 3) {
    const tolerance = TAP_TOLERANCE_SCREEN / state.view.scale;
    const topmost = topmostSelectableAt(state.objects, world, tolerance);
    if (lasso.additive) {
      const next = new Set(base);
      if (topmost) {
        if (next.has(topmost.id)) next.delete(topmost.id);
        else next.add(topmost.id);
      }
      setSelection(next);
    } else if (topmost) {
      setSelection([topmost.id]);
    } else {
      clearSelection();
    }
  } else {
    const selected = state.objects
      .filter((object) => objectIntersectsPolygon(object, lasso.points))
      .map((object) => object.id);
    setSelection(lasso.additive ? [...base, ...selected] : selected);
  }

  updatePointerActive();
  requestRender({ scene: false, overlay: true });
}

function startMoveSelection(event, world) {
  const ids = [...state.selectedIds];
  interaction = {
    kind: "move",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    startWorld: { x: world.x, y: world.y },
    moved: false,
  };
  state.transient.drag = { ids, dx: 0, dy: 0 };
  setPointerActive(true);
  updateCursor();
  // Alt katmanda seçili nesneleri gizle; üst katmanda taşınmış kopyalarını göster.
  requestRender({ scene: true, overlay: true });
}

function finishMoveSelection() {
  const drag = state.transient.drag;
  state.transient.drag = null;
  interaction = null;
  if (drag && (Math.abs(drag.dx) > 0.001 || Math.abs(drag.dy) > 0.001)) {
    moveObjects(drag.ids, drag.dx, drag.dy);
  }
  updatePointerActive();
  updateCursor();
  requestRender({ scene: true, overlay: true });
}

/* --------------------------------------------------------------------------
   Şekiller
   -------------------------------------------------------------------------- */

function startShape(event, world) {
  const settings = deepClone(state.toolSettings.shapes);
  const snapped = snapWorldPoint(world, state.grid, state.view);
  const start = { x: snapped.x, y: snapped.y };
  state.transient.shapeDraft = {
    settings,
    points: [start, { ...start }],
    startScreen: canvasPoint(event),
  };
  setSnapPoint(snapped, snapped.snapped);
  interaction = {
    kind: "shape",
    pointerId: event.pointerId,
    pointerType: event.pointerType,
  };
  setPointerActive(true);
  requestRender({ scene: false, overlay: true });
}

function finishShape(event) {
  const draft = state.transient.shapeDraft;
  state.transient.shapeDraft = null;
  interaction = null;
  if (!draft) {
    updatePointerActive();
    return;
  }

  const startScreen = worldToScreen(draft.points[0]);
  const endScreen = worldToScreen(draft.points[1]);
  const dragged = Math.hypot(endScreen.x - startScreen.x, endScreen.y - startScreen.y);

  if (dragged >= 3) {
    const object = createShapeObject(
      draft.settings.type,
      [draft.points[0], draft.points[1]],
      draft.settings,
    );
    addObject(object);
  }
  state.transient.snapPoint = null;
  updatePointerActive();
  requestRender({ scene: false, overlay: true });
}

function currentShapeType() {
  return state.toolSettings.shapes.type;
}

function handlePolygonTap(event, world) {
  const shapeType = currentShapeType();

  if (!state.transient.polygon) {
    state.transient.polygon = {
      points: [],
      hover: null,
      settings: deepClone(state.toolSettings.shapes),
    };
    state.transient.polygon.settings.type = shapeType;
  }

  const polygon = state.transient.polygon;
  const snapped = snapWorldPoint(world, state.grid, state.view);
  const point = { x: snapped.x, y: snapped.y };
  const screen = canvasPoint(event);
  const now = performance.now();

  const isDoubleTap =
    now - lastPolygonTap.time < 340 &&
    Math.hypot(screen.x - lastPolygonTap.x, screen.y - lastPolygonTap.y) < 22;

  if (isDoubleTap && polygon.points.length >= 3) {
    finishPolygon();
    lastPolygonTap = { time: 0, x: 0, y: 0 };
    return;
  }

  if (polygon.points.length >= 3) {
    const firstScreen = worldToScreen(polygon.points[0]);
    if (Math.hypot(screen.x - firstScreen.x, screen.y - firstScreen.y) <= POLYGON_CLOSE_SCREEN) {
      finishPolygon();
      lastPolygonTap = { time: 0, x: 0, y: 0 };
      return;
    }
  }

  const last = polygon.points[polygon.points.length - 1];
  if (last) {
    const lastScreen = worldToScreen(last);
    if (Math.hypot(lastScreen.x - screen.x, lastScreen.y - screen.y) < 3) {
      return;
    }
  }

  polygon.points.push(point);
  polygon.hover = point;
  polygon.settings = deepClone(state.toolSettings.shapes);
  polygon.settings.type = "polygon";
  setSnapPoint(snapped, snapped.snapped);
  lastPolygonTap = { time: now, x: screen.x, y: screen.y };
  requestRender({ scene: false, overlay: true });
}

export function finishPolygon() {
  const polygon = state.transient.polygon;
  if (!polygon) return;
  state.transient.polygon = null;
  state.transient.snapPoint = null;
  lastPolygonTap = { time: 0, x: 0, y: 0 };

  if (polygon.points.length >= 3) {
    const object = createShapeObject("polygon", polygon.points, polygon.settings);
    addObject(object);
  }
  requestRender({ scene: false, overlay: true });
}

export function cancelPolygon() {
  if (!state.transient.polygon) return;
  state.transient.polygon = null;
  state.transient.snapPoint = null;
  lastPolygonTap = { time: 0, x: 0, y: 0 };
  requestRender({ scene: false, overlay: true });
}

function removeLastPolygonVertex() {
  const polygon = state.transient.polygon;
  if (!polygon) return;
  polygon.points.pop();
  polygon.hover = polygon.points[polygon.points.length - 1] || null;
  lastPolygonTap = { time: 0, x: 0, y: 0 };
  state.transient.snapPoint = null;
  if (polygon.points.length === 0) {
    state.transient.polygon = null;
  }
  requestRender({ scene: false, overlay: true });
}

/* --------------------------------------------------------------------------
   Pointer olayları
   -------------------------------------------------------------------------- */

/** Aktif aracın etkileşimini verilen pointer olayıyla başlatır. */
function beginToolInteraction(event, world) {
  const tool = state.activeTool;

  if (tool === "eraser") {
    startErase(event, world);
  } else if (tool === "lasso") {
    const tolerance = 6 / state.view.scale;
    const topmost = topmostSelectableAt(state.objects, world, tolerance);
    const additive = event.shiftKey;
    if (!additive && topmost && state.selectedIds.has(topmost.id)) {
      startMoveSelection(event, world);
    } else {
      startLasso(event, world, additive);
    }
  } else if (tool === "shapes") {
    if (currentShapeType() === "polygon") {
      interaction = {
        kind: "polygon-tap",
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startScreen: canvasPoint(event),
        world,
      };
    } else {
      startShape(event, world);
    }
  } else {
    startDraw(event, world);
  }
}

function onPointerDown(event) {
  if (event.pointerType === "mouse" && event.button > 2) return;
  if (event.pointerType === "mouse" && event.button === 2) return;
  if (event.isPrimary === false && event.pointerType !== "touch") return;

  updateCanvasRect();

  // Kalemle çizim sürerken gelen avuç içi dokunuşlarını yok say.
  if (event.pointerType === "touch" && interaction && interaction.pointerType !== "touch") {
    return;
  }

  // Aynı anda ikinci bir fare/kalem işaretçisini başlatma. Dokunmatikte
  // ikinci parmak pinch için kabul edilir.
  if (event.pointerType !== "touch" && interaction) {
    return;
  }

  pointers.set(event.pointerId, {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    type: event.pointerType,
  });
  setPointerActive(true);

  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    /* bazı tarayıcılarda capture desteklenmeyebilir */
  }

  if (event.pointerType === "touch") {
    event.preventDefault();
    const touches = activeTouches();
    if (touches.length === 1) {
      if (state.fingerDrawing) {
        beginToolInteraction(event, eventWorld(event));
      } else {
        startTouchPan(touches[0]);
      }
    } else if (touches.length === 2) {
      if (state.fingerDrawing && isToolInteraction(interaction)) {
        abortTouchToolInteraction();
      }
      beginPinch();
    }
    return;
  }

  // Orta tuş veya boşluk + sol tuş: kaydırma.
  if (event.pointerType === "mouse" && (event.button === 1 || spaceDown)) {
    event.preventDefault();
    startPan(event);
    return;
  }

  if (event.pointerType === "mouse" && event.button !== 0) return;

  event.preventDefault();
  beginToolInteraction(event, eventWorld(event));
}

function onPointerMove(event) {
  updateCanvasRect();

  if (pointers.has(event.pointerId)) {
    const pointer = pointers.get(event.pointerId);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  }

  if (event.pointerType === "touch") {
    if (interaction?.kind === "pinch") {
      movePinch();
    } else if (interaction?.kind === "touch-pan") {
      moveTouchPan();
    } else if (
      isToolInteraction(interaction) &&
      interaction.pointerId === event.pointerId
    ) {
      queueMoveSamples(event);
    }
    return;
  }

  if (interaction) {
    if (interaction.kind === "pan") {
      movePan(event);
    } else if (interaction.pointerId === event.pointerId) {
      queueMoveSamples(event);
    }
    return;
  }

  // Basılı değilken imleç / ızgara önizlemeleri.
  const screen = canvasPoint(event);
  const world = screenToWorld(screen.x, screen.y);
  state.transient.cursorWorld = world;

  if (state.activeTool === "eraser") {
    state.transient.eraser.point = world;
    state.transient.snapPoint = null;
    requestRender({ scene: false, overlay: true });
    return;
  }

  if (state.activeTool === "shapes") {
    const shapeType = currentShapeType();
    if (shapeType === "polygon") {
      if (state.transient.polygon) {
        const snapped = snapWorldPoint(world, state.grid, state.view);
        state.transient.polygon.hover = { x: snapped.x, y: snapped.y };
        setSnapPoint(snapped, snapped.snapped);
      } else {
        const snapped = snapWorldPoint(world, state.grid, state.view);
        setSnapPoint(snapped, snapped.snapped);
      }
    } else {
      const snapped = snapWorldPoint(world, state.grid, state.view);
      setSnapPoint(snapped, snapped.snapped);
    }
    requestRender({ scene: false, overlay: true });
    return;
  }

  if (state.activeTool === "lasso") {
    const topmost = topmostSelectableAt(
      state.objects,
      world,
      6 / state.view.scale,
    );
    hoveringSelected = Boolean(topmost && state.selectedIds.has(topmost.id));
    updateCursor();
    requestRender({ scene: false, overlay: true });
    return;
  }
}

/** Aktif araç etkileşimini son pointer konumuyla tamamlar. */
function finishToolInteraction(event) {
  if (!interaction) return;
  const current = interaction;

  // Son pointer konumunu da işle (bazı tarayıcılar son hareketi coalesce eder).
  pendingSamples.push({
    clientX: event.clientX,
    clientY: event.clientY,
    pressure: event.pressure,
    pointerType: event.pointerType,
    shiftKey: event.shiftKey,
  });
  flushPointerSamples();

  const kind = current.kind;
  if (kind === "draw") {
    finishDraw();
    interaction = null;
  } else if (kind === "erase") {
    finishErase();
  } else if (kind === "lasso") {
    finishLasso(event);
  } else if (kind === "move") {
    finishMoveSelection();
  } else if (kind === "shape") {
    finishShape(event);
  } else if (kind === "polygon-tap") {
    const screen = canvasPoint(event);
    const moved = Math.hypot(
      screen.x - current.startScreen.x,
      screen.y - current.startScreen.y,
    );
    interaction = null;
    if (moved < 6) {
      handlePolygonTap(event, eventWorld(event));
    }
  }

  updatePointerActive();
  updateCursor();
}

function onPointerUp(event) {
  updateCanvasRect();
  pointers.delete(event.pointerId);

  if (event.pointerType === "touch") {
    if (
      isToolInteraction(interaction) &&
      interaction.pointerId === event.pointerId
    ) {
      finishToolInteraction(event);
      if (pointers.size === 0) setPointerActive(false);
      return;
    }
    handleTouchEnd();
    if (pointers.size === 0) setPointerActive(false);
    return;
  }

  if (!interaction || interaction.pointerId !== event.pointerId) {
    updatePointerActive();
    return;
  }

  if (interaction.kind === "pan") {
    finishPan();
  } else if (isToolInteraction(interaction)) {
    finishToolInteraction(event);
  } else {
    interaction = null;
    updatePointerActive();
  }
}

function onPointerCancel(event) {
  pointers.delete(event.pointerId);

  if (event.pointerType === "touch") {
    if (isToolInteraction(interaction) && interaction.pointerId === event.pointerId) {
      abortTouchToolInteraction();
      if (activeTouches().length === 0) {
        state.transient.panning = false;
        endPanSnapshot();
      }
      updatePointerActive();
      return;
    }

    if (activeTouches().length === 0) {
      state.transient.panning = false;
      interaction = null;
      endPanSnapshot();
      saveViewSoon();
      clearTransientOverlays();
    } else {
      handleTouchEnd();
    }
    updatePointerActive();
    return;
  }

  if (!interaction) {
    updatePointerActive();
    return;
  }

  if (interaction.kind === "draw") {
    state.transient.activeStroke = null;
  } else if (interaction.kind === "erase") {
    if (eraserSceneDirty) {
      state.transient.eraser.hits = new Set();
      eraserSceneDirty = false;
    } else {
      state.transient.eraser.hits = new Set();
    }
    state.transient.eraser.point = null;
  } else if (interaction.kind === "lasso") {
    state.transient.lasso = null;
  } else if (interaction.kind === "move") {
    state.transient.drag = null;
  } else if (interaction.kind === "shape") {
    state.transient.shapeDraft = null;
    state.transient.snapPoint = null;
  } else if (interaction.kind === "pan") {
    state.transient.panning = false;
    endPanSnapshot();
    saveViewSoon();
  }

  interaction = null;
  updatePointerActive();
  updateCursor();
  requestRender({ scene: true, overlay: true });
}

function onPointerLeave(event) {
  if (pointers.size > 0 || interaction) return;
  if (event.pointerType === "touch") return;
  state.transient.cursorWorld = null;
  state.transient.eraser.point = null;
  state.transient.snapPoint = null;
  hoveringSelected = false;
  updateCursor();
  if (state.transient.polygon) state.transient.polygon.hover = null;
  requestRender({ scene: false, overlay: true });
}

/* --------------------------------------------------------------------------
   Tekerlek ile yakınlaştırma
   -------------------------------------------------------------------------- */

function onWheel(event) {
  event.preventDefault();
  updateCanvasRect();
  const screen = canvasPoint(event);
  const view = state.view;
  const world = screenToWorld(screen.x, screen.y, view);

  let factor = Math.exp(-event.deltaY * 0.0015);
  if (event.deltaMode === 1) factor = Math.exp(-event.deltaY * 0.05);
  if (event.deltaMode === 2) factor = Math.exp(-event.deltaY * 0.5);
  factor = clamp(factor, 0.4, 2.5);

  const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
  setView({
    x: screen.x - world.x * scale,
    y: screen.y - world.y * scale,
    scale,
  });
  saveViewSoon();
  requestRender({ scene: true, overlay: true });
}

/* --------------------------------------------------------------------------
   Klavye
   -------------------------------------------------------------------------- */

function onKeyDown(event) {
  if (isEditableTarget(event.target)) return;
  const modifier = event.ctrlKey || event.metaKey;

  if (event.code === "Space" && !event.repeat) {
    event.preventDefault();
    spaceDown = true;
    updateCursor();
    return;
  }

  // 1–8: araç kısayolları
  if (!modifier && !event.altKey && !event.repeat && /^[1-8]$/.test(event.key)) {
    const tool = TOOL_SHORTCUT_ORDER[Number(event.key) - 1];
    if (tool) {
      event.preventDefault();
      setActiveTool(tool);
      return;
    }
  }

  // Görünüm merkezli yakınlaştırma kısayolları.
  if (!modifier && !event.altKey && ["+", "=", "-", "_", "0"].includes(event.key)) {
    event.preventDefault();
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const world = screenToWorld(cx, cy, state.view);
    const zoomIn = event.key === "+" || event.key === "=";
    const scale = event.key === "0"
      ? 1
      : clamp(state.view.scale * (zoomIn ? 1.2 : 1 / 1.2), MIN_SCALE, MAX_SCALE);
    setView({
      x: cx - world.x * scale,
      y: cy - world.y * scale,
      scale,
    });
    saveViewSoon();
    requestRender({ scene: true, overlay: true });
    return;
  }

  if (modifier && (event.key === "z" || event.key === "Z")) {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }

  if (modifier && (event.key === "y" || event.key === "Y")) {
    event.preventDefault();
    redo();
    return;
  }

  if (modifier && (event.key === "a" || event.key === "A") && state.activeTool === "lasso") {
    event.preventDefault();
    setSelection(state.objects.map((object) => object.id));
    return;
  }

  // Poligon çizerken klavye ile düzenleme.
  if (state.transient.polygon) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (state.transient.polygon.points.length >= 3) finishPolygon();
      return;
    }
    if (event.key === "Backspace" && !modifier) {
      event.preventDefault();
      removeLastPolygonVertex();
      return;
    }
  }

  if ((event.key === "Delete" || event.key === "Backspace") && state.selectedIds.size > 0) {
    event.preventDefault();
    deleteObjects([...state.selectedIds]);
    requestRender({ scene: true, overlay: true });
    return;
  }

  if (event.key === "Escape") {
    if (state.transient.polygon) {
      cancelPolygon();
    } else if (
      state.transient.activeStroke ||
      state.transient.lasso ||
      state.transient.drag ||
      state.transient.shapeDraft ||
      state.transient.eraser.hits.size > 0 ||
      state.transient.panning
    ) {
      // Devam eden işlemi iptal et.
      state.transient.activeStroke = null;
      state.transient.lasso = null;
      state.transient.drag = null;
      state.transient.shapeDraft = null;
      state.transient.eraser.hits = new Set();
      state.transient.eraser.point = null;
      state.transient.snapPoint = null;
      if (state.transient.panning) {
        state.transient.panning = false;
        endPanSnapshot();
      }
      interaction = null;
      pendingSamples = [];
      updatePointerActive();
      updateCursor();
      requestRender({ scene: true, overlay: true });
    } else {
      clearSelection();
    }
  }
}

function onKeyUp(event) {
  if (event.code === "Space") {
    spaceDown = false;
    updateCursor();
  }
}

function onWindowBlur() {
  if (spaceDown) {
    spaceDown = false;
    updateCursor();
  }
}

/* --------------------------------------------------------------------------
   Kurulum
   -------------------------------------------------------------------------- */

export function initInput(canvasElement) {
  canvas = canvasElement;

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("gesturestart", (event) => event.preventDefault());

  window.addEventListener("pointerup", (event) => {
    // Pointer capture desteklenmese bile bitişi yakala.
    if (!interaction) return;
    if (pointers.has(event.pointerId) && event.target !== canvas) {
      onPointerUp(event);
    }
  });
  window.addEventListener("pointercancel", (event) => {
    if (pointers.has(event.pointerId)) onPointerCancel(event);
  });

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("scroll", updateCanvasRect, { passive: true });
  window.addEventListener("resize", updateCanvasRect, { passive: true });

  on("selection-changed", () => {
    if (state.selectedIds.size === 0) hoveringSelected = false;
    updateCursor();
  });

  on("finger-drawing-changed", (enabled) => {
    if (
      !enabled &&
      isToolInteraction(interaction) &&
      interaction.pointerType === "touch"
    ) {
      abortTouchToolInteraction();
    }
    updateCursor();
  });

  on("tool-changed", ({ tool }) => {
    if (tool !== "shapes" && state.transient.polygon) {
      finishPolygon();
    }
    if (tool !== "eraser") {
      state.transient.eraser.point = null;
      state.transient.eraser.hits = new Set();
      requestRender({ scene: true, overlay: true });
    }
    if (tool !== "shapes") {
      state.transient.shapeDraft = null;
      state.transient.snapPoint = null;
    }
    hoveringSelected = false;
    updateCursor();
  });

  on("settings-changed", ({ tool, key }) => {
    if (tool === "shapes" && state.transient.polygon) {
      if (key === "type" && state.toolSettings.shapes.type !== "polygon") {
        finishPolygon();
      } else {
        state.transient.polygon.settings = {
          ...deepClone(state.toolSettings.shapes),
          type: "polygon",
        };
        requestRender({ scene: false, overlay: true });
      }
    }
  });

  updateCursor();
  updateCanvasRect();
}

export function abortActiveInteraction() {
  cancelAllPointerState();
  clearTransientOverlays();
  state.transient.polygon = null;
  requestRender({ scene: true, overlay: true });
}
