// node:path for the browser build: the calls the Notion importer makes, "/" paths only.
const norm = (p: string) => {
  const out: string[] = [];
  for (const s of p.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return '/' + out.join('/');
};
const basename = (p: string, ext = '') => {
  const b = p.slice(p.lastIndexOf('/') + 1);
  return ext && b.endsWith(ext) && b !== ext ? b.slice(0, -ext.length) : b;
};
const path = {
  sep: '/',
  resolve: (...ps: string[]) => norm(ps.reduce((a, p) => (p.startsWith('/') ? p : `${a}/${p}`), '/')),
  join: (...ps: string[]) => norm(ps.join('/')),
  dirname: (p: string) => p.slice(0, p.lastIndexOf('/')) || '/',
  basename,
  extname: (p: string) => /[^.](\.[^.]*)$/.exec(basename(p))?.[1] ?? '',
  relative: (from: string, to: string) => (to === from ? '' : to.startsWith(from + '/') ? to.slice(from.length + 1) : to),
};
export default path;
