// Slop guard for the app: fails on banned words and em dashes in text people read, and on
// banned looks (shadows, gradients) in the CSS. Word list from Mack's site slop guard
// (mack-site-deploy scripts/slop.js) plus the "Own Your" style rules. Usage: node scripts/slop-check.mjs
import fs from 'node:fs';
import path from 'node:path';

const BANNED = [
  /\bI hope (this|you)\b/i, /\bwanted to reach out\b/i, /\bcame across\b/i, /\bquick question\b/i,
  /\breach(ing)? out\b/i, /\bcircle back\b/i, /\btouch base\b/i, /\bleverag(e|es|ed|ing)\b/i, /\butiliz/i,
  /\bsolutions?\b/i, /\bat your earliest convenience\b/i, /\bI'?d love to\b/i, /\bexcited to\b/i,
  /\bsynerg/i, /\balign(s|ed|ment)?\b/i, /\bunlock(s|ed|ing)?\b/i, /\blet me know if you have any questions\b/i,
  /\bsuperpower/i, /\bgame[- ]changer/i, /\bseamless/i, /\bempower/i, /\bunleash/i, /\belevate/i,
  /\brevolutioni[sz]e/i, /\bcutting[- ]edge\b/i, /\bdelve\b/i, /\bAI-powered\b/i, /\bblazing/i,
  /—|&mdash;/,
];
const CSS_BANNED = [/box-shadow\s*:(?!\s*none)/i, /text-shadow\s*:(?!\s*none)/i, /gradient\(/i, /backdrop-filter/i, /#63e6be/i];

// Words people read in the app: JSX text and string literals. Comments and code are skipped.
function visibleText(src) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const jsx = [...noComments.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]);
  const strs = [...noComments.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return [...jsx, ...strs].filter((s) => /[a-z]{3,}\s+[a-z]/i.test(s) || /—/.test(s));
}

const hits = [];
const walk = (dir, fn) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(dir, e.name), fn) : fn(path.join(dir, e.name))));
for (const root of ['src/web', 'src/demo', 'src/server']) {
  walk(root, (f) => {
    const src = fs.readFileSync(f, 'utf8');
    if (/\.(tsx?|mjs)$/.test(f)) {
      // Server text only counts where it reaches people: error messages and warnings.
      const lines = f.startsWith('src/server') ? visibleText(src).filter((s) => /[.!?]$|^[A-Z]/.test(s)) : visibleText(src);
      for (const s of lines) for (const re of BANNED) if (re.test(s)) hits.push(`${f}: "${s.match(re)[0]}" in "${s.trim().slice(0, 110)}"`);
    }
    if (f.endsWith('.css')) src.split('\n').forEach((l, i) => CSS_BANNED.forEach((re) => re.test(l) && hits.push(`${f}:${i + 1}: ${l.trim()}`)));
    if (f.endsWith('.html')) for (const re of BANNED) { const m = src.replace(/<[^>]+>/g, ' ').match(re); if (m) hits.push(`${f}: "${m[0]}"`); }
  });
}
if (!hits.length) { console.log('No slop found.'); process.exit(0); }
console.log(hits.join('\n') + `\n\n${hits.length} hit(s).`);
process.exit(1);
