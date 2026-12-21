// Types and helpers shared by the database screen and its views.
import type { Column, View, DbInfo, ViewType } from '../../shared/dbcore';
import type { Computer } from '../../shared/dbcore';
import type { CellComments, TreeItem } from '../api';
import { navigate } from '../router';

export type Row = { id: string; title: string; icon?: string | null; cover?: string | null; props: Record<string, any>; head_rev: number; position: number; created_at: number; updated_at: number; created_by?: string | null; edited_by?: string | null };
export type SaveRow = (rowId: string, patch: { title?: string; props?: Record<string, any> }) => void;
/** Adds a row and gives back its id (undefined if it couldn't be added). */
export type AddRow = (props?: Record<string, any>) => Promise<string | undefined>;

/** What every view gets. rows are already filtered and sorted by the view's settings. */
export type ViewProps = {
  dbId: string;
  view: View;
  schema: Column[];
  rows: Row[];
  /** this database (all rows, unfiltered) as the engine sees it */
  db: DbInfo;
  /** computes formula, rollup and time values: comp.value(row.id, col) */
  comp: Computer;
  saveRow: SaveRow;
  addRow: AddRow;
  /** save a change to this view's settings */
  patchView: (p: Partial<View>) => void;
  onSettings: () => void;
  onEditCol: (c: Column) => void;
  onAddOption: (colId: string, opt: string) => void;
  tree: TreeItem[];
  /** open comments per row and property (table cells show a count) */
  comments?: CellComments;
  /** rows added in this screen: always drawn, even past the "Load more" limit */
  fresh?: Set<string>;
  /** reload rows and the sidebar after something added rows elsewhere (a button) */
  reload?: () => void;
};

export const VIEW_LABEL: Record<ViewType, string> = {
  table: 'Table',
  board: 'Board',
  calendar: 'Calendar',
  list: 'List',
  gallery: 'Gallery',
  map: 'Map',
  timeline: 'Timeline',
  chart: 'Chart',
};

export const newId = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function open(e: React.MouseEvent, id: string) {
  e.preventDefault();
  navigate(`/p/${id}`);
}

/** Columns this view shows (title first), minus the ones hidden in it. */
export function shownCols(schema: Column[], view: View): Column[] {
  const hidden = new Set(view.hidden ?? []);
  return schema.filter((c) => c.type === 'title' || !hidden.has(c.id));
}
