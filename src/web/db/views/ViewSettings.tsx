// Settings fields for the List, Gallery, Timeline, Chart and Map views, shown inside the View settings dialog.
import { groupable, type Column, type Computer, type DbInfo, type View } from '../../../shared/dbcore';
import { CHART_AGGS, CHART_KINDS, chartXCols, chartYCols, type ChartAgg, type ChartKind } from './Chart';
import { SCALES, type Scale } from './Timeline';

export function ExtraViewSettings({ view, schema, onChange, comp, db }: {
  view: View;
  schema: Column[];
  onChange: (p: Partial<View>) => void;
  /** optional: lets formula columns that give numbers be summed in charts */
  comp?: Computer;
  db?: DbInfo;
}) {
  switch (view.type) {
    case 'list': {
      const cols = schema.filter((c) => groupable(c, false));
      return (
        <label className="lbl">Group by
          <select className="field" aria-label="Group by" value={view.groupBy ?? ''} onChange={(e) => onChange({ groupBy: e.target.value || undefined })}>
            <option value="">No grouping</option>
            {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      );
    }
    case 'gallery': {
      const files = schema.filter((c) => c.type === 'files');
      return (
        <label className="lbl">Card preview
          <select className="field" aria-label="Card preview" value={view.preview ?? 'cover'} onChange={(e) => onChange({ preview: e.target.value })}>
            <option value="cover">Page cover</option>
            {files.map((c) => <option key={c.id} value={c.id}>First image in {c.name}</option>)}
            <option value="none">None</option>
          </select>
        </label>
      );
    }
    case 'map': {
      const places = schema.filter((c) => c.type === 'place');
      if (!places.length) return <p className="muted">Add a Place column first, then pick it here.</p>;
      return (
        <label className="lbl">Place
          <select className="field" aria-label="Place" value={view.placeCol ?? ''} onChange={(e) => onChange({ placeCol: e.target.value || undefined })}>
            <option value="">Choose a field</option>
            {places.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      );
    }
    case 'timeline': {
      const dated = schema.filter((c) => c.type === 'date');
      if (!dated.length) return <p className="muted">Add a Date column first, then pick it here.</p>;
      return (
        <>
          <label className="lbl">Start date
            <select className="field" aria-label="Start date" value={view.dateCol ?? ''} onChange={(e) => onChange({ dateCol: e.target.value || undefined })}>
              <option value="">Choose a field</option>
              {dated.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="lbl">End date
            <select className="field" aria-label="End date" value={view.endCol ?? ''} onChange={(e) => onChange({ endCol: e.target.value || undefined })}>
              <option value="">Same field (a date range)</option>
              {dated.filter((c) => c.id !== view.dateCol).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="lbl">Zoom
            <select className="field" aria-label="Zoom" value={view.scale ?? 'week'} onChange={(e) => onChange({ scale: e.target.value as Scale })}>
              {SCALES.map((s) => <option key={s.v} value={s.v}>{s.label}</option>)}
            </select>
          </label>
        </>
      );
    }
    case 'chart': {
      const cfg = view.chart ?? { kind: 'bar' as ChartKind, x: '' };
      const xs = chartXCols(schema);
      const ys = chartYCols(schema, comp, db);
      const set = (p: Partial<NonNullable<View['chart']>>) => onChange({ chart: { ...cfg, ...p } });
      const agg = cfg.agg ?? 'count';
      return (
        <>
          <label className="lbl">Chart type
            <select className="field" aria-label="Chart type" value={cfg.kind} onChange={(e) => set({ kind: e.target.value as ChartKind })}>
              {CHART_KINDS.map((k) => <option key={k.v} value={k.v}>{k.label}</option>)}
            </select>
          </label>
          <label className="lbl">X axis
            <select className="field" aria-label="X axis" value={cfg.x} onChange={(e) => set({ x: e.target.value })}>
              <option value="">Choose a field</option>
              {xs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="lbl">Y axis
            <select className="field" aria-label="Y axis" value={agg} onChange={(e) => {
              const a = e.target.value as ChartAgg;
              set(a === 'count' ? { agg: a, y: undefined } : { agg: a, y: cfg.y && ys.some((c) => c.id === cfg.y) ? cfg.y : ys[0]?.id });
            }}>
              {CHART_AGGS.map((a) => <option key={a.v} value={a.v} disabled={a.v !== 'count' && !ys.length}>{a.label}</option>)}
            </select>
          </label>
          {agg !== 'count' && (
            <label className="lbl">Number column
              <select className="field" aria-label="Number column" value={cfg.y ?? ''} onChange={(e) => set({ y: e.target.value || undefined })}>
                {ys.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          {!ys.length && <p className="muted small">Add a Number column to sum or average it.</p>}
        </>
      );
    }
    default:
      return null;
  }
}
