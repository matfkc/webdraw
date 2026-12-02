/**
 * Çizim nesneleri: oluşturma, geometri önbelleği, çizim ve isabet testleri.
 *
 * Kalıcı nesne biçimi:
 *   { id, tool, points: [{x, y, p?}], settings: {...}, behind?: boolean }
 *
 * `_path`, `_bbox`, `_hash` gibi alanlar yalnızca çalışma zamanı
 * önbelleğidir; JSON'a yazılmaz ve eşitlenmez.
 */

import {
  PERFECT_FREEHAND_URL,
  DEFAULT_TOOL_SETTINGS,
  SHAPE_TYPE_IDS,
} from "./config.js";
import {
  bboxContainsPoint,
  bboxFromPoints,
  bboxIntersects,
  bboxIntersectsPolygon,
  clamp,
  deepClone,
  deepMerge,
  distanceToSegment,
  pointInPolygon,
  round2,
  roundPoint,
  simplifyPoints,
  themedColor,
  uid,
  withAlpha,
} from "./utils.js";

/* --------------------------------------------------------------------------
   perfect-freehand (sabit sürüm, ESM, jsDelivr)
   -------------------------------------------------------------------------- */

let getStroke = null;
let freehandAvailable = false;

try {
  const module = await import(PERFECT_FREEHAND_URL);
  if (typeof module.getStroke === "function") {
    getStroke = module.getStroke;
    freehandAvailable = true;
  }
} catch (error) {
  console.warn("[cizim] perfect-freehand yüklenemedi; dolma kalem yedek çizime düşecek.", error);
}

export function isFreehandAvailable() {
  return freehandAvailable;
}

/* --------------------------------------------------------------------------
   Nesne oluşturma
   -------------------------------------------------------------------------- */

const STROKE_TOOLS = new Set(["pen", "fountain", "dotted", "highlighter", "laser"]);

export function isClosedShape(type) {
  return type === "ellipse" || type === "rect" || type === "polygon";
}

export function isShapeTool(tool) {
  return tool === "shapes";
}

export function createStrokeObject(tool, points, settings, simplifyTolerance = 0.4) {
  const cleaned = (points || [])
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => roundPoint({
      x: point.x,
      y: point.y,
      ...(point.p !== undefined ? { p: point.p } : {}),
    }));

  let simplified = simplifyPoints(cleaned, simplifyTolerance);
  if (simplified.length === 1) {
    // Tek dokunuşta görünür bir nokta oluşması için çok küçük bir çizgi.
    const only = simplified[0];
    simplified = [only, { ...only, x: round2(only.x + 0.02) }];
  } else if (
    simplified.length >= 2 &&
    simplified.every((point) => Math.abs(point.x - simplified[0].x) < 1e-6 &&
      Math.abs(point.y - simplified[0].y) < 1e-6)
  ) {
    // Aynı noktaya gelen down/up örnekleri: nokta çizimi kaybolmasın.
    const last = simplified[simplified.length - 1];
    last.x = round2(last.x + 0.02);
  }

  const object = {
    id: uid(),
    tool,
    points: simplified,
    settings: deepClone(settings),
  };

  if (tool === "highlighter") {
    object.behind = Boolean(settings.behind);
  }

  prepareObject(object);

  // Dolma kalem geometrisi yalnızca çizim bittiğinde bir kez hesaplanır ve
  // Path2D olarak önbelleğe alınır.
  if (tool === "fountain") {
    object._path = buildFountainPath(object.points, object.settings);
  }
  return object;
}

export function createShapeObject(type, points, settings) {
  const safeType = SHAPE_TYPE_IDS.includes(type) ? type : "rect";
  const cleaned = (points || [])
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => roundPoint({ x: point.x, y: point.y }));

  const object = {
    id: uid(),
    tool: "shapes",
    points: cleaned,
    settings: {
      ...deepClone(settings),
      type: safeType,
    },
  };

  prepareObject(object);
  return object;
}

/** Veriyi doğrular ve çalışma zamanı önbelleğini hazırlar. */
export function prepareObject(object) {
  if (!object || typeof object !== "object") return null;

  const tool = STROKE_TOOLS.has(object.tool) || object.tool === "shapes" ? object.tool : "pen";
  const defaults = DEFAULT_TOOL_SETTINGS[tool] || DEFAULT_TOOL_SETTINGS.pen;
  let settings = deepMerge(deepClone(defaults), object.settings || {});

  if (tool === "shapes") {
    if (!SHAPE_TYPE_IDS.includes(settings.type)) settings.type = "rect";
    settings.thickness = clamp(Number(settings.thickness) || 3, 1, 80);
    settings.fillOpacity = clamp(Number(settings.fillOpacity) ?? 0.25, 0, 1);
  }
  if (tool === "highlighter") {
    settings.opacity = clamp(Number(settings.opacity) ?? 0.35, 0.02, 1);
    settings.thickness = clamp(Number(settings.thickness) || 20, 2, 200);
  }
  if (tool === "laser") {
    settings.delay = clamp(Number(settings.delay) || 1.5, 0.5, 10);
    settings.fade = clamp(Number(settings.fade) || 1.5, 0.3, 5);
  }
  if (tool === "eraser") {
    settings.radius = clamp(Number(settings.radius) || 20, 4, 200);
  }
  if (Number.isFinite(Number(settings.spacing))) {
    settings.spacing = clamp(Number(settings.spacing), 1, 200);
  }

  let points;
  if (tool === "shapes") {
    points = Array.isArray(object.points) ? object.points : [];
  } else {
    points = Array.isArray(object.points) ? object.points : [];
  }
  points = points
    .filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
    .map((point) => roundPoint({
      x: Number(point.x),
      y: Number(point.y),
      ...(point.p !== undefined ? { p: Number(point.p) } : {}),
    }));

  object.id = typeof object.id === "string" && object.id ? object.id : uid();
  object.tool = tool;
  object.points = points;
  object.settings = settings;

  if (tool === "highlighter") {
    object.behind = Boolean(object.behind);
  } else {
    delete object.behind;
  }

  delete object._path;
  delete object._bbox;
  delete object._hash;
  object._path = null;
  object._bbox = computeObjectBBox(object);
  return object;
}

export function invalidateObjectGeometry(object) {
  delete object._path;
  delete object._bbox;
  object._path = null;
  object._bbox = computeObjectBBox(object);
}

export function serializeObject(object) {
  const serialized = {
    id: object.id,
    tool: object.tool,
    points: object.points,
    settings: object.settings,
  };
  if (object.tool === "highlighter") {
    serialized.behind = Boolean(object.behind);
  }
  return serialized;
}

export function objectFingerprint(object) {
  return JSON.stringify(serializeObject(object));
}

/* --------------------------------------------------------------------------
   Bounding box
   -------------------------------------------------------------------------- */

export function computeObjectBBox(object) {
  const points = object.points || [];
  if (points.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  const settings = object.settings || {};
  const thickness = Number(settings.thickness) || 2;
  let padding = thickness / 2 + 2;

  if (object.tool === "highlighter") padding = thickness / 2 + 2;
  if (object.tool === "fountain") padding = thickness * 1.2 + 2;
  if (object.tool === "shapes") {
    padding = thickness / 2 + 2;
    if (settings.type === "arrow") padding = Math.max(padding, thickness * 4.5);
    if (settings.type === "line") padding = thickness / 2 + 2;
  }

  return bboxFromPoints(points, padding);
}

export function objectBBox(object) {
  if (!object._bbox) {
    object._bbox = computeObjectBBox(object);
  }
  return object._bbox;
}

/* --------------------------------------------------------------------------
   Yol (Path2D) üretimi ve önbellek
   -------------------------------------------------------------------------- */

function ensurePath(object) {
  if (object._path) return object._path;

  if (object.tool === "fountain") {
    object._path = buildFountainPath(object.points, object.settings);
  } else if (object.tool === "shapes") {
    object._path = buildShapePath(object);
  } else {
    object._path = buildSmoothPath(object.points);
  }
  return object._path;
}

export function buildSmoothPath(points) {
  const path = new Path2D();
  if (!points || points.length === 0) return path;

  path.moveTo(points[0].x, points[0].y);
  if (points.length === 1) {
    path.lineTo(points[0].x + 0.01, points[0].y + 0.01);
    return path;
  }
  if (points.length === 2) {
    path.lineTo(points[1].x, points[1].y);
    return path;
  }

  for (let index = 1; index < points.length - 1; index += 1) {
    const current = points[index];
    const next = points[index + 1];
    const midX = (current.x + next.x) / 2;
    const midY = (current.y + next.y) / 2;
    path.quadraticCurveTo(current.x, current.y, midX, midY);
  }
  const last = points[points.length - 1];
  path.lineTo(last.x, last.y);
  return path;
}

function fountainSettings(settings) {
  const usePressure = Boolean(settings.pressure);
  return {
    size: Math.max(0.6, Number(settings.thickness) || 4),
    // Basınç yalnızca gerçek kalem basıncıyla uygulanır. Fare için hız
    // tabanlı simülasyon, ince ve düzensiz görünen çizgiler üretiyordu.
    thinning: usePressure ? 0.58 : 0,
    smoothing: 0.62,
    streamline: 0.58,
    easing: (t) => t,
    simulatePressure: false,
    last: true,
  };
}

function fallbackFountainPath(points) {
  const path = buildSmoothPath(points);
  // Bu yolda alan yoktur; çizim sırasında dolgu yerine stroke kullanılır.
  path._strokeFallback = true;
  return path;
}

export function buildFountainPath(points, settings) {
  if (!points || points.length === 0) return new Path2D();

  // perfect-freehand yoksa güvenli yedek: yumuşak, sabit kalınlıklı çizgi.
  if (!getStroke) {
    return fallbackFountainPath(points);
  }

  try {
    const thickness = Math.max(0.6, Number(settings.thickness) || 4);
    if (isClosedFountainStroke(points, thickness)) {
      return buildClosedFountainPath(points, thickness, settings);
    }

    const input = points.map((point) => [
      point.x,
      point.y,
      settings.pressure && Number.isFinite(point.p) ? clamp(point.p, 0, 1) : 0.5,
    ]);
    const outline = getStroke(input, fountainSettings(settings));
    const path = new Path2D();
    if (outline.length === 0) return fallbackFountainPath(points);

    // perfect-freehand bir çokgen döndürür. Noktalar arasını düz çizgiyle
    // birleştirmek yüksek yakınlaştırmada köşeli görünür; konturu kapalı
    // quadratic eğrilerle yumuşatıyoruz. Başlangıç, son ve ilk noktanın
    // orta noktasıdır; böylece kapanışta düz bir ek kalmaz.
    const count = outline.length;
    const last = outline[count - 1];
    const first = outline[0];
    path.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
    for (let index = 0; index < count; index += 1) {
      const [x0, y0] = outline[index];
      const [x1, y1] = outline[(index + 1) % count];
      path.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
    }
    path.closePath();
    return path;
  } catch (error) {
    console.warn("[cizim] Dolma kalem geometrisi üretilemedi.", error);
    return fallbackFountainPath(points);
  }
}

function isClosedFountainStroke(points, thickness) {
  if (!points || points.length < 4) return false;
  const first = points[0];
  const last = points[points.length - 1];
  const gap = Math.hypot(last.x - first.x, last.y - first.y);
  return gap <= Math.max(1.2, thickness * 0.6);
}

/** Kapalı bir nokta dizisini quadratic eğrilerle kesintisiz kapatır. */
function appendSmoothClosedLoop(path, points) {
  const count = points.length;
  if (count < 3) return;
  const first = points[0];
  const last = points[count - 1];
  path.moveTo((last.x + first.x) / 2, (last.y + first.y) / 2);
  for (let index = 0; index < count; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % count];
    path.quadraticCurveTo(
      current.x,
      current.y,
      (current.x + next.x) / 2,
      (current.y + next.y) / 2,
    );
  }
  path.closePath();
}

/**
 * Başlangıç ve bitişi birleşen dolma kalem çizgileri için gerçek halka
 * geometrisi. perfect-freehand'in iki uç kapağı dikiş noktasında üst üste
 * binerek çıkıntı/çentik oluşturuyordu; burada merkez hattı kapalı kabul
 * edilip iç/dış ofset eğrileri tek parça halka olarak üretilir.
 */
function buildClosedFountainPath(points, thickness, settings) {
  const center = points.map((point) => ({
    x: point.x,
    y: point.y,
    p: settings.pressure && Number.isFinite(point.p) ? clamp(point.p, 0, 1) : 0.5,
  }));
  // Son nokta başlangıca çok yakınsa kapanışı merkez hattı sağlar.
  center.pop();

  if (center.length < 3) return fallbackFountainPath(points);

  // Çevresi kalınlığa göre çok küçük olan halkalarda ofset geometrisi
  // kırılabilir; güvenli yedek olarak normal çizgiye dön.
  let perimeter = 0;
  for (let index = 0; index < center.length; index += 1) {
    const current = center[index];
    const next = center[(index + 1) % center.length];
    perimeter += Math.hypot(next.x - current.x, next.y - current.y);
  }
  if (perimeter < thickness * 3.2) return fallbackFountainPath(points);

  const thinning = settings.pressure ? 0.58 : 0;
  let radii = center.map((point) => (
    thickness * (0.5 - thinning * (0.5 - point.p))
  ));

  // Basınç gürültüsünü ve başlangıç/bitiş basınç farkını halka boyunca
  // yumuşat. Aksi hâlde dikiş noktasında ani genişlik değişimi çentik yapar.
  const radiusWindow = Math.max(1, Math.round(center.length * 0.07));
  for (let pass = 0; pass < 2; pass += 1) {
    const nextRadii = radii.map((_, index) => {
      let weighted = 0;
      let totalWeight = 0;
      for (let offset = -radiusWindow; offset <= radiusWindow; offset += 1) {
        const weight = radiusWindow + 1 - Math.abs(offset);
        weighted += radii[(index + offset + radii.length) % radii.length] * weight;
        totalWeight += weight;
      }
      return weighted / totalWeight;
    });
    radii = nextRadii;
  }

  const outer = [];
  const inner = [];
  for (let index = 0; index < center.length; index += 1) {
    const previous = center[(index - 1 + center.length) % center.length];
    const current = center[index];
    const next = center[(index + 1) % center.length];
    let dx = next.x - previous.x;
    let dy = next.y - previous.y;
    const length = Math.hypot(dx, dy) || 1;
    dx /= length;
    dy /= length;
    const nx = -dy;
    const ny = dx;
    const radius = Math.max(0.2, radii[index]);
    outer.push({ x: current.x + nx * radius, y: current.y + ny * radius });
    inner.push({ x: current.x - nx * radius, y: current.y - ny * radius });
  }

  const path = new Path2D();
  appendSmoothClosedLoop(path, outer);
  appendSmoothClosedLoop(path, inner.slice().reverse());
  // Yön bağımsız halka: hangi ofsetin dışta olduğuna bakmadan evenodd
  // kuralı iki kapalı eğri arasındaki bandı doldurur.
  path._fillRule = "evenodd";
  return path;
}

export function buildShapePath(object) {
  const points = object.points || [];
  const path = new Path2D();
  const type = object.settings.type;

  if (type === "polygon") {
    if (points.length === 0) return path;
    path.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) {
      path.lineTo(points[index].x, points[index].y);
    }
    if (points.length >= 3) path.closePath();
    return path;
  }

  const first = points[0];
  const last = points[points.length - 1] || first;
  if (!first || !last) return path;

  if (type === "line" || type === "arrow") {
    if (points.length >= 2) {
      path.moveTo(first.x, first.y);
      for (let index = 1; index < points.length; index += 1) {
        path.lineTo(points[index].x, points[index].y);
      }
    }
    return path;
  }

  const x = Math.min(first.x, last.x);
  const y = Math.min(first.y, last.y);
  const width = Math.abs(last.x - first.x);
  const height = Math.abs(last.y - first.y);

  if (type === "rect") {
    path.rect(x, y, width, height);
  } else if (type === "ellipse") {
    const cx = (first.x + last.x) / 2;
    const cy = (first.y + last.y) / 2;
    const rx = Math.max(width / 2, 0.01);
    const ry = Math.max(height / 2, 0.01);
    path.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  }
  return path;
}

/** Ok başı üçgenini çizer; boyut çizgi kalınlığıyla orantılıdır. */
export function drawArrowHead(ctx, object, color) {
  const points = object.points;
  if (!points || points.length < 2) return;
  const end = points[points.length - 1];
  let start = points[points.length - 2];
  // Son iki nokta çakışıyorsa daha geriye bak.
  for (let index = points.length - 3; index >= 0; index -= 1) {
    if (Math.hypot(end.x - points[index].x, end.y - points[index].y) > 0.01) {
      start = points[index];
      break;
    }
  }
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const thickness = Number(object.settings.thickness) || 3;
  const length = thickness * 4.2;
  const halfWidth = thickness * 1.9;
  if (length < 0.5) return;

  const leftX = end.x - Math.cos(angle) * length + Math.cos(angle + Math.PI / 2) * halfWidth;
  const leftY = end.y - Math.sin(angle) * length + Math.sin(angle + Math.PI / 2) * halfWidth;
  const rightX = end.x - Math.cos(angle) * length - Math.cos(angle + Math.PI / 2) * halfWidth;
  const rightY = end.y - Math.sin(angle) * length - Math.sin(angle + Math.PI / 2) * halfWidth;

  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(leftX, leftY);
  ctx.lineTo(rightX, rightY);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/* --------------------------------------------------------------------------
   Nesne çizimi
   -------------------------------------------------------------------------- */

function applyStrokeStyle(ctx) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([]);
}

export function drawObject(ctx, object, theme, options = {}) {
  if (!object || !object.points || object.points.length === 0) return;

  const alpha = options.alpha === undefined ? 1 : options.alpha;
  if (alpha <= 0) return;

  const settings = object.settings;
  const color = themedColor(settings.color, theme);
  const thickness = Number(settings.thickness) || 2;
  const path = ensurePath(object);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = thickness;

  if (object.tool === "fountain") {
    if (path._strokeFallback) {
      // Kütüphane yüklenemediği veya geometri üretilemediği durumda
      // dolma kalem sabit kalınlıkta yumuşak çizgiye düşer.
      applyStrokeStyle(ctx);
      ctx.lineWidth = thickness;
      ctx.stroke(path);
    } else {
      ctx.fillStyle = color;
      ctx.fill(path, path._fillRule || "nonzero");
    }
  } else if (object.tool === "highlighter") {
    // Tek ve sürekli bir yol: aynı çizgi üzerinden birden çok kez geçmek
    // globalAlpha'yı artırmaz.
    ctx.globalAlpha = alpha * clamp(settings.opacity, 0.02, 1);
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.stroke(path);
  } else if (object.tool === "dotted") {
    applyStrokeStyle(ctx);
    ctx.lineCap = "round";
    ctx.setLineDash([0, Math.max(1, Number(settings.spacing) || 12)]);
    ctx.stroke(path);
    ctx.setLineDash([]);
  } else if (object.tool === "pen") {
    applyStrokeStyle(ctx);
    ctx.stroke(path);
  } else if (object.tool === "shapes") {
    const type = settings.type;
    const closed = isClosedShape(type) && object.points.length >= 2;
    if (closed && settings.fill) {
      ctx.fillStyle = withAlpha(themedColor(settings.fillColor, theme), settings.fillOpacity);
      ctx.fill(path);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (settings.dashed) {
      ctx.setLineDash([thickness * 3.2, thickness * 2.2]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.stroke(path);
    ctx.setLineDash([]);
    if (type === "arrow") {
      drawArrowHead(ctx, object, color);
    }
  }

  ctx.restore();
}

/** Aktif (henüz bitmemiş) serbest çizimi üst katmana çizer. */
export function drawLiveStroke(ctx, stroke, theme) {
  if (!stroke || !stroke.points || stroke.points.length === 0) return;
  const { tool, settings, points } = stroke;
  const color = themedColor(settings.color, theme);
  const thickness = Number(settings.thickness) || 3;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([]);

  if (tool === "laser") {
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.globalAlpha = 0.95;
    ctx.stroke(buildSmoothPath(points));
    ctx.shadowBlur = 0;
  } else if (tool === "fountain") {
    const path = buildFountainPath(points, settings);
    if (path._strokeFallback) {
      ctx.stroke(path);
    } else {
      ctx.fill(path, path._fillRule || "nonzero");
    }
  } else if (tool === "highlighter") {
    ctx.globalAlpha = clamp(settings.opacity, 0.02, 1);
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.stroke(buildSmoothPath(points));
  } else if (tool === "dotted") {
    ctx.lineCap = "round";
    ctx.setLineDash([0, Math.max(1, Number(settings.spacing) || 12)]);
    ctx.stroke(buildSmoothPath(points));
    ctx.setLineDash([]);
  } else {
    ctx.stroke(buildSmoothPath(points));
  }
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Taşıma ve isabet testleri
   -------------------------------------------------------------------------- */

export function translateObject(object, dx, dy, round = true) {
  for (const point of object.points) {
    point.x = round ? round2(point.x + dx) : point.x + dx;
    point.y = round ? round2(point.y + dy) : point.y + dy;
  }
  invalidateObjectGeometry(object);
}

function strokeHitTest(object, point, tolerance) {
  const points = object.points;
  const thickness = Number(object.settings.thickness) || 2;
  // Dolma kalemde güçlü basınç, konturu taban yarıçaptan daha geniş yapar.
  const strokeRadius = object.tool === "fountain" ? thickness * 0.85 : thickness / 2;
  const reach = strokeRadius + tolerance;
  if (points.length === 1) {
    return Math.hypot(points[0].x - point.x, points[0].y - point.y) <= reach;
  }
  for (let index = 1; index < points.length; index += 1) {
    if (distanceToSegment(point, points[index - 1], points[index]) <= reach) return true;
  }
  return false;
}

function shapeHitTest(object, point, tolerance) {
  const points = object.points;
  const settings = object.settings;
  const type = settings.type;
  const thickness = Number(settings.thickness) || 2;
  const reach = thickness / 2 + tolerance;

  if (type === "polygon") {
    if (points.length < 2) return false;
    if (settings.fill && points.length >= 3 && pointInPolygon(point, points)) return true;
    for (let index = 0; index < points.length; index += 1) {
      const next = points[(index + 1) % points.length];
      if (distanceToSegment(point, points[index], next) <= reach) return true;
    }
    return false;
  }

  const first = points[0];
  const last = points[points.length - 1] || first;
  if (!first) return false;

  if (type === "line" || type === "arrow") {
    for (let index = 1; index < points.length; index += 1) {
      if (distanceToSegment(point, points[index - 1], points[index]) <= reach) return true;
    }
    if (type === "arrow") {
      const end = points[points.length - 1];
      return Math.hypot(point.x - end.x, point.y - end.y) <= Math.max(reach, thickness * 2);
    }
    return false;
  }

  const minX = Math.min(first.x, last.x);
  const maxX = Math.max(first.x, last.x);
  const minY = Math.min(first.y, last.y);
  const maxY = Math.max(first.y, last.y);
  const insideRect = point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY;

  if (type === "rect") {
    if (settings.fill && insideRect) return true;
    const corners = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ];
    for (let index = 0; index < 4; index += 1) {
      if (distanceToSegment(point, corners[index], corners[(index + 1) % 4]) <= reach) return true;
    }
    return false;
  }

  if (type === "ellipse") {
    const cx = (first.x + last.x) / 2;
    const cy = (first.y + last.y) / 2;
    const rx = Math.max(Math.abs(last.x - first.x) / 2, 0.01);
    const ry = Math.max(Math.abs(last.y - first.y) / 2, 0.01);
    const normalized = ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2;
    if (settings.fill && normalized <= 1) return true;
    // Sınır çizgisine yakınlık için elipsi örnekle.
    const samples = 72;
    let previous = null;
    for (let index = 0; index <= samples; index += 1) {
      const angle = (index / samples) * Math.PI * 2;
      const sample = { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
      if (previous && distanceToSegment(point, previous, sample) <= reach) return true;
      previous = sample;
    }
    return false;
  }

  return false;
}

export function hitTestObject(object, point, tolerance) {
  const bbox = objectBBox(object);
  const inflated = {
    minX: bbox.minX - tolerance,
    minY: bbox.minY - tolerance,
    maxX: bbox.maxX + tolerance,
    maxY: bbox.maxY + tolerance,
  };
  if (!bboxContainsPoint(inflated, point.x, point.y)) return false;
  if (object.tool === "shapes") return shapeHitTest(object, point, tolerance);
  return strokeHitTest(object, point, tolerance);
}

/**
 * Seçim için daha cömert isabet testi: dolgusuz kapalı şekillerin içi de
 * tıklanabilir olsun. Silgi bu testi kullanmaz.
 */
export function hitTestObjectForSelection(object, point, tolerance) {
  if (hitTestObject(object, point, tolerance)) return true;
  if (object.tool !== "shapes") return false;

  const type = object.settings.type;
  if (type === "line" || type === "arrow") return false;
  const points = object.points;
  if (!points || points.length < 2) return false;

  if (type === "polygon") {
    return points.length >= 3 && pointInPolygon(point, points);
  }

  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return false;

  if (type === "rect") {
    return (
      point.x >= Math.min(first.x, last.x) - tolerance &&
      point.x <= Math.max(first.x, last.x) + tolerance &&
      point.y >= Math.min(first.y, last.y) - tolerance &&
      point.y <= Math.max(first.y, last.y) + tolerance
    );
  }
  if (type === "ellipse") {
    const cx = (first.x + last.x) / 2;
    const cy = (first.y + last.y) / 2;
    const rx = Math.max(Math.abs(last.x - first.x) / 2, 0.01);
    const ry = Math.max(Math.abs(last.y - first.y) / 2, 0.01);
    return ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2 <= 1.08;
  }
  return false;
}

/** Kement poligonu ile nesne kutusunun kesişimi (yaklaşık seçim). */
export function objectIntersectsPolygon(object, polygon) {
  if (!polygon || polygon.length < 3) return false;
  return bboxIntersectsPolygon(objectBBox(object), polygon);
}

/**
 * Verilen dünya noktasında görsel olarak en üstteki nesne.
 * "Arkada" fosforlu çizimler altta çizildiği için önce ön plan taranır.
 */
export function topmostObjectAt(objects, point, tolerance) {
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const object = objects[index];
    if (object.tool === "highlighter" && object.behind) continue;
    if (hitTestObject(object, point, tolerance)) return object;
  }
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const object = objects[index];
    if (object.tool === "highlighter" && object.behind && hitTestObject(object, point, tolerance)) {
      return object;
    }
  }
  return null;
}

/** Kement seçimi için görsel sırayı koruyan cömert isabet testi. */
export function topmostSelectableAt(objects, point, tolerance) {
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const object = objects[index];
    if (object.tool === "highlighter" && object.behind) continue;
    if (hitTestObjectForSelection(object, point, tolerance)) return object;
  }
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const object = objects[index];
    if (
      object.tool === "highlighter" &&
      object.behind &&
      hitTestObjectForSelection(object, point, tolerance)
    ) {
      return object;
    }
  }
  return null;
}

/** Görünür alan ile kesişen nesneleri döndürür (viewport culling). */
export function isObjectVisible(object, visibleRect) {
  return bboxIntersects(objectBBox(object), visibleRect);
}
