import { randomUUID } from 'node:crypto';

const categories = ['Account access', 'Billing', 'Technical issue', 'Other'];

class InvalidRequest extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new InvalidRequest(415, 'Use application/json.');
  }
  const maxBytes = 8192;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      throw new InvalidRequest(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidRequest(400, 'Send valid JSON.');
  }
}

function ticket(input) {
  const subject = typeof input?.subject === 'string' ? input.subject.trim() : '';
  const details = typeof input?.details === 'string' ? input.details.trim() : '';
  if (subject.length < 5 || subject.length > 100 || details.length < 10 || details.length > 1000 ||
      !categories.includes(input?.category)) {
    throw new InvalidRequest(400, 'Choose a category and provide a 5–100 character subject and 10–1,000 character description.');
  }
  return { id: randomUUID(), category: input.category, subject, details, submittedAt: new Date().toISOString() };
}

export function createHandler({ queue, staffId, staffProvider }) {
  return async (request, response) => {
    try {
      const path = request.url?.split('?')[0];
      const method = request.method;
      if (path === '/api/health' && method === 'GET') return json(response, 200, { status: 'ok' });
      if (path === '/api/triage' || path === '/api/triage/complete') {
        if (!staffId || !staffProvider || request.headers['x-ms-client-principal-id'] !== staffId ||
            request.headers['x-ms-client-principal-idp'] !== staffProvider) {
          return json(response, 403, { error: 'Triage is available only to the configured staff account.' });
        }
      }
      if (path === '/api/status' && method === 'GET') return json(response, 200, { configured: Boolean(queue) });
      if (!((path === '/api/requests' && method === 'POST') ||
            (path === '/api/triage' && method === 'GET') ||
            (path === '/api/triage/complete' && method === 'POST'))) {
        return json(response, 404, { error: 'Route not found.' });
      }
      if (!queue) return json(response, 503, { error: 'The Service Bus queue is not configured.' });

      if (path === '/api/requests') {
        const requestTicket = ticket(await readJson(request));
        await queue.send(requestTicket);
        return json(response, 202, { id: requestTicket.id });
      }
      if (path === '/api/triage') return json(response, 200, { messages: await queue.peek() });

      const { confirm } = (await readJson(request)) ?? {};
      if (confirm !== true) throw new InvalidRequest(400, 'Confirm that the next available ticket should be completed.');
      return json(response, 200, { completed: await queue.completeNext() });
    } catch (error) {
      if (error instanceof InvalidRequest) return json(response, error.status, { error: error.message });
      console.error('Request failed:', error.name, error.code ?? '');
      return json(response, 503, { error: 'Service Bus is unavailable. Check the connection and queue permissions.' });
    }
  };
}
