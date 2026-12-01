/**
 * Sonsuz ızgara sistemi.
 *
 * Izgara dünya koordinatlarında tanımlıdır; hücre boyutu sabittir ve
 * yakınlaştırmaya göre otomatik seyreltilmez veya alt bölünmez.
 */

import { MAX_DPR, THEME_COLORS } from "./config.js";
import { round2, visibleWorldRect } from "./utils.js";

const MAX_LINES_PER_AXIS = 900;

/**
 * Etkin ızgara adımı her zaman kullanıcının belirlediği dünya birimidir.
 * Yakınlaştırma yönünden bağımsız olarak seyreltme/alt bölme yapılmaz.
 * `scale` parametresi çağrı uyumluluğu için korunmuştur.
 */
export function getVisibleGridStep(baseSize) {
  return Math.max(1, Number(baseSize) || 40);
}

/**
 * Verilen dünya noktasını görünür ızgara adımına oturtur.
 * Sadece açık ızgara + "Izgaraya oturt" etkinse çalışır.
 */
export function snapWorldPoint(point, grid, view) {
  if (!grid?.enabled || !grid?.snap) {
    return {
      x: point.x,
      y: point.y,
      snapped: false,
      step: getVisibleGridStep(grid?.size ?? 40),
    };
  }
  const step = getVisibleGridStep(grid.size);
  return {
    x: round2(Math.round(point.x / step) * step),
    y: round2(Math.round(point.y / step) * step),
    snapped: true,
    step,
  };
}

/** Görünür alandaki ızgara çizgilerini/noktalarını çizer. */
export function drawGrid(ctx, { grid, view, theme, width, height }) {
  if (!grid || !grid.enabled) return;

  const colors = THEME_COLORS[theme] || THEME_COLORS.light;
  const step = getVisibleGridStep(grid.size);
  if (!Number.isFinite(step) || step <= 0) return;

  const rect = visibleWorldRect(view, width, height);
  const startX = Math.floor(rect.minX / step) * step;
  const startY = Math.floor(rect.minY / step) * step;

  // Her eksende en fazla 900 çizgi; görünür alan dışına taşmaz.
  const columns = Math.min(Math.ceil((rect.maxX - startX) / step) + 1, MAX_LINES_PER_AXIS);
  const rows = Math.min(Math.ceil((rect.maxY - startY) / step) + 1, MAX_LINES_PER_AXIS);

  ctx.save();
  ctx.lineWidth = 1 / view.scale;

  if (grid.type === "dots") {
    const dotStep = step;
    const dotStartX = Math.floor(rect.minX / dotStep) * dotStep;
    const dotStartY = Math.floor(rect.minY / dotStep) * dotStep;
    // Sabit güvenlik sınırı: yalnızca ekran dışına taşan aşırı durumlarda
    // çizim miktarını sınırlar; adım/ölçek değiştirmez.
    const dotCols = Math.min(Math.ceil((rect.maxX - dotStartX) / dotStep) + 1, MAX_LINES_PER_AXIS);
    const dotRows = Math.min(Math.ceil((rect.maxY - dotStartY) / dotStep) + 1, MAX_LINES_PER_AXIS);
    const radius = 1.15 / view.scale;

    ctx.fillStyle = colors.gridDot;
    ctx.beginPath();
    for (let column = 0; column < dotCols; column += 1) {
      const x = dotStartX + column * dotStep;
      for (let row = 0; row < dotRows; row += 1) {
        const y = dotStartY + row * dotStep;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
    }
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.strokeStyle = colors.grid;
  ctx.beginPath();
  for (let column = 0; column < columns; column += 1) {
    const x = startX + column * step;
    ctx.moveTo(x, rect.minY);
    ctx.lineTo(x, rect.maxY);
  }
  for (let row = 0; row < rows; row += 1) {
    const y = startY + row * step;
    ctx.moveTo(rect.minX, y);
    ctx.lineTo(rect.maxX, y);
  }
  ctx.stroke();
  ctx.restore();
}

/** Üst katmanda gösterilecek küçük "oturtuldu" işareti. */
export function drawSnapMarker(ctx, screenPoint, theme) {
  const colors = THEME_COLORS[theme] || THEME_COLORS.light;
  const radius = 5;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.beginPath();
  ctx.arc(screenPoint.x, screenPoint.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = colors.canvas;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors.snap;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(screenPoint.x, screenPoint.y, 1.5, 0, Math.PI * 2);
  ctx.fillStyle = colors.snap;
  ctx.fill();
  ctx.restore();
}
