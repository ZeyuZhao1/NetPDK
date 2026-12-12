import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import worker from '../cloud/worker.js';
mkdirSync('.sites-runtime', { recursive: true });
const sqlite = new DatabaseSync('.sites-runtime/rooms.sqlite');
if (!sqlite.prepare("SELECT name FROM sqlite_master WHERE name='rooms'").get())
  sqlite.exec(readFileSync('drizzle/0000_rooms.sql', 'utf8'));
const DB = {
  prepare(sql) {
    let values = [];
    return {
      bind(...args) {
        values = args;
        return this;
      },
      async first() {
        return sqlite.prepare(sql).get(...values) || null;
      },
      async run() {
        const r = sqlite.prepare(sql).run(...values);
        return { meta: { changes: Number(r.changes) } };
      },
    };
  },
};
const portIndex = process.argv.indexOf('--port');
const port = portIndex < 0 ? 5173 : Number(process.argv[portIndex + 1]);
const server = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(['GET', 'HEAD'].includes(req.method) ? {} : { body: Buffer.concat(chunks) }),
    });
    const response = await worker.fetch(request, { DB });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500);
    res.end('Local server error');
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${port}`));
