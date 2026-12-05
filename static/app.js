const STORAGE_KEY = "sapporo_119_home_v1";
const THEME_STORAGE_KEY = "sapporo_119_ui_theme_v1";

function applyUiTheme(theme) {
  const isLight = theme === "light";
  document.body.classList.toggle("theme-light", isLight);
  const btn = document.getElementById("uiThemeBtn");
  if (btn) {
    btn.textContent = isLight ? "🌙 ダーク" : "☀️ ライト";
  }
  localStorage.setItem(THEME_STORAGE_KEY, isLight ? "light" : "dark");
}

const DEFAULT_HOME = {
  lat: 43.0631,
  lng: 141.3517,
  label: "会場付近(北3西4)",
  radiusKm: 3,
};

function loadHome() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved.lat === "number" && typeof saved.lng === "number") {
      return { ...DEFAULT_HOME, ...saved };
    }
  } catch (_) {}
  return { ...DEFAULT_HOME };
}

function saveHome(home) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(home));
}

const state = {
  home: loadHome(),
  scope: "active_today", // active_today | active | yesterday | all
  category: "all",
  sort: "distance",
  onlyInRadius: false,
  darkMap: true,
  demoMode: false,
  data: null,
  rawData: null,
  countdown: 120,
};

// --- Leaflet Map Init ---
const map = L.map("map", {
  center: [state.home.lat, state.home.lng],
  zoom: 12,
  zoomControl: true,
});

const gsiPaleTiles = L.tileLayer(
  "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
  {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">国土地理院</a>',
    maxZoom: 18,
  }
);

const osmTiles = L.tileLayer(
  "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  }
);

const darkTiles = L.tileLayer(
  "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
  {
    attribution: "&copy; OpenStreetMap &copy; CARTO",
    maxZoom: 19,
  }
);

const mapThemes = [
  { key: "gsi", label: "🗺 地理院地図", layer: gsiPaleTiles },
  { key: "osm", label: "🌍 OSM", layer: osmTiles },
  { key: "dark", label: "🌑 ダーク", layer: darkTiles },
];
let currentThemeIdx = 0;
mapThemes[currentThemeIdx].layer.addTo(map);

// Ensure tiles render properly inside iframe / responsive layouts
setTimeout(() => map.invalidateSize(), 250);
window.addEventListener("resize", () => map.invalidateSize());

const incidentLayer = L.layerGroup().addTo(map);
const markerById = new Map();
let homeMarker = null;
let radiusCircle = null;

function renderHomeOnMap() {
  if (homeMarker) map.removeLayer(homeMarker);
  if (radiusCircle) map.removeLayer(radiusCircle);

  const homeIcon = L.divIcon({
    className: "",
    html: `<div class="home-pin">🏠</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });

  homeMarker = L.marker([state.home.lat, state.home.lng], {
    icon: homeIcon,
    zIndexOffset: 1000,
  })
    .addTo(map)
    .bindPopup(`<strong>📍 ${escapeHtml(state.home.label)}</strong><br/>監視地点`);

  if (state.home.radiusKm > 0) {
    radiusCircle = L.circle([state.home.lat, state.home.lng], {
      radius: state.home.radiusKm * 1000,
      color: "#38bdf8",
      weight: 1.5,
      dashArray: "6 6",
      fillColor: "#38bdf8",
      fillOpacity: 0.08,
    }).addTo(map);
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getFilteredIncidents() {
  if (!state.data) return [];
  let items = [];
  if (state.scope === "active") {
    items = [...state.data.active];
  } else if (state.scope === "active_today") {
    items = [...state.data.active, ...state.data.today];
  } else if (state.scope === "yesterday") {
    items = [...state.data.yesterday];
  } else {
    items = [...state.data.active, ...state.data.today, ...state.data.yesterday];
  }

  if (state.category !== "all") {
    items = items.filter((x) => x.category === state.category);
  }
  if (state.onlyInRadius && state.home.radiusKm > 0) {
    items = items.filter((x) => x.in_radius);
  }

  items.sort((a, b) => {
    // Active always comes first
    if (a.status === "active" && b.status !== "active") return -1;
    if (b.status === "active" && a.status !== "active") return 1;
    if (state.sort === "distance") {
      const da = a.distance_km ?? 9999;
      const db = b.distance_km ?? 9999;
      if (da !== db) return da - db;
    }
    return (b.minutes_of_day ?? -1) - (a.minutes_of_day ?? -1);
  });
  return items;
}

function renderIncidents() {
  const items = getFilteredIncidents();
  incidentLayer.clearLayers();
  markerById.clear();

  const listEl = document.getElementById("incidentList");
  document.getElementById("listCount").textContent = `${items.length} 件表示`;

  if (!items.length) {
    listEl.innerHTML = `<div class="empty-state">該当する出動情報はありません</div>`;
    return;
  }

  const fragment = document.createDocumentFragment();

  items.forEach((item) => {
    // Map marker
    if (typeof item.lat === "number" && typeof item.lng === "number") {
      const isActive = item.status === "active";
      const size = isActive ? 32 : 24;
      const opacity = item.status === "yesterday" ? 0.65 : 1.0;

      const icon = L.divIcon({
        className: "",
        html: `<div class="pin-marker ${isActive ? "active-pulse" : ""}" style="width:${size}px;height:${size}px;background:${item.color};opacity:${opacity};">${item.icon}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });

      const distLine =
        item.distance_km != null
          ? `<br/>距離: ${escapeHtml(item.direction)} ${item.distance_km.toFixed(1)} km`
          : "";

      const marker = L.marker([item.lat, item.lng], {
        icon,
        zIndexOffset: isActive ? 900 : item.status === "today" ? 400 : 100,
      })
        .addTo(incidentLayer)
        .bindPopup(
          `<div style="min-width:180px;">
            <strong>${item.icon} ${escapeHtml(item.type)}</strong>
            ${isActive ? ' <span style="color:#ef4444;font-weight:700;">[出動中]</span>' : ""}
            <br/>${escapeHtml(item.address)}
            <br/>発生: ${escapeHtml(item.day_label)} ${escapeHtml(item.time)}（${escapeHtml(item.jurisdiction)}）
            ${distLine}
          </div>`
        );
      markerById.set(item.id, marker);
    }

    // List item
    const card = document.createElement("div");
    card.className = `incident-item ${item.status === "active" ? "is-active" : ""}`;
    card.style.borderLeftColor = item.color;

    const distBadge =
      item.distance_km != null
        ? `${escapeHtml(item.direction)} ${item.distance_km.toFixed(1)}km`
        : "距離不明";

    card.innerHTML = `
      <div class="incident-top">
        <span class="incident-type">
          <span>${item.icon}</span>
          <span>${escapeHtml(item.type)}</span>
          ${item.status === "active" ? `<span class="pill-live">出動中</span>` : ""}
          ${item.in_radius && state.home.radiusKm > 0 ? `<span class="pill-near">範囲内</span>` : ""}
        </span>
        <span class="incident-time">${escapeHtml(item.day_label)} ${escapeHtml(item.time)}</span>
      </div>
      <div class="incident-addr">${escapeHtml(item.address)}</div>
      <div class="incident-meta">
        <span>${escapeHtml(item.jurisdiction)}</span>
        <strong>${distBadge}</strong>
      </div>
    `;

    card.addEventListener("click", () => {
      const m = markerById.get(item.id);
      if (m) {
        map.flyTo(m.getLatLng(), Math.max(map.getZoom(), 14), { duration: 0.5 });
        m.openPopup();
      }
    });

    fragment.appendChild(card);
  });

  listEl.innerHTML = "";
  listEl.appendChild(fragment);
}

function buildDisplayData(raw) {
  if (!state.demoMode) return raw;
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const demoLat = Number((state.home.lat + 0.0032).toFixed(6));
  const demoLng = Number((state.home.lng + 0.0038).toFixed(6));
  const demoIncident = {
    id: "demo:fire:nearby",
    status: "active",
    day_label: "出動中 [デモ]",
    jurisdiction: "札幌市",
    type: "火災出動（デモ）",
    type_short: "火災",
    category: "fire",
    color: "#ef4444",
    icon: "🔥",
    priority: 1,
    address: `${state.home.label} 北東 約450m付近（模擬事案）`,
    time: `${hh}:${mm}`,
    minutes_of_day: now.getHours() * 60 + now.getMinutes(),
    lat: demoLat,
    lng: demoLng,
    distance_km: 0.45,
    direction: "北東",
    in_radius: true,
  };
  return {
    ...raw,
    active: [demoIncident, ...raw.active],
    briefing: {
      ...raw.briefing,
      level: "danger",
      headline: `【デモ警報】${state.home.label}から北東 450m で火災出動が発生中`,
      summary: `最寄りの出動中事案は ${hh}:${mm} 発生の「火災出動（デモ）」（${demoIncident.address}）です。設定エリア（半径${state.home.radiusKm || 3}km以内）で進行中のため、周辺の交通規制・煙にご注意ください。※これは発表用の模擬アラートです。`,
      nearby_active_count: raw.briefing.nearby_active_count + 1,
    },
  };
}

function renderDashboard(raw) {
  state.rawData = raw;
  const data = buildDisplayData(raw);
  state.data = data;
  document.getElementById("updatedAt").textContent = data.updated_at;

  // Briefing
  const b = data.briefing;
  const card = document.getElementById("briefingCard");
  card.className = `card briefing-card level-${b.level}`;
  document.getElementById("briefingHeadline").textContent = b.headline;
  document.getElementById("briefingSummary").textContent = b.summary;

  // KPIs
  const nearActive = data.active.filter((x) => x.in_radius).length;
  const nearToday = data.today.filter((x) => x.in_radius).length;
  const sapporoAmb = data.ambulance.find((a) => a.jurisdiction.includes("札幌")) || {
    active_ambulances: 0,
    today_count: 0,
  };

  document.getElementById("kpiActive").textContent = `${data.active.length} 件`;
  document.getElementById("kpiActiveSub").textContent =
    state.home.radiusKm > 0 ? `範囲内 ${nearActive} 件` : "札幌圏全域";
  document.getElementById("kpiToday").textContent = `${data.today.length} 件`;
  document.getElementById("kpiTodaySub").textContent =
    state.home.radiusKm > 0 ? `範囲内 ${nearToday} 件` : "札幌圏全域";
  document.getElementById("kpiAmbulance").textContent = `${sapporoAmb.active_ambulances} 台`;
  document.getElementById("kpiAmbulanceSub").textContent = `本日累計 ${sapporoAmb.today_count} 件`;

  renderHomeOnMap();
  renderIncidents();
}

async function loadData(forceRefresh = false) {
  const btn = document.getElementById("refreshBtn");
  btn.disabled = true;
  btn.textContent = "取得中...";
  try {
    // 自宅の座標や名前は URL に載せない（Workers のアクセスログに残るため）
    const resp = await fetch("/api/dispatches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat: state.home.lat,
        lng: state.home.lng,
        radius_km: state.home.radiusKm,
        home_label: state.home.label,
        refresh: forceRefresh,
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    renderDashboard(data);
    state.countdown = 120;
  } catch (err) {
    document.getElementById("briefingHeadline").textContent = "データ取得に失敗しました";
    document.getElementById("briefingSummary").textContent = String(err);
  } finally {
    btn.disabled = false;
    btn.textContent = "↻ 今すぐ更新";
  }
}

function setHome(lat, lng, label, recenter = true) {
  state.home.lat = lat;
  state.home.lng = lng;
  state.home.label = label;
  saveHome(state.home);
  document.getElementById("addressInput").value = label;
  if (recenter) {
    map.flyTo([lat, lng], 13, { duration: 0.5 });
  }
  loadData(false);
}

// --- Event Listeners ---
map.on("click", (e) => {
  const { lat, lng } = e.latlng;
  setHome(
    Number(lat.toFixed(5)),
    Number(lng.toFixed(5)),
    `地図指定 (${lat.toFixed(3)}, ${lng.toFixed(3)})`,
    false
  );
});

document.getElementById("refreshBtn").addEventListener("click", () => loadData(true));

document.getElementById("uiThemeBtn").addEventListener("click", () => {
  const next = document.body.classList.contains("theme-light") ? "dark" : "light";
  applyUiTheme(next);
});

document.getElementById("demoModeBtn").addEventListener("click", () => {
  state.demoMode = !state.demoMode;
  const btn = document.getElementById("demoModeBtn");
  btn.classList.toggle("active", state.demoMode);
  btn.textContent = state.demoMode ? "🧪 デモ解除" : "🧪 デモ発生";
  if (state.rawData) {
    renderDashboard(state.rawData);
    if (state.demoMode) {
      const m = markerById.get("demo:fire:nearby");
      if (m) {
        map.flyTo(m.getLatLng(), 15, { duration: 0.6 });
        m.openPopup();
      }
    }
  }
});

document.getElementById("sirenCheckBtn").addEventListener("click", () => {
  if (!state.data) return;
  const pool = state.data.active.length ? state.data.active : state.data.today;
  const withDist = pool.filter((x) => typeof x.lat === "number" && typeof x.lng === "number");
  if (!withDist.length) {
    alert("現在・本日の出動データはありません。");
    return;
  }
  withDist.sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));
  const nearest = withDist[0];
  // Ensure scope shows it
  if (state.scope === "yesterday" || (state.scope === "active" && nearest.status !== "active")) {
    state.scope = "active_today";
    document.querySelectorAll("#scopeTabs .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.scope === "active_today");
    });
    renderIncidents();
  }
  const m = markerById.get(nearest.id);
  if (m) {
    map.flyTo(m.getLatLng(), 14, { duration: 0.6 });
    m.openPopup();
  }
});

document.getElementById("speakBtn").addEventListener("click", () => {
  if (!state.data || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const text = `${state.data.briefing.headline}。${state.data.briefing.summary}`;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "ja-JP";
  utter.rate = 1.05;
  window.speechSynthesis.speak(utter);
});

document.getElementById("addressForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = document.getElementById("addressInput").value.trim();
  if (!q) return;
  try {
    const resp = await fetch("/api/geocode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q }),
    });
    if (!resp.ok) {
      alert("住所検索サービスに接続できませんでした。少し時間をおいて再度お試しください。");
      return;
    }
    const data = await resp.json();
    if (data.results && data.results.length > 0) {
      const top = data.results[0];
      setHome(top.lat, top.lng, top.title.replace(/^北海道札幌市/, ""), true);
    } else {
      alert("住所が見つかりませんでした。例: 中央区北1条西2丁目 / 豊平区福住");
    }
  } catch (err) {
    alert("住所検索に失敗しました: " + err);
  }
});

document.getElementById("geoLocateBtn").addEventListener("click", () => {
  if (!navigator.geolocation) {
    alert("このブラウザは位置情報に対応していません");
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setHome(pos.coords.latitude, pos.coords.longitude, "現在地", true);
    },
    (err) => {
      alert("現在地の取得に失敗しました: " + err.message);
    }
  );
});

document.querySelectorAll(".preset-chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    setHome(
      Number(btn.dataset.lat),
      Number(btn.dataset.lng),
      btn.dataset.label,
      true
    );
  });
});

document.querySelectorAll(".radius-chip").forEach((btn) => {
  if (Number(btn.dataset.radius) === state.home.radiusKm) {
    btn.classList.add("active");
  } else {
    btn.classList.remove("active");
  }
  btn.addEventListener("click", () => {
    document.querySelectorAll(".radius-chip").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.home.radiusKm = Number(btn.dataset.radius);
    saveHome(state.home);
    loadData(false);
  });
});

document.getElementById("onlyInRadiusToggle").addEventListener("change", (e) => {
  state.onlyInRadius = e.target.checked;
  renderIncidents();
});

document.querySelectorAll("#scopeTabs .tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("#scopeTabs .tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    state.scope = tab.dataset.scope;
    renderIncidents();
  });
});

document.getElementById("categoryFilter").addEventListener("change", (e) => {
  state.category = e.target.value;
  renderIncidents();
});

document.getElementById("sortSelect").addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderIncidents();
});

document.getElementById("fitHomeBtn").addEventListener("click", () => {
  map.flyTo([state.home.lat, state.home.lng], 13, { duration: 0.5 });
});

document.getElementById("fitAllBtn").addEventListener("click", () => {
  const pts = [];
  markerById.forEach((m) => pts.push(m.getLatLng()));
  if (pts.length) {
    map.fitBounds(L.latLngBounds(pts).pad(0.15));
  } else {
    map.flyTo([43.0621, 141.3544], 11, { duration: 0.5 });
  }
});

document.getElementById("toggleMapThemeBtn").addEventListener("click", () => {
  map.removeLayer(mapThemes[currentThemeIdx].layer);
  currentThemeIdx = (currentThemeIdx + 1) % mapThemes.length;
  mapThemes[currentThemeIdx].layer.addTo(map);
  const nextTheme = mapThemes[(currentThemeIdx + 1) % mapThemes.length];
  document.getElementById("toggleMapThemeBtn").textContent = `🌗 次: ${nextTheme.label}`;
});

// Auto-refresh countdown
setInterval(() => {
  state.countdown -= 1;
  if (state.countdown <= 0) {
    state.countdown = 120;
    loadData(false);
  }
  document.getElementById("countdownText").textContent = `自動更新まで ${state.countdown}s`;
}, 1000);

// Initial load
applyUiTheme(localStorage.getItem(THEME_STORAGE_KEY) || "dark");
document.getElementById("addressInput").value = state.home.label;
loadData(false);
