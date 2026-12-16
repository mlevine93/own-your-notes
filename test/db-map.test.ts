// Map view: tile settings, map points from Place values, and the setting reaching the browser.
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import { mapConfig, pointOf, OSM_TILES, OSM_ATTRIBUTION } from '../src/shared/map.js';
import { validateView } from '../src/shared/dbcore.js';

const apps: ReturnType<typeof createApp>[] = [];
afterAll(async () => {
  for (const a of apps) await a.close();
});

describe('map tiles setting', () => {
  it('defaults to OpenStreetMap with its credit', () => {
    expect(mapConfig(undefined, undefined)).toEqual({ tiles: OSM_TILES, attribution: OSM_ATTRIBUTION });
    expect(OSM_TILES).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  });
  it('"off" turns the background map off', () => {
    // Their credit can't be replaced while their tiles are used.
    expect(mapConfig(undefined, 'Acme maps').attribution).toBe(`${OSM_ATTRIBUTION} · Acme maps`);
    expect(mapConfig('off', undefined)).toEqual({ tiles: null, attribution: '' });
  });
  it('another tile server needs https, {z}/{x}/{y} and a credit', () => {
    expect(mapConfig('https://tiles.example.com/{z}/{x}/{y}.png', '© Example')).toEqual({ tiles: 'https://tiles.example.com/{z}/{x}/{y}.png', attribution: '© Example' });
    expect(mapConfig('/tiles/{z}/{x}/{y}.png', '© Mine').tiles).toBe('/tiles/{z}/{x}/{y}.png');
    expect(() => mapConfig('http://tiles.example.com/{z}/{x}/{y}.png', 'x')).toThrow(/https/);
    expect(() => mapConfig('https://tiles.example.com/tile.png', 'x')).toThrow(/\{z\}/);
    expect(() => mapConfig('https://tiles.example.com/{z}/{x}/{y}.png', '')).toThrow(/ATTRIBUTION/);
  });
});

describe('map points', () => {
  it('come from a Place value with a latitude and longitude on the globe', () => {
    expect(pointOf({ address: 'x', lat: 30.2672, lon: -97.7431 })).toEqual([30.2672, -97.7431]);
    expect(pointOf({ address: 'x' })).toBeNull();
    expect(pointOf({ address: 'x', lat: 91, lon: 0 })).toBeNull();
    expect(pointOf({ address: 'x', lat: '30', lon: 0 })).toBeNull();
    expect(pointOf(null)).toBeNull();
    expect(pointOf([1, 2])).toBeNull();
  });
  it('a map view is a valid view', () => {
    expect(validateView({ id: 'v', name: 'Map', type: 'map', placeCol: 'loc' })).toBeNull();
  });
});

describe('the browser learns the tile server from /api/session', () => {
  it('sends the server\'s setting', async () => {
    const made = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-map-')), map: { tiles: null, attribution: '' } });
    apps.push(made);
    const s = await (await made.app.request('/api/session')).json();
    expect(s.map).toEqual({ tiles: null, attribution: '' });
    const d = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'oyn-map-')) });
    apps.push(d);
    expect((await (await d.app.request('/api/session')).json()).map.tiles).toBe(OSM_TILES);
  });
});
