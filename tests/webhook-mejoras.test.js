// Mejoras de webhook de la 1.9.0: mensajes propios (includeOwn), firma HMAC,
// messageId en los envíos, hora real del mensaje y pies de foto como texto.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'wame-hooks-'));
process.env.DATA_DIR = dir;
process.env.WEBHOOKS_DIR = join(dir, 'webhooks');
process.env.API_KEY = 'admin-key-for-tests-0123456789';

const CHANNEL = '120363099999999999@newsletter';
const fakeSock = {
  sendMessage: vi.fn(async () => ({ key: { id: '3EB0ABCDEF123456' } })),
};
vi.mock('../src/manager.js', () => ({
  getSocket: name => (name === 'ventas' ? fakeSock : null),
  getInstanceStatus: name => ({ name, status: 'connected' }),
  getAllStatus: () => [],
  instanceExists: () => true,
  connectInstance: async () => ({}),
  disconnectInstance: async () => true,
  restartInstance: async () => ({}),
}));
vi.mock('../src/newsletters.js', async (orig) => ({
  ...(await orig()),
  fetchNewsletter: async () => ({ jid: CHANNEL, role: 'OWNER' }),
}));

const { default: instanceRoutes } = await import('../src/routes/instances.js');
const { default: newsletterRoutes } = await import('../src/routes/newsletters.js');
const { default: webhookRoutes } = await import('../src/routes/webhooks.js');
const {
  addWebhook, updateWebhook, listWebhooks, dispatch, signPayload, webhookHeaders,
} = await import('../src/webhooks.js');
const {
  extractContent, classifyUpsert, buildMessageData, toIsoTimestamp, OWN_APPEND_MAX_AGE_S,
} = await import('../src/webhook-message.js');

const ADMIN = { 'x-api-key': process.env.API_KEY, 'Content-Type': 'application/json' };

// Servidor de la API y receptor de webhooks, ambos locales.
let api, apiBase, receiver, receiverBase;
let received = [];

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/instances', instanceRoutes);
  app.use('/instances', newsletterRoutes);
  app.use('/instances', webhookRoutes);
  api = createServer(app);
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  apiBase = `http://127.0.0.1:${api.address().port}`;

  receiver = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.end('ok');
    });
  });
  await new Promise(r => receiver.listen(0, '127.0.0.1', r));
  receiverBase = `http://127.0.0.1:${receiver.address().port}`;
});

afterAll(async () => {
  await new Promise(r => api.close(r));
  await new Promise(r => receiver.close(r));
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { received = []; });

async function waitFor(count, ms = 2000) {
  const start = Date.now();
  while (received.length < count && Date.now() - start < ms) await new Promise(r => setTimeout(r, 10));
  // Margen para detectar entregas de más.
  await new Promise(r => setTimeout(r, 50));
  return received;
}

/** Verificación tal como la haría el receptor (ver API_DOCS.md). */
function verify(secret, headers, rawBody, toleranceS = 300) {
  const ts = headers['x-wame-timestamp'];
  const sig = headers['x-wame-signature'] || '';
  if (!ts || !sig.startsWith('sha256=')) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > toleranceS) return false;
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest();
  const given = Buffer.from(sig.slice(7), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const nowS = () => Math.floor(Date.now() / 1000);
const incoming = (over = {}) => ({
  key: { remoteJid: '573001112233@s.whatsapp.net', fromMe: false, id: 'IN-1' },
  pushName: 'Ana',
  messageTimestamp: nowS(),
  message: { conversation: 'hola' },
  ...over,
});
const own = (over = {}) => incoming({
  key: { remoteJid: '573004445566@s.whatsapp.net', fromMe: true, id: 'OWN-1' },
  pushName: undefined,
  ...over,
});

// ── 5. Pies de foto ───────────────────────────────────────────────
describe('extractContent (pies de foto)', () => {
  it('usa el caption de imagen, video y documento como texto sin cambiar el tipo', () => {
    expect(extractContent({ imageMessage: { caption: 'Foto del culto' } })).toEqual({ type: 'image', text: 'Foto del culto' });
    expect(extractContent({ videoMessage: { caption: 'Video' } })).toEqual({ type: 'video', text: 'Video' });
    expect(extractContent({ documentMessage: { caption: 'Factura' } })).toEqual({ type: 'document', text: 'Factura' });
    expect(extractContent({ documentWithCaptionMessage: { message: { documentMessage: { caption: 'PDF' } } } }))
      .toEqual({ type: 'document', text: 'PDF' });
  });

  it('sin caption (o vacío) deja text en null, como antes', () => {
    expect(extractContent({ imageMessage: {} })).toEqual({ type: 'image', text: null });
    expect(extractContent({ imageMessage: { caption: '' } })).toEqual({ type: 'image', text: null });
    expect(extractContent({ audioMessage: {} })).toEqual({ type: 'audio', text: null });
  });

  it('texto plano y extendido siguen siendo type text; lo demás se ignora', () => {
    expect(extractContent({ conversation: 'hola' })).toEqual({ type: 'text', text: 'hola' });
    expect(extractContent({ extendedTextMessage: { text: 'link' } })).toEqual({ type: 'text', text: 'link' });
    expect(extractContent({ reactionMessage: { text: '👍' } }).type).toBe(null);
    expect(extractContent(undefined).type).toBe(null);
  });
});

// ── 4. Hora real ──────────────────────────────────────────────────
describe('messageTimestamp', () => {
  it('convierte segundos (número, string o Long) a ISO 8601', () => {
    expect(toIsoTimestamp(1765800000)).toBe('2025-12-15T12:00:00.000Z');
    expect(toIsoTimestamp('1765800000')).toBe('2025-12-15T12:00:00.000Z');
    expect(toIsoTimestamp({ toNumber: () => 1765800000 })).toBe('2025-12-15T12:00:00.000Z');
    expect(toIsoTimestamp(undefined)).toBe(null);
    expect(toIsoTimestamp(0)).toBe(null);
  });

  it('va en el payload junto a fromMe, conservando los campos de siempre', async () => {
    const data = await buildMessageData(incoming({ messageTimestamp: 1765800000 }), jid => jid.split('@')[0]);
    expect(data).toEqual({
      from: '573001112233@s.whatsapp.net',
      participant: null,
      senderPhone: '573001112233',
      chatPhone: '573001112233',
      pushName: 'Ana',
      type: 'text',
      text: 'hola',
      messageId: 'IN-1',
      fromMe: false,
      messageTimestamp: '2025-12-15T12:00:00.000Z',
      isGroup: false,
      isNewsletter: false,
    });
  });
});

// ── 1. Clasificación de mensajes propios ──────────────────────────
describe('classifyUpsert', () => {
  it('entrantes: solo notify', () => {
    expect(classifyUpsert(incoming(), 'notify')).toBe('incoming');
    expect(classifyUpsert(incoming(), 'append')).toBe('skip');
  });

  it('propios: notify (celular) y append reciente (enviados por la API)', () => {
    const now = nowS();
    expect(classifyUpsert(own(), 'notify', now)).toBe('own');
    expect(classifyUpsert(own({ messageTimestamp: now - 5 }), 'append', now)).toBe('own');
  });

  it('propios viejos en append (reconexión) no se entregan', () => {
    const now = nowS();
    expect(classifyUpsert(own({ messageTimestamp: now - OWN_APPEND_MAX_AGE_S - 1 }), 'append', now)).toBe('skip');
    expect(classifyUpsert(own({ messageTimestamp: undefined }), 'append', now)).toBe('skip');
  });

  it('en un mensaje propio, from es el chat (destinatario)', async () => {
    const data = await buildMessageData(own(), jid => jid.split('@')[0]);
    expect(data.fromMe).toBe(true);
    expect(data.from).toBe('573004445566@s.whatsapp.net');
    expect(data.senderPhone).toBe('573004445566');
    expect(data.chatPhone).toBe('573004445566');
  });
});

// ── 1 y 2. CRUD, includeOwn y secret ──────────────────────────────
describe('webhooks: includeOwn y secret', () => {
  it('sin opciones nuevas el webhook queda como antes (includeOwn false, sin secret)', async () => {
    const hook = await addWebhook('crud', { url: 'https://x.example/a', events: ['messages'] });
    expect(hook.includeOwn).toBe(false);
    expect(hook.hasSecret).toBe(false);
    const stored = JSON.parse(readFileSync(join(dir, 'webhooks', 'crud.json'), 'utf8'))[0];
    expect(stored).toEqual({ id: hook.id, url: 'https://x.example/a', events: ['messages'], createdAt: hook.createdAt });
  });

  it('el secret no se devuelve en claro por la API', async () => {
    const secret = 'super-secreto-de-prueba-123';
    const created = await fetch(`${apiBase}/instances/ventas/webhooks`, {
      method: 'POST', headers: ADMIN, body: JSON.stringify({ url: 'https://x.example/b', events: ['messages'], includeOwn: true, secret }),
    });
    expect(created.status).toBe(201);
    const createdText = await created.text();
    expect(createdText).not.toContain(secret);
    expect(JSON.parse(createdText)).toMatchObject({ includeOwn: true, hasSecret: true });

    const listText = await (await fetch(`${apiBase}/instances/ventas/webhooks`, { headers: ADMIN })).text();
    expect(listText).not.toContain(secret);
    expect(JSON.parse(listText).webhooks.at(-1)).toMatchObject({ includeOwn: true, hasSecret: true });
  });

  it('valida secret e includeOwn', async () => {
    await expect(addWebhook('crud', { url: 'https://x.example', events: ['messages'], secret: 'corto' })).rejects.toThrow(/secret/);
    await expect(addWebhook('crud', { url: 'https://x.example', events: ['messages'], secret: 123 })).rejects.toThrow(/secret/);
    await expect(addWebhook('crud', { url: 'https://x.example', events: ['messages'], includeOwn: 'si' })).rejects.toThrow(/includeOwn/);
  });

  it('al actualizar, omitir secret/includeOwn los conserva y null quita el secret', async () => {
    const hook = await addWebhook('upd', { url: 'https://x.example/c', events: ['messages'], includeOwn: true, secret: 'a'.repeat(32) });
    let u = await updateWebhook('upd', hook.id, { url: 'https://x.example/d', events: ['messages'] });
    expect(u).toMatchObject({ url: 'https://x.example/d', includeOwn: true, hasSecret: true });
    u = await updateWebhook('upd', hook.id, { url: 'https://x.example/d', events: ['messages'], includeOwn: false, secret: null });
    expect(u).toMatchObject({ includeOwn: false, hasSecret: false });
    expect((await listWebhooks('upd'))[0].secret).toBeUndefined();
  });
});

// ── 1 y 2. Entrega ────────────────────────────────────────────────
describe('dispatch', () => {
  it('sin secret: mismas cabeceras de siempre, sin firma', async () => {
    await addWebhook('plain', { url: `${receiverBase}/plain`, events: ['messages'] });
    await dispatch('plain', 'messages', { text: 'hola' });
    const [req] = await waitFor(1);
    expect(req.headers['x-wame-signature']).toBeUndefined();
    expect(req.headers['x-wame-timestamp']).toBeUndefined();
    expect(JSON.parse(req.body)).toMatchObject({ event: 'messages', instance: 'plain', data: { text: 'hola' } });
  });

  it('con secret: X-Wame-Signature = sha256=HMAC(secret, `${X-Wame-Timestamp}.${cuerpo}`)', async () => {
    const secret = 'secreto-del-receptor-0001';
    await addWebhook('signed', { url: `${receiverBase}/signed`, events: ['messages'], secret });
    await dispatch('signed', 'messages', { text: 'firmado ñ 👍' });
    const [req] = await waitFor(1);
    expect(req.headers['x-wame-timestamp']).toMatch(/^\d{10}$/);
    expect(req.headers['x-wame-signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verify(secret, req.headers, req.body)).toBe(true);
    expect(verify('otro-secreto-000000000', req.headers, req.body)).toBe(false);
    expect(verify(secret, req.headers, req.body.replace('firmado', 'alterado'))).toBe(false);
  });

  it('la firma es reproducible y depende del timestamp', () => {
    const body = '{"a":1}';
    expect(signPayload('k'.repeat(16), '1765800000', body))
      .toBe(createHmac('sha256', 'k'.repeat(16)).update(`1765800000.${body}`).digest('hex'));
    const h = webhookHeaders({ secret: 'k'.repeat(16) }, body, 1765800000_000);
    expect(h['X-Wame-Timestamp']).toBe('1765800000');
    expect(h['X-Wame-Signature']).toBe(`sha256=${signPayload('k'.repeat(16), '1765800000', body)}`);
    expect(webhookHeaders({}, body)).toEqual({ 'Content-Type': 'application/json' });
  });

  it('los mensajes propios solo van a webhooks con includeOwn (apagado por defecto)', async () => {
    await addWebhook('own', { url: `${receiverBase}/default`, events: ['messages'] });
    await addWebhook('own', { url: `${receiverBase}/with-own`, events: ['messages'], includeOwn: true });

    await dispatch('own', 'messages', { messageId: 'OWN-1', fromMe: true }, { own: true });
    const ownReqs = await waitFor(1);
    expect(ownReqs.map(r => r.path)).toEqual(['/with-own']);

    received = [];
    await dispatch('own', 'messages', { messageId: 'IN-1', fromMe: false });
    const inReqs = await waitFor(2);
    expect(inReqs.map(r => r.path).sort()).toEqual(['/default', '/with-own']);
  });
});

// ── 3. messageId en los envíos ────────────────────────────────────
describe('messageId en las respuestas de envío', () => {
  it('POST /instances/:name/send', async () => {
    const res = await fetch(`${apiBase}/instances/ventas/send`, {
      method: 'POST', headers: ADMIN, body: JSON.stringify({ to: '573001112233', type: 'text', text: 'hola' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, messageId: '3EB0ABCDEF123456' });
  });

  it('POST /instances/:name/newsletters/:jid/send', async () => {
    const res = await fetch(`${apiBase}/instances/ventas/newsletters/${CHANNEL}/send`, {
      method: 'POST', headers: ADMIN, body: JSON.stringify({ type: 'text', text: 'aviso' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, messageId: '3EB0ABCDEF123456' });
  });
});
