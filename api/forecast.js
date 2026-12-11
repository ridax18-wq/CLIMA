const BASE = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const USER_AGENT = 'APTIM-HeatStress/2.0 https://github.com/ridax18-wq/CLIMA';
const cache = new Map();
const DEFAULT_LOCATION = { lat: -13.71, lon: -76.20 };
const num = v => Number.isFinite(Number(v)) ? Number(v) : null;

function localDate(iso) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}
function localHour(iso) {
  return new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}
function weatherLabel(code, cloud) {
  if (code) {
    if (code.includes('thunder')) return 'Tormentas';
    if (code.includes('rain') || code.includes('sleet')) return 'Lluvia';
    if (code.includes('snow')) return 'Nieve';
    if (code.includes('fog')) return 'Neblina';
    if (code.includes('clearsky')) return 'Despejado';
    if (code.includes('partlycloudy') || code.includes('fair')) return 'Parcialmente nublado';
    if (code.includes('cloudy')) return 'Nublado';
  }
  if (cloud == null) return 'Sin descripción';
  if (cloud < 20) return 'Despejado';
  if (cloud < 55) return 'Parcialmente nublado';
  if (cloud < 85) return 'Mayormente nublado';
  return 'Nublado';
}

module.exports = async (req, res) => {
  const lat = req.query?.lat == null ? DEFAULT_LOCATION.lat : num(req.query.lat);
  const lon = req.query?.lon == null ? DEFAULT_LOCATION.lon : num(req.query.lon);
  if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ ok: false, error: 'Coordenadas inválidas.' });
  }
  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < 3 * 60 * 60 * 1000) {
    res.setHeader('Cache-Control', 'public, s-maxage=10800, stale-while-revalidate=3600');
    return res.status(200).json(cached.data);
  }

  try {
    const url = new URL(BASE);
    url.searchParams.set('lat', lat.toFixed(4));
    url.searchParams.set('lon', lon.toFixed(4));
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`MET Norway HTTP ${response.status}`);
    const json = await response.json();
    const series = json.properties?.timeseries;
    if (!Array.isArray(series) || !series.length) throw new Error('MET Norway no devolvió una serie de pronóstico válida.');

    const hourly = series.map(item => {
      const details = item.data?.instant?.details || {};
      const next = item.data?.next_1_hours || item.data?.next_6_hours || item.data?.next_12_hours || {};
      const symbol = next.summary?.symbol_code || item.data?.next_6_hours?.summary?.symbol_code || null;
      return {
        time: item.time,
        hour: localHour(item.time),
        date: localDate(item.time),
        temperature: num(details.air_temperature),
        humidity: num(details.relative_humidity),
        windMs: num(details.wind_speed),
        windKmh: num(details.wind_speed) == null ? null : Math.round(num(details.wind_speed) * 3.6 * 10) / 10,
        cloud: num(details.cloud_area_fraction),
        uvClearSky: num(details.ultraviolet_index_clear_sky),
        symbol,
        weather: weatherLabel(symbol, num(details.cloud_area_fraction)),
        precipitationMm: num(next.details?.precipitation_amount),
        precipitationProbability: num(next.details?.probability_of_precipitation)
      };
    }).filter(x => x.temperature != null);

    const groups = new Map();
    for (const point of hourly) {
      if (!groups.has(point.date)) groups.set(point.date, []);
      groups.get(point.date).push(point);
    }
    const daily = [...groups.entries()].slice(0, 9).map(([date, points]) => {
      const temps = points.map(p => p.temperature).filter(Number.isFinite);
      const uv = points.map(p => p.uvClearSky).filter(Number.isFinite);
      const clouds = points.map(p => p.cloud).filter(Number.isFinite);
      const rain = points.map(p => p.precipitationProbability).filter(Number.isFinite);
      const midday = points.find(p => Number(p.hour.slice(0, 2)) >= 12) || points[Math.floor(points.length / 2)];
      return {
        date,
        label: new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', weekday: 'short', day: '2-digit', month: 'short' }).format(new Date(`${date}T12:00:00-05:00`)),
        min: Math.min(...temps),
        max: Math.max(...temps),
        uvMaxClearSky: uv.length ? Math.max(...uv) : null,
        cloudMean: clouds.length ? clouds.reduce((a, b) => a + b, 0) / clouds.length : null,
        precipitationProbabilityMax: rain.length ? Math.max(...rain) : null,
        weather: midday?.weather || 'Sin descripción',
        symbol: midday?.symbol || null,
        hours: points
      };
    });

    const data = {
      ok: true,
      source: 'MET Norway · modelo global ECMWF',
      sourceNote: 'Pronóstico global automático; fuera de la región nórdica se actualiza aproximadamente cada 6 horas. UV corresponde a cielo despejado cuando está disponible.',
      issuedAt: json.properties?.meta?.updated_at || null,
      location: { lat: num(json.geometry?.coordinates?.[1]) ?? lat, lon: num(json.geometry?.coordinates?.[0]) ?? lon, altitude: num(json.geometry?.coordinates?.[2]) },
      hourly: hourly.slice(0, 72),
      daily
    };
    cache.set(cacheKey, { at: Date.now(), data });
    res.setHeader('Cache-Control', 'public, s-maxage=10800, stale-while-revalidate=3600');
    return res.status(200).json(data);
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message });
  }
};
