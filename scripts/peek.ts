import { openDb } from '/home/claude/ownyournotes/src/server/db.js';
import { Store } from '/home/claude/ownyournotes/src/server/store.js';
const s = new Store(openDb(process.argv[2]));
const p: any = s.tree().find((x: any) => x.title === process.argv[3]);
console.log(JSON.stringify(s.get(p.id).content.map((b: any) => [b.type, JSON.stringify(b.content ?? b.props?.url ?? '').slice(0, 90)]), null, 0).slice(0, 3000));
