const BASE = 'https://interoperabilidad.senamhi.gob.pe/api';
const DEFAULT_LOCATION = { lat: -13.71, lon: -76.20, name: 'Planta Pisco' };
let stationsCache = { at: 0, data: null };
let reportingCache = { at: 0, data: null };

const num = (v) => Number.isFinite(Number(v)) ? Number(v) : null;
const rad = (v) => v * Math.PI / 180;
function distanceKm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

async function call(path, key) {
  const response = await fetch(BASE + path, {
    headers: { apikey: key, Accept: 'application/json' },
    signal: AbortSignal.timeout(9000)
  });
  if (!response.ok) {
    throw new Error(`SENAMHI HTTP ${response.status}` + (response.status === 401 || response.status === 403 ? ' — revisar API Key y permisos' : ''));
  }
  const json = await response.json();
  if (json.status !== true || json.data == null) throw new Error(json.message || 'SENAMHI no devolvió datos válidos');
  return json.data;
}

function parseReading(data) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(data.date || '');
  const date = match ? `${match[3]}-${match[2]}-${match[1]}` : data.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(data.time || '')) return null;
  const time = Date.parse(`${date}T${data.time}:00-05:00`);
  const value = (column) => data.variables?.find(v => v.column === column)?.value;
  const t = num(value('N_AIRTEMP'));
  const rh = num(value('N_HUMEDAD'));
  const windMs = num(value('N_VELVIENTO'));
  const windDirection = num(value('N_DIRVIENTO'));
  if (t == null || t < -20 || t > 60 || rh == null || rh < 0 || rh > 100 || !Number.isFinite(time)) return null;
  const age = Date.now() - time;
  if (age > 3 * 60 * 60 * 1000 || age < -5 * 60 * 1000) return null;
  return {
    t, rh, time,
    windKmh: windMs == null ? null : Math.round(windMs * 3.6 * 10) / 10,
    windDirection
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.SENAMHI_API_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'Falta configurar SENAMHI_API_KEY en Vercel.' });

  const lat = req.query?.lat == null ? DEFAULT_LOCATION.lat : num(req.query.lat);
  const lon = req.query?.lon == null ? DEFAULT_LOCATION.lon : num(req.query.lon);
  if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ ok: false, error: 'Coordenadas inválidas.' });
  }

  try {
    if (!stationsCache.data || Date.now() - stationsCache.at > 24 * 60 * 60 * 1000) {
      stationsCache = { at: Date.now(), data: await call('/stations/actives', key) };
    }
    if (!reportingCache.data || Date.now() - reportingCache.at > 10 * 60 * 1000) {
      reportingCache = { at: Date.now(), data: await call('/stations/reporting', key) };
    }

    const reportingIds = new Set(reportingCache.data.map(s => String(s.stationId)));
    const candidates = stationsCache.data
      .filter(s => s.typeId === 'M' && s.subTypeId === 'A' && reportingIds.has(String(s.stationId)) && s.latitude != null && s.longitude != null)
      .map(s => ({ ...s, distance: distanceKm(lat, lon, Number(s.latitude), Number(s.longitude)) }))
      .filter(s => Number.isFinite(s.distance) && s.distance <= 100)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 6);

    if (!candidates.length) throw new Error('No se encontraron estaciones automáticas reportando dentro de 100 km de la ubicación seleccionada.');

    const errors = [];
    for (const station of candidates) {
      try {
        const reading = await call(`/stations/${encodeURIComponent(station.stationId)}/current-weather`, key);
        const parsed = parseReading(reading);
        if (parsed) {
          return res.status(200).json({
            ok: true,
            ...parsed,
            station: reading.name || station.name,
            stationId: station.stationId,
            stationLat: Number(station.latitude),
            stationLon: Number(station.longitude),
            distanceKm: Math.round(station.distance * 10) / 10,
            requestedLocation: { lat, lon },
            source: 'SENAMHI',
            observationType: 'observación automática de estación'
          });
        }
        errors.push(`${station.name}: sin lectura conjunta reciente de temperatura y humedad`);
      } catch (error) {
        errors.push(`${station.name}: ${error.message}`);
        if (/HTTP (401|403)/.test(error.message)) throw error;
      }
    }
    throw new Error(errors.join(' | ') || 'No hay lecturas vigentes de SENAMHI para esta zona.');
  } catch (error) {
    return res.status(502).json({ ok: false, error: error.message });
  }
};
