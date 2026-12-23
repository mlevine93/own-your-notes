// Sample notes for the preview, made through the same Store calls the real app uses.
import type { Store, Column } from '../server/store';
import type { Block } from '../server/text';

const t = (text: string, styles: Record<string, boolean> = {}) => ({ type: 'text', text, styles });
const para = (...c: unknown[]): Block => ({ type: 'paragraph', content: c, children: [] });
const head = (text: string, level = 2): Block => ({ type: 'heading', props: { level }, content: [t(text)], children: [] });
const todo = (text: string, checked = false): Block => ({ type: 'checkListItem', props: { checked }, content: [t(text)], children: [] });
const bullet = (text: string): Block => ({ type: 'bulletListItem', content: [t(text)], children: [] });

export function seed(store: Store) {
  const welcome = store.create({ title: 'Start here', cover: 'color:sand' });
  const plan = store.create({ title: 'Weekend in Vermont' });
  store.setFavorite(plan.id, true);
  const mention = (pageId: string, title: string) => ({ type: 'mention', props: { pageId, title } });
  store.save(welcome.id, {
    baseRev: 1,
    clientId: 'seed',
    content: [
      { type: 'callout', props: { icon: '👋', tone: 'yellow' }, content: [t('This is the real app, running in your browser with a few sample notes. Change anything you like. It stays on this device.')], children: [] },
      head('Five things to try'),
      todo('Tick this box'),
      todo('Click New page and write something'),
      todo('Open House projects and drag a card to Done'),
      { type: 'checkListItem', props: { checked: false }, content: [t('Open '), mention(plan.id, 'Weekend in Vermont'), t(', click History and bring back an older version')], children: [] },
      todo('Click Search and look for "cider"'),
      head('When you want more'),
      bullet('Type / on an empty line for headings, to-dos, pictures, tables and more'),
      bullet('Type @ and a page name to link to that page'),
      bullet('Hover a page title to add an icon or a cover'),
      bullet('Look at House projects as a table or a calendar'),
      bullet('Start a new page from the Meeting notes template'),
      head('What the demo leaves out'),
      para(t('Backups, sharing with other people and using it on more than one device. Those come with the app itself.')),
    ],
  });

  // A trip, written in three sittings, so History has something to show.
  const steps = [bullet('Friday: drive up after work, dinner in town'), bullet('Saturday: hike in the morning, cider in the afternoon'), bullet('Sunday: big breakfast, home by 4')];
  const versions: Block[][] = [
    [para(t('Leave early Saturday and skip the traffic?')), head('The plan'), ...steps.slice(0, 2)],
    [head('The plan'), ...steps, head('Pack'), todo('Hiking boots'), todo('Rain jackets')],
    [head('The plan'), ...steps, head('Pack'), todo('Hiking boots', true), todo('Rain jackets', true), todo('Phone chargers'), todo('Snacks for the drive')],
  ];
  let rev = 1;
  versions.forEach((content, i) => {
    const r = store.save(plan.id, { baseRev: rev, content, clientId: `seed-${i}` });
    if (r.ok) rev = r.rev;
  });

  const db = store.create({ title: 'House projects', kind: 'database' });
  const schema: Column[] = [
    ...(store.get(db.id).schema ?? []),
    { id: 'status', name: 'Status', type: 'select', options: ['To do', 'Doing', 'Done'] },
    { id: 'room', name: 'Room', type: 'select', options: ['Kitchen', 'Bathroom', 'Bedroom', 'Outside'] },
    { id: 'due', name: 'Due', type: 'date' },
  ];
  store.setSchema(db.id, schema);
  const now = new Date();
  const day = (d: number) => {
    const x = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  };
  const rows: [string, string, string, string | null][] = [
    ['Fix the leaky faucet', 'To do', 'Kitchen', day(2)],
    ['Clean the gutters', 'To do', 'Outside', day(5)],
    ['New shower curtain', 'To do', 'Bathroom', null],
    ['Paint the bedroom', 'Doing', 'Bedroom', day(3)],
    ['Hang the shelves', 'Doing', 'Kitchen', day(-1)],
    ['Replace the porch light', 'Done', 'Outside', day(-6)],
  ];
  for (const [title, status, room, due] of rows) store.create({ parentId: db.id, title, props: { status, room, due } });
  store.setViews(db.id, [
    { id: 'board', name: 'Board', type: 'board', groupBy: 'status' },
    { id: 'table', name: 'Table', type: 'table' },
    { id: 'cal', name: 'Calendar', type: 'calendar', dateCol: 'due' },
  ]);

  const books = store.create({ title: 'Books to read' });
  store.save(books.id, {
    baseRev: 1,
    clientId: 'seed',
    content: [
      head('Next up'),
      todo('Project Hail Mary, Andy Weir'),
      todo('The Overstory, Richard Powers'),
      head('Finished'),
      todo('Atomic Habits, James Clear', true),
    ],
  });
  const recipes = store.create({ title: 'Recipes' });
  store.save(recipes.id, {
    baseRev: 1,
    clientId: 'seed',
    content: [
      head('Sunday pancakes'),
      bullet('2 cups flour'),
      bullet('2 eggs'),
      bullet('1 and 1/2 cups milk'),
      bullet('1 tablespoon baking powder'),
      para(t('Whisk it, let it sit five minutes, then cook on medium until it bubbles.')),
    ],
  });
  store.create({
    title: 'Meeting notes',
    template: true,
    content: [head('Who'), bullet(''), head('Decisions'), bullet(''), head('Next steps'), todo('')],
  });
}
