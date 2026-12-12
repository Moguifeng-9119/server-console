// Keep hand-translated copy intact when refreshing the language switcher.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');

const LANGS = [
  { code: 'en', file: 'README.md', name: 'English' },
  { code: 'zh-CN', file: 'README.zh-CN.md', name: '简体中文' },
  { code: 'zh-TW', file: 'README.zh-TW.md', name: '繁體中文' },
  { code: 'ja', file: 'README.ja.md', name: '日本語' },
  { code: 'ko', file: 'README.ko.md', name: '한국어' },
  { code: 'es', file: 'README.es.md', name: 'Español' },
  { code: 'fr', file: 'README.fr.md', name: 'Français' },
  { code: 'de', file: 'README.de.md', name: 'Deutsch' },
  { code: 'ru', file: 'README.ru.md', name: 'Русский' },
  { code: 'pt-BR', file: 'README.pt-BR.md', name: 'Português (Brasil)' },
];

const version = require('../package.json').version;
const nav = LANGS.map(({ name, file }) => '[' + name + '](' + file + ')').join(' | ');
const fixNav = process.argv.includes('--write-nav');
const problems = [];
for (const { file } of LANGS) {
  const location = path.join(ROOT, file);
  let source = fs.readFileSync(location, 'utf8');
  const switcher = /^\[English\]\([^)]+\)(?:\s*\|\s*\[[^\]]+\]\([^)]+\))+[^\r\n]*/m;
  if (fixNav && switcher.test(source)) {
    source = source.replace(switcher, nav);
    fs.writeFileSync(location, source);
  }
  if (source.match(switcher)?.[0] !== nav) problems.push(file + ' needs the language switcher');
  for (const [, ref] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/i.test(ref)) continue;
    const local = path.resolve(ROOT, ref.split('#')[0]);
    if (!local.startsWith(ROOT + path.sep) || !fs.existsSync(local)) problems.push(file + ' references missing ' + ref);
  }
  for (const link of ['assets/demo/workflow.gif', 'assets/demo/workflow.webm', 'assets/screenshots/editor.png', 'assets/screenshots/queue.png',
    'assets/screenshots/workspace.png', 'assets/screenshots/backup.png', 'assets/screenshots/commands.png',
    'docs/VALIDATION-' + version + '.md', 'docs/RELEASE-v' + version + '.md']) {
    if (!source.includes('(' + link + ')')) problems.push(file + ' lacks ' + link);
  }
}
if (problems.length) throw new Error(problems.join('\n'));
console.log('Checked all ' + LANGS.length + ' localized README files.');
