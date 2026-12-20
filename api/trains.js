// Vercel Serverless Function — 여러 역의 실시간 도착 정보를 병렬 조회 (지도 위 꼬마 열차용)
// GET /api/trains?stations=서울,시청,강남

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
  const started = Date.now();
  let stage = "init";
  try {
    stage = "fetch";
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    stage = "body";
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
  } catch (err) {
    err.stage = stage;
    err.elapsedMs = Date.now() - started;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "GET 요청만 지원해요." });
  }

  const rawStations = String((req.query && req.query.stations) || "").trim();
  const stations = rawStations
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3);

  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");

  if (!stations.length) {
    return res.status(200).json({ ok: true, trains: {} });
  }

  const { key, limit } = getConfig();
  const errors = {};
  const results = await Promise.all(
    stations.map(async (station) => {
      try {
        const groups = await fetchStationGroups(cleanStationName(station), key, limit);
        return [station, groups];
      } catch (err) {
        errors[station] = `${err && err.stage ? err.stage + " " : ""}${err && err.elapsedMs ? err.elapsedMs + "ms " : ""}${String(err && err.message ? err.message : err)}`.slice(0, 200);
        return [station, null];
      }
    })
  );

  const trains = {};
  for (const [station, groups] of results) {
    if (groups) trains[station] = groups;
  }

  const body = { ok: true, trains };
  if (Object.keys(errors).length) body.errors = errors;
  return res.status(200).json(body);
};
