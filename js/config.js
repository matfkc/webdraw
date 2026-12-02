/**
 * Uygulama sabitleri, varsayılan araç ayarları ve araç çubuğu tanımları.
 * Tüm kullanıcı arayüzü metinleri Türkçedir.
 */

/** perfect-freehand sürümü sabittir (jsDelivr üzerinden ESM). */
export const PERFECT_FREEHAND_URL =
  "https://cdn.jsdelivr.net/npm/perfect-freehand@1.2.2/dist/esm/index.mjs";

export const APP_VERSION = 1;
export const GIST_FILENAME = "cizim.json";
export const GIST_CREATE_TOKEN_URL =
  "https://github.com/settings/tokens/new?scopes=gist&description=Cizim";

export const STORAGE_KEYS = {
  objects: "cizim.v1.objects",
  toolSettings: "cizim.v1.tools",
  grid: "cizim.v1.grid",
  theme: "cizim.v1.theme",
  view: "cizim.v1.view",
  sync: "cizim.v1.sync",
  fingerDrawing: "cizim.v1.fingerDrawing",
};

/** Renkler başlangıçta tam siyah; koyu temada tam siyah beyaza çevrilir. */
export const DEFAULT_TOOL_SETTINGS = {
  pen: {
    color: "#000000",
    thickness: 3,
  },
  fountain: {
    color: "#000000",
    thickness: 4,
    pressure: true,
  },
  dotted: {
    color: "#000000",
    thickness: 3,
    spacing: 12,
  },
  highlighter: {
    color: "#ffd43b",
    thickness: 20,
    opacity: 0.35,
    behind: true,
  },
  laser: {
    color: "#ff3b30",
    thickness: 4,
    delay: 1.5,
    fade: 1.5,
  },
  eraser: {
    radius: 20,
    autoSwitch: true,
  },
  lasso: {
    color: "#3b5bdb",
  },
  shapes: {
    type: "rect",
    color: "#000000",
    thickness: 3,
    fill: false,
    fillColor: "#4c6ef5",
    fillOpacity: 0.25,
    dashed: false,
  },
};

export const DEFAULT_GRID = {
  enabled: true,
  size: 40,
  type: "square", // "square" | "dots"
  snap: false,
};

export const SHAPE_TYPES = [
  { id: "ellipse", label: "Oval", closed: true },
  { id: "rect", label: "Dörtgen", closed: true },
  { id: "polygon", label: "Poligon", closed: true },
  { id: "line", label: "Çizgi", closed: false },
  { id: "arrow", label: "Ok", closed: false },
];

export const SHAPE_TYPE_IDS = SHAPE_TYPES.map((type) => type.id);

export const TOOL_LABELS = {
  pen: "Tükenmez",
  fountain: "Dolma",
  dotted: "Noktalı Kalem",
  highlighter: "Fosforlu",
  laser: "Uçan Kalem",
  eraser: "Silgi",
  lasso: "Kement",
  shapes: "Şekil",
};

/** Masaüstü klavye kısayolları (metin alanları hariç). */
export const TOOL_SHORTCUTS = {
  pen: "1",
  fountain: "2",
  dotted: "3",
  highlighter: "4",
  laser: "5",
  eraser: "6",
  lasso: "7",
  shapes: "8",
};

export const TOOL_SHORTCUT_ORDER = Object.entries(TOOL_SHORTCUTS)
  .sort((a, b) => Number(a[1]) - Number(b[1]))
  .map(([tool]) => tool);

/**
 * Araç çubuğu. Spesifikasyondaki 13 öğenin sırası korunur; sona cihaz bazlı
 * "Parmakla Çizim" anahtarı eklenmiştir.
 */
export const TOOLBAR_ITEMS = [
  { id: "pen", kind: "tool", label: "Tükenmez", groupStart: false },
  { id: "fountain", kind: "tool", label: "Dolma", groupStart: false },
  { id: "dotted", kind: "tool", label: "Noktalı Kalem", groupStart: false },
  { id: "highlighter", kind: "tool", label: "Fosforlu", groupStart: false },
  { id: "laser", kind: "tool", label: "Uçan Kalem", groupStart: false },
  { id: "eraser", kind: "tool", label: "Silgi", groupStart: true },
  { id: "lasso", kind: "tool", label: "Kement", groupStart: false },
  { id: "shapes", kind: "tool", label: "Şekil", groupStart: false },
  { id: "grid", kind: "grid", label: "Izgara", groupStart: true },
  { id: "undo", kind: "undo", label: "Geri Al", groupStart: true },
  { id: "redo", kind: "redo", label: "İleri Al", groupStart: false },
  { id: "theme", kind: "theme", label: "Tema", groupStart: true },
  { id: "sync", kind: "sync", label: "Senkron Ayarı", groupStart: false },
  { id: "finger", kind: "finger", label: "Parmakla Çizim", groupStart: true },
];

export const THEME_META = {
  light: { name: "Aydınlık", next: "Karanlık" },
  dark: { name: "Karanlık", next: "Aydınlık" },
};

/** Çizim araçları için geçerli anahtarlar (güvenli ayar yükleme). */
export const TOOL_IDS = ["pen", "fountain", "dotted", "highlighter", "laser", "eraser", "lasso", "shapes"];

export const MAX_DPR = 2;
export const MAX_OBJECTS = 6000;
export const MAX_HISTORY = 100;

/** Tema duyarlı çizim renkleri. */
export const THEME_COLORS = {
  light: {
    canvas: "#f7f7f5",
    grid: "rgba(20, 20, 30, 0.11)",
    gridDot: "rgba(20, 20, 30, 0.24)",
    accent: "#3b5bdb",
    eraser: "#d6336c",
    selectionFill: "rgba(59, 91, 219, 0.08)",
    selectionStroke: "#3b5bdb",
    snap: "#e8590c",
  },
  dark: {
    canvas: "#131316",
    grid: "rgba(255, 255, 255, 0.13)",
    gridDot: "rgba(255, 255, 255, 0.28)",
    accent: "#7c9cff",
    eraser: "#ff8fab",
    selectionFill: "rgba(124, 156, 255, 0.12)",
    selectionStroke: "#7c9cff",
    snap: "#ffa94d",
  },
};

/** Her aracın ayar paneli şeması. UI bu tanımdan panelleri üretir. */
export const TOOL_PANEL_SCHEMAS = {
  pen: [
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 1, max: 24, step: 1, unit: " px" },
  ],
  fountain: [
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 1, max: 30, step: 1, unit: " px" },
    { type: "toggle", key: "pressure", label: "Basınç hassasiyeti" },
  ],
  dotted: [
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 1, max: 20, step: 1, unit: " px" },
    { type: "range", key: "spacing", label: "Nokta aralığı", min: 4, max: 60, step: 1, unit: " px" },
  ],
  highlighter: [
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 6, max: 64, step: 1, unit: " px" },
    { type: "range", key: "opacity", label: "Saydamlık", min: 0.05, max: 1, step: 0.05, percent: true },
    { type: "toggle", key: "behind", label: "Her şeyin arkasına çiz" },
  ],
  laser: [
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 1, max: 16, step: 1, unit: " px" },
    { type: "range", key: "delay", label: "Bekleme süresi", min: 0.5, max: 10, step: 0.5, unit: " sn" },
    { type: "range", key: "fade", label: "Sönme süresi", min: 0.3, max: 5, step: 0.1, unit: " sn" },
  ],
  eraser: [
    { type: "range", key: "radius", label: "Silgi yarıçapı", min: 6, max: 80, step: 1, unit: " px" },
    { type: "toggle", key: "autoSwitch", label: "Otomatik araca dön" },
  ],
  lasso: [
    { type: "color", key: "color", label: "Seçim rengi" },
  ],
  shapes: [
    { type: "shapeTypes", key: "type", label: "Şekil türü" },
    { type: "color", key: "color", label: "Renk" },
    { type: "range", key: "thickness", label: "Kalınlık", min: 1, max: 24, step: 1, unit: " px" },
    { type: "toggle", key: "dashed", label: "Kesikli çizgi" },
    { type: "fill", label: "Dolgu" },
  ],
};
