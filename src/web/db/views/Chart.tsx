import { aggregate, cellText, groupRows, groupable, kindOf, NO_VALUE, type Column, type Computer, type DbInfo, type DbRow, type View } from '../../../shared/dbcore';
import type { ViewProps } from '../shared';
import './views.css';

/* ---------- chart ---------- */

export type ChartKind = NonNullable<View['chart']>['kind'];
export type ChartAgg = NonNullable<NonNullable<View['chart']>['agg']>;
export const CHART_KINDS: { v: ChartKind; label: string }[] = [
  { v: 'bar', label: 'Vertical bars' },
  { v: 'hbar', label: 'Horizontal bars' },
  { v: 'line', label: 'Line' },
  { v: 'donut', label: 'Donut' },
];
export const CHART_AGGS: { v: ChartAgg; label: string }[] = [
  { v: 'count', label: 'Count of rows' },
  { v: 'sum', label: 'Sum' },
  { v: 'average', label: 'Average' },
  { v: 'min', label: 'Min' },
  { v: 'max', label: 'Max' },
];

/** Columns a chart can put on its X axis (one bar per group). */
export const chartXCols = (schema: Column[]) => schema.filter((c) => groupable(c, false));
/** Columns a chart can sum, average, etc.: numbers, and formulas or rollups that give numbers. */
export const chartYCols = (schema: Column[], comp?: Computer, db?: DbInfo) => schema.filter((c) => kindOf(c, comp, db) === 'number');

export type ChartPoint = { key: string; label: string; value: number; text: string };
export type ChartData = { x: Column; y: Column | null; agg: ChartAgg; yLabel: string; points: ChartPoint[] };

/**
 * What a chart shows: one point per group of the X column (in the order groupRows gives),
 * valued by the row count or by sum/average/min/max of a number column.
 * Returns null when there is no usable X column.
 */
export function chartData(view: View, schema: Column[], rows: DbRow[], comp: Computer, db?: DbInfo): ChartData | null {
  const cfg = view.chart;
  const x = schema.find((c) => c.id === cfg?.x && groupable(c, false));
  if (!cfg || !x) return null;
  const y = cfg.agg && cfg.agg !== 'count' ? chartYCols(schema, comp, db).find((c) => c.id === cfg.y) ?? null : null;
  const agg: ChartAgg = y ? cfg.agg! : 'count';
  const groups = groupRows(x, rows, comp).filter((g) => g.key !== NO_VALUE || g.rows.length);
  const points = groups.map((g) => {
    let value: number;
    let text: string;
    if (!y) {
      value = g.rows.length;
      text = String(value);
    } else {
      const v = aggregate(agg, g.rows.map((r) => comp.value(r.id, y)), 'number');
      value = typeof v === 'number' && Number.isFinite(v) ? v : 0;
      text = typeof v === 'number' ? cellText(y, v) : '';
    }
    return { key: g.key, label: g.label || 'Empty', value, text };
  });
  const yLabel = y ? `${CHART_AGGS.find((a) => a.v === agg)!.label} of ${y.name}` : 'Count';
  return { x, y, agg, yLabel, points };
}

/** Round numbers for axis ticks: 0, step, 2*step ... covering max. */
export function niceTicks(max: number, want = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / want;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let t = 0; t < max + step * 0.999; t += step) out.push(Math.round(t * 1e9) / 1e9);
  return out;
}

const short = (s: string, n = 14) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const tickText = (n: number) => (Math.abs(n) >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : Math.abs(n) >= 1e4 ? `${Math.round(n / 100) / 10}k` : String(n));

export function ChartView({ view, schema, rows, comp, db, patchView, onSettings }: ViewProps) {
  const data = chartData(view, schema, rows, comp, db);
  if (!data) {
    return (
      <div className="empty-view">
        <p>A chart counts rows, or adds up a number field, for each value of a field you pick.</p>
        <button className="btn-secondary" onClick={onSettings}>Choose what to chart</button>
      </div>
    );
  }
  const kind = view.chart!.kind ?? 'bar';
  const has = data.points.some((p) => p.value !== 0);
  const title = `${data.yLabel} by ${data.x.name}`;
  return (
    <div className="chart" aria-label={`Chart: ${title}`}>
      <div className="vw-head">
        <strong>{title}</strong>
        <div className="seg" role="group" aria-label="Chart type">
          {CHART_KINDS.map((k) => (
            <button key={k.v} aria-pressed={kind === k.v} onClick={() => patchView({ chart: { ...view.chart!, kind: k.v } })}>{k.label}</button>
          ))}
        </div>
      </div>
      {!data.points.length || !has ? (
        <div className="empty-view" style={{ border: 0 }}>
          <p>Nothing to chart yet: {rows.length ? `every ${data.x.name} group is 0.` : 'no rows match this view.'}</p>
          <button className="btn-secondary" onClick={onSettings}>Change chart settings</button>
        </div>
      ) : (
        <>
          <div className="chart-box">
            {kind === 'donut' ? <Donut data={data} /> : kind === 'hbar' ? <HBars data={data} /> : <Columns data={data} line={kind === 'line'} />}
          </div>
          {kind === 'donut' && (
            <ul className="chart-legend" aria-hidden="true">
              {data.points.filter((p) => p.value > 0).map((p, i) => (
                <li key={p.key}><svg viewBox="0 0 12 12"><rect className={`seg-${i % 6}`} width="12" height="12" rx="3" /></svg>{p.label} <b>{p.text}</b></li>
              ))}
            </ul>
          )}
        </>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th scope="col">{data.x.name}</th><th scope="col">{data.yLabel}</th></tr></thead>
        <tbody>
          {data.points.map((p) => <tr key={p.key}><th scope="row">{p.label}</th><td>{p.text}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** Vertical bars, or a line through the same points. */
function Columns({ data, line }: { data: ChartData; line: boolean }) {
  const pts = data.points;
  const max = Math.max(...pts.map((p) => p.value), 0);
  const min = Math.min(...pts.map((p) => p.value), 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const bottom = min < 0 ? -niceTicks(-min).slice(-1)[0] : 0;
  const L = 52, T = 22, H = 220, B = 46;
  const slot = Math.max(48, Math.min(96, 560 / pts.length));
  const W = L + slot * pts.length + 12;
  const y = (v: number) => T + H - ((v - bottom) / (top - bottom)) * H;
  const cx = (i: number) => L + slot * i + slot / 2;
  const wide = W > 640;
  return (
    <svg viewBox={`0 0 ${W} ${T + H + B}`} width={W} className={wide ? 'wide' : undefined} role="img" aria-label={`${data.yLabel} by ${data.x.name}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={L} x2={W - 8} y1={y(t)} y2={y(t)} />
          <text x={L - 6} y={y(t) + 4} textAnchor="end">{tickText(t)}</text>
        </g>
      ))}
      <line className="axis" x1={L} x2={W - 8} y1={y(0)} y2={y(0)} />
      {line ? (
        <>
          <polyline className="line" points={pts.map((p, i) => `${cx(i)},${y(p.value)}`).join(' ')} />
          {pts.map((p, i) => (
            <g key={p.key}>
              <circle className="dot" cx={cx(i)} cy={y(p.value)} r={4.5}><title>{`${p.label}: ${p.text}`}</title></circle>
              <text className="val" x={cx(i)} y={y(p.value) - 9} textAnchor="middle">{p.text}</text>
            </g>
          ))}
        </>
      ) : (
        pts.map((p, i) => {
          const bw = slot * 0.62;
          const y0 = y(Math.max(0, p.value)), y1 = y(Math.min(0, p.value));
          return (
            <g key={p.key}>
              <rect className="bar" x={cx(i) - bw / 2} y={y0} width={bw} height={Math.max(1, y1 - y0)} rx={4} data-label={p.label}>
                <title>{`${p.label}: ${p.text}`}</title>
              </rect>
              <text className="val" x={cx(i)} y={y0 - 6} textAnchor="middle">{p.text}</text>
            </g>
          );
        })
      )}
      {pts.map((p, i) => (
        <text key={p.key} x={cx(i)} y={T + H + 18} textAnchor="middle">{short(p.label, Math.max(6, Math.floor(slot / 7)))}</text>
      ))}
    </svg>
  );
}

function HBars({ data }: { data: ChartData }) {
  const pts = data.points;
  const max = Math.max(...pts.map((p) => p.value), 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const L = 120, R = 64, Wd = 420, row = 34, T = 8;
  const W = L + Wd + R;
  const H = T + row * pts.length + 24;
  const x = (v: number) => L + (Math.max(0, v) / top) * Wd;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} role="img" aria-label={`${data.yLabel} by ${data.x.name}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid" x1={x(t)} x2={x(t)} y1={T} y2={H - 20} />
          <text x={x(t)} y={H - 6} textAnchor="middle">{tickText(t)}</text>
        </g>
      ))}
      <line className="axis" x1={L} x2={L} y1={T} y2={H - 20} />
      {pts.map((p, i) => {
        const cy = T + row * i + row / 2;
        return (
          <g key={p.key}>
            <text x={L - 8} y={cy + 4} textAnchor="end">{short(p.label, 16)}</text>
            <rect className="bar" x={L} y={cy - row * 0.32} width={Math.max(1, x(p.value) - L)} height={row * 0.64} rx={4} data-label={p.label}>
              <title>{`${p.label}: ${p.text}`}</title>
            </rect>
            <text className="val" x={x(p.value) + 6} y={cy + 4}>{p.text}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Donut({ data }: { data: ChartData }) {
  const pts = data.points.filter((p) => p.value > 0);
  const total = pts.reduce((a, p) => a + p.value, 0);
  const R = 100, r = 62, C = 120;
  const at = (f: number, rad: number) => {
    const a = f * Math.PI * 2 - Math.PI / 2;
    return `${C + rad * Math.cos(a)} ${C + rad * Math.sin(a)}`;
  };
  let acc = 0;
  const totalText = data.y ? cellText(data.y, Math.round(total * 1e10) / 1e10) : String(total);
  return (
    <svg viewBox="0 0 240 240" width={240} role="img" aria-label={`${data.yLabel} by ${data.x.name}`} style={{ margin: '0 auto' }}>
      {pts.map((p, i) => {
        const f0 = acc / total;
        acc += p.value;
        const f1 = acc / total;
        const cls = `slice seg-${i % 6}`;
        const tip = <title>{`${p.label}: ${p.text} (${Math.round((p.value / total) * 100)}%)`}</title>;
        if (pts.length === 1) {
          return (
            <path key={p.key} className={cls} fillRule="evenodd" data-label={p.label}
              d={`M ${C - R} ${C} a ${R} ${R} 0 1 0 ${2 * R} 0 a ${R} ${R} 0 1 0 ${-2 * R} 0 Z M ${C - r} ${C} a ${r} ${r} 0 1 1 ${2 * r} 0 a ${r} ${r} 0 1 1 ${-2 * r} 0 Z`}>
              {tip}
            </path>
          );
        }
        const big = f1 - f0 > 0.5 ? 1 : 0;
        return (
          <path key={p.key} className={cls} data-label={p.label}
            d={`M ${at(f0, R)} A ${R} ${R} 0 ${big} 1 ${at(f1, R)} L ${at(f1, r)} A ${r} ${r} 0 ${big} 0 ${at(f0, r)} Z`}>
            {tip}
          </path>
        );
      })}
      {data.agg !== 'average' && data.agg !== 'min' && data.agg !== 'max' && (
        <text className="total" x={C} y={C + 4} textAnchor="middle">{totalText}</text>
      )}
      <text x={C} y={C + 22} textAnchor="middle">{data.agg === 'count' ? 'rows' : data.agg === 'sum' ? 'total' : ''}</text>
    </svg>
  );
}
