/**
 * Küçük yardımcılar: matematik, renk, sadeleştirme, hit-test geometrisi,
 * localStorage ve biçimlendirme.
 */

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function uid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `o_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Koordinatları 2 ondalık basamağa yuvarlar. */
export function round2(value) {
  return Math.round(value * 100) / 100;
}

export function roundPoint(point) {
  return {
    x: round2(point.x),
    y: round2(point.y),
    ...(point.p !== undefined ? { p: Math.round(clamp(point.p, 0, 1) * 1000) / 1000 } : {}),
  };
}

export function deepClone(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

export function deepMerge(base, extra) {
  const result = { ...base };
  for (const [key, value] of Object.entries(extra || {})) {
    // Prototip kirletme riski taşıyan anahtarları yoksay.
    if (key === "__proto__" || key === "prototype" || key === "constructor") continue;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      base[key] &&
      typeof base[key] === "object" &&
      !Array.isArray(base[key])
    ) {
      result[key] = deepMerge(base[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distanceSq(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/** Bir noktanın AB doğru parçasına uzaklığı. */
export function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return distance(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy);
  t = clamp(t, 0, 1);
  const x = a.x + t * dx;
  const y = a.y + t * dy;
  return Math.hypot(p.x - x, p.y - y);
}

/** Douglas–Peucker sadeleştirmesi; basınç değerini korur. */
export function simplifyPoints(points, tolerance) {
  if (!points || points.length <= 2 || tolerance <= 0) {
    return points ? points.slice() : [];
  }
  const n = points.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const toleranceSq = tolerance * tolerance;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    let farthest = -1;
    let farthestIndex = -1;
    const a = points[start];
    const b = points[end];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    for (let i = start + 1; i < end; i += 1) {
      const p = points[i];
      let dSq;
      if (lenSq === 0) {
        dSq = (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
      } else {
        let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
        t = clamp(t, 0, 1);
        const px = a.x + t * dx;
        const py = a.y + t * dy;
        dSq = (p.x - px) ** 2 + (p.y - py) ** 2;
      }
      if (dSq > farthest) {
        farthest = dSq;
        farthestIndex = i;
      }
    }
    if (farthest > toleranceSq && farthestIndex > 0) {
      keep[farthestIndex] = 1;
      stack.push([start, farthestIndex], [farthestIndex, end]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

/* --------------------------------------------------------------------------
   Renkler
   -------------------------------------------------------------------------- */

export function parseColor(color) {
  if (typeof color !== "string") return null;
  const value = color.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return {
      r: parseInt(value[1] + value[1], 16),
      g: parseInt(value[2] + value[2], 16),
      b: parseInt(value[3] + value[3], 16),
      a: 1,
    };
  }
  if (/^#[0-9a-f]{6}$/.test(value)) {
    return {
      r: parseInt(value.slice(1, 3), 16),
      g: parseInt(value.slice(3, 5), 16),
      b: parseInt(value.slice(5, 7), 16),
      a: 1,
    };
  }
  const match = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (match) {
    return {
      r: clamp(Number(match[1]), 0, 255),
      g: clamp(Number(match[2]), 0, 255),
      b: clamp(Number(match[3]), 0, 255),
      a: match[4] === undefined ? 1 : clamp(Number(match[4]), 0, 1),
    };
  }
  return null;
}

export function withAlpha(color, alpha) {
  const rgb = parseColor(color);
  if (!rgb) return color;
  return `rgba(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}, ${clamp(alpha, 0, 1)})`;
}

/**
 * Tema renk dönüşümü. Yalnızca tam siyah ve tam beyaz ters çevrilir;
 * diğer renkler orijinal hâliyle kalır. Objelerdeki renkler değiştirilmez.
 */
export function themedColor(color, theme) {
  if (theme !== "dark" || typeof color !== "string") return color;
  const value = color.trim().toLowerCase();
  if (value === "#000" || value === "#000000" || value === "black") return "#ffffff";
  if (value === "#fff" || value === "#ffffff" || value === "white") return "#000000";
  return color;
}

/** FNV-1a; içerik karşılaştırmalarında kullanılır (kriptografik değildir). */
export function hashString(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/* --------------------------------------------------------------------------
   Geometri
   -------------------------------------------------------------------------- */

export function bboxFromPoints(points, padding = 0) {
  if (!points || points.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  minX -= padding;
  minY -= padding;
  maxX += padding;
  maxY += padding;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, minX, minY, maxX, maxY };
}

export function bboxIntersects(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

export function bboxContainsPoint(bbox, x, y) {
  return x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY;
}

export function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects = yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function orientation(a, b, c) {
  const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
  if (Math.abs(value) < 1e-9) return 0;
  return value > 0 ? 1 : 2;
}

export function segmentsIntersect(a, b, c, d) {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 !== o2 && o3 !== o4;
}

export function bboxIntersectsPolygon(bbox, polygon) {
  if (!polygon || polygon.length < 3) return false;
  // Hızlı ret: kutu ile poligonun kendi kutusu kesişmiyor.
  const polyBox = bboxFromPoints(polygon);
  if (!bboxIntersects(bbox, polyBox)) return false;
  // Poligon köşeleri kutunun içinde mi?
  for (const point of polygon) {
    if (bboxContainsPoint(bbox, point.x, point.y)) return true;
  }
  // Kutunun köşeleri poligonun içinde mi?
  const corners = [
    { x: bbox.minX, y: bbox.minY },
    { x: bbox.maxX, y: bbox.minY },
    { x: bbox.maxX, y: bbox.maxY },
    { x: bbox.minX, y: bbox.maxY },
  ];
  for (const corner of corners) {
    if (pointInPolygon(corner, polygon)) return true;
  }
  // Kenar kesişimleri.
  const edges = [
    [corners[0], corners[1]],
    [corners[1], corners[2]],
    [corners[2], corners[3]],
    [corners[3], corners[0]],
  ];
  for (let i = 0; i < polygon.length; i += 1) {
    const p1 = polygon[i];
    const p2 = polygon[(i + 1) % polygon.length];
    for (const [e1, e2] of edges) {
      if (segmentsIntersect(p1, p2, e1, e2)) return true;
    }
  }
  return false;
}

/**
 * Bir polyline'ı eşit yay uzunluğunda yeniden örnekler.
 * Lazer sönümünün çizgi boyunca ilerleyebilmesi için kullanılır.
 */
export function resamplePolyline(points, desiredCount = 72) {
  if (!points || points.length === 0) return [];
  if (points.length === 1) return [{ ...points[0] }, { ...points[0] }];

  const lengths = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const segment = Math.hypot(
      points[index].x - points[index - 1].x,
      points[index].y - points[index - 1].y,
    );
    lengths.push(segment);
    total += segment;
  }
  if (total < 1e-6) return [{ ...points[0] }, { ...points[0] }];

  const count = Math.max(2, Math.min(240, Math.round(desiredCount)));
  const result = [{ ...points[0] }];
  const step = total / (count - 1);
  let segmentIndex = 0;
  let travelled = 0;
  let nextTarget = step;

  while (nextTarget < total - 1e-9) {
    while (
      segmentIndex < lengths.length - 1 &&
      travelled + lengths[segmentIndex] < nextTarget
    ) {
      travelled += lengths[segmentIndex];
      segmentIndex += 1;
    }
    const segmentLength = lengths[segmentIndex] || 1e-9;
    const ratio = clamp((nextTarget - travelled) / segmentLength, 0, 1);
    const a = points[segmentIndex];
    const b = points[segmentIndex + 1] || a;
    result.push({
      x: a.x + (b.x - a.x) * ratio,
      y: a.y + (b.y - a.y) * ratio,
      ...(a.p !== undefined ? { p: a.p } : {}),
    });
    nextTarget += step;
  }

  result.push({ ...points[points.length - 1] });
  return result;
}

/** Ekran dikdörtgeninden dünya koordinatlarına görünür alan. */
export function visibleWorldRect(view, width, height) {
  const minX = (0 - view.x) / view.scale;
  const minY = (0 - view.y) / view.scale;
  const maxX = (width - view.x) / view.scale;
  const maxY = (height - view.y) / view.scale;
  return { minX, minY, maxX, maxY, x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/* --------------------------------------------------------------------------
   Depolama / biçimlendirme / zamanlayıcı
   -------------------------------------------------------------------------- */

export function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    console.warn(`[cizim] localStorage okunamadı: ${key}`, error);
    return fallback;
  }
}

export function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`[cizim] localStorage yazılamadı: ${key}`, error);
    return false;
  }
}

export function formatClock(timestamp) {
  if (!timestamp) return "";
  try {
    return new Date(timestamp).toLocaleTimeString("tr-TR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatPercent(value) {
  return `%${Math.round(value * 100)}`;
}

export function debounce(fn, delay) {
  let timer = 0;
  const wrapped = (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), delay);
  };
  wrapped.cancel = () => window.clearTimeout(timer);
  wrapped.flush = (...args) => {
    window.clearTimeout(timer);
    fn(...args);
  };
  return wrapped;
}

export function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

export function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
