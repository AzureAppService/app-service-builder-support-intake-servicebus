const form = document.querySelector('#request');
const submit = form.querySelector('button');
const connection = document.querySelector('#connection');
const receipt = document.querySelector('#receipt');
const peek = document.querySelector('#peek');
const complete = document.querySelector('#complete');
const result = document.querySelector('#triage-result');
const messages = document.querySelector('#messages');

async function api(path, body) {
  const response = await fetch(`/api/${path}`, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The API did not return JSON. Check your sign-in and deployment.');
  }
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `Request failed (${response.status}).`);
  return value;
}

try {
  const { configured } = await api('status');
  connection.textContent = configured ? 'Service Bus queue configured' : 'Set up the Service Bus connection before sending.';
  submit.disabled = peek.disabled = !configured;
} catch (error) {
  connection.textContent = error.message;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  receipt.textContent = 'Sending request…';
  try {
    const { id } = await api('requests', Object.fromEntries(new FormData(form)));
    receipt.textContent = `Request queued. Reference: ${id}`;
    form.reset();
  } catch (error) {
    receipt.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

function showQueue(tickets) {
  messages.replaceChildren();
  for (const ticket of tickets) {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    const details = document.createElement('p');
    const meta = document.createElement('small');
    title.textContent = ticket.subject;
    details.textContent = ticket.details;
    meta.textContent = `${ticket.category} · ${ticket.id}`;
    row.append(title, details, meta);
    messages.append(row);
  }
  complete.disabled = tickets.length === 0;
}

async function triage(action) {
  peek.disabled = complete.disabled = true;
  messages.replaceChildren();
  result.textContent = 'Checking the queue…';
  try {
    const summary = await action();
    result.textContent = summary;
  } catch (error) {
    result.textContent = error.message;
  } finally {
    peek.disabled = false;
  }
}

peek.addEventListener('click', () => triage(async () => {
  const { messages: tickets } = await api('triage');
  showQueue(tickets);
  return tickets.length ? `Showing ${tickets.length} queued request(s).` : 'The queue is empty.';
}));

complete.addEventListener('click', () => {
  if (!window.confirm('Complete the next available ticket? It may differ from the preview if someone else is triaging.')) return;
  return triage(async () => {
    const { completed } = await api('triage/complete', { confirm: true });
    const summary = completed ? `Completed request ${completed.id}.` : 'No request was available to complete.';
    try {
      const { messages: tickets } = await api('triage');
      showQueue(tickets);
      return summary;
    } catch (error) {
      return `${summary} Queue refresh failed: ${error.message}`;
    }
  });
});
