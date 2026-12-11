const BASE = 'https://interoperabilidad.senamhi.gob.pe/api';
const cache = new Map();
const DEFAULT_LOCATION = { lat: -13.71, lon: -76.20 };
const num = v => Number.isFinite(Number(v)) ? Number(v) : null;

module.exports = async (req, res) => {
  const key = process.env.SENAMHI_API_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'Falta configurar SENAMHI_API_KEY en Vercel.' });
  const lat = req.query?.lat == null ? DEFAULT_LOCATION.lat : num(req.query.lat);
  const lon = req.query?.lon == null ? DEFAULT_LOCATION.lon : num(req.query.lon);
  if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ ok: false, error: 'Coordenadas inválidas.' });
  }
  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) {
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=21600');
    return res.status(200).json(cached.data);
  }

  try {
    const url = new URL(`${BASE}/climate-forecasts/by-location`);
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lon.toFixed(4));
    url.searchParams.set('scale', 'mensual');
    const response = await fetch(url, {
      headers: { apikey: key, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(`SENAMHI HTTP ${response.status}`);
    const json = await response.json();
    if (json.status !== true || !json.data) throw new Error(json.message || 'SENAMHI no devolvió perspectiva climática mensual.');
    const forecasts = (json.data.forecasts || []).filter(f => f.scale?.id === 'mensual');
    const periods = new Map();
    for (const f of forecasts) {
      const title = f.period?.title || 'Periodo sin etiqueta';
      if (!periods.has(title)) periods.set(title, { title, emissionDate: f.emissionDate, sector: f.sector?.name || null, variables: {} });
      const variableId = f.variable?.id;
      if (variableId) periods.get(title).variables[variableId] = {
        name: f.variable?.name,
        unit: f.variable?.unit,
        scenario: f.sector?.scenario || null,
        probabilities: f.sector?.probabilities || null,
        thresholds: f.sector?.thresholds || null,
        sector: f.sector?.name || null
      };
    }
    const data = {
      ok: true,
      source: 'SENAMHI · Pronóstico climático mensual',
      sourceNote: 'Perspectiva climática por periodo; no representa un pronóstico diario de horas de sol ni una predicción meteorológica por día.',
      latitude: lat,
      longitude: lon,
      emissionDate: forecasts[0]?.emissionDate || null,
      periods: [...periods.values()]
    };
    cache.set(cacheKey, { at: Date.now(), data });
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=21600');
    return res.status(200).json(data);
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message });
  }
};
