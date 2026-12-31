// Local stand-in for S3 and the ticket reader (OCR), so ticket tests send nothing off this machine (QC-1291).
// Objects live in memory and are gone when the stub stops.
//
//   node scripts/s3-ocr-stub.mjs [port]        (default 7298)
//
// S3: start the Host and Drivers APIs with AWS_ENDPOINT_URL_S3=http://127.0.0.1:<port> (an IP address makes the SDK use
// path-style keys). Signatures are not checked. OCR: set Ocr:Url to http://127.0.0.1:<port>/batch_ocr/. The answer comes
// from a marker inside the uploaded file, E2EOCR{"ticket_number":"A1","date":"12/31/2026","net":"20.5"}; a file without
// one is a failed read. Admin API: GET /api/identity/hosts answers the JSON in STUB_HOST_FEED; point
// HostMaster:AdminApiBaseUrl here. TLS: the Drivers API presigns the photo link as https, so set STUB_TLS_PFX and
// STUB_TLS_PASSPHRASE to a certificate this machine trusts for 127.0.0.1 (an export of `dotnet dev-certs https`, kept
// outside the repo and deleted afterwards); the same port then answers http and https.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import crypto from 'node:crypto';

const port = Number(process.argv[2] ?? 7298);
// Stands in for the Admin API's host feed, so Identity and the APIs need no Admin API and no HOST_MASTER.
const hostFeed = process.env.STUB_HOST_FEED ?? '[]';
const objects = new Map();

function unchunk(body) {
  const parts = [];
  let at = 0;
  while (at < body.length) {
    const lineEnd = body.indexOf('\r\n', at);
    if (lineEnd < 0) break;
    const size = parseInt(body.subarray(at, lineEnd).toString('latin1').split(';')[0], 16);
    if (!size) break;
    parts.push(body.subarray(lineEnd + 2, lineEnd + 2 + size));
    at = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

function readOcr(body) {
  const text = body.toString('latin1');
  const fileName = /filename="?([^";\r\n]+)"?/.exec(text)?.[1] ?? 'ticket.jpg';
  const marker = /E2EOCR(\{[^}]*\})/.exec(text)?.[1];
  const result = marker ? [{ orientation: 0, ...JSON.parse(marker) }] : [];
  return {
    status: 'success',
    status_code: 200,
    response: { message: 'stub', results: [{ filename: fileName, status: marker ? 'success' : 'no-data', result }] },
  };
}

function send(res, status, body = '', headers = {}) {
  res.writeHead(status, { 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

function etag(buffer) {
  return `"${crypto.createHash('md5').update(buffer).digest('hex')}"`;
}

const handle = (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      const key = decodeURIComponent(url.pathname);
      let body = Buffer.concat(chunks);

      if (req.method === 'POST' && key.startsWith('/batch_ocr')) {
        send(res, 200, JSON.stringify(readOcr(body)), { 'Content-Type': 'application/json' });
        return;
      }

      if (req.method === 'GET' && key === '/api/identity/hosts') {
        return send(res, 200, hostFeed, { 'Content-Type': 'application/json' });
      }

      const copySource = req.headers['x-amz-copy-source'];
      if (req.method === 'PUT' && copySource) {
        const source = objects.get(`/${decodeURIComponent(String(copySource)).replace(/^\//, '')}`);
        if (!source) return send(res, 404, '<Error><Code>NoSuchKey</Code></Error>');
        objects.set(key, source);
        return send(res, 200, `<CopyObjectResult><ETag>${etag(source.body)}</ETag></CopyObjectResult>`, { 'Content-Type': 'application/xml' });
      }

      if (req.method === 'PUT') {
        const streaming = String(req.headers['x-amz-content-sha256'] ?? '').startsWith('STREAMING');
        if (streaming || String(req.headers['content-encoding'] ?? '').includes('aws-chunked')) body = unchunk(body);
        objects.set(key, { body, type: req.headers['content-type'] ?? 'application/octet-stream' });
        return send(res, 200, '', { ETag: etag(body) });
      }

      if (req.method === 'DELETE') {
        objects.delete(key);
        return send(res, 204);
      }

      const found = objects.get(key);
      if (!found) return send(res, 404, '<Error><Code>NoSuchKey</Code></Error>', { 'Content-Type': 'application/xml' });
      const headers = { 'Content-Type': found.type, ETag: etag(found.body), 'Last-Modified': new Date().toUTCString() };
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...headers, 'Content-Length': found.body.length });
        return res.end();
      }
      return send(res, 200, found.body, headers);
    });
};

const plain = http.createServer(handle);
const tlsPfx = process.env.STUB_TLS_PFX;
const secure = tlsPfx ? https.createServer({ pfx: fs.readFileSync(tlsPfx), passphrase: process.env.STUB_TLS_PASSPHRASE }, handle) : null;

net
  .createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.once('data', (first) => {
      socket.pause();
      socket.unshift(first);
      // A TLS handshake record starts with 0x16; anything else is plain HTTP.
      (first[0] === 0x16 && secure ? secure : plain).emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
  })
  .listen(port, '127.0.0.1', () => console.log(`s3 + ocr stub on http${secure ? ' and https' : ''}://127.0.0.1:${port}`));
