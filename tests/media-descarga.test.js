// 1.10.0: descarga de los medios recibidos. WAME guarda solo la referencia
// (src/media-refs.js) y GET /instances/:name/messages/:id/media baja el archivo
// de WhatsApp en el momento (src/services/media.js).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import express from 'express';
import { Boom } from '@hapi/boom';

const dir = mkdtempSync(join(tmpdir(), 'wame-media-'));
process.env.DATA_DIR = dir;
process.env.WEBHOOKS_DIR = join(dir, 'webhooks');
process.env.API_KEY = 'admin-key-for-tests-0123456789';
process.env.MEDIA_DOWNLOAD_MAX_MB = '1';

const download = vi.fn();
vi.mock('@whiskeysockets/baileys', async (orig) => ({
  ...(await orig()),
  downloadMediaMessage: (...args) => download(...args),
}));

const fakeSock = {
  sendMessage: vi.fn(async () => ({ key: { id: '3EB0SENT0001' } })),
  updateMediaMessage: vi.fn(),
};
let socketAvailable = true;
vi.mock('../src/manager.js', () => ({
  getSocket: name => (name === 'ventas' && socketAvailable ? fakeSock : null),
  getInstanceStatus: name => ({ name, status: 'connected' }),
  getAllStatus: () => [],
  instanceExists: () => true,
  connectInstance: async () => ({}),
  disconnectInstance: async () => true,
  restartInstance: async () => ({}),
}));

const { default: db } = await import('../src/db.js');
const { registerAccount, assignInstance } = await import('../src/accounts.js');
const { default: instanceRoutes } = await import('../src/routes/instances.js');
const {
  saveMediaRef, getMediaRef, describeMedia, clearMediaRefs, purgeExpiredMediaRefs, MEDIA_REF_TTL_MS,
} = await import('../src/media-refs.js');
const { openMediaDownload, contentDisposition, downloadFileName } = await import('../src/services/media.js');
const { buildMessageData } = await import('../src/webhook-message.js');
const { addWebhook, hasWebhookTargets } = await import('../src/webhooks.js');

let api, base, owner, stranger;

beforeAll(async () => {
  owner = registerAccount('duena@example.test', 'test-password-12345');
  stranger = registerAccount('otra@example.test', 'test-password-12345');
  assignInstance('ventas', owner.id);

  const app = express();
  app.use(express.json());
  app.use('/instances', instanceRoutes);
  api = createServer(app);
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${api.address().port}`;
});

afterAll(async () => {
  await new Promise(r => api.close(r));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  download.mockReset();
  fakeSock.updateMediaMessage.mockReset();
  fakeSock.sendMessage.mockClear();
  socketAvailable = true;
  clearMediaRefs('ventas');
});

const MEDIA_KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const voiceNote = (id = 'AUDIO-1', over = {}) => ({
  key: { remoteJid: '573001112233@s.whatsapp.net', fromMe: false, id },
  pushName: 'Ana',
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: {
    audioMessage: {
      url: 'https://mmg.whatsapp.net/v/t62/abc.enc',
      directPath: '/v/t62/abc.enc',
      mediaKey: MEDIA_KEY,
      mimetype: 'audio/ogg; codecs=opus',
      fileLength: 5,
      seconds: 3,
      ptt: true,
      waveform: Buffer.alloc(64), // no hace falta guardarlo
      ...over,
    },
  },
});
const pdf = (id = 'DOC-1', fileName = 'Cotización 2026.pdf') => ({
  key: { remoteJid: '120363000000000000@g.us', participant: '573001112233@s.whatsapp.net', fromMe: false, id },
  message: {
    documentWithCaptionMessage: {
      message: {
        documentMessage: {
          url: 'https://mmg.whatsapp.net/d/doc.enc', directPath: '/d/doc.enc', mediaKey: MEDIA_KEY,
          mimetype: 'application/pdf', fileLength: { toNumber: () => 4 }, fileName, caption: 'La cotización',
        },
      },
    },
  },
});

const auth = key => ({ 'x-api-key': key });
const get = (id, key = owner.apiKey, name = 'ventas') =>
  fetch(`${base}/instances/${name}/messages/${id}/media`, { headers: auth(key) });

// ── Payload del webhook ──────────────────────────────────────────
describe('campo media del webhook', () => {
  it('describe una nota de voz con su ruta de descarga', async () => {
    const data = await buildMessageData(voiceNote(), async () => '573001112233', { instance: 'ventas' });
    expect(data.type).toBe('audio');
    expect(data.media).toEqual({
      mimetype: 'audio/ogg; codecs=opus',
      fileName: null,
      fileLength: 5,
      seconds: 3,
      isVoiceNote: true,
      downloadPath: '/instances/ventas/messages/AUDIO-1/media',
    });
  });

  it('documento con pie: nombre de archivo y tamaño Long; sin seconds ni isVoiceNote', () => {
    expect(describeMedia(pdf().message, 'ventas', 'DOC-1')).toEqual({
      mimetype: 'application/pdf', fileName: 'Cotización 2026.pdf', fileLength: 4,
      downloadPath: '/instances/ventas/messages/DOC-1/media',
    });
  });

  it('imagen y video', () => {
    expect(describeMedia({ imageMessage: { mimetype: 'image/jpeg', fileLength: 10 } }, 'v', 'I')).toEqual({
      mimetype: 'image/jpeg', fileName: null, fileLength: 10, downloadPath: '/instances/v/messages/I/media',
    });
    expect(describeMedia({ videoMessage: { mimetype: 'video/mp4', seconds: 7 } }, 'v', 'V').seconds).toBe(7);
  });

  it('texto: media null; sin instance el payload queda como en 1.9.x', async () => {
    const text = { key: { remoteJid: '573001112233@s.whatsapp.net', id: 'T1' }, message: { conversation: 'hola' } };
    expect((await buildMessageData(text, async () => null, { instance: 'ventas' })).media).toBeNull();
    expect('media' in (await buildMessageData(voiceNote(), async () => null))).toBe(false);
  });

  it('hasWebhookTargets respeta events e includeOwn', async () => {
    expect(await hasWebhookTargets('ventas', 'messages')).toBe(false);
    await addWebhook('ventas', { url: 'https://crm.example.test/hook', events: ['messages'] });
    expect(await hasWebhookTargets('ventas', 'messages')).toBe(true);
    expect(await hasWebhookTargets('ventas', 'messages', { own: true })).toBe(false);
    expect(await hasWebhookTargets('ventas', 'group.join')).toBe(false);
  });
});

// ── Referencias ──────────────────────────────────────────────────
describe('referencias de medios', () => {
  it('guarda solo lo necesario (mediaKey como Buffer, sin waveform)', () => {
    expect(saveMediaRef('ventas', voiceNote())).toBe(true);
    const ref = getMediaRef('ventas', 'AUDIO-1');
    expect(ref.mimetype).toBe('audio/ogg; codecs=opus');
    expect(ref.fileLength).toBe(5);
    expect(Buffer.isBuffer(ref.message.audioMessage.mediaKey)).toBe(true);
    expect(ref.message.audioMessage.mediaKey.equals(MEDIA_KEY)).toBe(true);
    expect(ref.message.audioMessage.waveform).toBeUndefined();
    expect(ref.key).toEqual({ remoteJid: '573001112233@s.whatsapp.net', fromMe: false, id: 'AUDIO-1' });
  });

  it('no guarda mensajes sin medio descargable', () => {
    expect(saveMediaRef('ventas', { key: { id: 'X' }, message: { conversation: 'hola' } })).toBe(false);
    expect(saveMediaRef('ventas', voiceNote('Y', { mediaKey: undefined }))).toBe(false);
  });

  it('vence a los MEDIA_REF_TTL_HOURS (168 h por omisión) y se limpia', () => {
    expect(MEDIA_REF_TTL_MS).toBe(168 * 3600 * 1000);
    const past = Date.now() - MEDIA_REF_TTL_MS - 1000;
    saveMediaRef('ventas', voiceNote('VIEJO'), past);
    saveMediaRef('ventas', voiceNote('VIEJO-2'), past);
    expect(getMediaRef('ventas', 'VIEJO')).toBeNull();
    expect(purgeExpiredMediaRefs()).toBe(1); // VIEJO ya se borró al leerlo
  });

  it('aísla instancias', () => {
    saveMediaRef('ventas', voiceNote('DUP'));
    expect(getMediaRef('soporte', 'DUP')).toBeNull();
  });
});

// ── Endpoint ─────────────────────────────────────────────────────
describe('GET /instances/:name/messages/:messageId/media', () => {
  it('responde el binario con Content-Type, Content-Disposition y Content-Length', async () => {
    saveMediaRef('ventas', voiceNote());
    download.mockResolvedValue(Readable.from([Buffer.from('OggS!')]));
    const res = await get('AUDIO-1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/ogg; codecs=opus');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="AUDIO-1.ogg"; filename*=UTF-8\'\'AUDIO-1.ogg');
    expect(res.headers.get('content-length')).toBe('5');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('OggS!');
    const [msg, type] = download.mock.calls[0];
    expect(type).toBe('stream');
    expect(msg.message.audioMessage.directPath).toBe('/v/t62/abc.enc');
    expect(msg.key.id).toBe('AUDIO-1');
  });

  it('usa el nombre original del documento (con tildes vía filename*)', async () => {
    saveMediaRef('ventas', pdf());
    download.mockResolvedValue(Readable.from([Buffer.from('%PDF')]));
    const res = await get('DOC-1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition'))
      .toBe('attachment; filename="Cotizacion 2026.pdf"; filename*=UTF-8\'\'Cotizaci%C3%B3n%202026.pdf');
  });

  it('404 sin referencia o con la referencia vencida', async () => {
    expect((await get('NO-EXISTE')).status).toBe(404);
    saveMediaRef('ventas', voiceNote('VENCIDO'), Date.now() - MEDIA_REF_TTL_MS - 1);
    const res = await get('VENCIDO');
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/venció/);
    expect(download).not.toHaveBeenCalled();
  });

  it('403 para otra cuenta; 401 sin key; el admin sí puede', async () => {
    saveMediaRef('ventas', voiceNote());
    download.mockImplementation(async () => Readable.from([Buffer.from('OggS!')]));
    expect((await get('AUDIO-1', stranger.apiKey)).status).toBe(403);
    expect((await fetch(`${base}/instances/ventas/messages/AUDIO-1/media`)).status).toBe(401);
    expect((await get('AUDIO-1', process.env.API_KEY)).status).toBe(200);
    expect(download).toHaveBeenCalledTimes(1); // solo el admin llegó a descargar
  });

  it('400 con un messageId raro', async () => {
    expect((await get('a.b')).status).toBe(400);
  });

  it('si WhatsApp ya no lo tiene, pide re-subida una vez y descarga con la ruta nueva', async () => {
    saveMediaRef('ventas', voiceNote());
    download
      .mockRejectedValueOnce(new Boom('Failed to fetch stream', { statusCode: 410 }))
      .mockResolvedValueOnce(Readable.from([Buffer.from('OggS!')]));
    fakeSock.updateMediaMessage.mockImplementation(async (msg) => {
      msg.message.audioMessage.directPath = '/v/t62/nuevo.enc';
      return msg;
    });
    const res = await get('AUDIO-1');
    expect(res.status).toBe(200);
    expect(fakeSock.updateMediaMessage).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[1][0].message.audioMessage.directPath).toBe('/v/t62/nuevo.enc');
    expect(getMediaRef('ventas', 'AUDIO-1').message.audioMessage.directPath).toBe('/v/t62/nuevo.enc');
  });

  it('410 si tampoco se recupera tras la re-subida', async () => {
    saveMediaRef('ventas', voiceNote());
    download.mockRejectedValue(new Boom('Failed to fetch stream', { statusCode: 404 }));
    fakeSock.updateMediaMessage.mockRejectedValue(new Boom('Media re-upload failed by device (NOT_FOUND)', { statusCode: 404 }));
    const res = await get('AUDIO-1');
    expect(res.status).toBe(410);
    expect((await res.json()).error).toMatch(/ya no tiene el archivo/);
    expect(fakeSock.updateMediaMessage).toHaveBeenCalledTimes(1);
  });

  it('410 si el celular no responde a la re-subida a tiempo', async () => {
    saveMediaRef('ventas', voiceNote());
    download.mockRejectedValue(new Boom('gone', { statusCode: 410 }));
    fakeSock.updateMediaMessage.mockImplementation(() => new Promise(() => {}));
    await expect(openMediaDownload('ventas', 'AUDIO-1', { sock: fakeSock, reuploadTimeoutMs: 20 }))
      .rejects.toMatchObject({ status: 410 });
  });

  it('503 si hace falta re-subir y la instancia no está conectada', async () => {
    saveMediaRef('ventas', voiceNote());
    socketAvailable = false;
    download.mockRejectedValue(new Boom('gone', { statusCode: 410 }));
    expect((await get('AUDIO-1')).status).toBe(503);
  });

  it('502 ante otros fallos de descarga', async () => {
    saveMediaRef('ventas', voiceNote());
    download.mockRejectedValue(new Error('ECONNRESET'));
    const res = await get('AUDIO-1');
    expect(res.status).toBe(502);
    expect(fakeSock.updateMediaMessage).not.toHaveBeenCalled();
  });

  it('413 si fileLength supera MEDIA_DOWNLOAD_MAX_MB, sin descargar', async () => {
    saveMediaRef('ventas', voiceNote('GRANDE', { fileLength: 2 * 1024 * 1024 }));
    expect((await get('GRANDE')).status).toBe(413);
    expect(download).not.toHaveBeenCalled();
  });

  it('el stream se corta si pasa del límite aunque fileLength no viniera', async () => {
    saveMediaRef('ventas', voiceNote('SIN-TAMANO', { fileLength: undefined }));
    download.mockResolvedValue(Readable.from([Buffer.alloc(8), Buffer.alloc(8)]));
    const { stream } = await openMediaDownload('ventas', 'SIN-TAMANO', { maxBytes: 10 });
    await expect((async () => { for await (const _ of stream); })()).rejects.toMatchObject({ status: 413 });
  });
});

// ── Retrocompatibilidad del envío ────────────────────────────────
describe('envío por URL (sin cambios)', () => {
  it('POST /send de audio por URL arma el mismo mensaje y no guarda referencias', async () => {
    const res = await fetch(`${base}/instances/ventas/send`, {
      method: 'POST',
      headers: { ...auth(owner.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: '573001112233', type: 'audio', url: 'https://example.com/devocional.mp3', ptt: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, messageId: '3EB0SENT0001' });
    expect(fakeSock.sendMessage).toHaveBeenCalledWith('573001112233@s.whatsapp.net', {
      audio: { url: 'https://example.com/devocional.mp3' }, mimetype: 'audio/mpeg', ptt: true,
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM media_refs WHERE instance = 'ventas'").get().n).toBe(0);
  });
});

describe('utilidades de nombre de archivo', () => {
  it('genera <id>.<ext> según el mimetype y limpia comillas y saltos', () => {
    expect(downloadFileName(null, 'image/jpeg', 'ABC')).toBe('ABC.jpg');
    expect(downloadFileName(null, 'application/x-raro', 'ABC')).toBe('ABC');
    expect(contentDisposition('a"b\r\nc.txt')).toBe('attachment; filename="a_b__c.txt"; filename*=UTF-8\'\'a_b__c.txt');
  });
});
