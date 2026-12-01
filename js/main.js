/**
 * Uygulama giriş noktası.
 *
 * Başlatma sırası:
 *   1. localStorage durumunu yükle
 *   2. Arayüzü ve temayı hazırla
 *   3. Katmanlı tuvalleri boyutlandır
 *   4. Girdi olaylarını bağla
 *   5. Gist eşitlemesini başlat
 */

import { initStore, saveAllNow } from "./store.js";
import { initRenderer } from "./renderer.js";
import { initInput } from "./input.js";
import { initUI, showToast } from "./ui.js";
import { initSync } from "./sync.js";

function dismissLoading() {
  const loading = document.getElementById("app-loading");
  if (!loading) return;
  window.requestAnimationFrame(() => {
    loading.classList.add("is-hidden");
    window.setTimeout(() => loading.remove(), 320);
  });
}

function boot() {
  const { warnings } = initStore();

  const ui = initUI();
  const { overlayCanvas } = initRenderer();
  initInput(overlayCanvas);
  initSync();

  for (const warning of warnings) {
    showToast(warning, "error", 6000);
  }

  dismissLoading();

  // Sekme kapanırken / arka plana geçerken son değişiklikleri kaydet.
  window.addEventListener("beforeunload", () => saveAllNow());
  window.addEventListener("pagehide", () => saveAllNow());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) saveAllNow();
  });

  // Beklenmeyen çalışma zamanı hatalarını sessizce yutma; kullanıcıya bildir.
  window.addEventListener("error", (event) => {
    console.error("[cizim] Beklenmeyen hata", event.error || event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    console.error("[cizim] İşlenmeyen promise hatası", event.reason);
  });

  return ui;
}

try {
  boot();
} catch (error) {
  console.error("[cizim] Uygulama başlatılamadı", error);
  const loading = document.getElementById("app-loading");
  if (loading) {
    loading.classList.add("is-error");
    loading.querySelector(".app-loading__spinner")?.remove();
    const text = loading.querySelector(".app-loading__text");
    if (text) text.textContent = "Uygulama başlatılamadı. Sayfayı yenileyip tekrar deneyin.";
  }
  const region = document.getElementById("toast-region");
  if (region) {
    const message = document.createElement("div");
    message.className = "toast toast--error";
    message.textContent = "Uygulama başlatılamadı. Sayfayı yenileyip tekrar deneyin.";
    region.appendChild(message);
  }
}
