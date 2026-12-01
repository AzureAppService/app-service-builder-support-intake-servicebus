import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHandler } from './intake.js';
import { connectQueue } from './queue.js';

const host = process.env.HOST ?? '0.0.0.0';
const queue = connectQueue(process.env, host);
const handler = createHandler({
  queue,
  staffId: process.env.SUPPORT_STAFF_ID,
  staffProvider: process.env.SUPPORT_STAFF_PROVIDER
});
const local = host === '127.0.0.1';
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']]
]);
const server = createServer(async (request, response) => {
  const asset = local && request.method === 'GET' && assets.get(request.url?.split('?')[0]);
  if (!asset) return handler(request, response);
  try {
    const body = await readFile(new URL(`../client/public/${asset[0]}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': `${asset[1]}; charset=utf-8` });
    response.end(body);
  } catch (error) {
    console.error('Local asset unavailable:', error.code);
    response.writeHead(500).end('Local asset unavailable.');
  }
});
server.listen(Number(process.env.PORT ?? 8080), host, () => {
  console.log(`Support intake listening on ${host}:${server.address().port}`);
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    server.close(async () => {
      try {
        await queue?.close();
      } catch (error) {
        console.error('Service Bus shutdown failed:', error.code ?? error.name);
        process.exitCode = 1;
      }
    });
  });
}
