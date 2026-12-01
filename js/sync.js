/**
 * GitHub Gist ile isteğe bağlı iki yönlü eşitleme.
 *
 * - Token yalnızca localStorage'da tutulur; URL'ye asla eklenmez.
 * - Yalnızca çizim nesneleri eşitlenir.
 * - Yerel değişiklikler ~2,6 sn debounce edilir.
 * - Aynı anda tek eşitleme isteği çalışır; değişiklikler birleştirilir.
 * - Koşullu GET (ETag / If-None-Match) ile gereksiz indirme önlenir.
 * - Uzak değişiklikler kullanıcı çizim yaparken uygulanmaz.
 */

import {
  GIST_CREATE_TOKEN_URL,
  GIST_FILENAME,
} from "./config.js";
import {
  applyRemoteDocument,
  emit,
  getDocObject,
  on,
  setSyncConfig,
  state,
} from "./store.js";
import { formatClock, hashString } from "./utils.js";

const API_BASE = "https://api.github.com";
const PUSH_DEBOUNCE = 2600;
const POLL_INTERVAL = 20000;
const REQUEST_TIMEOUT = 20000;
const MAX_CONSECUTIVE_RETRIES = 4;

let initialized = false;
let pushTimer = 0;
let pollTimer = 0;
let saving = false;
let pulling = false;
let pendingPush = false;
let pendingPull = false;
let pendingRemote = null;
let etag = null;
let lastPushedHash = null;
let lastRemoteHash = null;
let localDirtySinceLoad = false;
let retryCount = 0;
let retrySuspended = false;
let retryNotBefore = 0;
let lastSyncAt = 0;
let lastStatus = {
  state: "off",
  message: "Senkronizasyon kapalı. GitHub token'ı ve Gist bağlantısı gerekir.",
  at: 0,
};

/* --------------------------------------------------------------------------
   Durum
   -------------------------------------------------------------------------- */

function setStatus(statusState, message) {
  lastStatus = {
    state: statusState,
    message,
    at: Date.now(),
  };
  emit("sync-status", lastStatus);
}

export function getSyncStatus() {
  return lastStatus;
}

export function hasSyncCredentials() {
  return Boolean(state.sync.token);
}

export function getShareUrl() {
  if (!state.sync.gistId) return "";
  const base = `${window.location.origin}${window.location.pathname}${window.location.search}`;
  return `${base}#gist=${encodeURIComponent(state.sync.gistId)}`;
}

export function getCreateTokenUrl() {
  return GIST_CREATE_TOKEN_URL;
}

function updateHash(gistId) {
  if (!gistId) return;
  const nextHash = `#gist=${encodeURIComponent(gistId)}`;
  if (window.location.hash === nextHash) return;
  try {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${nextHash}`);
  } catch {
    /* history kullanılamıyorsa sessiz geç */
  }
}

function readGistFromHash() {
  try {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const gist = (params.get("gist") || "").trim();
    if (/^[A-Za-z0-9]{5,64}$/.test(gist)) return gist;
  } catch {
    /* geçersiz hash */
  }
  return "";
}

/* --------------------------------------------------------------------------
   HTTP yardımcıları
   -------------------------------------------------------------------------- */

function authHeaders(extra = {}) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    Authorization: `Bearer ${state.sync.token}`,
    ...extra,
  };
}

async function apiFetch(path, options = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    return await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: authHeaders(options.headers),
      cache: "no-store",
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timeout);
  }
}

function statusMessageForError(status, fallback) {
  if (status === 401) {
    return "GitHub token'ı geçersiz veya süresi dolmuş. Yeni bir token girin.";
  }
  if (status === 403) {
    return "GitHub isteği reddedildi (403). Token'ın yalnızca 'gist' iznine sahip olduğundan emin olun.";
  }
  if (status === 404) {
    return "Gist bulunamadı (404). Gist bağlantısını kontrol edin.";
  }
  if (status === 422) {
    return "GitHub isteği geçersiz (422). Gist dosyası oluşturulamadı.";
  }
  if (status === 429) {
    return "GitHub istek sınırı aşıldı (429). Bir süre sonra yeniden denenecek.";
  }
  return fallback || `GitHub isteği başarısız oldu (${status}).`;
}

function isRetryableStatus(status) {
  return status === 403 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function scheduleRetry(status, retryAfterHeader) {
  retryCount += 1;
  const retryAfter = Number(retryAfterHeader);
  const backoff = Math.min(6000 * 2 ** Math.max(0, retryCount - 1), 90000);
  const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;

  if (retryCount > MAX_CONSECUTIVE_RETRIES) {
    retrySuspended = true;
    retryNotBefore = Date.now() + 120000;
    setStatus(
      "error",
      "Çok sayıda eşitleme hatası oluştu. Otomatik denemeler duraklatıldı; 'Şimdi Eşitle' ile yeniden deneyin.",
    );
    return;
  }

  retryNotBefore = Date.now() + wait;
  let base = statusMessageForError(status);
  if (status === 429) base = "GitHub istek sınırı aşıldı (429).";
  if (status === 403) base = "GitHub isteği reddedildi (403).";
  setStatus("error", `${base} ${Math.ceil(wait / 1000)} saniye sonra yeniden denenecek.`);
}

function resetRetries() {
  retryCount = 0;
  retrySuspended = false;
  retryNotBefore = 0;
}

function canAttemptNow() {
  return !retrySuspended && Date.now() >= retryNotBefore;
}

/* --------------------------------------------------------------------------
   Push (oluştur / güncelle)
   -------------------------------------------------------------------------- */

function schedulePush(delay = PUSH_DEBOUNCE) {
  if (!state.sync.token) return;
  if (!state.sync.autoSync) return;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    pushTimer = 0;
    void pushNow(false);
  }, delay);
}

function cancelScheduledPush() {
  window.clearTimeout(pushTimer);
  pushTimer = 0;
}

async function pushNow(manual = false) {
  if (!state.sync.token) {
    if (manual) setStatus("error", "Önce bir GitHub token'ı girin.");
    return false;
  }
  if (!state.sync.autoSync && !manual) return false;
  if (saving || pulling) {
    pendingPush = true;
    return false;
  }
  if (!canAttemptNow() && !manual) {
    pendingPush = true;
    return false;
  }
  if (manual) {
    resetRetries();
  }

  saving = true;
  pendingPush = false;
  const isCreate = !state.sync.gistId;

  try {
    const doc = getDocObject();
    const content = JSON.stringify(doc);
    const contentHash = hashString(content);

    if (!isCreate && contentHash === lastPushedHash) {
      setStatus("ok", lastSyncAt ? `Eşitlendi · ${formatClock(lastSyncAt)}` : "Değişiklik yok.");
      saving = false;
      return true;
    }

    setStatus("syncing", isCreate ? "Gist oluşturuluyor…" : "Değişiklikler gönderiliyor…");

    let response;
    if (isCreate) {
      response = await apiFetch("/gists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: "Cizim — sonsuz tuval",
          public: false,
          files: {
            [GIST_FILENAME]: { content },
          },
        }),
      });
    } else {
      response = await apiFetch(`/gists/${encodeURIComponent(state.sync.gistId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: {
            [GIST_FILENAME]: { content },
          },
        }),
      });
    }

    if (!response.ok) {
      const responseEtag = response.headers.get("etag");
      if (response.status === 304) {
        setStatus("ok", "Değişiklik yok.");
        saving = false;
        return true;
      }
      if (isRetryableStatus(response.status)) {
        pendingPush = true;
        scheduleRetry(response.status, response.headers.get("retry-after"));
      } else {
        setStatus("error", statusMessageForError(response.status));
      }
      // Token/gist hatalarında otomatik denemeyi durdur; kullanıcı düzeltebilir.
      if (response.status === 401 || response.status === 404 || response.status === 422) {
        retrySuspended = true;
      }
      if (responseEtag) etag = responseEtag;
      saving = false;
      return false;
    }

    const data = await response.json().catch(() => null);
    if (isCreate) {
      const gistId = data?.id;
      if (!gistId) {
        setStatus("error", "Gist oluşturuldu ancak kimlik alınamadı.");
        saving = false;
        return false;
      }
      setSyncConfig({ gistId });
      updateHash(gistId);
      setStatus("ok", "Özel Gist oluşturuldu ve bağlantı hazır.");
    }

    etag = response.headers.get("etag") || etag;
    lastPushedHash = contentHash;
    lastRemoteHash = contentHash;
    lastSyncAt = Date.now();
    retryCount = 0;
    retrySuspended = false;
    retryNotBefore = 0;

    const stillDirty = state.docUpdatedAt > doc.updatedAt;
    localDirtySinceLoad = stillDirty;
    if (stillDirty) {
      pendingPush = true;
    }
    setStatus(
      "ok",
      stillDirty
        ? "Gönderildi; yeni değişiklikler sırada."
        : `Eşitlendi · ${formatClock(lastSyncAt)}`,
    );

    if (isCreate) {
      // Yeni gist oluşturulduğunda uzak taramayı da başlat.
      schedulePoll(1200);
    }
    return true;
  } catch (error) {
    if (error?.name === "AbortError") {
      retryNotBefore = Date.now() + 8000;
      setStatus("error", "GitHub isteği zaman aşımına uğradı. Yeniden denenecek.");
    } else if (!navigator.onLine) {
      retryNotBefore = Date.now() + 10000;
      setStatus("error", "Çevrimdışısınız. Bağlantı gelince yeniden denenecek.");
    } else {
      retryNotBefore = Date.now() + 10000;
      setStatus("error", "Ağ hatası. İnternet bağlantınızı kontrol edin.");
    }
    pendingPush = true;
    return false;
  } finally {
    saving = false;
    if (pendingPush && state.sync.autoSync && !retrySuspended) {
      const wait = Math.max(900, retryNotBefore - Date.now() + 150);
      window.setTimeout(() => {
        pendingPush = false;
        void pushNow(false);
      }, wait);
    }
    if (pendingPull && state.sync.autoSync && !retrySuspended) {
      const wait = Math.max(900, retryNotBefore - Date.now() + 150);
      pendingPull = false;
      window.setTimeout(() => void pullNow(false), wait);
    }
  }
}

/* --------------------------------------------------------------------------
   Pull (koşullu GET)
   -------------------------------------------------------------------------- */

/**
 * Kesilmiş Gist dosyasını raw_url üzerinden indirir. Bazı ortamlarda
 * Authorization başlığı CORS nedeniyle reddedilebildiği için ikinci bir
 * kimliksiz deneme yapılır (özel Gist raw adresleri erişim belirteci içerir).
 */
async function fetchRawGistContent(rawUrl) {
  const timeoutController = new AbortController();
  const timeout = window.setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT);
  try {
    let response = null;
    try {
      response = await fetch(rawUrl, {
        headers: {
          Authorization: `Bearer ${state.sync.token}`,
          Accept: "application/vnd.github.raw+json",
        },
        cache: "no-store",
        signal: timeoutController.signal,
      });
    } catch {
      response = null;
    }

    if (!response || !response.ok) {
      response = await fetch(rawUrl, {
        headers: { Accept: "application/vnd.github.raw+json" },
        cache: "no-store",
        signal: timeoutController.signal,
      });
    }
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

function schedulePoll(delay = POLL_INTERVAL) {
  window.clearTimeout(pollTimer);
  pollTimer = 0;
  if (!state.sync.autoSync || !state.sync.token || !state.sync.gistId) return;
  pollTimer = window.setTimeout(async () => {
    pollTimer = 0;
    await pullNow(false);
    schedulePoll(POLL_INTERVAL);
  }, delay);
}

async function pullNow(options = {}) {
  const manual = Boolean(options.manual);
  if (!state.sync.token) {
    if (manual) setStatus("error", "Önce bir GitHub token'ı girin.");
    return false;
  }
  if (!state.sync.gistId) {
    if (manual) setStatus("error", "Önce bir Gist oluşturun veya Gist kimliği girin.");
    return false;
  }
  if (!state.sync.autoSync && !manual) return false;

  // Aynı anda tek eşitleme isteği.
  if (pulling || saving) {
    pendingPull = true;
    return false;
  }
  if (!canAttemptNow() && !manual) {
    pendingPull = true;
    return false;
  }
  if (manual) resetRetries();

  // Yerel değişiklik gönderilmeyi bekliyorsa önce onu gönder.
  if (localDirtySinceLoad && state.sync.autoSync && !saving) {
    schedulePush(400);
    if (!manual) return false;
  }

  pulling = true;
  try {
    const headers = {};
    if (etag) headers["If-None-Match"] = etag;

    const response = await apiFetch(`/gists/${encodeURIComponent(state.sync.gistId)}`, {
      method: "GET",
      headers,
    });

    if (response.status === 304) {
      lastSyncAt = Date.now();
      setStatus("ok", `Eşitlendi · ${formatClock(lastSyncAt)}`);
      return true;
    }

    if (!response.ok) {
      if (isRetryableStatus(response.status)) {
        scheduleRetry(response.status, response.headers.get("retry-after"));
      } else {
        setStatus("error", statusMessageForError(response.status));
      }
      if (response.status === 401 || response.status === 404) {
        retrySuspended = true;
      }
      return false;
    }

    const newEtag = response.headers.get("etag");
    if (newEtag) etag = newEtag;

    const gist = await response.json().catch(() => null);
    if (!gist) {
      setStatus("error", "GitHub yanıtı okunamadı.");
      return false;
    }

    const file = gist.files?.[GIST_FILENAME];
    if (!file) {
      setStatus(
        "idle",
        "Gist içinde cizim.json bulunamadı. Yerel çizim ilk kayıtta oluşturulacak.",
      );
      lastSyncAt = Date.now();
      return true;
    }

    let raw = "";
    if (file.truncated || !file.content) {
      if (!file.raw_url) {
        setStatus("error", "Gist dosyası kesildi ancak ham bağlantı bulunamadı.");
        return false;
      }
      raw = await fetchRawGistContent(file.raw_url);
      if (raw === null) {
        setStatus("error", "Kesilmiş Gist dosyası indirilemedi.");
        return false;
      }
    } else {
      raw = file.content;
    }

    const remoteHash = hashString(raw);
    if (remoteHash === lastRemoteHash && !manual) {
      lastSyncAt = Date.now();
      setStatus("ok", `Eşitlendi · ${formatClock(lastSyncAt)}`);
      return true;
    }

    let remoteDoc;
    try {
      remoteDoc = JSON.parse(raw);
    } catch {
      setStatus("error", "Uzak dosya geçersiz JSON içeriyor; değişiklikler uygulanmadı.");
      return false;
    }

    const remoteObjects = Array.isArray(remoteDoc?.objects)
      ? remoteDoc.objects
      : Array.isArray(remoteDoc)
        ? remoteDoc
        : null;

    if (!remoteObjects) {
      setStatus("error", "Uzak dosya beklenen çizim biçiminde değil; değişiklikler uygulanmadı.");
      return false;
    }

    const remoteUpdatedAt = Number(remoteDoc?.updatedAt) || 0;
    lastRemoteHash = remoteHash;
    lastSyncAt = Date.now();

    // Yerel değişiklikler varsa uzak kopya yereli ezmez; yerel gönderilir.
    if (localDirtySinceLoad) {
      schedulePush(1200);
      setStatus("idle", "Yerel değişiklikler öncelikli; gönderim sırada.");
      return true;
    }

    // Yerel belge daha yeniyse (örneğin önceki oturumdan kalan yerel çizim)
    // uzak kopya uygulanmaz; last-write-wins gereği yerel gönderilir.
    if (state.docUpdatedAt > remoteUpdatedAt + 1500 && state.objects.length > 0) {
      schedulePush(1200);
      setStatus("idle", "Yerel çizim daha yeni; uzak kopyaya gönderilecek.");
      return true;
    }

    const apply = () => {
      // Bekleme sırasında yerel değişiklik olduysa uzak kopya uygulanmaz.
      if (localDirtySinceLoad) {
        pendingRemote = null;
        schedulePush(600);
        setStatus("idle", "Yerel değişiklikler öncelikli; uzak kopya uygulanmadı.");
        return;
      }
      const result = applyRemoteDocument(remoteObjects, remoteUpdatedAt);
      if (result.reason === "invalid") {
        setStatus("error", "Uzak çizim doğrulanamadı; değişiklikler uygulanmadı.");
        return;
      }
      localDirtySinceLoad = false;
      // Yerel içerik artık uzak içerikle aynı; gereksiz PATCH'i önle.
      lastPushedHash = remoteHash;
      lastSyncAt = Date.now();
      setStatus(
        "ok",
        result.applied
          ? `Uzak değişiklikler alındı (${result.changed} nesne) · ${formatClock(lastSyncAt)}`
          : `Eşitlendi · ${formatClock(lastSyncAt)}`,
      );
    };

    if (state.pointerActive) {
      // Aktif çizim/pan bitene kadar uygulamayı ertele.
      pendingRemote = { apply };
      setStatus("idle", "Uzak değişiklikler çizim bitince uygulanacak.");
      return true;
    }

    apply();
    return true;
  } catch (error) {
    if (error?.name === "AbortError") {
      retryNotBefore = Date.now() + 8000;
      setStatus("error", "Gist isteği zaman aşımına uğradı.");
    } else if (!navigator.onLine) {
      retryNotBefore = Date.now() + 10000;
      setStatus("error", "Çevrimdışısınız. Bağlantı gelince eşitlenecek.");
    } else {
      retryNotBefore = Date.now() + 12000;
      setStatus("error", "Eşitleme sırasında ağ hatası oluştu.");
    }
    return false;
  } finally {
    pulling = false;
    if (pendingPull && state.sync.autoSync && !retrySuspended) {
      pendingPull = false;
      window.setTimeout(() => void pullNow(false), 2500);
    }
    if (pendingPush && state.sync.autoSync && !retrySuspended) {
      const wait = Math.max(900, retryNotBefore - Date.now() + 150);
      pendingPush = false;
      window.setTimeout(() => void pushNow(false), wait);
    }
  }
}

/* --------------------------------------------------------------------------
   Genel API
   -------------------------------------------------------------------------- */

export async function syncNow() {
  if (!state.sync.token) {
    setStatus("error", "Önce bir GitHub token'ı girin.");
    return false;
  }
  cancelScheduledPush();
  resetRetries();
  if (!state.sync.gistId) {
    return pushNow(true);
  }

  // Yerel değişiklik yoksa önce uzak kopyayı oku: daha yeni bir Gist
  // sürümünün gereksiz yere yerelle ezilmesini önler.
  if (localDirtySinceLoad) {
    const pushed = await pushNow(true);
    await pullNow({ manual: true });
    return pushed;
  }

  const pulled = await pullNow({ manual: true });
  return pulled;
}

export function notifyLocalChange() {
  localDirtySinceLoad = true;
  if (!state.sync.token) {
    if (lastStatus.state === "off") return;
    setStatus("off", "Senkronizasyon kapalı. GitHub token'ı ve Gist bağlantısı gerekir.");
    return;
  }
  if (state.sync.autoSync) {
    schedulePush(PUSH_DEBOUNCE);
  }
}

function flushDeferredWork() {
  if (state.pointerActive) return;
  if (pendingRemote) {
    const task = pendingRemote;
    pendingRemote = null;
    if (localDirtySinceLoad) {
      // Kullanıcı bekleme sırasında çizim yaptıysa yerel kopya kazanır.
      schedulePush(600);
    } else {
      task.apply();
    }
  }
  if (pendingPull) {
    pendingPull = false;
    void pullNow(false);
  }
  if (pendingPush && state.sync.autoSync) {
    pendingPush = false;
    schedulePush(600);
  }
}

function restartPolling(delay = 1500) {
  schedulePoll(delay);
}

export function initSync() {
  if (initialized) return;
  initialized = true;

  // URL hash'inden Gist kimliği (token asla URL'de değildir).
  const hashGist = readGistFromHash();
  if (hashGist && hashGist !== state.sync.gistId) {
    setSyncConfig({ gistId: hashGist });
    emit("gist-loaded", { gistId: hashGist, needsToken: !state.sync.token });
  } else if (state.sync.gistId) {
    updateHash(state.sync.gistId);
  }

  on("doc-changed", ({ source }) => {
    if (source === "remote" || source === "sync") return;
    notifyLocalChange();
  });

  on("interaction-change", ({ active }) => {
    if (!active) flushDeferredWork();
  });

  on("sync-config-changed", () => {
    resetRetries();
    etag = null;
    lastPushedHash = null;
    lastRemoteHash = null;
    pendingRemote = null;
    pendingPull = false;
    cancelScheduledPush();
    window.clearTimeout(pollTimer);
    pollTimer = 0;

    if (!state.sync.token) {
      setStatus("off", "Senkronizasyon kapalı. GitHub token'ı gerekir.");
      window.clearTimeout(pollTimer);
      return;
    }

    if (state.sync.gistId) {
      updateHash(state.sync.gistId);
      if (state.sync.autoSync) {
        restartPolling(1000);
      } else {
        setStatus("idle", "Otomatik eşitleme kapalı. 'Şimdi Eşitle' ile deneyin.");
      }
    } else {
      setStatus("idle", "İlk kayıtta yeni bir özel Gist oluşturulacak.");
    }

    // Yerel değişiklikler yapılandırma değişikliği sırasında kaybolmasın.
    // Gist bağlantısı kaldırıldıysa otomatik olarak yeni Gist oluşturma.
    if (localDirtySinceLoad && state.sync.gistId && state.sync.autoSync && !saving) {
      schedulePush(900);
    }
  });

  on("remote-applied", ({ changed }) => {
    lastSyncAt = Date.now();
    setStatus("ok", `Uzak değişiklikler uygulandı (${changed} nesne) · ${formatClock(lastSyncAt)}`);
  });

  window.addEventListener("online", () => {
    resetRetries();
    setStatus("idle", "Bağlantı geri geldi; eşitleme yeniden başlıyor.");
    if (state.sync.token && state.sync.gistId) restartPolling(700);
    if (localDirtySinceLoad) schedulePush(900);
  });

  window.addEventListener("offline", () => {
    setStatus("error", "Çevrimdışısınız. Yerel çalışma devam ediyor.");
    window.clearTimeout(pollTimer);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      window.clearTimeout(pollTimer);
    } else if (state.sync.token && state.sync.gistId && state.sync.autoSync) {
      restartPolling(600);
    }
  });

  if (!state.sync.token) {
    setStatus(
      "off",
      state.sync.gistId
        ? "Gist bağlantısı alındı. Erişim için bir GitHub token'ı girin."
        : "Senkronizasyon kapalı. GitHub token'ı ve Gist bağlantısı gerekir.",
    );
    return;
  }

  if (state.sync.gistId && state.sync.autoSync) {
    setStatus("idle", "Gist bağlantısı hazır; eşitleniyor…");
    restartPolling(900);
  } else if (state.sync.gistId) {
    setStatus("idle", "Otomatik eşitleme kapalı. 'Şimdi Eşitle' ile deneyin.");
  } else {
    setStatus(
      "idle",
      "Senkronizasyon hazır. İlk kayıtta yeni bir özel Gist oluşturulacak.",
    );
  }
}
