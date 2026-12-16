import { useEffect, useRef, useState } from 'react';
import type * as Leaflet from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { isPlace, type Place } from '../../../shared/dbcore';
import { DEFAULT_MAP, pointOf, type MapConfig } from '../../../shared/map';
import { api } from '../../api';
import { navigate } from '../../router';
import type { Row, ViewProps } from '../shared';
import './views.css';

/* ---------- map ---------- */

/** Pins drawn at most; more than this makes the map slow on phones. */
export const MAX_PINS = 1000;

// The tile server comes from the server's settings (OYN_MAP_TILES); asked once per page load.
let cfgPromise: Promise<MapConfig> | null = null;
const mapCfg = () => (cfgPromise ??= api.session().then((s) => s.map ?? DEFAULT_MAP, () => DEFAULT_MAP));

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Rows on a map, by the point in a Place property (Notion's map view). Addresses are never looked
 * up anywhere: a row gets its point from Notion's import, the API, or a click on this map, and a
 * pin can be dragged to move it.
 */
export function MapView({ view, schema, rows, saveRow, onSettings }: ViewProps) {
  const col = schema.find((c) => c.id === view.placeCol && c.type === 'place');
  const box = useRef<HTMLDivElement>(null);
  const lf = useRef<{ L: typeof Leaflet; map: Leaflet.Map; pins: Leaflet.LayerGroup } | null>(null);
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);
  const [noTiles, setNoTiles] = useState(false);
  const [picking, setPicking] = useState<Row | null>(null);
  const pickRef = useRef<Row | null>(null);
  pickRef.current = picking;

  const placed = col ? rows.filter((r) => pointOf(r.props[col.id])) : [];
  const unplaced = col ? rows.filter((r) => !pointOf(r.props[col.id])) : [];
  const drawn = placed.slice(0, MAX_PINS);

  const setPoint = (r: Row, lat: number, lon: number) => {
    if (!col) return;
    const old = r.props[col.id];
    const address = isPlace(old) && old.address.trim() ? old.address : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const next: Place = { address, lat: round(lat), lon: round(lon) };
    saveRow(r.id, { props: { [col.id]: next } });
  };
  const setPointRef = useRef(setPoint);
  setPointRef.current = setPoint;

  // Make the map once (Leaflet is loaded only when a map view opens).
  useEffect(() => {
    if (!col) return;
    let gone = false;
    void Promise.all([import('leaflet'), mapCfg()]).then(([mod, cfg]) => {
      if (gone || !box.current) return;
      const L = (mod as { default?: typeof Leaflet }).default ?? (mod as unknown as typeof Leaflet);
      const map = L.map(box.current, { worldCopyJump: true });
      map.attributionControl.setPrefix(false);
      if (cfg.tiles) L.tileLayer(cfg.tiles, { attribution: esc(cfg.attribution), maxZoom: 19 }).addTo(map);
      else setNoTiles(true);
      map.setView([20, 0], 2);
      map.on('click', (e: Leaflet.LeafletMouseEvent) => {
        const r = pickRef.current;
        if (!r) return;
        setPointRef.current(r, e.latlng.lat, e.latlng.lng);
        setPicking(null);
      });
      lf.current = { L, map, pins: L.layerGroup().addTo(map) };
      setReady(true);
    });
    return () => {
      gone = true;
      lf.current?.map.remove();
      lf.current = null;
      fitted.current = false;
      setReady(false);
    };
  }, [col?.id]);

  // Draw the pins whenever rows change.
  useEffect(() => {
    const m = lf.current;
    if (!m || !col) return;
    m.pins.clearLayers();
    const pts: [number, number][] = [];
    for (const r of drawn) {
      const p = pointOf(r.props[col.id])!;
      pts.push(p);
      const title = r.title || 'Untitled';
      const icon = m.L.divIcon({ className: 'map-pin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 22], popupAnchor: [0, -20] });
      const pin = m.L.marker(p, { icon, title, alt: title, keyboard: true, draggable: true, autoPan: true });
      const pop = document.createElement('div');
      pop.className = 'map-pop';
      const a = document.createElement('a');
      a.href = `/p/${r.id}`;
      a.textContent = (r.icon ? r.icon + ' ' : '') + title;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(`/p/${r.id}`);
      });
      pop.append(a);
      const v = r.props[col.id];
      if (isPlace(v) && v.address) {
        const d = document.createElement('div');
        d.className = 'small muted';
        d.textContent = v.address;
        pop.append(d);
      }
      pin.bindPopup(pop);
      pin.on('dragend', () => {
        const ll = pin.getLatLng();
        setPointRef.current(r, ll.lat, ll.lng);
      });
      pin.addTo(m.pins);
    }
    if (!fitted.current && pts.length) {
      fitted.current = true;
      m.map.fitBounds(m.L.latLngBounds(pts), { padding: [40, 40], maxZoom: 15 });
    }
  }, [ready, rows, col?.id]);

  // Picking a spot: a crosshair over the map, Esc cancels.
  useEffect(() => {
    box.current?.classList.toggle('picking', !!picking);
    if (!picking) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(null);
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [picking]);

  if (!col) {
    return (
      <div className="empty-view">
        <p>A map shows rows by the address in a Place field.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose a Place field</button>
      </div>
    );
  }
  return (
    <div className="map-view">
      {picking && (
        <div className="map-picking" role="status">
          Click the map where “{picking.title || 'Untitled'}” is.
          <button type="button" className="btn-quiet" onClick={() => setPicking(null)}>Cancel</button>
        </div>
      )}
      <div ref={box} className="map-box" role="region" aria-label={`Map of ${col.name}`} data-pins={drawn.length} />
      {noTiles && <p className="muted small">The background map is turned off on this server, so pins show without streets.</p>}
      {placed.length > MAX_PINS && <p className="muted small">Showing the first {MAX_PINS} of {placed.length} pins. Filter this view to see the rest.</p>}
      {unplaced.length > 0 && (
        <section className="map-unplaced" aria-label="Not on the map">
          <h4 className="small">Not on the map ({unplaced.length})</h4>
          <ul>
            {unplaced.slice(0, 200).map((r) => {
              const v = r.props[col.id];
              return (
                <li key={r.id}>
                  <a href={`/p/${r.id}`} onClick={(e) => { e.preventDefault(); navigate(`/p/${r.id}`); }}>{r.title || 'Untitled'}</a>
                  {isPlace(v) && v.address && <span className="muted small"> {v.address}</span>}
                  <button type="button" className="btn-quiet" onClick={() => setPicking(r)} aria-label={`Put ${r.title || 'Untitled'} on the map`}>Put on map</button>
                </li>
              );
            })}
          </ul>
          {unplaced.length > 200 && <p className="muted small">And {unplaced.length - 200} more.</p>}
        </section>
      )}
    </div>
  );
}
