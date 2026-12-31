import { useSyncExternalStore } from 'react';
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { callout } from './callout';
import { equation, math } from './math';
import { toc } from './toc';
import { columns, column } from './columns';
import { synced } from './synced';
import { createReactInlineContentSpec } from '@blocknote/react';
import { mentionConfig, personMentionConfig } from '../shared/mention';
import { api, type PersonInfo, type TreeItem } from './api';
import { dateMention } from './datemention';
import { embed, bookmark } from './embed';
import { recording } from './recording';

// Current titles of every page, fed from the sidebar tree, so a mention shows the live title.
let titles = new Map<string, string>();
let icons = new Map<string, string>();
const listeners = new Set<() => void>();
export function setTitles(tree: TreeItem[]) {
  const next = new Map(tree.map((t) => [t.id, t.title || 'Untitled']));
  if (next.size === titles.size && [...next].every(([k, v]) => titles.get(k) === v) && tree.every((t) => (t.icon ?? undefined) === icons.get(t.id))) return;
  titles = next;
  icons = new Map(tree.filter((t) => t.icon).map((t) => [t.id, t.icon!]));
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useTitles = () => useSyncExternalStore(subscribe, () => titles);

function Mention({ pageId, title }: { pageId: string; title: string }) {
  const map = useTitles();
  const live = map.get(pageId);
  // Not in the tree once loaded means trashed or deleted: show the saved title, muted.
  return (
    <a className={`${live === undefined && map.size ? 'mention mention-gone' : 'mention'}${icons.get(pageId) ? ' has-icon' : ''}`} href={`/p/${pageId}`} data-mention="">
      {icons.get(pageId) && <span className="mention-icon">{icons.get(pageId)} </span>}
      {live ?? (title || 'Untitled')}
    </a>
  );
}

export const mention = createReactInlineContentSpec(mentionConfig, {
  render: ({ inlineContent }) => <Mention pageId={inlineContent.props.pageId} title={inlineContent.props.title} />,
});

// People in this workspace, for @-mentions; a person mention shows their current name.
let people: PersonInfo[] = [];
let peopleById = new Map<string, PersonInfo>();
const peopleListeners = new Set<() => void>();
let peopleLoad: Promise<PersonInfo[]> | null = null;
export function setPeople(list: PersonInfo[]) {
  people = list;
  peopleById = new Map(list.map((p) => [p.id, p]));
  peopleListeners.forEach((l) => l());
}
/** Read the workspace's people once (again with `fresh`). */
export function loadPeople(fresh = false): Promise<PersonInfo[]> {
  if (!peopleLoad || fresh) {
    peopleLoad = api
      .people()
      .then((l) => {
        setPeople(l.map(({ id, name, color }) => ({ id, name, color })));
        return people;
      })
      .catch(() => people);
  }
  return peopleLoad;
}
export const getPeople = () => people;
const subscribePeople = (l: () => void) => (peopleListeners.add(l), () => void peopleListeners.delete(l));
export const usePeople = () => useSyncExternalStore(subscribePeople, () => peopleById);

export function PersonChip({ userId, name }: { userId: string; name: string }) {
  const map = usePeople();
  const p = map.get(userId);
  return (
    <span className={`person-mention${!p && map.size ? ' person-gone' : ''}`} data-person={userId}>
      @{p?.name ?? (name || 'someone')}
    </span>
  );
}

export const personMention = createReactInlineContentSpec(personMentionConfig, {
  render: ({ inlineContent }) => <PersonChip userId={inlineContent.props.userId} name={inlineContent.props.name} />,
});

export const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, callout: callout(), equation: equation(), toc: toc(), columns: columns(), column: column(), synced: synced(), embed: embed(), bookmark: bookmark(), recording: recording() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention, person: personMention, math, datemention: dateMention },
});
