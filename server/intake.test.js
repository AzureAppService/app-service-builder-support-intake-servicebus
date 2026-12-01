import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createHandler } from './intake.js';
import { connectQueue } from './queue.js';

const staff = { 'x-ms-client-principal-id': 'test-staff', 'x-ms-client-principal-idp': 'aad' };
const sample = { category: 'Technical issue', subject: ' Export button ', details: 'Demo report does not download.' };

async function fixture(t, queue) {
  const server = createServer(createHandler({ queue, staffId: 'test-staff', staffProvider: 'aad' }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (path, body, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, body === undefined ?
    { headers } : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

test('accepts a request only after the send has resolved', async t => {
  const calls = [];
  const http = await fixture(t, { send: async ticket => { calls.push(ticket); } });
  const response = await http('requests', sample);
  assert.equal(response.status, 202);
  const { id } = await response.json();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, id);
  assert.equal(calls[0].subject, 'Export button');
});

test('invalid input, oversized bodies, and form-encoded requests cannot enqueue', async t => {
  const http = await fixture(t, { send: async () => assert.fail('Unexpected send') });
  assert.equal((await http('requests', { ...sample, category: 'unknown' })).status, 400);
  assert.equal((await http('requests', { ...sample, details: 'a'.repeat(9000) })).status, 413);
  assert.equal((await http('requests', sample, { 'content-type': 'text/plain' })).status, 415);
});

test('requires the configured staff identity and provider for both read and settlement', async t => {
  const waiting = [{ id: 'ticket-a' }];
  const http = await fixture(t, { peek: async () => waiting, completeNext: async () => waiting.shift() ?? null });
  assert.equal((await http('triage')).status, 403);
  assert.equal((await http('triage/complete', { confirm: true })).status, 403);
  assert.equal((await http('triage', undefined, { ...staff, 'x-ms-client-principal-idp': 'github' })).status, 403);
  assert.deepEqual(await (await http('triage', undefined, staff)).json(), { messages: [{ id: 'ticket-a' }] });
  assert.equal((await http('triage/complete', { confirm: false }, staff)).status, 400);
  assert.deepEqual(await (await http('triage/complete', { confirm: true }, staff)).json(), { completed: { id: 'ticket-a' } });
  assert.deepEqual(await (await http('triage', undefined, staff)).json(), { messages: [] });
});

test('reports the missing connection without simulating a queued request', async t => {
  const http = await fixture(t, null);
  assert.equal((await http('health')).status, 200);
  assert.deepEqual(await (await http('status')).json(), { configured: false });
  assert.equal((await http('requests', sample)).status, 503);
  assert.throws(() => connectQueue({ SERVICE_BUS_NAMESPACE: 'northstar' }, '127.0.0.1'), /FQDN/);
});
