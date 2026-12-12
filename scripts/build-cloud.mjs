import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFile(resolve(root, path), 'utf8');
// Bind the cloud layout to the page in one response. Keep the CSS endpoint
// for older clients and the separate versioned link in the LAN template.
const css = await read('static/css/style.css');
const html = (await read('templates/index.html'))
  .replace(/<link rel="stylesheet" href="\/static\/css\/style\.css[^"]*">/, () => '<style>' + css + '</style>')
  .replace(/<body[^>]*>/, '<body data-cloud="true">')
  .replace('https://cdn.socket.io/4.5.2/socket.io.min.js', '/static/js/cloud-transport.js?v=6');
const assets = { '/': { body: html, type: 'text/html; charset=utf-8' } };
for (const [path, type] of [
  ['static/css/style.css', 'text/css'],
  ['static/art/fan.svg', 'image/svg+xml'],
  ['static/js/rules.js', 'text/javascript'],
  ['static/js/variants.js', 'text/javascript'],
  ['static/js/main.js', 'text/javascript'],
  ['static/js/cloud-transport.js', 'text/javascript'],
])
  assets['/' + path] = { body: await read(path), type: type + '; charset=utf-8' };
const assetSource = 'export const assets = ' + JSON.stringify(assets) + ';\n';
await writeFile(resolve(root, 'cloud/assets.js'), assetSource);
await mkdir(resolve(root, 'dist/server'), { recursive: true });
await mkdir(resolve(root, 'dist/.openai'), { recursive: true });
const modules = ['static/js/variants.js', 'cloud/tables.js', 'cloud/team-ai.js'];
const shared = (await Promise.all(modules.map(read)))
  .map((source) => source.replace(/^import \{[^}]*\} from .*;\n/gm, ''))
  .join('\n');
const source =
  shared +
  '\n' +
  (await read('static/js/rules.js')) +
  '\n' +
  (await read('cloud/game.js')).replace(/^(import |export \{).*;\n/gm, '') +
  '\n' +
  assetSource +
  '\n' +
  (await read('cloud/worker.js')).replace(/^import \{[^}]*\} from .*;\n/gm, '');
await writeFile(resolve(root, 'dist/server/index.js'), source);
await cp(resolve(root, '.openai/hosting.json'), resolve(root, 'dist/.openai/hosting.json'));
await cp(resolve(root, 'drizzle'), resolve(root, 'dist/.openai/drizzle'), { recursive: true });
const built = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
if (typeof built.default.fetch !== 'function') throw new Error('Invalid Worker');
const response = await built.default.fetch(new Request('https://test.local/'), {});
if (response.status !== 200 || !(await response.text()).includes('data-cloud="true"'))
  throw new Error('Invalid page');
console.log('Built and validated Sites Worker artifact in dist/');
