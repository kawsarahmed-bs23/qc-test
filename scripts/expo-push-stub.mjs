import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';

const logFile = process.argv[2] ?? process.env.EXPO_STUB_LOG;
const port = Number(process.argv[3] ?? process.env.EXPO_STUB_PORT ?? 7199);

if (!logFile) {
  console.error('Usage: node tools/expo-push-stub.mjs <log file> [port]');
  process.exit(1);
}

const tokensByTicket = new Map();

function log(entry) {
  fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}

function answer(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendTickets(messages) {
  return messages.map((message) => {
    const token = String(message.to ?? '');
    if (token.includes('-Gone-')) {
      return { status: 'error', message: `"${token}" is not a registered push notification recipient`, details: { error: 'DeviceNotRegistered' } };
    }

    const id = crypto.randomUUID();
    tokensByTicket.set(id, token);
    return { status: 'ok', id };
  });
}

function receipts(ids) {
  const data = {};
  for (const id of ids) {
    const token = tokensByTicket.get(id);
    if (token === undefined) continue;
    data[id] = token.includes('-ReceiptGone-')
      ? { status: 'error', message: 'The device cannot receive push notifications anymore', details: { error: 'DeviceNotRegistered' } }
      : { status: 'ok' };
  }
  return data;
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const text = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      answer(res, 400, { errors: [{ code: 'VALIDATION_ERROR', message: 'unreadable JSON' }] });
      return;
    }

    const at = new Date().toISOString();
    const auth = req.headers.authorization ? 'Bearer ***' : '';
    const path = (req.url ?? '').split('?')[0];

    if (req.method === 'POST' && path.endsWith('/getReceipts')) {
      const ids = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const data = receipts(ids);
      log({ at, method: req.method, url: req.url, auth, messages: [], ids, receipts: data });
      answer(res, 200, { data });
      return;
    }

    if (req.method === 'POST') {
      const messages = Array.isArray(body) ? body : body ? [body] : [];
      const data = sendTickets(messages);
      log({ at, method: req.method, url: req.url, auth, messages, tickets: data });
      answer(res, 200, { data });
      return;
    }

    answer(res, 404, { errors: [{ code: 'NOT_FOUND', message: 'POST /push/send or /push/getReceipts' }] });
  });
});

server.listen(port, () => {
  console.log(`Expo push stub on http://localhost:${port}/push/send, logging to ${logFile}`);
});
