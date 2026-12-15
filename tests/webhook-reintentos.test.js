// 1.9.1: reintentos del webhook ante errores de red, timeouts, 5xx y 429.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'wame-retry-'));
process.env.WEBHOOKS_DIR = join(dir, 'webhooks');

const { deliverWebhook, isRetryableStatus, dispatch, addWebhook } = await import('../src/webhooks.js');

// Receptor local: responde, por orden, los códigos de `script` (luego 200).
// 'hang' = no responde nunca (fuerza el timeout).
let server, base, script = [], hits = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      hits.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const next = script.shift() ?? 200;
      if (next === 'hang') return; // nunca contesta
      res.statusCode = next;
      res.end('x');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise(r => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  script = []; hits = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => { vi.restoreAllMocks(); });

const fast = { delays: [1, 1, 1], sleep: async () => {} };
const payload = JSON.stringify({ event: 'messages', data: { messageId: 'M-1' } });

describe('isRetryableStatus', () => {
  it('5xx y 429 sí; 2xx, 3xx y 4xx no', () => {
    for (const s of [500, 502, 503, 504, 429]) expect(isRetryableStatus(s)).toBe(true);
    for (const s of [200, 204, 301, 400, 401, 403, 404, 410, 422]) expect(isRetryableStatus(s)).toBe(false);
  });
});

describe('deliverWebhook', () => {
  it('éxito al primer intento: un solo POST', async () => {
    const r = await deliverWebhook({ url: `${base}/ok` }, 'messages', payload, fast);
    expect(r).toMatchObject({ ok: true, attempts: 1, status: 200 });
    expect(hits).toHaveLength(1);
  });

  it('5xx y 429 se reintentan hasta que el receptor responde bien', async () => {
    script = [503, 429, 500];
    const r = await deliverWebhook({ url: `${base}/flaky` }, 'messages', payload, fast);
    expect(r).toMatchObject({ ok: true, attempts: 4 });
    expect(hits).toHaveLength(4);
    expect(new Set(hits.map(h => h.body))).toEqual(new Set([payload])); // mismo cuerpo
    expect(console.warn).toHaveBeenCalledTimes(3); // un log por reintento
  });

  it('4xx no se reintenta', async () => {
    script = [404];
    const r = await deliverWebhook({ url: `${base}/gone` }, 'messages', payload, fast);
    expect(r).toMatchObject({ ok: false, attempts: 1, status: 404 });
    expect(hits).toHaveLength(1);
  });

  it('se abandona tras 1 + 3 intentos y lo registra', async () => {
    script = [500, 500, 500, 500, 500];
    const r = await deliverWebhook({ url: `${base}/down` }, 'messages', payload, fast);
    expect(r).toMatchObject({ ok: false, attempts: 4, status: 500 });
    expect(hits).toHaveLength(4);
    expect(console.error.mock.calls.at(-1)[0]).toMatch(/se abandona tras 4 intentos/);
  });

  it('timeout y error de red se reintentan', async () => {
    script = ['hang'];
    const r = await deliverWebhook({ url: `${base}/slow` }, 'messages', payload, { ...fast, timeoutMs: 100 });
    expect(r).toMatchObject({ ok: true, attempts: 2 });
    expect(console.warn.mock.calls[0][0]).toMatch(/timeout/);

    const dead = await deliverWebhook({ url: 'http://127.0.0.1:1/x' }, 'messages', payload, fast);
    expect(dead).toMatchObject({ ok: false, attempts: 4 });
  });

  it('espera creciente por omisión: 2 s, 10 s, 30 s', async () => {
    script = [500, 500, 500, 500];
    const waits = [];
    await deliverWebhook({ url: `${base}/d` }, 'messages', payload, { sleep: async (ms) => { waits.push(ms); } });
    expect(waits).toEqual([2_000, 10_000, 30_000]);
  });

  it('cada intento lleva su propio X-Wame-Timestamp y una firma válida', async () => {
    script = [503];
    const secret = 'secreto-del-receptor-0001';
    let clock = 1765800000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    await deliverWebhook({ url: `${base}/signed`, secret }, 'messages', payload, { ...fast, sleep: async () => { clock += 10_000; } });
    spy.mockRestore();
    expect(hits.map(h => h.headers['x-wame-timestamp'])).toEqual(['1765800000', '1765800010']);
    for (const h of hits) {
      const ts = h.headers['x-wame-timestamp'];
      const expected = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${h.body}`).digest('hex');
      expect(h.headers['x-wame-signature']).toBe(expected);
    }
  });
});

describe('dispatch no espera a los reintentos', () => {
  it('resuelve antes de que termine la entrega', async () => {
    script = ['hang'];
    await addWebhook('async', { url: `${base}/async`, events: ['messages'] });
    const start = Date.now();
    await dispatch('async', 'messages', { messageId: 'A-1' });
    expect(Date.now() - start).toBeLessThan(500);
    server.closeAllConnections?.();
  });
});
