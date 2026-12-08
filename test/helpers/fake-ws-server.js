'use strict';
// A minimal WebSocket server (RFC 6455, text frames only) for testing the Realtime voice against Node's
// real built-in WebSocket client: no npm dependency. `onMessage(obj, sendJSON, socket)` gets each JSON
// message the client sends; `seen` records the upgrade request (url, headers).
const http = require('http');
const crypto = require('crypto');

function frame(text) {
  const payload = Buffer.from(text, 'utf8');
  let head;
  if (payload.length < 126) head = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([head, payload]);
}

async function startFakeWsServer(onMessage, { reject } = {}) {
  const seen = { upgrades: [], messages: [] };
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const sockets = new Set();
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    seen.upgrades.push({ url: req.url, headers: req.headers });
    if (reject) { socket.end(`HTTP/1.1 ${reject} Nope\r\nContent-Length: 0\r\n\r\n`); return; }
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const sendJSON = (o) => { if (!socket.destroyed) socket.write(frame(JSON.stringify(o))); };
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const masked = buf[1] & 0x80;
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        buf = buf.subarray(need);
        if (op === 0x8) { socket.end(Buffer.from([0x88, 0])); return; }
        if (op === 0x1) {
          const obj = JSON.parse(data.toString('utf8'));
          seen.messages.push(obj);
          onMessage(obj, sendJSON, socket);
        }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
}

module.exports = { startFakeWsServer };
