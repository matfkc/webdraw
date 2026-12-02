/**
 * Kullanıcı arayüzü: tek araç çubuğu, araca özel ayar panelleri, tema,
 * ızgara ayarları ve GitHub Gist eşitleme paneli.
 * Tüm metinler Türkçedir.
 */

import {
  SHAPE_TYPES,
  TOOLBAR_ITEMS,
  TOOL_LABELS,
  TOOL_PANEL_SCHEMAS,
  TOOL_SHORTCUTS,
} from "./config.js";
import {
  getHistoryState,
  on,
  redo,
  setActiveTool,
  setSyncConfig,
  state,
  toggleFingerDrawing,
  toggleTheme,
  undo,
  updateGrid,
  updateToolSetting,
} from "./store.js";
import {
  getCreateTokenUrl,
  getShareUrl,
  getSyncStatus,
  syncNow,
} from "./sync.js";
import { isFreehandAvailable } from "./drawing.js";
import { escapeHTML, formatPercent } from "./utils.js";
import { svgIcon } from "./icons.js";

let toolbarEl = null;
let toolbarScrollEl = null;
let panelEl = null;
let toastRegionEl = null;
let panelKind = null;
let panelAnchor = null;

/* --------------------------------------------------------------------------
   Tema ve bildirimler
   -------------------------------------------------------------------------- */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#131316" : "#f7f7f5");
}

export function showToast(message, tone = "info", duration = 3800) {
  if (!toastRegionEl) return;
  const toast = document.createElement("div");
  toast.className = `toast${tone === "error" ? " toast--error" : tone === "success" ? " toast--success" : ""}`;
  toast.textContent = message;
  toastRegionEl.appendChild(toast);

  while (toastRegionEl.children.length > 3) {
    toastRegionEl.removeChild(toastRegionEl.firstElementChild);
  }

  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 180);
  }, duration);
}

function panelHeadHTML(title, subtitle) {
  return `<div class="panel-head">
    <div class="panel-head-text">
      <h2 class="panel-title">${escapeHTML(title)}</h2>
      <span class="panel-subtitle">${escapeHTML(subtitle)}</span>
    </div>
    <button class="panel-close" type="button" data-panel-close aria-label="Ayarları kapat" title="Kapat">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18"/>
      </svg>
    </button>
  </div>`;
}

/* --------------------------------------------------------------------------
   Araç çubuğu
   -------------------------------------------------------------------------- */

function buildToolbar() {
  toolbarScrollEl.innerHTML = TOOLBAR_ITEMS.map((item) => {
    const groupClass = item.groupStart ? " tool-btn--group-start" : "";
    const iconName = item.kind === "theme" ? (state.theme === "light" ? "moon" : "sun") : item.id;
    let pressed = "";
    let disabled = "";
    if (item.kind === "tool") {
      pressed = ` aria-pressed="${state.activeTool === item.id}"`;
    } else if (item.kind === "grid") {
      pressed = ` aria-pressed="${state.grid.enabled}"`;
    } else if (item.kind === "finger") {
      pressed = ` aria-pressed="${state.fingerDrawing}"`;
    } else if (item.kind === "undo" || item.kind === "redo") {
      const history = getHistoryState();
      const inactive = item.kind === "undo" ? !history.canUndo : !history.canRedo;
      disabled = inactive ? " disabled" : "";
    }

    const dot = item.kind === "sync"
      ? `<span class="sync-dot" data-state="off" aria-hidden="true"></span>`
      : "";
    const shortcut = item.kind === "tool" ? TOOL_SHORTCUTS[item.id] : "";
    const title = shortcut ? `${item.label} (${shortcut})` : item.label;
    const opensPanel = item.kind === "tool" || item.kind === "grid" || item.kind === "sync";
    const panelAttrs = opensPanel
      ? ' aria-haspopup="dialog" aria-controls="settings-panel" aria-expanded="false"'
      : "";

    return `<button type="button" class="tool-btn${groupClass}" data-id="${item.id}" data-kind="${item.kind}"${pressed}${disabled}${panelAttrs} aria-label="${escapeHTML(item.label)}" title="${escapeHTML(title)}">${svgIcon(iconName)}${dot}</button>`;
  }).join("");
}

function updateExpandedState() {
  if (!toolbarScrollEl) return;
  for (const button of toolbarScrollEl.querySelectorAll(".tool-btn[aria-haspopup]")) {
    button.setAttribute("aria-expanded", String(panelKind === button.dataset.id));
  }
}

function updateToolbar() {
  if (!toolbarScrollEl) return;
  const history = getHistoryState();

  for (const button of toolbarScrollEl.querySelectorAll(".tool-btn")) {
    const id = button.dataset.id;
    const kind = button.dataset.kind;

    if (kind === "tool") {
      const pressed = state.activeTool === id;
      button.setAttribute("aria-pressed", String(pressed));
    } else if (kind === "grid") {
      button.setAttribute("aria-pressed", String(state.grid.enabled));
      const label = state.grid.enabled ? "Izgara (açık)" : "Izgara (kapalı)";
      button.setAttribute("aria-label", label);
      button.title = state.grid.enabled ? "Izgara ayarları" : "Izgarayı aç";
    } else if (kind === "undo" || kind === "redo") {
      const inactive = kind === "undo" ? !history.canUndo : !history.canRedo;
      button.disabled = inactive;
      button.classList.toggle("is-inactive", inactive);
      button.title = kind === "undo"
        ? `Geri Al${history.canUndo ? ` (${history.undoCount})` : ""}`
        : `İleri Al${history.canRedo ? ` (${history.redoCount})` : ""}`;
    } else if (kind === "theme") {
      const toDark = state.theme === "light";
      button.innerHTML = svgIcon(toDark ? "moon" : "sun");
      button.setAttribute("aria-label", toDark ? "Karanlık temaya geç" : "Aydınlık temaya geç");
      button.title = toDark ? "Karanlık temaya geç" : "Aydınlık temaya geç";
    } else if (kind === "finger") {
      const enabled = state.fingerDrawing;
      button.setAttribute("aria-pressed", String(enabled));
      button.title = enabled
        ? "Parmakla çizim açık · kapatmak için dokun"
        : "Parmakla çizim kapalı · açmak için dokun";
      button.setAttribute("aria-label", "Parmakla Çizim");
    }
  }
  updateToolbarScrollHint();
}

function updateToolbarScrollHint() {
  if (!toolbarEl || !toolbarScrollEl) return;
  const maxScroll = toolbarScrollEl.scrollWidth - toolbarScrollEl.clientWidth;
  const canScroll = maxScroll > 1;
  const atStart = toolbarScrollEl.scrollLeft <= 1;
  const atEnd = toolbarScrollEl.scrollLeft >= maxScroll - 1;
  toolbarEl.classList.toggle("has-overflow-left", canScroll && !atStart);
  toolbarEl.classList.toggle("has-overflow-right", canScroll && !atEnd);
}

function revealActiveTool() {
  if (!toolbarScrollEl) return;
  const activeButton = toolbarScrollEl.querySelector(
    '.tool-btn[data-kind="tool"][aria-pressed="true"]',
  );
  if (!activeButton) return;
  const containerRect = toolbarScrollEl.getBoundingClientRect();
  const buttonRect = activeButton.getBoundingClientRect();
  if (buttonRect.left < containerRect.left) {
    toolbarScrollEl.scrollLeft -= containerRect.left - buttonRect.left + 8;
  } else if (buttonRect.right > containerRect.right) {
    toolbarScrollEl.scrollLeft += buttonRect.right - containerRect.right + 8;
  }
}

/* --------------------------------------------------------------------------
   Panel yönetimi
   -------------------------------------------------------------------------- */

function openPanel(kind, anchor) {
  panelKind = kind;
  panelAnchor = anchor || panelAnchor;
  panelEl.hidden = false;
  panelEl.dataset.kind = kind;
  renderPanel();
  updateExpandedState();
}

function closePanel() {
  panelKind = null;
  panelAnchor = null;
  panelEl.hidden = true;
  panelEl.innerHTML = "";
  panelEl.removeAttribute("data-kind");
  updateExpandedState();
}

function renderPanel() {
  if (!panelKind) return;
  if (panelKind === "grid") {
    panelEl.innerHTML = gridPanelHTML();
    bindGridPanel();
  } else if (panelKind === "sync") {
    panelEl.innerHTML = syncPanelHTML();
    bindSyncPanel();
  } else {
    panelEl.innerHTML = toolPanelHTML(panelKind);
    bindToolPanel(panelKind);
  }
  panelEl.querySelector("[data-panel-close]")?.addEventListener("click", closePanel);
  updatePanelPosition();
}

function updatePanelPosition() {
  if (!panelEl || panelEl.hidden || !panelAnchor) return;
  const toolbarRect = toolbarEl.getBoundingClientRect();
  const anchorRect = panelAnchor.getBoundingClientRect();

  const availableHeight = Math.max(140, window.innerHeight - toolbarRect.bottom - 20);
  panelEl.style.maxHeight = `${availableHeight}px`;

  const panelRect = panelEl.getBoundingClientRect();
  let left = anchorRect.left + anchorRect.width / 2 - panelRect.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - panelRect.width - 8));

  let top = toolbarRect.bottom + 8;
  if (top + panelRect.height > window.innerHeight - 8) {
    top = Math.max(toolbarRect.bottom + 8, window.innerHeight - panelRect.height - 8);
  }

  panelEl.style.left = `${Math.round(left)}px`;
  panelEl.style.top = `${Math.round(top)}px`;
}

/* --------------------------------------------------------------------------
   Araç ayarları paneli
   -------------------------------------------------------------------------- */

function formatRangeValue(field, value) {
  if (field.percent) return formatPercent(value);
  const decimals = field.step < 1 ? 1 : 0;
  const text = Number(value).toFixed(decimals).replace(".", ",");
  return `${text}${field.unit || ""}`;
}

function colorFieldHTML(key, label, value) {
  return `<label class="field-row">
    <span class="field-label">${escapeHTML(label)}</span>
    <span class="field-control">
      <input type="color" class="color-input" data-setting="${key}" value="${escapeHTML(value)}" aria-label="${escapeHTML(label)}">
      <span class="hex-value" data-value-for="${key}">${escapeHTML(value)}</span>
    </span>
  </label>`;
}

function rangeFieldHTML(key, field, value) {
  return `<label class="field-row">
    <span class="field-label">${escapeHTML(field.label)}</span>
    <span class="field-control">
      <input type="range" data-setting="${key}" min="${field.min}" max="${field.max}" step="${field.step}" value="${value}" aria-label="${escapeHTML(field.label)}">
      <span class="field-value" data-value-for="${key}">${formatRangeValue(field, value)}</span>
    </span>
  </label>`;
}

function toggleFieldHTML(key, label, checked) {
  return `<label class="switch-row">
    <span>${escapeHTML(label)}</span>
    <input type="checkbox" data-setting="${key}"${checked ? " checked" : ""}>
    <span class="switch-track" aria-hidden="true"></span>
  </label>`;
}

function shapeTypeButtonsHTML(currentType) {
  return `<div class="segmented segmented--grid3">${SHAPE_TYPES.map((shape) => (
    `<button type="button" data-shape-type="${shape.id}" aria-pressed="${shape.id === currentType}">${escapeHTML(shape.label)}</button>`
  )).join("")}</div>`;
}

function shapeFillSectionHTML(settings) {
  const closed = SHAPE_TYPES.find((shape) => shape.id === settings.type)?.closed;
  if (!closed) return "";

  let html = `<div class="panel-section">
    <h3 class="panel-section-title">Dolgu</h3>
    ${toggleFieldHTML("fill", "Dolguyu göster", Boolean(settings.fill))}`;

  if (settings.fill) {
    html += colorFieldHTML("fillColor", "Dolgu rengi", settings.fillColor);
    html += rangeFieldHTML("fillOpacity", {
      label: "Dolgu saydamlığı",
      min: 0.05,
      max: 1,
      step: 0.05,
      percent: true,
    }, settings.fillOpacity);
  }
  html += "</div>";
  return html;
}

function toolHint(tool) {
  if (tool === "pen") return "Sabit kalınlıkta düz çizgi çizer; basınç kullanılmaz.";
  if (tool === "fountain") {
    return isFreehandAvailable()
      ? "Stylus basıncına duyarlı, yumuşak çizgi. Fareyle sabit kalınlık kullanılır; geometri çizim bitince hesaplanır."
      : "Basınç kütüphanesi yüklenemedi; sabit kalınlıkta yumuşak çizgi kullanılıyor.";
  }
  if (tool === "dotted") return "Noktalar arası boşluk dünya birimindedir; yakınlaştırmayla ölçeklenir.";
  if (tool === "highlighter") return "Tek ve sürekli bir yol; üst üste geçiş saydamlığı artırmaz.";
  if (tool === "laser") return "Lazer çizimleri kalıcı değildir; kaydedilmez, eşitlenmez ve geri alınamaz.";
  if (tool === "eraser") return "Nesne tabanlı silgi. Yarıçap ekranda sabit kalır; bırakınca nesneler silinir.";
  if (tool === "lasso") {
    return "Seçim çizin veya bir nesneye dokunun. Seçilenleri sürükleyerek taşıyın. Shift ile seçime ekleyin, Ctrl/Cmd+A ile tümünü seçin.";
  }
  if (tool === "shapes") {
    if (state.toolSettings.shapes.type === "polygon") {
      return "Köşeleri yerleştirin. İlk köşeye veya çift tıklayarak kapatın. Enter bitirir, Backspace son köşeyi siler.";
    }
    return "Sürükleyerek şekil çizin. Shift eşit boyut ve 15° açı kısıtı uygular. Izgara oturtma yalnızca şekil köşelerine uygulanır.";
  }
  return "";
}

function toolPanelHTML(tool) {
  const settings = state.toolSettings[tool];
  const schema = TOOL_PANEL_SCHEMAS[tool] || [];
  const subtitle = TOOL_SHORTCUTS[tool] ? `Kısayol ${TOOL_SHORTCUTS[tool]}` : "Ayarlar";
  let html = panelHeadHTML(TOOL_LABELS[tool] || tool, subtitle);

  for (const field of schema) {
    if (field.type === "color") {
      html += colorFieldHTML(field.key, field.label, settings[field.key]);
    } else if (field.type === "range") {
      html += rangeFieldHTML(field.key, field, settings[field.key]);
    } else if (field.type === "toggle") {
      html += toggleFieldHTML(field.key, field.label, Boolean(settings[field.key]));
    } else if (field.type === "shapeTypes") {
      html += `<div class="panel-section">
        <h3 class="panel-section-title">${escapeHTML(field.label)}</h3>
        ${shapeTypeButtonsHTML(settings.type)}
      </div>`;
    } else if (field.type === "fill") {
      html += shapeFillSectionHTML(settings);
    }
  }

  const hint = toolHint(tool);
  if (hint) html += `<p class="field-hint">${escapeHTML(hint)}</p>`;
  return html;
}

function updateToolValueLabel(input) {
  const key = input.dataset.setting;
  const valueEl = panelEl.querySelector(`[data-value-for="${key}"]`);
  const tool = panelKind;
  if (!valueEl) return;
  if (input.type === "color") {
    valueEl.textContent = input.value;
  } else if (input.type === "range") {
    const schema = TOOL_PANEL_SCHEMAS[tool] || [];
    let field = schema.find((entry) => entry.key === key);
    if (!field) {
      if (key === "fillOpacity") field = { step: 0.05, percent: true };
    }
    if (field) valueEl.textContent = formatRangeValue(field, Number(input.value));
  }
}

function bindToolPanel(tool) {
  for (const input of panelEl.querySelectorAll("[data-setting]")) {
    const key = input.dataset.setting;
    const eventName = input.type === "checkbox" ? "change" : "input";

    input.addEventListener(eventName, () => {
      let value;
      if (input.type === "checkbox") value = input.checked;
      else if (input.type === "range") value = Number(input.value);
      else value = input.value;

      updateToolSetting(tool, key, value);
      updateToolValueLabel(input);

      // Dolgu açılıp kapanınca renk/saydamlık alanları görünür olur.
      if (tool === "shapes" && key === "fill") {
        renderPanel();
      }
    });
  }

  for (const button of panelEl.querySelectorAll("[data-shape-type]")) {
    button.addEventListener("click", () => {
      updateToolSetting("shapes", "type", button.dataset.shapeType);
      renderPanel();
    });
  }
}

/* --------------------------------------------------------------------------
   Izgara paneli
   -------------------------------------------------------------------------- */

function gridPanelHTML() {
  const grid = state.grid;
  return `${panelHeadHTML("Izgara", "Ayarlar")}
  ${toggleFieldHTML("enabled", "Izgarayı göster", grid.enabled)}
  ${rangeFieldHTML("size", { label: "Hücre boyutu", min: 8, max: 240, step: 1, unit: " birim" }, grid.size)}
  <div class="panel-section">
    <h3 class="panel-section-title">Izgara türü</h3>
    <div class="segmented">
      <button type="button" data-grid-type="square" aria-pressed="${grid.type === "square"}">Kare</button>
      <button type="button" data-grid-type="dots" aria-pressed="${grid.type === "dots"}">Nokta</button>
    </div>
  </div>
  <div class="panel-section">
    ${toggleFieldHTML("snap", "Izgaraya oturt", grid.snap)}
    <p class="field-hint">Oturtma yalnızca şekil köşelerine ve yerleştirme noktalarına uygulanır; serbest çizimler etkilenmez. Hücre boyutu sabit bir dünya birimidir; yakınlaştırma yalnızca görünümü ölçekler.</p>
  </div>`;
}

function bindGridPanel() {
  const enabledInput = panelEl.querySelector('[data-setting="enabled"]');
  if (enabledInput) {
    enabledInput.addEventListener("change", () => {
      updateGrid({ enabled: enabledInput.checked });
      updateToolbar();
    });
  }

  const sizeInput = panelEl.querySelector('[data-setting="size"]');
  if (sizeInput) {
    sizeInput.addEventListener("input", () => {
      updateGrid({ size: Number(sizeInput.value) });
      const valueEl = panelEl.querySelector('[data-value-for="size"]');
      if (valueEl) valueEl.textContent = `${sizeInput.value} birim`;
    });
  }

  const snapInput = panelEl.querySelector('[data-setting="snap"]');
  if (snapInput) {
    snapInput.addEventListener("change", () => {
      updateGrid({ snap: snapInput.checked });
    });
  }

  for (const button of panelEl.querySelectorAll("[data-grid-type]")) {
    button.addEventListener("click", () => {
      updateGrid({ type: button.dataset.gridType });
      renderPanel();
    });
  }
}

/* --------------------------------------------------------------------------
   Eşitleme paneli
   -------------------------------------------------------------------------- */

function syncTone(statusState) {
  if (statusState === "ok") return "ok";
  if (statusState === "error") return "error";
  if (statusState === "syncing") return "busy";
  return "";
}

function syncPanelHTML() {
  const status = getSyncStatus();
  const hasGist = Boolean(state.sync.gistId);
  const tone = syncTone(status.state);

  return `${panelHeadHTML("Senkronizasyon", "GitHub Gist")}

  <div class="panel-section">
    <h3 class="panel-section-title">GitHub erişimi</h3>
    <label class="field-label" for="sync-token">Kişisel erişim token'ı</label>
    <div class="input-group">
      <input class="text-input" id="sync-token" type="password" autocomplete="off" spellcheck="false"
             placeholder="ghp_…" value="${escapeHTML(state.sync.token)}">
      <button class="btn btn--ghost" id="sync-token-toggle" type="button" aria-label="Token'ı göster">Göster</button>
    </div>
    <p class="field-hint">Token yalnızca bu tarayıcının <code>localStorage</code> alanında saklanır; sunucuya veya bağlantı adresine gönderilmez. Yalnızca <code>gist</code> izni olan klasik bir token kullanın.</p>
    <div class="btn-row">
      <button class="btn" id="sync-create-token" type="button">Token Oluştur</button>
    </div>
  </div>

  <div class="panel-section">
    <h3 class="panel-section-title">Gist bağlantısı</h3>
    <label class="field-label" for="sync-gist">Gist kimliği</label>
    <input class="text-input" id="sync-gist" type="text" autocomplete="off" spellcheck="false"
           placeholder="Gist kimliği" value="${escapeHTML(state.sync.gistId)}">
    <p class="field-hint">İlk kayıtta özel bir Gist otomatik oluşturulur. Bağlantıyı başka bir cihaza <code>#gist=…</code> adresiyle taşıyabilirsiniz; token bu adrese asla eklenmez.</p>
    <div class="btn-row">
      <button class="btn" id="sync-copy-link" type="button" ${hasGist ? "" : "disabled"}>Bağlantıyı Kopyala</button>
      <button class="btn btn--danger" id="sync-remove-gist" type="button" ${hasGist ? "" : "disabled"}>Bağlantıyı Kaldır</button>
    </div>
  </div>

  <div class="panel-section">
    ${toggleFieldHTML("autoSync", "Otomatik eşitleme", state.sync.autoSync)}
    <div class="sync-status" data-tone="${tone}" id="sync-status" aria-live="polite">${escapeHTML(status.message)}</div>
    <div class="btn-row">
      <button class="btn btn--primary" id="sync-now" type="button">Şimdi Eşitle</button>
    </div>
  </div>`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    textarea.remove();
    return ok;
  }
}

function bindSyncPanel() {
  const tokenInput = panelEl.querySelector("#sync-token");
  const tokenToggle = panelEl.querySelector("#sync-token-toggle");
  const createToken = panelEl.querySelector("#sync-create-token");
  const gistInput = panelEl.querySelector("#sync-gist");
  const copyLink = panelEl.querySelector("#sync-copy-link");
  const removeGist = panelEl.querySelector("#sync-remove-gist");
  const autoSyncInput = panelEl.querySelector('[data-setting="autoSync"]');
  const syncButton = panelEl.querySelector("#sync-now");

  tokenInput?.addEventListener("change", () => {
    setSyncConfig({ token: tokenInput.value.trim() });
    showToast(state.sync.token ? "GitHub token'ı bu cihazda kaydedildi." : "Token kaldırıldı.");
  });

  tokenToggle?.addEventListener("click", () => {
    if (!tokenInput) return;
    const showing = tokenInput.type === "text";
    tokenInput.type = showing ? "password" : "text";
    tokenToggle.textContent = showing ? "Göster" : "Gizle";
    tokenToggle.setAttribute("aria-label", showing ? "Token'ı göster" : "Token'ı gizle");
  });

  createToken?.addEventListener("click", () => {
    window.open(getCreateTokenUrl(), "_blank", "noopener,noreferrer");
  });

  gistInput?.addEventListener("change", () => {
    const value = gistInput.value.trim();
    if (!value) {
      setSyncConfig({ gistId: "" });
      try {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      } catch {
        /* yoksay */
      }
      showToast("Gist bağlantısı kaldırıldı.");
      return;
    }
    if (!/^[A-Za-z0-9]{5,64}$/.test(value)) {
      showToast("Gist kimliği geçersiz görünüyor.", "error");
      return;
    }
    setSyncConfig({ gistId: value });
    showToast("Gist kimliği kaydedildi.");
  });

  copyLink?.addEventListener("click", async () => {
    const url = getShareUrl();
    if (!url) {
      showToast("Önce bir Gist oluşturun veya Gist kimliği girin.", "error");
      return;
    }
    const ok = await copyText(url);
    showToast(
      ok
        ? "Gist bağlantısı kopyalandı. Token bağlantıya dahil edilmedi."
        : "Bağlantı kopyalanamadı. Adres çubuğundaki bağlantıyı kullanabilirsiniz.",
      ok ? "success" : "error",
    );
  });

  removeGist?.addEventListener("click", () => {
    setSyncConfig({ gistId: "" });
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    } catch {
      /* yoksay */
    }
    showToast("Bu cihazdaki Gist bağlantısı kaldırıldı. Yerel çizim korunuyor.");
  });

  autoSyncInput?.addEventListener("change", () => {
    setSyncConfig({ autoSync: autoSyncInput.checked });
    showToast(autoSyncInput.checked ? "Otomatik eşitleme açıldı." : "Otomatik eşitleme kapatıldı.");
  });

  syncButton?.addEventListener("click", async () => {
    syncButton.disabled = true;
    syncButton.textContent = "Eşitleniyor…";
    try {
      const ok = await syncNow();
      const status = getSyncStatus();
      if (ok && (status.state === "ok" || status.state === "idle")) {
        showToast("Eşitleme tamamlandı.", "success");
      } else {
        showToast(status.message || "Eşitleme tamamlanamadı. Durumu kontrol edin.", "error");
      }
    } finally {
      syncButton.disabled = false;
      syncButton.textContent = "Şimdi Eşitle";
    }
  });
}

/* --------------------------------------------------------------------------
   Eşitleme durumu güncellemeleri
   -------------------------------------------------------------------------- */

function updateSyncStatusUI(status) {
  const dot = toolbarScrollEl?.querySelector(".sync-dot");
  if (dot) {
    const stateMap = {
      ok: "ok",
      error: "error",
      syncing: "syncing",
    };
    dot.dataset.state = stateMap[status.state] || "off";
    dot.title = status.message;
  }

  if (panelKind === "sync") {
    const statusEl = panelEl.querySelector("#sync-status");
    if (statusEl) {
      statusEl.textContent = status.message;
      statusEl.dataset.tone = syncTone(status.state);
    }
  }
}

function updateSyncFieldsUI() {
  if (panelKind !== "sync") return;
  const tokenInput = panelEl.querySelector("#sync-token");
  const gistInput = panelEl.querySelector("#sync-gist");
  const copyLink = panelEl.querySelector("#sync-copy-link");
  const removeGist = panelEl.querySelector("#sync-remove-gist");
  const autoSyncInput = panelEl.querySelector('[data-setting="autoSync"]');

  if (tokenInput && document.activeElement !== tokenInput) tokenInput.value = state.sync.token;
  if (gistInput && document.activeElement !== gistInput) gistInput.value = state.sync.gistId;
  if (copyLink) copyLink.disabled = !state.sync.gistId;
  if (removeGist) removeGist.disabled = !state.sync.gistId;
  if (autoSyncInput) autoSyncInput.checked = state.sync.autoSync;
}

/* --------------------------------------------------------------------------
   Olay bağlantıları
   -------------------------------------------------------------------------- */

function bindToolbarEvents() {
  toolbarEl.addEventListener("click", (event) => {
    const button = event.target.closest(".tool-btn");
    if (!button || button.disabled) return;
    const kind = button.dataset.kind;
    const id = button.dataset.id;

    if (kind === "tool") {
      closePanel();
      if (state.activeTool === id) {
        openPanel(id, button);
      } else {
        setActiveTool(id);
      }
      return;
    }

    if (kind === "grid") {
      if (!state.grid.enabled) {
        updateGrid({ enabled: true });
        openPanel("grid", button);
      } else if (panelKind === "grid") {
        updateGrid({ enabled: false });
        closePanel();
      } else {
        openPanel("grid", button);
      }
      return;
    }

    if (kind === "undo") {
      closePanel();
      undo();
      return;
    }
    if (kind === "redo") {
      closePanel();
      redo();
      return;
    }
    if (kind === "theme") {
      closePanel();
      toggleTheme();
      return;
    }
    if (kind === "sync") {
      if (panelKind === "sync") {
        closePanel();
      } else {
        openPanel("sync", button);
      }
      return;
    }
    if (kind === "finger") {
      closePanel();
      toggleFingerDrawing();
    }
  });
}

function bindGlobalUIEvents() {
  document.addEventListener("pointerdown", (event) => {
    if (!panelKind) return;
    if (panelEl.contains(event.target)) return;
    if (event.target.closest("#toolbar .tool-btn")) return;
    closePanel();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panelKind) {
      closePanel();
    }
  });

  window.addEventListener("resize", () => {
    updatePanelPosition();
    updateToolbarScrollHint();
  }, { passive: true });
  window.addEventListener("orientationchange", () => {
    window.setTimeout(() => {
      updatePanelPosition();
      updateToolbarScrollHint();
    }, 150);
  });
  toolbarScrollEl.addEventListener("scroll", () => {
    updatePanelPosition();
    updateToolbarScrollHint();
  }, { passive: true });
}

function bindStoreEvents() {
  on("tool-changed", () => {
    updateToolbar();
    revealActiveTool();
    updateToolbarScrollHint();
    if (panelKind && panelKind !== "grid" && panelKind !== "sync" && panelKind !== state.activeTool) {
      closePanel();
    }
  });

  on("grid-changed", () => {
    updateToolbar();
  });

  on("history-changed", updateToolbar);
  on("theme-changed", (theme) => {
    applyTheme(theme);
    updateToolbar();
  });

  on("sync-status", updateSyncStatusUI);
  on("sync-config-changed", () => {
    updateSyncFieldsUI();
  });

  on("finger-drawing-changed", (enabled) => {
    updateToolbar();
    showToast(
      enabled
        ? "Parmakla çizim açıldı. Tek parmak aktif aracı kullanır; iki parmakla kaydırıp yakınlaştırabilirsiniz."
        : "Parmakla çizim kapalı. Tek parmak tuvali kaydırır.",
      "info",
      4200,
    );
  });

  on("gist-loaded", ({ needsToken }) => {
    if (needsToken) {
      showToast("Gist bağlantısı alındı. Erişmek için GitHub token'ı girin.", "info", 5200);
      const syncButton = toolbarScrollEl.querySelector('[data-kind="sync"]');
      openPanel("sync", syncButton);
    } else {
      showToast("Gist bağlantısı alındı; eşitleme başlıyor.", "success");
    }
  });

  on("toast", ({ message, tone }) => showToast(message, tone));
}

/* --------------------------------------------------------------------------
   Başlangıç
   -------------------------------------------------------------------------- */

export function initUI() {
  toolbarEl = document.getElementById("toolbar");
  toolbarScrollEl = document.getElementById("toolbar-scroll");
  panelEl = document.getElementById("settings-panel");
  toastRegionEl = document.getElementById("toast-region");

  if (!toolbarEl || !toolbarScrollEl || !panelEl || !toastRegionEl) {
    throw new Error("Arayüz öğeleri bulunamadı.");
  }

  applyTheme(state.theme);
  buildToolbar();
  updateToolbar();
  updateSyncStatusUI(getSyncStatus());

  bindToolbarEvents();
  bindGlobalUIEvents();
  bindStoreEvents();
  updateToolbarScrollHint();

  // Dokunmatik kullanım ipucu (oturumda bir kez, kaba işaretçili cihazlarda).
  if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
    let hintSeen = false;
    try {
      hintSeen = window.sessionStorage.getItem("cizim.hint.touch") === "1";
      window.sessionStorage.setItem("cizim.hint.touch", "1");
    } catch {
      /* depolama kapalıysa ipucu yine gösterilebilir */
    }
    if (!hintSeen) {
      const hint = state.fingerDrawing
        ? "Tek parmak çizer; iki parmak kaydırır ve yakınlaştırır."
        : "Tuvali kaydırmak için bir parmak, yakınlaştırmak için iki parmak kullanın.";
      window.setTimeout(() => {
        showToast(hint, "info", 5200);
      }, 1200);
    }
  }

  return {
    closePanel,
    showToast,
  };
}

export function getOpenPanelKind() {
  return panelKind;
}
