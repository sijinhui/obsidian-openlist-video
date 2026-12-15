const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const code = ['planner.js', 'openlist.js', 'settings.js', 'sync.js', 'live-covers.js', 'player.js'].map(
  read,
).join('\n');
new Function(code);
const out = path.join(__dirname, 'dist');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'main.js'), code);
fs.writeFileSync(path.join(out, 'styles.css'), read('styles.css') + '\n' + read('sync.css'));
fs.writeFileSync(path.join(out, 'manifest.json'), read('manifest.json'));
