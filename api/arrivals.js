// Vercel Serverless Function — 서울 열린데이터광장 실시간 지하철 도착 정보
// GET /api/arrivals?station=서울

const SEOUL_API_BASE = "http://swopenapi.seoul.go.kr/api/subway";

function getConfig() {
  const key = process.env.SEOUL_SUBWAY_KEY || "sample";
  // 서울 열린데이터 'sample' 키는 최대 5건까지만 조회할 수 있습니다.
  const limit = key === "sample" ? 5 : 20;
  return { key, limit };
}

function cleanStationName(station) {
  const trimmed = String(station || "").trim();
  // 서울 API는 역 이름에 '역'을 붙이지 않습니다 (예: 서울역 -> 서울).
  return trimmed.endsWith("역") ? trimmed.slice(0, -1) : trimmed;
}

function toRemainingSeconds(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function mapArrival(item) {
  return {
    destination: item.bstatnNm || "",
    train_type: item.btrainSttus || "",
    message: item.arvlMsg2 || "",
    remaining_seconds: toRemainingSeconds(item.barvlDt),
    observed_at: item.recptnDt || "",
  };
}

function groupArrivals(items) {
  const groups = new Map();
  for (const item of items || []) {
    if (!item || typeof item !== "object") continue;
    const lineId = String(item.subwayId || "");
    const direction = item.updnLine || "";
    const destinationAndNextStop = item.trainLineNm || "";
    const key = `${lineId}|${direction}|${destinationAndNextStop}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        line_id: lineId,
        direction,
        destination_and_next_stop: destinationAndNextStop,
        arrivals: [],
      };
      groups.set(key, group);
    }
    group.arrivals.push(mapArrival(item));
  }
  return Array.from(groups.values());
}

async function fetchStationGroups(stationName, key, limit) {
  const url = `${SEOUL_API_BASE}/${key}/json/realtimeStationArrival/0/${limit}/${encodeURIComponent(stationName)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error(`서울 API 응답 형식 오류 (HTTP ${res.status})`);
    }
    const errorInfo = data && data.errorMessage ? data.errorMessage : data;
    const code = (errorInfo && errorInfo.code) || "";
    if (code && code !== "INFO-000") {
      // INFO-200: 해당하는 데이터가 없습니다 (운행 정보 없음)
      if (code === "INFO-200") return [];
      throw new Error((errorInfo && errorInfo.message) || `서울 API 오류 ${code}`);
    }
    return groupArrivals(data && data.realtimeArrivalList);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "GET 요청만 지원해요." });
  }

  const station = String((req.query && req.query.station) || "").trim();
  if (!station) {
    return res.status(400).json({ ok: false, error: "역 이름을 입력해 주세요." });
  }

  const { key, limit } = getConfig();
  const stationName = cleanStationName(station);

  try {
    const groups = await fetchStationGroups(stationName, key, limit);
    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
    return res.status(200).json({
      ok: true,
      station,
      data: {
        availability: "available",
        groups,
        source: "Seoul Open Data",
        fetched_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    return res.status(502).json({
      ok: false,
      station,
      error: "도착 정보를 불러오지 못했어요.",
      detail: String(err && err.message ? err.message : err).slice(0, 200),
    });
  }
};
