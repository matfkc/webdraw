/**
 * Katmanlı çizim motoru.
 *
 * Alt katman: ızgara + tamamlanmış nesneler.
 * Üst katman: aktif çizim, seçim, kement, silgi önizlemesi, lazer animasyonu.
 *
 * Görünür alan dışındaki nesneler çizilmez (viewport culling). Kaydırma
 * sırasında mevcut bitmap ötelenir; hareket bitince tam çizim yapılır.
 */

import { MAX_DPR, THEME_COLORS } from "./config.js";
import { on, state } from "./store.js";
import { drawGrid } from "./grid.js";
import {
  buildShapePath,
  drawLiveStroke,
  drawObject,
  isClosedShape,
  objectBBox,
  objectFingerprint,
} from "./drawing.js";
import {
  clamp,
  themedColor,
  withAlpha,
} from "./utils.js";

let sceneCanvas = null;
let overlayCanvas = null;
let sceneCtx = null;
let overlayCtx = null;

let cssWidth = 1;
let cssHeight = 1;
let renderDpr = 1;

let needsScene = true;
let needsOverlay = true;
let rafId = 0;

let panSnapshot = null;
let panSnapshotView = null;

let laserRaf = 0;

/* --------------------------------------------------------------------------
   Kurulum ve boyutlandırma
   -------------------------------------------------------------------------- */

function getContext(canvas, alpha) {
  try {
    const context = canvas.getContext("2d", {
      alpha,
      desynchronized: true,
      willReadFrequently: false,
    });
    if (context) return context;
  } catch (error) {
    console.warn("[cizim] desynchronized bağlam desteklenmedi, yedek kullanılıyor.", error);
  }
  return canvas.getContext("2d", { alpha });
}

export function initRenderer() {
  sceneCanvas = document.getElementById("scene-canvas");
  overlayCanvas = document.getElementById("overlay-canvas");
  if (!sceneCanvas || !overlayCanvas) {
    throw new Error("Tuval öğeleri bulunamadı.");
  }

  sceneCtx = getContext(sceneCanvas, false);
  overlayCtx = getContext(overlayCanvas, true);

  resizeCanvases();

  window.addEventListener("resize", resizeCanvases, { passive: true });
  window.addEventListener("orientationchange", () => {
    window.setTimeout(resizeCanvases, 120);
  });

  on("invalidate", ({ scene = true, overlay = true } = {}) => {
    requestRender({ scene, overlay });
  });
  on("view-changed", () => requestRender({ scene: true, overlay: true }));
  on("theme-changed", () => requestRender({ scene: true, overlay: true }));
  on("selection-changed", () => requestRender({ scene: false, overlay: true }));
  on("tool-changed", () => requestRender({ scene: false, overlay: true }));

  requestRender();
  return { sceneCanvas, overlayCanvas };
}

function resizeCanvases() {
  cssWidth = Math.max(1, window.innerWidth);
  cssHeight = Math.max(1, window.innerHeight);
  const idealDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

  const width = Math.max(1, Math.round(cssWidth * idealDpr));
  const height = Math.max(1, Math.round(cssHeight * idealDpr));
  renderDpr = width / cssWidth;

  for (const canvas of [sceneCanvas, overlayCanvas]) {
    if (!canvas) continue;
    canvas.width = width;
    canvas.height = height;
  }
  panSnapshot = null;
  panSnapshotView = null;
  requestRender({ scene: true, overlay: true });
}

export function getCanvasMetrics() {
  return { width: cssWidth, height: cssHeight, dpr: renderDpr };
}

/* --------------------------------------------------------------------------
   Koordinat dönüşümleri
   -------------------------------------------------------------------------- */

export function worldToScreen(point, view = state.view) {
  return {
    x: point.x * view.scale + view.x,
    y: point.y * view.scale + view.y,
  };
}

export function screenToWorld(x, y, view = state.view) {
  return {
    x: (x - view.x) / view.scale,
    y: (y - view.y) / view.scale,
  };
}

function setWorldTransform(ctx) {
  const { x, y, scale } = state.view;
  ctx.setTransform(renderDpr * scale, 0, 0, renderDpr * scale, renderDpr * x, renderDpr * y);
}

function fillBackground(ctx) {
  const colors = THEME_COLORS[state.theme] || THEME_COLORS.light;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = colors.canvas;
  ctx.fillRect(0, 0, sceneCanvas.width, sceneCanvas.height);
}

/* --------------------------------------------------------------------------
   Çizim isteği / döngü
   -------------------------------------------------------------------------- */

export function requestRender(options = {}) {
  if (options.scene !== false) needsScene = true;
  if (options.overlay !== false) needsOverlay = true;
  if (rafId) return;
  rafId = window.requestAnimationFrame(frame);
}

function frame(now) {
  rafId = 0;
  try {
    if (needsScene) {
      needsScene = false;
      if (state.transient.panning && panSnapshot) {
        drawPanFrame();
      } else {
        drawScene();
      }
    }
    if (needsOverlay) {
      needsOverlay = false;
      drawOverlay(now);
    }
  } catch (error) {
    console.error("[cizim] Çizim hatası", error);
  }
}

export function renderNow() {
  if (rafId) {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }
  needsScene = false;
  needsOverlay = false;
  if (state.transient.panning && panSnapshot) {
    drawPanFrame();
  } else {
    drawScene();
  }
  drawOverlay(performance.now());
}

/* --------------------------------------------------------------------------
   Alt katman
   -------------------------------------------------------------------------- */

function computeHiddenIds() {
  const hidden = new Set();
  if (state.transient.drag) {
    for (const id of state.transient.drag.ids) hidden.add(id);
  }
  if (state.transient.eraser && state.transient.eraser.hits) {
    for (const id of state.transient.eraser.hits) hidden.add(id);
  }
  return hidden;
}

function drawScene() {
  if (!sceneCtx) return;
  fillBackground(sceneCtx);
  setWorldTransform(sceneCtx);

  const { grid, objects, view, theme, transient } = state;

  drawGrid(sceneCtx, {
    grid,
    view,
    theme,
    width: cssWidth,
    height: cssHeight,
  });

  const visible = {
    minX: -view.x / view.scale,
    minY: -view.y / view.scale,
    maxX: (cssWidth - view.x) / view.scale,
    maxY: (cssHeight - view.y) / view.scale,
  };
  visible.x = visible.minX;
  visible.y = visible.minY;
  visible.width = visible.maxX - visible.minX;
  visible.height = visible.maxY - visible.minY;

  const hidden = computeHiddenIds();
  const behindObjects = [];
  const foregroundObjects = [];

  for (const object of objects) {
    if (hidden.has(object.id)) continue;
    const bbox = objectBBox(object);
    if (
      bbox.maxX < visible.minX ||
      bbox.minX > visible.maxX ||
      bbox.maxY < visible.minY ||
      bbox.minY > visible.maxY
    ) {
      continue;
    }
    if (object.tool === "highlighter" && object.behind) {
      behindObjects.push(object);
    } else {
      foregroundObjects.push(object);
    }
  }

  // Fosforlu "arkada" nesneleri ızgaranın üstünde, diğerlerinin altında.
  for (const object of behindObjects) {
    drawObject(sceneCtx, object, theme);
  }
  for (const object of foregroundObjects) {
    drawObject(sceneCtx, object, theme);
  }
}

/* --------------------------------------------------------------------------
   Kaydırma bitmap ötelemesi
   -------------------------------------------------------------------------- */

export function beginPanSnapshot() {
  if (!sceneCanvas || !sceneCtx) return;
  // Son kare tamamlanmamışsa önce senkron çiz.
  if (needsScene || needsOverlay) renderNow();

  if (!panSnapshot) {
    panSnapshot = document.createElement("canvas");
  }
  panSnapshot.width = sceneCanvas.width;
  panSnapshot.height = sceneCanvas.height;
  const snapshotCtx = panSnapshot.getContext("2d");
  snapshotCtx.setTransform(1, 0, 0, 1, 0, 0);
  snapshotCtx.drawImage(sceneCanvas, 0, 0);
  panSnapshotView = { ...state.view };
}

export function endPanSnapshot() {
  panSnapshot = null;
  panSnapshotView = null;
  requestRender({ scene: true, overlay: true });
}

function drawPanFrame() {
  if (!sceneCtx || !panSnapshot || !panSnapshotView) {
    drawScene();
    return;
  }
  const colors = THEME_COLORS[state.theme] || THEME_COLORS.light;
  sceneCtx.setTransform(1, 0, 0, 1, 0, 0);
  sceneCtx.fillStyle = colors.canvas;
  sceneCtx.fillRect(0, 0, sceneCanvas.width, sceneCanvas.height);

  const dx = (state.view.x - panSnapshotView.x) * renderDpr;
  const dy = (state.view.y - panSnapshotView.y) * renderDpr;
  sceneCtx.drawImage(panSnapshot, dx, dy);
}

/* --------------------------------------------------------------------------
   Üst katman
   -------------------------------------------------------------------------- */

function drawOverlay(now) {
  if (!overlayCtx) return;
  overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  const { transient, theme } = state;
  if (transient.panning) {
    pruneLasers(now);
    if (transient.lasers.length) ensureLaserLoop();
    return;
  }

  setWorldTransform(overlayCtx);

  drawCompletedLasers(overlayCtx, now);
  drawMovedSelection(overlayCtx);
  drawLasso(overlayCtx);
  drawShapeDraft(overlayCtx);
  drawPolygonDraft(overlayCtx);
  drawActiveStroke(overlayCtx);
  drawFadedEraserObjects(overlayCtx);
  drawSelectionOutlines(overlayCtx);
  drawSnapIndicator();
  drawEraserPreview();
  drawCursorHints();

  pruneLasers(now);
  if (transient.lasers.length) ensureLaserLoop();
}

/* --------------------------------------------------------------------------
   Aktif çizim
   -------------------------------------------------------------------------- */

function drawActiveStroke(ctx) {
  const stroke = state.transient.activeStroke;
  if (!stroke) return;
  drawLiveStroke(ctx, stroke, state.theme);
}

/* --------------------------------------------------------------------------
   Şekil önizlemesi
   -------------------------------------------------------------------------- */

function drawShapeDraft(ctx) {
  const draft = state.transient.shapeDraft;
  if (!draft || !draft.points || draft.points.length < 2) return;

  const fakeObject = {
    tool: "shapes",
    points: draft.points,
    settings: draft.settings,
    _path: null,
    _bbox: null,
  };
  drawObject(ctx, fakeObject, state.theme);

  // Başlangıç noktası işareti.
  ctx.save();
  ctx.setLineDash([4 / state.view.scale, 4 / state.view.scale]);
  ctx.lineWidth = 1 / state.view.scale;
  ctx.strokeStyle = withAlpha(themedColor(state.toolSettings.lasso.color, state.theme), 0.8);
  ctx.beginPath();
  const first = draft.points[0];
  ctx.arc(first.x, first.y, 4 / state.view.scale, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawPolygonDraft(ctx) {
  const polygon = state.transient.polygon;
  if (!polygon || !Array.isArray(polygon.points) || polygon.points.length === 0) return;

  const settings = polygon.settings || state.toolSettings.shapes;
  const points = polygon.points;
  const color = themedColor(settings.color, state.theme);
  const thickness = Number(settings.thickness) || 3;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([]);

  if (points.length >= 3 && settings.fill) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
    ctx.closePath();
    ctx.fillStyle = themedColor(settings.fillColor, state.theme);
    ctx.globalAlpha = Math.max(0.16, Number(settings.fillOpacity) || 0.16);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index += 1) {
    ctx.lineTo(points[index].x, points[index].y);
  }
  if (polygon.hover) {
    ctx.lineTo(polygon.hover.x, polygon.hover.y);
  }
  if (settings.dashed) {
    ctx.setLineDash([thickness * 3.2, thickness * 2.2]);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // Köşe noktaları; ilk köşe kapatma hedefi olarak vurgulanır.
  const radius = Math.max(2.5 / state.view.scale, thickness * 0.9);
  for (let index = 0; index < points.length; index += 1) {
    ctx.beginPath();
    ctx.arc(points[index].x, points[index].y, index === 0 ? radius * 1.35 : radius, 0, Math.PI * 2);
    ctx.fillStyle = index === 0 ? THEME_COLORS[state.theme].snap : color;
    ctx.fill();
  }
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Kement ve seçim
   -------------------------------------------------------------------------- */

function drawLasso(ctx) {
  const lasso = state.transient.lasso;
  if (!lasso || lasso.points.length < 2) return;
  const color = themedColor(state.toolSettings.lasso.color, state.theme);
  const scale = state.view.scale;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(lasso.points[0].x, lasso.points[0].y);
  for (let index = 1; index < lasso.points.length; index += 1) {
    ctx.lineTo(lasso.points[index].x, lasso.points[index].y);
  }
  ctx.closePath();
  ctx.fillStyle = withAlpha(color, 0.09);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 / scale;
  ctx.setLineDash([6 / scale, 4 / scale]);
  ctx.stroke();
  ctx.restore();
}

function drawSelectionOutlines(ctx) {
  if (state.selectedIds.size === 0) return;
  const drag = state.transient.drag;
  const offsetX = drag ? drag.dx : 0;
  const offsetY = drag ? drag.dy : 0;
  const scale = state.view.scale;
  const color = themedColor(state.toolSettings.lasso.color, state.theme);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6 / scale;
  ctx.setLineDash([6 / scale, 4 / scale]);

  const colors = THEME_COLORS[state.theme] || THEME_COLORS.light;
  for (const object of state.objects) {
    if (!state.selectedIds.has(object.id)) continue;
    const bbox = objectBBox(object);
    const pad = 4 / scale;
    const x = bbox.minX + offsetX - pad;
    const y = bbox.minY + offsetY - pad;
    const width = bbox.width + pad * 2;
    const height = bbox.height + pad * 2;
    ctx.fillStyle = colors.selectionFill;
    ctx.fillRect(x, y, width, height);
    ctx.strokeRect(x, y, width, height);
  }
  ctx.setLineDash([]);
  ctx.restore();
}

function drawMovedSelection(ctx) {
  const drag = state.transient.drag;
  if (!drag) return;
  const selected = state.objects.filter((object) => state.selectedIds.has(object.id));
  if (selected.length === 0) return;
  ctx.save();
  ctx.translate(drag.dx, drag.dy);
  // Arka plan fosforluları önce çizerek normal katman sırasını koru.
  for (const object of selected) {
    if (object.tool === "highlighter" && object.behind) {
      drawObject(ctx, object, state.theme);
    }
  }
  for (const object of selected) {
    if (object.tool === "highlighter" && object.behind) continue;
    drawObject(ctx, object, state.theme);
  }
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Silgi
   -------------------------------------------------------------------------- */

function drawFadedEraserObjects(ctx) {
  const hits = state.transient.eraser.hits;
  if (!hits || hits.size === 0) return;
  for (const object of state.objects) {
    if (!hits.has(object.id)) continue;
    drawObject(ctx, object, state.theme, { alpha: 0.24 });
  }
}

function drawEraserPreview() {
  const point = state.transient.eraser.point;
  if (state.activeTool !== "eraser" || !point || state.transient.panning) return;

  const screen = worldToScreen(point);
  const colors = THEME_COLORS[state.theme] || THEME_COLORS.light;
  const radius = state.toolSettings.eraser.radius;
  const hasHits = state.transient.eraser.hits.size > 0;
  const ctx = overlayCtx;

  ctx.save();
  ctx.setTransform(renderDpr, 0, 0, renderDpr, 0, 0);
  ctx.beginPath();
  ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(colors.eraser, hasHits ? 0.12 : 0.05);
  ctx.fill();
  ctx.strokeStyle = colors.eraser;
  ctx.lineWidth = hasHits ? 1.9 : 1.4;
  ctx.stroke();
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Izgara oturtma işareti ve imleç ipuçları
   -------------------------------------------------------------------------- */

function drawSnapIndicator() {
  const point = state.transient.snapPoint;
  if (!point) return;
  const screen = worldToScreen(point);
  if (screen.x < 0 || screen.y < 0 || screen.x > cssWidth || screen.y > cssHeight) return;

  const colors = THEME_COLORS[state.theme] || THEME_COLORS.light;
  const ctx = overlayCtx;
  ctx.save();
  ctx.setTransform(renderDpr, 0, 0, renderDpr, 0, 0);
  ctx.beginPath();
  ctx.arc(screen.x, screen.y, 5, 0, Math.PI * 2);
  ctx.fillStyle = colors.canvas;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.snap;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(screen.x, screen.y, 1.5, 0, Math.PI * 2);
  ctx.fillStyle = colors.snap;
  ctx.fill();
  ctx.restore();
}

function drawCursorHints() {
  // Kement aracında seçim rengini göstermek için küçük halka.
  if (state.activeTool !== "lasso") return;
  const point = state.transient.cursorWorld;
  if (!point) return;
  const screen = worldToScreen(point);
  const ctx = overlayCtx;
  ctx.save();
  ctx.setTransform(renderDpr, 0, 0, renderDpr, 0, 0);
  ctx.beginPath();
  ctx.arc(screen.x, screen.y, 5, 0, Math.PI * 2);
  ctx.strokeStyle = themedColor(state.toolSettings.lasso.color, state.theme);
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Lazer kalem
   -------------------------------------------------------------------------- */

export function ensureLaserLoop() {
  if (laserRaf) return;
  if (!state.transient.lasers.length) return;
  laserRaf = window.requestAnimationFrame(laserTick);
}

function laserTick() {
  laserRaf = 0;
  const now = performance.now();
  pruneLasers(now);
  requestRender({ scene: false, overlay: true });
  if (state.transient.lasers.length > 0) {
    laserRaf = window.requestAnimationFrame(laserTick);
  }
}

function pruneLasers(now) {
  const list = state.transient.lasers;
  if (!list.length) return;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const laser = list[index];
    const lifeMs = ((laser.settings.delay || 0) + (laser.settings.fade || 0)) * 1000 + 80;
    if (now - laser.releaseAt > lifeMs) {
      list.splice(index, 1);
    }
  }
}

function drawCompletedLasers(ctx, now) {
  const lasers = state.transient.lasers;
  if (!lasers.length) return;
  for (const laser of lasers) {
    drawLaser(ctx, laser, now);
  }
}

function drawLaser(ctx, laser, now) {
  const points = laser.points;
  if (!points || points.length < 2) return;

  const settings = laser.settings;
  const delay = Math.max(0, settings.delay || 0) * 1000;
  const fade = Math.max(0.05, settings.fade || 1) * 1000;
  const elapsed = now - laser.releaseAt;
  const color = themedColor(settings.color, state.theme);

  const segments = points.length - 1;
  const chunkSize = Math.max(1, Math.ceil(segments / 56));
  let t = 0;
  if (elapsed > delay) {
    t = clamp((elapsed - delay) / fade, 0, 1);
    if (t >= 1) return;
  }

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.5, Number(settings.thickness) || 3);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = color;
  ctx.shadowBlur = 10;

  const startSegment = t > 0 ? Math.max(0, Math.floor(t * segments) - chunkSize * 2) : 0;
  for (let start = startSegment; start < segments; start += chunkSize) {
    const end = Math.min(segments, start + chunkSize);
    const fraction = end / segments;
    let alpha = 1;
    if (t > 0) {
      alpha = fraction <= t ? 0 : clamp((fraction - t) / 0.12, 0, 1);
    }
    if (alpha <= 0.01) continue;

    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(points[start].x, points[start].y);
    for (let index = start + 1; index <= end; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

/* --------------------------------------------------------------------------
   Dışa aktarılan yardımcılar
   -------------------------------------------------------------------------- */

export function invalidateObjectRender(object) {
  if (!object) return;
  object._hash = objectFingerprint(object);
  requestRender({ scene: true, overlay: true });
}

export function isShapePreviewClosed(settings) {
  return isClosedShape(settings?.type);
}

export function buildPreviewPath(object) {
  return buildShapePath(object);
}
