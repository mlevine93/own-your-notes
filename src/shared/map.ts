// Map view settings shared by the server (reads them from the environment) and the browser.
//
// Tiles default to OpenStreetMap's own tile server, which is free with attribution but has a
// usage policy (https://operations.osmfoundation.org/policies/tiles/): no bulk or offline
// downloading, and heavy users should run or pay for their own. So the address is a setting:
// OYN_MAP_TILES takes another tile server (an https URL with {z}, {x} and {y}) or "off".

export type MapConfig = { tiles: string | null; attribution: string };

export const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const DEFAULT_MAP: MapConfig = { tiles: OSM_TILES, attribution: OSM_ATTRIBUTION };

/** The map settings from OYN_MAP_TILES / OYN_MAP_ATTRIBUTION values. A bad tile address throws, so a typo shows at startup. */
export function mapConfig(tiles: string | undefined, attribution: string | undefined): MapConfig {
  const t = tiles?.trim();
  // OpenStreetMap's tiles always carry OpenStreetMap's credit (their policy); extra credit is added after it.
  if (!t) return { tiles: OSM_TILES, attribution: attribution?.trim() && attribution.trim() !== OSM_ATTRIBUTION ? `${OSM_ATTRIBUTION} · ${attribution.trim()}` : OSM_ATTRIBUTION };
  if (t === 'off') return { tiles: null, attribution: '' };
  if (!/^(https:\/\/[^\s]+|\/[^\s]*)$/.test(t) || !['{z}', '{x}', '{y}'].every((k) => t.includes(k))) {
    throw new Error('OYN_MAP_TILES must be "off" or an https address with {z}, {x} and {y} in it');
  }
  const a = attribution?.trim();
  if (!a) throw new Error('OYN_MAP_ATTRIBUTION is needed with your own OYN_MAP_TILES (map data needs credit)');
  return { tiles: t, attribution: a };
}

/** A point on the map from a Place value, or null. */
export function pointOf(v: unknown): [number, number] | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { lat, lon } = v as { lat?: unknown; lon?: unknown };
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}
