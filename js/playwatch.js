// js/playwatch.js

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode") || "default";
const videoId = params.get("id");

const videoEl = document.getElementById("video");
const audioEl = document.getElementById("audio");
const loadingEl = document.getElementById("loading");
const errorEl = document.getElementById("error-message");

// ── UI要素 ──
const container     = document.getElementById("player-container");
const playPauseBtn  = document.getElementById("play-pause-btn");
const bigPlayBtn    = document.getElementById("big-play-btn");
const volumeBtn     = document.getElementById("volume-btn");
const volumeSlider  = document.getElementById("volume-slider");
const timeDisplay   = document.getElementById("time-display");
const progressCtn   = document.getElementById("progress-container");
const playedBar     = document.getElementById("played-bar");
const loadedBar     = document.getElementById("loaded-bar");
const thumbEl       = document.getElementById("thumb");
const settingsBtn   = document.getElementById("settings-btn");
const settingsMenu  = document.getElementById("settings-menu");
const speedMenu     = document.getElementById("speed-menu");
const subtitleMenu  = document.getElementById("subtitle-menu");
const subtitleBtn   = document.getElementById("subtitle-btn");
const subtitleList  = document.getElementById("subtitle-list");
const translateList = document.getElementById("translate-list");
const subtitleOverlay = document.getElementById("subtitle-overlay");
const bufferSpinner = document.getElementById("buffer-spinner");
const fullscreenBtn = document.getElementById("fullscreen-btn");
const pipBtn        = document.getElementById("pip-btn");
const downloadBtn   = document.getElementById("download-btn");
// ★追加：画質メニュー関連
const qualityMenu    = document.getElementById("quality-menu");
const qualityCurrent = document.getElementById("quality-current");

// ==================== ストリームURL変換 ====================
function transformStreamUrl(url) {
  if (!url || typeof url !== 'string') return url;
  try {
    const u = new URL(url);
    const issuer = u.searchParams.get('issuer');
    if (!issuer) return url;
    u.searchParams.delete('issuer');
    const newHost = issuer.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return `https://${newHost}${u.pathname}${u.search}`;
  } catch (e) {
    console.warn('transformStreamUrl failed:', url, e);
    return url;
  }
}

// ==================== トースト表示 ====================
let toastTimer = null;
function showModeToast(message) {
  let toast = document.getElementById("mode-toast");
  if (toast) { toast.remove(); if (toastTimer) clearTimeout(toastTimer); }
  toast = document.createElement("div");
  toast.id = "mode-toast";
  toast.className = "mode-toast";
  toast.innerHTML = `<span class="mode-toast-icon">🔄</span><span class="mode-toast-text">${message}</span>`;
  document.body.appendChild(toast);
  requestAnimationFrame(() => requestAnimationFrame(() => toast.classList.add("show")));
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => { if (toast.parentNode) toast.remove(); }, 400);
  }, 4000);
}

// ==================== 画質設定 ★追加 ====================
const QUALITY_STORAGE_KEY = 'ktube_preferred_quality';
let _preferredQuality = 'auto';
try {
  _preferredQuality = localStorage.getItem(QUALITY_STORAGE_KEY) || 'auto';
} catch (e) {}
let _lastUsedQuality = null;
// ★追加：即時反映用に最後に取得したストリームデータを保持
let _lastStreamData = null;
// ★追加：API から取得した利用可能な画質ラベルの一覧
let _availableQualities = [];

function getPreferredQuality() {
  return _preferredQuality || 'auto';
}
function setPreferredQuality(q) {
  _preferredQuality = q || 'auto';
  try { localStorage.setItem(QUALITY_STORAGE_KEY, _preferredQuality); } catch (e) {}
}

// v6 の quality 文字列を "720p" 形式に揃える
function normalizeQualityLabel(q) {
  if (!q) return undefined;
  const s = String(q).toLowerCase();
  const m = s.match(/(\d{3,4})/);
  return m ? `${m[1]}p` : undefined;
}

function updateQualityCurrentLabel() {
  if (!qualityCurrent) return;
  const pref = getPreferredQuality();
  if (pref === 'auto') {
    qualityCurrent.textContent = _lastUsedQuality ? `自動（${_lastUsedQuality}）` : '自動';
  } else {
    qualityCurrent.textContent = pref;
  }
}

// ★追加：adaptiveFormats から利用可能な画質ラベルを抽出（重複除去・降順）
function extractAvailableQualities(data) {
  const set = new Set();
  for (const f of (data?.adaptiveFormats || [])) {
    if (!f.type?.includes('video/')) continue;
    if (f.qualityLabel) set.add(f.qualityLabel);
  }
  return [...set].sort((a, b) => {
    const na = parseInt(a, 10) || 0;
    const nb = parseInt(b, 10) || 0;
    return nb - na;
  });
}

// ★追加：画質メニューを動的に再構築
function rebuildQualityMenu() {
  if (!qualityMenu) return;

  // 既存の動的項目を削除（data-quality を持つものだけ）
  qualityMenu.querySelectorAll('[data-quality]').forEach(el => el.remove());

  // 「自動」は常に先頭
  const autoItem = document.createElement('div');
  autoItem.className = 'settings-item';
  autoItem.dataset.quality = 'auto';
  autoItem.textContent = '自動';
  qualityMenu.appendChild(autoItem);

  // API から取得した画質を並べる
  for (const q of _availableQualities) {
    const div = document.createElement('div');
    div.className = 'settings-item';
    div.dataset.quality = q;
    div.textContent = q;
    qualityMenu.appendChild(div);
  }

  renderQualityMenu();
}

// ==================== フォールバック順序 ====================
const FALLBACK_CHAINS = {
  "api1-high":      ["api1-original1", "api1-original2"], 
  "api1-prog":      ["api1-original2", "api1-original1"],
  "official":       ["api1-original2", "api1-original1"],
  "api1-original2": ["api1-original1"],
  "api1-original1": ["api1-original2"],
  "api2-original1": ["api2-original2", "api1-original2", "api1-original1"],
  "api2-original2": ["api2-original1", "api1-original2", "api1-original1"],
};
const API1_LOOP = ["api1-original2", "api1-original1"];

function buildAttemptOrder(startMode) {
  const chain = FALLBACK_CHAINS[startMode];
  if (!chain) return [startMode];
  const order = [startMode, ...chain];
  const lastTwo = order.slice(-2);
  const endsWithApi1Loop =
    lastTwo.length === 2 &&
    API1_LOOP.includes(lastTwo[0]) &&
    API1_LOOP.includes(lastTwo[1]) &&
    lastTwo[0] !== lastTwo[1];
  if (!endsWithApi1Loop) order.push(...API1_LOOP);
  return order;
}

const MODE_LABELS = {
  "official":       "公式プレイヤー",
  "api1-original1": "API1・オリジナル1（高画質）",
  "api1-original2": "API1・オリジナル2（音声込み）",
  "api1-high":      "API1・高画質",  
  "api1-prog":      "API1・プログラム",
  "api2-original1": "API2・オリジナル1（高画質）",
  "api2-original2": "API2・オリジナル2（音声込み）",
  "default":        "デフォルト",
  "360":            "360p",
};
function modeLabel(m) { return MODE_LABELS[m] || m; }

// ==================== API.json キャッシュ ====================
let _apiListCache = null;

// v5 は api1-original2 専用（/api/extract 形式）、v6 は api1-original1 専用（/api/stream 形式）
const V5_BASE = "https://k-tube-api-v5.opik.net";
const V6_BASE = "https://k-tube-api-v6.opik.net";
// v5 を直接叩く（プロキシを外した検証用）。CORS 非対応なら V5_PROXY に戻す
const V5_ENDPOINT = `${V5_BASE}/api/extract`;
// const V5_PROXY = "/api/opik-proxy/api/extract"; // ← 戻すとき用に残しておく

// 既存API（/video?v= 形式）用のリスト（API.json 由来）
async function getLegacyApiList() {
  if (_apiListCache) return _apiListCache;
  try {
    const cached = sessionStorage.getItem('ktube_api_list');
    if (cached) {
      _apiListCache = JSON.parse(cached);
      return _apiListCache;
    }
  } catch (e) {}
  try {
    const res = await fetch('/API.json');
    if (!res.ok) throw new Error('API.json の読み込みに失敗');
    const list = await res.json();
    _apiListCache = Array.isArray(list) ? list : [];
    try { sessionStorage.setItem('ktube_api_list', JSON.stringify(_apiListCache)); } catch (e) {}
    return _apiListCache;
  } catch (err) {
    return ["https://splendid-jelly-e731bd.netlify.app/.netlify/functions"];
  }
}

// ==================== APIレスポンス → 既存形式へ正規化 ====================
function normalizeExtractResponse(data, baseUrl) {
  if (data && (data.formatStreams || data.adaptiveFormats)) return data;

  // ── {best:{videoUrl,audioUrl}, videos:[...], audios:[...]} 形式（v6） ──
  if (data && data.best && (data.best.videoUrl || data.best.audioUrl)) {
    const adaptiveFormats = [];
    const seen = new Set();

    // ★修正：videos[] を先に処理（qualityLabel 付きで登録）
    // best.videoUrl が videos[] の 1080p と同じ URL の場合、先に seen に入れると
    // videos[] 側が重複スキップされて 1080p が消えるのを防ぐ
    for (const v of (data.videos || [])) {
      if (v?.url && !seen.has(v.url)) {
        seen.add(v.url);
        adaptiveFormats.push({
          url: v.url,
          type: `video/${v.format || 'webm'}`,
          qualityLabel: normalizeQualityLabel(v.quality),
        });
      }
    }

    // ★修正：best.videoUrl が videos[] に含まれていなければ追加（qualityLabel なし）
    if (data.best.videoUrl && !seen.has(data.best.videoUrl)) {
      adaptiveFormats.push({
        url: data.best.videoUrl,
        type: 'video/webm',
      });
      seen.add(data.best.videoUrl);
    }

    // audios[] を先に処理
    for (const a of (data.audios || [])) {
      if (a?.url && !seen.has(a.url)) {
        seen.add(a.url);
        adaptiveFormats.push({
          url: a.url,
          type: `audio/${a.format || 'mp4'}`,
        });
      }
    }

    // best.audioUrl が audios[] に含まれていなければ追加
    if (data.best.audioUrl && !seen.has(data.best.audioUrl)) {
      adaptiveFormats.push({
        url: data.best.audioUrl,
        type: 'audio/mp4',
      });
      seen.add(data.best.audioUrl);
    }

    return {
      ...data,
      formatStreams: [],
      adaptiveFormats,
      _normalizedFrom: baseUrl,
    };
  }

  // ── 既存の links 形式: {platform, links:[{text, href}]}（v5） ──
  const links = Array.isArray(data?.links) ? data.links : [];
  const formatStreams = [];
  const adaptiveFormats = [];

  for (const l of links) {
    const href = l?.href;
    if (!href) continue;
    const text = (l.text || "").toLowerCase();

    const isAudio = /audio|音声|m4a|mp3/.test(text) || /mime=audio/.test(href);
    const qMatch = (l.text || "").match(/(\d{3,4})\s*[pP]/);
    const qualityLabel = qMatch ? `${qMatch[1]}p` : undefined;

    const fmt = {
      url: href,
      type: isAudio ? "audio/mp4" : "video/mp4",
      qualityLabel: isAudio ? undefined : qualityLabel,
    };

    if (isAudio) {
      adaptiveFormats.push(fmt);
    } else {
      formatStreams.push(fmt);
      adaptiveFormats.push(fmt);
    }
  }

  return {
    ...data,
    formatStreams,
    adaptiveFormats,
    _normalizedFrom: baseUrl,
  };
}

// ==================== v6 専用フェッチ（/api/stream?videoId= 形式） ====================
async function fetchV6(videoId) {
  const url = `${V6_BASE}/api/stream?videoId=${encodeURIComponent(videoId)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.error) throw new Error(`v6: ${data.error}`);
    const normalized = normalizeExtractResponse(data, V6_BASE);
    const hasVideo = normalized?.adaptiveFormats?.length;
    if (!hasVideo) throw new Error('v6: 動画URLなし');
    return normalized;
  } finally {
    clearTimeout(timer);
  }
}

// ==================== v5 専用フェッチ（/api/extract に POST・プロキシ経由）一回プロキシ外す ====================
async function fetchV5(videoId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000); // extract は時間がかかる
  try {
    const res = await fetch(V5_ENDPOINT, {        // ← V5_PROXY から変更
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}` }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.error) throw new Error(`v5: ${data.error}`);
    const normalized = normalizeExtractResponse(data, V5_BASE);
    const hasVideo =
      normalized?.adaptiveFormats?.length || normalized?.formatStreams?.length;
    if (!hasVideo) throw new Error('v5: 動画URLなし');
    return normalized;
  } finally {
    clearTimeout(timer);
  }
}

// ==================== 既存APIで動画情報を取得（api2 用） ====================
async function fetchFastestLegacy(videoId) {
  const apiList = await getLegacyApiList();
  if (!Array.isArray(apiList) || apiList.length === 0) throw new Error('APIリストが空です');

  const requests = apiList.map(baseUrl => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const url = `${baseUrl}/video?v=${encodeURIComponent(videoId)}`;
    return fetch(url, { signal: controller.signal })
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then(data => {
        clearTimeout(timer);
        const hasVideo = data?.formatStreams?.length || data?.adaptiveFormats?.length || data?.video;
        if (!hasVideo) throw new Error('動画URLなし');
        return { data, source: baseUrl };
      })
      .catch(err => { clearTimeout(timer); throw err; });
  });

  try {
    const fastest = await Promise.any(requests);
    return fastest.data;
  } catch (err) {
    throw new Error('動画情報の取得に失敗しました（全API失敗）');
  }
}

// ==================== 音声着脱 ====================
function detachAudio() {
  if (!audioEl) return;
  try { audioEl.pause(); } catch (e) {}
  audioEl.removeAttribute('src');
  try { audioEl.load(); } catch (e) {}
  audioEl.style.display = 'none';
}
function attachAudio(src) {
  if (!audioEl) return;
  audioEl.style.display = 'none';
  audioEl.src = src;
}

// ==================== メディア準備待ち ====================
function waitForMediaReady(el, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!el) return resolve();
    let settled = false;
    const cleanup = () => {
      el.removeEventListener('canplay', onOk);
      el.removeEventListener('loadeddata', onOk);
      el.removeEventListener('error', onErr);
      clearTimeout(timer);
    };
    const onOk = () => { if (settled) return; settled = true; cleanup(); resolve(); };
    const onErr = () => { if (settled) return; settled = true; cleanup(); reject(new Error('メディアの読み込みに失敗しました')); };
    el.addEventListener('canplay', onOk, { once: true });
    el.addEventListener('loadeddata', onOk, { once: true });
    el.addEventListener('error', onErr, { once: true });
    const timer = setTimeout(() => { if (settled) return; settled = true; cleanup(); resolve(); }, timeoutMs);
  });
}

// ==================== 音声同期（多重登録防止） ====================
let _audioSyncBound = false;
function syncVideoAudio() {
  if (!audioEl || _audioSyncBound) return;
  _audioSyncBound = true;
  videoEl.addEventListener("play", () => audioEl.play().catch(() => {}));
  videoEl.addEventListener("pause", () => audioEl.pause());
  videoEl.addEventListener("seeking", () => { audioEl.currentTime = videoEl.currentTime; });
  videoEl.addEventListener("ratechange", () => { audioEl.playbackRate = videoEl.playbackRate; });
  videoEl.addEventListener("volumechange", () => {
    audioEl.volume = videoEl.volume;
    audioEl.muted = videoEl.muted;
  });
}

// ==================== 高画質（video+audio分離）をセット ★変更 ====================
async function playSeparated(data) {
  // ★追加：即時反映用に保持
  _lastStreamData = data;

  // ★追加：利用可能な画質一覧を抽出してメニュー再構築
  _availableQualities = extractAvailableQualities(data);
  rebuildQualityMenu();

  const videoCandidates = (data.adaptiveFormats || []).filter(f =>
    f.type?.includes("video/mp4") || f.type?.includes("video/webm")
  );

  const preferred = getPreferredQuality();
  let videoFormat;

  if (preferred && preferred !== 'auto') {
    // 指定画質に一致するものを優先
    videoFormat = videoCandidates.find(f => f.qualityLabel === preferred);
    if (!videoFormat) {
      console.warn(`[playwatch] 指定画質 ${preferred} が見つからないため自動選択にフォールバック`);
    }
  }

  if (!videoFormat) {
    // auto：720/1080 優先 → なければ最初の動画
    videoFormat =
      videoCandidates.find(f =>
        f.qualityLabel?.includes("720") || f.qualityLabel?.includes("1080")
      ) || videoCandidates[0];
  }

  const audioFormat = data.adaptiveFormats?.find(f =>
    f.type?.includes("audio/mp4") || f.type?.includes("audio")
  );
  if (!videoFormat?.url) throw new Error("高画質ビデオストリームが見つかりません");
  if (!audioFormat?.url) throw new Error("音声ストリームが見つかりません");

  videoEl.src = transformStreamUrl(videoFormat.url);
  attachAudio(transformStreamUrl(audioFormat.url));
  syncVideoAudio();

  // video と audio の両方の準備完了を待つ（音声失敗も検知）
  await Promise.all([
    waitForMediaReady(videoEl, 10000),
    waitForMediaReady(audioEl, 10000),
  ]);

  // 実際に選ばれた画質を記録・表示更新
  _lastUsedQuality = videoFormat.qualityLabel || null;
  updateQualityCurrentLabel();
}

// ==================== links 形式（muxed）の単体再生 ★変更 ====================
async function playSingleStream(data) {
  // ★追加：即時反映用に保持
  _lastStreamData = data;
  // ★追加：利用可能な画質一覧を抽出してメニュー再構築
  _availableQualities = extractAvailableQualities(data);
  rebuildQualityMenu();

  const videoFormat =
    data.formatStreams?.[0] ||
    data.adaptiveFormats?.find(f => f.type?.includes('video'));
  if (!videoFormat?.url) throw new Error('再生可能なストリームなし');
  detachAudio();
  videoEl.src = transformStreamUrl(videoFormat.url);
  await waitForMediaReady(videoEl, 10000);

  // ★追加：選ばれた画質を記録
  _lastUsedQuality = videoFormat.qualityLabel || null;
  updateQualityCurrentLabel();
}

// ==================== 単一モード読み込み ====================
async function tryLoadWithMode(targetMode) {
  let streamData;

  if (targetMode === "api1-original1") {
    // api1-1: v6 専用（best.videoUrl + best.audioUrl）
    const data = await fetchV6(videoId);
    await playSeparated(data);
  }
  else if (targetMode === "api1-original2") {
    // api1-2: v5 専用（/api/extract 形式）
    const data = await fetchV5(videoId);
    const hasAudio = data.adaptiveFormats?.some(f => f.type?.includes('audio'));
    if (hasAudio) {
      await playSeparated(data);
    } else {
      // links 形式（muxed）は video 単体で再生
      await playSingleStream(data);
    }
  }
  else if (targetMode === "api2-original1" || targetMode === "api2-original2") {
    const apiEndpoint = targetMode === "api2-original2" ? "/video360" : "/video";
    const res = await fetch(`${apiEndpoint}?id=${videoId}`);
    if (!res.ok) throw new Error(`yt-dlp APIエラー: ${res.status}`);
    streamData = await res.json();
    if (!streamData.video) throw new Error("動画URLが取得できません");
    const transformedVideo = transformStreamUrl(streamData.video);
    videoEl.src = `/proxy?url=${encodeURIComponent(transformedVideo)}`;
    if (targetMode === "api2-original2") {
      detachAudio();
      try { localStorage.setItem("last360VideoUrl", streamData.video); if (window.parent) window.parent.postMessage("video360-ready", "*"); } catch (e) {}
      await waitForMediaReady(videoEl, 10000);
    } else {
      if (!streamData.audio) throw new Error("音声URLが取得できません");
      const transformedAudio = transformStreamUrl(streamData.audio);
      attachAudio(`/proxy?url=${encodeURIComponent(transformedAudio)}`);
      syncVideoAudio();
      await waitForMediaReady(videoEl, 10000);
    }
  }
  else if (targetMode === "official") {
    throw new Error("official はこのプレイヤーでは直接再生できません");
  }
  else {
    // default / 360 / api1-prog: 既存API（/video?id=）または自サーバー
    const apiEndpoint = targetMode === "360" ? "/video360" : "/video";
    const res = await fetch(`${apiEndpoint}?id=${videoId}`);
    if (!res.ok) throw new Error(`yt-dlp APIエラー: ${res.status}`);
    streamData = await res.json();
    if (!streamData.video) throw new Error("動画URLが取得できません");
    const transformedVideo = transformStreamUrl(streamData.video);
    videoEl.src = `/proxy?url=${encodeURIComponent(transformedVideo)}`;
    if (targetMode === "360") {
      detachAudio();
      try { localStorage.setItem("last360VideoUrl", streamData.video); if (window.parent) window.parent.postMessage("video360-ready", "*"); } catch (e) {}
      await waitForMediaReady(videoEl, 10000);
    } else {
      if (!streamData.audio) throw new Error("音声URLが取得できません");
      const transformedAudio = transformStreamUrl(streamData.audio);
      attachAudio(`/proxy?url=${encodeURIComponent(transformedAudio)}`);
      syncVideoAudio();
      await waitForMediaReady(videoEl, 10000);
    }
  }
}

// ==================== フォールバック付き読み込み ====================
async function loadVideoWithFallback() {
  const order = buildAttemptOrder(mode);
  const MAX_ATTEMPTS = 8;                 // 固定（order 長に依存させない）
  let attempts = 0, index = 0;
  const originalMode = mode;
  const failedModes = new Set();          // 失敗したモードを記録し無駄なリトライを抑止

  while (attempts < MAX_ATTEMPTS) {
    const targetMode = order[index];
    attempts++;

    try {
      await tryLoadWithMode(targetMode);
      if (loadingEl) loadingEl.style.display = "none";

      loadSubtitles(videoId).catch(e => console.warn('subtitle load failed:', e));

      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'ktube-player-mode-changed', mode: targetMode, videoId }, '*');
        }
      } catch (e) {}

      if (targetMode !== originalMode) {
        showModeToast(`再生方法を「${modeLabel(targetMode)}」に切り替えました`);
      }
      return;
    } catch (err) {
      console.warn(`[playwatch] 失敗: ${targetMode} → ${err.message}`);
      failedModes.add(targetMode);
      index++;
      if (index >= order.length) {
        // 失敗していない API1 系のみリトライ対象に追加
        const retry = API1_LOOP.filter(m => !failedModes.has(m));
        if (retry.length === 0) break;    // 全滅 → 早期終了
        order.push(...retry);
      }
    }
  }

  showError(
    `動画の読み込みに失敗しました<br>` +
    `${attempts}回試行しましたが再生できませんでした<br><br>` +
    `別の再生方法を試してください。`
  );
}

function showError(message) {
  if (loadingEl) loadingEl.style.display = "none";
  if (errorEl) { errorEl.innerHTML = message; errorEl.style.display = "block"; }
}

// ==================== UI 初期化 ====================
function formatTime(sec) {
  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function updatePlayButton() {
  const icon = videoEl.paused ? 'play_arrow' : 'pause';
  playPauseBtn.querySelector('.material-icons').textContent = icon;
}

function togglePlay() {
  if (videoEl.paused) videoEl.play().catch(() => {});
  else videoEl.pause();
}

playPauseBtn.addEventListener('click', togglePlay);
bigPlayBtn.addEventListener('click', () => { togglePlay(); bigPlayBtn.style.display = 'none'; });

videoEl.addEventListener('play', () => { updatePlayButton(); bigPlayBtn.style.display = 'none'; });
videoEl.addEventListener('pause', () => { updatePlayButton(); bigPlayBtn.style.display = 'flex'; });

videoEl.addEventListener('timeupdate', () => {
  const dur = videoEl.duration || 0;
  const cur = videoEl.currentTime || 0;
  const pct = dur ? (cur / dur) * 100 : 0;
  playedBar.style.width = pct + '%';
  thumbEl.style.left = pct + '%';
  timeDisplay.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
});

videoEl.addEventListener('progress', () => {
  const dur = videoEl.duration || 0;
  if (dur > 0 && videoEl.buffered.length > 0) {
    const end = videoEl.buffered.end(videoEl.buffered.length - 1);
    loadedBar.style.width = (end / dur) * 100 + '%';
  }
});

progressCtn.addEventListener('click', (e) => {
  const rect = progressCtn.getBoundingClientRect();
  if (rect.width <= 0) return;            // ゼロ除算ガード
  const pct = (e.clientX - rect.left) / rect.width;
  if (videoEl.duration) videoEl.currentTime = pct * videoEl.duration;
});

volumeSlider.addEventListener('input', () => {
  videoEl.volume = parseFloat(volumeSlider.value);
  if (audioEl) audioEl.volume = videoEl.volume;
  volumeBtn.querySelector('.material-icons').textContent =
    videoEl.volume === 0 ? 'volume_off' : (videoEl.volume < 0.5 ? 'volume_down' : 'volume_up');
});

volumeBtn.addEventListener('click', () => {
  videoEl.muted = !videoEl.muted;
  volumeBtn.querySelector('.material-icons').textContent =
    videoEl.muted ? 'volume_off' : 'volume_up';
});

fullscreenBtn.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else container.requestFullscreen().catch(() => {});
});

pipBtn.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else await videoEl.requestPictureInPicture();
  } catch (e) {}
});

downloadBtn.addEventListener('click', () => {
  window.open(`/watch.html?id=${videoId}`, '_blank');
});

// コントロール表示制御
let hideControlsTimer = null;
container.addEventListener('mousemove', () => {
  container.classList.add('show-controls');
  clearTimeout(hideControlsTimer);
  hideControlsTimer = setTimeout(() => container.classList.remove('show-controls'), 2500);
});

// 設定メニュー
settingsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = settingsMenu.style.display !== 'none';
  settingsMenu.style.display = open ? 'none' : 'block';
  speedMenu.style.display = 'none';
  subtitleMenu.style.display = 'none';
  if (qualityMenu) qualityMenu.style.display = 'none'; // ★追加
});

settingsMenu.addEventListener('click', (e) => {
  const item = e.target.closest('.settings-item');
  if (!item) return;
  const action = item.dataset.action;
  if (action === 'speed') {
    settingsMenu.style.display = 'none';
    speedMenu.style.display = 'block';
  } else if (action === 'subtitles') {
    settingsMenu.style.display = 'none';
    subtitleMenu.style.display = 'block';
  } else if (action === 'quality') {          // ★追加
    settingsMenu.style.display = 'none';
    if (qualityMenu) {
      qualityMenu.style.display = 'block';
      renderQualityMenu();
    }
  }
});

document.querySelectorAll('.settings-back').forEach(back => {
  back.addEventListener('click', () => {
    speedMenu.style.display = 'none';
    subtitleMenu.style.display = 'none';
    if (qualityMenu) qualityMenu.style.display = 'none'; // ★追加
    settingsMenu.style.display = 'block';
  });
});

// 再生速度
speedMenu.querySelectorAll('[data-speed]').forEach(item => {
  item.addEventListener('click', () => {
    const speed = parseFloat(item.dataset.speed);
    videoEl.playbackRate = speed;
    if (audioEl) audioEl.playbackRate = speed;
    speedMenu.querySelectorAll('.settings-item').forEach(i => i.classList.remove('selected'));
    item.classList.add('selected');
    speedMenu.style.display = 'none';
  });
});

// ==================== 画質メニュー ★追加 ====================
function renderQualityMenu() {
  if (!qualityMenu) return;
  const current = getPreferredQuality();
  // ★変更：指定画質が一覧に無ければ auto を selected にフォールバック
  const exists = current === 'auto' || _availableQualities.includes(current);
  const effective = exists ? current : 'auto';
  qualityMenu.querySelectorAll('[data-quality]').forEach(el => {
    el.classList.toggle('selected', el.dataset.quality === effective);
  });
}

// ★追加：再生中の画質を即時切り替え
async function applyQualityImmediately(quality) {
  // ストリームデータがない（v6/v5 経由でない）場合は再読み込みで反映
  if (!_lastStreamData || !_lastStreamData.adaptiveFormats?.length) {
    showModeToast(`画質を「${quality === 'auto' ? '自動' : quality}」に設定しました（再読み込みで反映）`);
    return;
  }

  const videoCandidates = (_lastStreamData.adaptiveFormats || []).filter(f =>
    f.type?.includes("video/mp4") || f.type?.includes("video/webm")
  );
  let videoFormat;
  if (quality && quality !== 'auto') {
    videoFormat = videoCandidates.find(f => f.qualityLabel === quality);
    if (!videoFormat) {
      showModeToast(`この動画には ${quality} がありません`);
      return;
    }
  } else {
    videoFormat =
      videoCandidates.find(f =>
        f.qualityLabel?.includes("720") || f.qualityLabel?.includes("1080")
      ) || videoCandidates[0];
  }
  if (!videoFormat?.url) {
    showModeToast('画質の切り替えに失敗しました');
    return;
  }

  // 現在の再生状態を保存
  const currentTime = videoEl.currentTime || 0;
  const wasPlaying = !videoEl.paused && !videoEl.ended;
  const currentRate = videoEl.playbackRate;
  const currentVolume = videoEl.volume;
  const currentMuted = videoEl.muted;

  // 差し替え
  videoEl.src = transformStreamUrl(videoFormat.url);
  syncVideoAudio();

  // メタデータ確定後に位置・速度・音量を復元して再生再開
  const restore = () => {
    try {
      if (isFinite(currentTime) && currentTime > 0) videoEl.currentTime = currentTime;
      videoEl.playbackRate = currentRate;
      videoEl.volume = currentVolume;
      videoEl.muted = currentMuted;
      if (audioEl) {
        audioEl.currentTime = currentTime;
        audioEl.playbackRate = currentRate;
        audioEl.volume = currentVolume;
        audioEl.muted = currentMuted;
      }
      if (wasPlaying) videoEl.play().catch(() => {});
    } catch (e) {}
  };

  videoEl.addEventListener('loadedmetadata', restore, { once: true });

  // 画質表示更新
  _lastUsedQuality = videoFormat.qualityLabel || null;
  updateQualityCurrentLabel();
  showModeToast(`画質を「${_lastUsedQuality || quality}」に切り替えました`);
}

if (qualityMenu) {
  qualityMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-quality]');
    if (!item) return;
    const q = item.dataset.quality;
    setPreferredQuality(q);
    updateQualityCurrentLabel();
    qualityMenu.style.display = 'none';
    // ★変更：即時反映
    applyQualityImmediately(q);
  });
}

// クリック外で閉じる
document.addEventListener('click', (e) => {
  if (!settingsBtn.contains(e.target) && !settingsMenu.contains(e.target) &&
      !speedMenu.contains(e.target) && !subtitleMenu.contains(e.target) &&
      !(qualityMenu && qualityMenu.contains(e.target))) {   // ★追加
    settingsMenu.style.display = 'none';
    speedMenu.style.display = 'none';
    subtitleMenu.style.display = 'none';
    if (qualityMenu) qualityMenu.style.display = 'none';   // ★追加
  }
});

// =============================================
// 字幕機能
// =============================================
let _subtitles = [];
let _currentTrack = null;

async function loadSubtitles(videoId) {
  try {
    const res = await fetch(`/captions/${encodeURIComponent(videoId)}`);
    if (!res.ok) throw new Error('captions fetch failed');
    const data = await res.json();
    _subtitles = data.captions || [];
    renderSubtitleList();
  } catch (e) {
    console.warn('字幕取得失敗:', e);
    _subtitles = [];
    renderSubtitleList();
  }
}

function renderSubtitleList() {
  subtitleList.innerHTML = '';
  if (_subtitles.length === 0) {
    subtitleList.innerHTML = '<div class="settings-item" style="opacity:0.5;cursor:default;">字幕なし</div>';
    return;
  }
  _subtitles.forEach(sub => {
    const div = document.createElement('div');
    div.className = 'settings-item';
    div.textContent = sub.label || sub.languageCode;
    div.dataset.lang = sub.languageCode;
    div.dataset.url = sub.url;
    div.addEventListener('click', () => selectSubtitle(sub));
    subtitleList.appendChild(div);
  });
}

function selectSubtitle(sub) {
  videoEl.querySelectorAll('track').forEach(t => t.remove());

  if (!sub) {
    subtitleBtn.classList.remove('active');
    subtitleOverlay.style.display = 'none';
    return;
  }

  const track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = sub.label || sub.languageCode;
  track.srclang = sub.languageCode;
  track.src = `/captions/${encodeURIComponent(videoId)}?label=${encodeURIComponent(sub.languageCode)}`;
  track.default = true;
  videoEl.appendChild(track);
  _currentTrack = track;

  subtitleList.querySelectorAll('.settings-item').forEach(i => i.classList.remove('selected'));
  [...subtitleList.children].forEach(i => {
    if (i.dataset.lang === sub.languageCode) i.classList.add('selected');
  });

  subtitleBtn.classList.add('active');
  subtitleMenu.style.display = 'none';

  // loadedmetadata 一本化：メタデータ確定後に track.mode を showing に
  const showTrack = () => {
    if (track.track) track.track.mode = 'showing';
  };
  if (videoEl.readyState >= 1) {
    showTrack();
  } else {
    videoEl.addEventListener('loadedmetadata', showTrack, { once: true });
  }
}

// 字幕OFF
subtitleMenu.addEventListener('click', (e) => {
  const item = e.target.closest('.settings-item[data-sub="off"]');
  if (!item) return;
  videoEl.querySelectorAll('track').forEach(t => t.remove());
  subtitleBtn.classList.remove('active');
  subtitleOverlay.style.display = 'none';
  subtitleList.querySelectorAll('.settings-item').forEach(i => i.classList.remove('selected'));
  subtitleMenu.style.display = 'none';
});

// 字幕ボタン（クイックトグル）
subtitleBtn.addEventListener('click', () => {
  const tracks = videoEl.querySelectorAll('track');
  if (tracks.length === 0) {
    settingsMenu.style.display = 'none';
    speedMenu.style.display = 'none';
    subtitleMenu.style.display = 'block';
  } else {
    videoEl.querySelectorAll('track').forEach(t => t.remove());
    subtitleBtn.classList.remove('active');
    subtitleOverlay.style.display = 'none';
  }
});

// 自動翻訳メニュー
subtitleMenu.addEventListener('click', async (e) => {
  const item = e.target.closest('.settings-item[data-sub="translate"]');
  if (!item) return;
  translateList.style.display = 'block';
  translateList.innerHTML = '<div class="settings-item" style="opacity:0.5;cursor:default;">読み込み中...</div>';

  try {
    const res = await fetch(`/captions/${encodeURIComponent(videoId)}/translate-langs`);
    if (!res.ok) throw new Error('translate langs fetch failed');
    const data = await res.json();
    const langs = data.langs || [];
    translateList.innerHTML = '';
    if (langs.length === 0) {
      translateList.innerHTML = '<div class="settings-item" style="opacity:0.5;cursor:default;">翻訳先なし</div>';
      return;
    }
    langs.forEach(l => {
      const div = document.createElement('div');
      div.className = 'settings-item';
      div.textContent = l.name || l.code;
      div.addEventListener('click', () => selectTranslation(l.code, l.name));
      translateList.appendChild(div);
    });
  } catch (e) {
    translateList.innerHTML = '<div class="settings-item" style="opacity:0.5;cursor:default;">翻訳リスト取得失敗</div>';
  }
});

function selectTranslation(langCode, langName) {
  videoEl.querySelectorAll('track').forEach(t => t.remove());
  const track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = langName;
  track.srclang = langCode;
  track.src = `/captions/${encodeURIComponent(videoId)}/translate?tlang=${encodeURIComponent(langCode)}`;
  track.default = true;

  track.addEventListener('error', () => {
    showModeToast('翻訳字幕は現在利用できません');
    track.remove();
    subtitleBtn.classList.remove('active');
  });

  videoEl.appendChild(track);
  _currentTrack = track;
  subtitleBtn.classList.add('active');
  subtitleMenu.style.display = 'none';
  if (track.track) track.track.mode = 'showing';
}

// ==================== エントリーポイント ====================
updateQualityCurrentLabel(); // ★追加：初期表示更新

if (!videoId) {
  showError("動画IDが指定されていません");
} else {
  loadVideoWithFallback();
}
