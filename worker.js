// GridPulse v0.1.0 — Live Power Grid, Weather-Stress & Open-Gov Telemetry Worker
// Zero-dependency Cloudflare Worker ES Module

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MAX_BODY_BYTES = 100 * 1024; // 100KB strict guard

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function sha256Hex(text) {
  const buf = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function escapeCsv(val) {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function escapeXml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function fetchNwsGridAlerts(limit = 15) {
  const url = "https://api.weather.gov/alerts/active?status=actual&message_type=alert";
  const res = await fetch(url, {
    headers: {
      "User-Agent": "GridPulse/0.1.0 (civic-telemetry; https://github.com/TheMoonlightLabs/lin-gridpulse)",
      Accept: "application/geo+json",
    },
  });
  if (!res.ok) {
    throw new Error(`NWS API HTTP ${res.status}`);
  }
  const data = await res.json();
  const features = Array.isArray(data.features) ? data.features : [];
  const gridKeywords = /wind|storm|ice|freeze|heat|flood|hurricane|tornado|fire|power|utility/i;
  const relevant = features
    .filter((f) => {
      const p = f.properties || {};
      return gridKeywords.test(`${p.event || ""} ${p.headline || ""}`);
    })
    .slice(0, limit)
    .map((f) => {
      const p = f.properties || {};
      return {
        id: p.id || f.id || "",
        event: p.event || "Weather Alert",
        severity: p.severity || "Unknown",
        urgency: p.urgency || "Unknown",
        area: p.areaDesc || "",
        headline: p.headline || "",
        effective: p.effective || "",
        expires: p.expires || "",
        source: "api.weather.gov",
      };
    });
  return { total_active: features.length, grid_stress_alerts: relevant };
}

async function fetchUkGridIntensity() {
  const res = await fetch("https://api.carbonintensity.org.uk/intensity", {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`UK Grid API HTTP ${res.status}`);
  }
  const data = await res.json();
  const item = Array.isArray(data.data) && data.data[0] ? data.data[0] : {};
  return {
    from: item.from || null,
    to: item.to || null,
    forecast_gco2_kwh: item.intensity?.forecast ?? null,
    actual_gco2_kwh: item.intensity?.actual ?? null,
    index: item.intensity?.index || "unknown",
    source: "api.carbonintensity.org.uk",
  };
}

export async function handleRequest(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname;

  try {
    if (request.method === "GET" && path === "/health") {
      return jsonResponse({
        ok: true,
        service: "gridpulse",
        version: "0.1.0",
        sources: ["api.weather.gov", "api.carbonintensity.org.uk", "api.open-meteo.com"],
        timestamp: new Date().toISOString(),
      });
    }

    if (request.method === "GET" && path === "/openapi.json") {
      return jsonResponse({
        openapi: "3.1.0",
        info: {
          title: "GridPulse Civic Telemetry API",
          version: "0.1.0",
          description: "Verifiable live power-grid, weather-stress, and open-government telemetry.",
        },
        paths: {
          "/health": { get: { summary: "Service health" } },
          "/v1/grid-stress": { get: { summary: "Live US NWS grid-stress alerts + UK National Grid intensity (JSON)" } },
          "/v1/grid-stress.csv": { get: { summary: "Live grid-stress alerts as CSV for journalists" } },
          "/v1/grid-stress.rss": { get: { summary: "Live grid-stress alerts as RSS 2.0 feed" } },
          "/v1/air-quality": { get: { summary: "Live US AQI, PM2.5, PM10 & Ozone civic telemetry (Open-Meteo)" } },
          "/v1/correlate": { post: { summary: "Correlate lat/lon with Open-Meteo wind & temperature extremes" } },
        },
      });
    }

    if (request.method === "GET" && (path === "/v1/grid-stress" || path === "/v1/grid-stress.csv" || path === "/v1/grid-stress.rss")) {
      const [nwsResult, ukResult] = await Promise.allSettled([
        fetchNwsGridAlerts(15),
        fetchUkGridIntensity(),
      ]);

      const nws = nwsResult.status === "fulfilled" ? nwsResult.value : { error: nwsResult.reason?.message, total_active: 0, grid_stress_alerts: [] };
      const uk = ukResult.status === "fulfilled" ? ukResult.value : { error: ukResult.reason?.message };

      const payload = {
        ok: true,
        generated_at: new Date().toISOString(),
        us_nws: nws,
        uk_national_grid: uk,
      };
      payload.receipt_sha256 = await sha256Hex(JSON.stringify(payload));

      if (path === "/v1/grid-stress.csv") {
        const header = "id,event,severity,urgency,area,effective,expires,source";
        const rows = (nws.grid_stress_alerts || []).map((a) =>
          [a.id, a.event, a.severity, a.urgency, a.area, a.effective, a.expires, a.source]
            .map(escapeCsv)
            .join(",")
        );
        return new Response([header, ...rows].join("\n"), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="gridpulse-alerts.csv"',
            ...CORS_HEADERS,
          },
        });
      }

      if (path === "/v1/grid-stress.rss") {
        const items = (nws.grid_stress_alerts || [])
          .map(
            (a) => `<item>
  <title>${escapeXml(`${a.event} (${a.severity}) — ${a.area}`)}</title>
  <description>${escapeXml(a.headline || a.event)}</description>
  <guid isPermaLink="false">${escapeXml(a.id)}</guid>
  <pubDate>${escapeXml(a.effective ? new Date(a.effective).toUTCString() : new Date().toUTCString())}</pubDate>
</item>`
          )
          .join("\n");
        const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>GridPulse — Live Power Grid &amp; Weather-Stress Alerts</title>
  <link>https://themoonlightlabs.github.io/lin-gridpulse/</link>
  <description>Verifiable live civic telemetry from US NWS and UK National Grid.</description>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
</channel>
</rss>`;
        return new Response(rss, {
          status: 200,
          headers: {
            "Content-Type": "application/rss+xml; charset=utf-8",
            ...CORS_HEADERS,
          },
        });
      }

      return jsonResponse(payload);
    }

    if (request.method === "GET" && path === "/v1/air-quality") {
      const lat = Number(url.searchParams.get("lat") ?? "47.61");
      const lon = Number(url.searchParams.get("lon") ?? "-122.33");
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return jsonResponse({ ok: false, error: "Valid numeric lat (-90..90) and lon (-180..180) required" }, 400);
      }
      const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}&current=us_aqi,pm2_5,pm10,ozone&timezone=UTC`;
      const res = await fetch(aqUrl);
      if (!res.ok) {
        return jsonResponse({ ok: false, error: `Open-Meteo AQ HTTP ${res.status}` }, 502);
      }
      const aq = await res.json();
      const result = {
        ok: true,
        lat,
        lon,
        current: aq.current || {},
        source: "air-quality-api.open-meteo.com",
        generated_at: new Date().toISOString(),
      };
      result.receipt_sha256 = await sha256Hex(JSON.stringify(result));
      return jsonResponse(result);
    }

    if (request.method === "POST" && path === "/v1/correlate") {
      const contentLength = Number(request.headers.get("content-length") || "0");
      if (contentLength > MAX_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
      }
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
      }

      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
      }

      const lat = Number(body?.lat);
      const lon = Number(body?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return jsonResponse({ ok: false, error: "Valid numeric lat (-90..90) and lon (-180..180) required" }, 400);
      }

      const meteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,wind_gusts_10m,precipitation&timezone=UTC`;
      const res = await fetch(meteoUrl);
      if (!res.ok) {
        return jsonResponse({ ok: false, error: `Open-Meteo HTTP ${res.status}` }, 502);
      }
      const meteo = await res.json();
      const cur = meteo.current || {};
      const windGust = Number(cur.wind_gusts_10m || 0);
      const temp = Number(cur.temperature_2m || 0);

      let stressLevel = "LOW";
      if (windGust >= 65 || temp <= -10 || temp >= 38) stressLevel = "HIGH";
      else if (windGust >= 40 || temp <= 0 || temp >= 32) stressLevel = "MODERATE";

      const result = {
        ok: true,
        lat,
        lon,
        city: typeof body.city === "string" ? body.city.slice(0, 80) : null,
        stress_level: stressLevel,
        current: cur,
        source: "api.open-meteo.com",
        generated_at: new Date().toISOString(),
      };
      result.receipt_sha256 = await sha256Hex(JSON.stringify(result));
      return jsonResponse(result);
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || "Internal error" }, 500);
  }
}

export default {
  fetch: handleRequest,
};
