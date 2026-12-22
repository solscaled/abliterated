// A pretend model for local use. It repeats what you say. DELAY is how long it takes to load, in ms from when this script starts.
// Messages starting with FLAKY fail twice first, and DOWN always fails, to test the retry.
import http from 'http';
const born = Date.now(), port = Number(process.env.LLM_PORT) || 4999; let blips = 0;
http.createServer(async (q, r) => {
  if (q.url === '/health') { r.writeHead(Date.now() - born > (Number(process.env.DELAY) || 0) ? 200 : 503); return r.end('{}'); }
  if (!q.headers.authorization?.startsWith('Bearer ')) { r.writeHead(401); return r.end(); }
  let b = ''; for await (const c of q) b += c; const { messages } = JSON.parse(b), said = messages.at(-1).content;
  if (said.startsWith('DOWN') || (said.startsWith('FLAKY') && blips++ < 2)) { r.writeHead(503); return r.end(); }
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const content of `This is a pretend model. Message ${messages.length} in this chat. You said: ${said}`.match(/[^]{1,6}/g)) { if (r.destroyed) return; r.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'); await new Promise(z => setTimeout(z, 20)); }
  r.end('data: [DONE]\n\n');
}).listen(port, () => console.log('Pretend model on port ' + port));
