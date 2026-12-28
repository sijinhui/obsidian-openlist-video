const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const authorPage = read('templates/01.视频视图/我的作者.md');
const code = 'const authorPageTemplate = ' + JSON.stringify(authorPage) + ';\n' + [
  'planner.js', 'openlist.js', 'settings.js', 'sync.js',
  'notebook-navigator.js', 'gallery-search.js', 'cover-cache.js', 'live-covers.js', 'following.js', 'player.js',
].map(read).join('\n');
new Function(code);
// Bundle local SVG masks so the three-file plugin also works offline on mobile.
const styles = read('styles.css').replace(/url\("(icons\/platforms\/[a-z0-9-]+\.svg)"\)/g, (_, file) =>
  `url("data:image/svg+xml;base64,${Buffer.from(read(file)).toString('base64')}")`,
);
const out = path.join(__dirname, 'dist');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'main.js'), code);
fs.writeFileSync(path.join(out, 'styles.css'), styles + '\n' + read('sync.css'));
fs.writeFileSync(path.join(out, 'manifest.json'), read('manifest.json'));
