// Sample notes for the preview, made through the same Store calls the real app uses.
import type { Store, Column } from '../server/store';
import type { Block } from '../server/text';

const t = (text: string, styles: Record<string, boolean> = {}) => ({ type: 'text', text, styles });
const para = (...c: unknown[]): Block => ({ type: 'paragraph', content: c, children: [] });
const head = (text: string, level = 2): Block => ({ type: 'heading', props: { level }, content: [t(text)], children: [] });
const todo = (text: string, checked = false): Block => ({ type: 'checkListItem', props: { checked }, content: [t(text)], children: [] });
const bullet = (text: string): Block => ({ type: 'bulletListItem', content: [t(text)], children: [] });

export function seed(store: Store) {
  const welcome = store.create({ title: 'Start here', icon: '👋', cover: 'color:teal' });
  const plan = store.create({ title: 'Q1 plan', icon: '🎯' });
  store.setFavorite(plan.id, true);
  const mention = (pageId: string, title: string) => ({ type: 'mention', props: { pageId, title } });
  store.save(welcome.id, {
    baseRev: 1,
    clientId: 'seed',
    content: [
      { type: 'callout', props: { icon: '💡', tone: 'yellow' }, content: [t('This is a preview of Own Your Notes that runs entirely in your browser. Everything you change is kept on this device only.')], children: [] },
      head('Try these'),
      todo('Type / on an empty line to add headings, to-dos, toggles, quotes or code'),
      todo('Open the Content calendar and drag a card to another column'),
      todo('Switch the Content calendar to its Calendar view'),
      todo('Open Q1 plan, then History, and restore an older version'),
      { type: 'checkListItem', props: { checked: false }, content: [t('Type @ and a page name to link to it. This links to '), mention(plan.id, 'Q1 plan'), t(': rename that page and this link follows.')], children: [] },
      todo('Hover the title to add an icon or a cover to any page'),
      todo('Pick Dark at the bottom of the sidebar'),
      todo('Type /callout for a highlighted note like the one above'),
      todo('Type /equation for math. Click the one below to edit it'),
      { type: 'equation', props: { latex: '\\text{Yield on cost} = \\frac{\\text{NOI}}{\\text{Total cost}}' }, children: [] } as Block,
      todo('Type /2 columns to put blocks side by side, like these two'),
      {
        type: 'columns',
        props: {},
        children: [
          { type: 'column', props: { width: 1 }, children: [para(t('This is the left column. Drag blocks into it or out of it.'))] },
          { type: 'column', props: { width: 1 }, children: [para(t('And this is the right one. On a phone the columns stack.'))] },
        ],
      } as Block,
      todo('Drag a page in the sidebar above or below another to reorder it, or onto it to put it inside'),
      todo('Tap Favorite at the top of a page to pin it to the top of the sidebar'),
      todo('Make a new page and start it from the Meeting notes template'),
      todo('Tap Search in the sidebar (or press Ctrl+K) and look for "habits"'),
      todo('Move a page to Trash, then bring it back'),
      head('Not in this preview'),
      para(t('Notion import, the Markdown folder, backups and live editing between devices need the self-hosted app, because they run on your own computer or server.')),
    ],
  });

  const versions: Block[][] = [
    [head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday')],
    [head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday'), head('This week'), todo('Export the Notion workspace', true), todo('Import it and check the databases')],
    [
      head('Goals'), bullet('Move the team wiki out of Notion'), bullet('Weekly review every Friday'), bullet('Write every day, even badly'),
      head('This week'), todo('Export the Notion workspace', true), todo('Import it and check the databases', true), todo('Share the board with the team'),
      para(t('Notes stay as plain Markdown in the data folder, so nothing is stuck in an app.')),
    ],
  ];
  let rev = 1;
  versions.forEach((content, i) => {
    const r = store.save(plan.id, { baseRev: rev, content, clientId: `seed-${i}` });
    if (r.ok) rev = r.rev;
  });

  const db = store.create({ title: 'Content calendar', kind: 'database' });
  const schema: Column[] = [
    ...(store.get(db.id).schema ?? []),
    { id: 'status', name: 'Status', type: 'select', options: ['Idea', 'Drafting', 'Editing', 'Published'] },
    { id: 'due', name: 'Due', type: 'date' },
    { id: 'tags', name: 'Tags', type: 'multi_select', options: ['Guide', 'Story', 'Update'] },
  ];
  store.setSchema(db.id, schema);
  const now = new Date();
  const day = (d: number) => {
    const x = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  const rows: [string, string, string | null, string[]][] = [
    ['How we moved off Notion in an afternoon', 'Published', day(-10), ['Story']],
    ['Self-hosting on a small server', 'Editing', day(2), ['Guide']],
    ['Five habits for a tidy workspace', 'Drafting', day(5), ['Guide']],
    ['Year in review', 'Drafting', day(12), ['Story']],
    ['Board view tips', 'Idea', null, ['Guide']],
    ['What changed this month', 'Idea', null, ['Update']],
    ['Keeping notes for ten years', 'Idea', null, ['Story']],
  ];
  for (const [title, status, due, tags] of rows) store.create({ parentId: db.id, title, props: { status, due, tags } });
  store.setViews(db.id, [
    { id: 'board', name: 'Board', type: 'board', groupBy: 'status' },
    { id: 'table', name: 'Table', type: 'table' },
    { id: 'cal', name: 'Calendar', type: 'calendar', dateCol: 'due' },
  ]);

  const reading = store.create({ title: 'Reading notes' });
  store.save(reading.id, {
    baseRev: 1,
    clientId: 'seed',
    content: [
      para(t('A normal page with pages inside it. Add one with / then "Page inside".')),
      head('Ideas worth keeping'),
      bullet('Write things down the day you learn them'),
      bullet('Small habits beat big plans'),
    ],
  });
  store.create({
    title: 'Meeting notes',
    icon: '📝',
    template: true,
    content: [head('Who'), bullet(''), head('Decisions'), bullet(''), head('Next steps'), todo('')],
  });
}
