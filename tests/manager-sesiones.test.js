// 1.9.1: un solo socket por instancia (sin sesiones duplicadas peleando con
// 440) y webhooks del manager con teléfonos de contactos LID. Sockets simulados.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Boom } from '@hapi/boom';

const REASON = { loggedOut: 401, connectionClosed: 428, connectionReplaced: 440, restartRequired: 515 };
const sockets = [];

function makeFakeSock() {
  const ev = new EventEmitter();
  const close = (statusCode) => queueMicrotask(() => ev.emit('connection.update', {
    connection: 'close',
    lastDisconnect: { error: new Boom('cerrado', { statusCode }) },
  }));
  const sock = {
    ev,
    user: { id: '573000000000:1@s.whatsapp.net' },
    ended: false,
    end: vi.fn(() => { if (!sock.ended) { sock.ended = true; close(REASON.connectionClosed); } }),
    logout: vi.fn(async () => { sock.ended = true; close(REASON.loggedOut); }),
    signalRepository: { lidMapping: { getPNForLID: vi.fn(async () => null) } },
    // ayudas de la prueba
    emitQr: () => ev.emit('connection.update', { qr: 'QR-' + sockets.indexOf(sock) }),
    emitOpen: () => ev.emit('connection.update', { connection: 'open' }),
    emitClose: (code) => ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: new Boom('x', { statusCode: code }) } }),
  };
  sockets.push(sock);
  return sock;
}

vi.mock('@whiskeysockets/baileys', () => ({
  default: vi.fn(() => makeFakeSock()),
  DisconnectReason: REASON,
  fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
  makeCacheableSignalKeyStore: (keys) => keys,
}));
vi.mock('fs/promises', async (orig) => ({ ...(await orig()), mkdir: async () => {}, rm: async () => {} }));
vi.mock('qrcode', () => ({ default: { toDataURL: async (qr) => `data:image/png;base64,${qr}` } }));
vi.mock('../src/auth-state.js', () => ({
  useSQLiteAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: () => {} }),
  clearAuthState: () => {},
  listStoredInstances: () => [],
}));
vi.mock('../src/message-cache.js', () => ({ cacheMessage: () => {}, getCachedMessage: () => undefined, clearMessageCache: () => {} }));
vi.mock('../src/newsletters.js', () => ({ clearNewsletters: () => {} }));
vi.mock('../src/retry-log.js', () => ({ recordRetry: () => {}, clearRetryLog: () => {} }));
const dispatch = vi.fn(async () => {});
vi.mock('../src/webhooks.js', () => ({ dispatch: (...a) => dispatch(...a) }));

const {
  connectInstance, restartInstance, disconnectInstance, getInstanceStatus, getSocket, shutdown,
} = await import('../src/manager.js');

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const live = () => sockets.filter(s => !s.ended);

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  dispatch.mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  await shutdown();
  await tick(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Conecta y deja la instancia en QR. */
async function toQr(name) {
  const p = connectInstance(name);
  await tick(0);
  sockets.at(-1).emitQr();
  await tick(300);
  return p;
}

async function toConnected(name) {
  const p = connectInstance(name);
  await tick(0);
  sockets.at(-1).emitOpen();
  await tick(300);
  return p;
}

describe('un solo socket por instancia', () => {
  it('connect con la instancia en QR devuelve el QR y no crea otro socket', async () => {
    expect(await toQr('a')).toMatchObject({ status: 'qr' });
    const again = await connectInstance('a');
    expect(again).toEqual({ status: 'qr', qr: getInstanceStatus('a').qr });
    expect(sockets).toHaveLength(1);
  });

  it('connect con la instancia conectada devuelve connected sin crear otro', async () => {
    await toConnected('b');
    expect(await connectInstance('b')).toEqual({ status: 'connected' });
    expect(sockets).toHaveLength(1);
  });

  it('dos connect simultáneos crean un único socket', async () => {
    const p1 = connectInstance('c');
    const p2 = connectInstance('c');
    await tick(0);
    expect(sockets).toHaveLength(1);
    sockets[0].emitOpen();
    await tick(300);
    expect(await p1).toEqual({ status: 'connected' });
    expect(await p2).toEqual({ status: 'connected' });
  });

  it('restart: el close del socket viejo no reconecta ni pisa al nuevo', async () => {
    await toConnected('d');
    const old = sockets[0];
    const p = restartInstance('d');
    await tick(0);
    expect(old.end).toHaveBeenCalled();
    sockets[1].emitOpen();
    await tick(300);
    expect(await p).toEqual({ status: 'connected' });

    await tick(120_000); // tiempo de sobra para cualquier reintento
    expect(sockets).toHaveLength(2);
    expect(live()).toEqual([sockets[1]]);
    expect(getSocket('d')).toBe(sockets[1]);
    expect(getInstanceStatus('d').status).toBe('connected');
  });

  it('eventos de un socket obsoleto se ignoran (y se cierra si sigue vivo)', async () => {
    await toConnected('e');
    const old = sockets[0];
    old.end.mockImplementation(() => {}); // simula un socket que no termina
    const p = restartInstance('e');
    await tick(0);
    sockets[1].emitQr();
    await tick(300);
    await p;

    old.emitOpen(); // el viejo "se conecta" tarde
    await tick(0);
    expect(getInstanceStatus('e').status).toBe('qr');
    expect(getSocket('e')).toBe(sockets[1]);

    old.ev.emit('messages.upsert', { type: 'notify', messages: [{ key: { id: 'X', remoteJid: '573001112233@s.whatsapp.net' }, message: { conversation: 'hola' } }] });
    await tick(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reintento programado: un connect manual lo cancela (no queda un segundo socket)', async () => {
    await toConnected('f');
    sockets[0].emitClose(REASON.restartRequired); // p. ej. tras escanear el QR
    await tick(0);
    expect(getInstanceStatus('f')).toBe(null); // esperando el reintento de 5 s

    const p = connectInstance('f');
    await tick(0);
    expect(sockets).toHaveLength(2);
    sockets[1].emitOpen();
    await tick(300);
    await p;

    await tick(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('cierre normal: reconecta con backoff y un solo socket nuevo', async () => {
    await toConnected('g');
    sockets[0].emitClose(REASON.connectionClosed);
    await tick(4_999);
    expect(sockets).toHaveLength(1);
    await tick(1);
    expect(sockets).toHaveLength(2);
    sockets[1].emitOpen();
    await tick(300);
    expect(getInstanceStatus('g').status).toBe('connected');
  });

  it('logout (401): no reconecta', async () => {
    await toConnected('h');
    sockets[0].emitClose(REASON.loggedOut);
    await tick(120_000);
    expect(sockets).toHaveLength(1);
    expect(getInstanceStatus('h').status).toBe('logged_out');
  });

  it('disconnect: el close del logout no reconecta', async () => {
    await toConnected('i');
    sockets[0].logout.mockImplementation(async () => { sockets[0].emitClose(REASON.connectionClosed); });
    expect(await disconnectInstance('i')).toBe(true);
    await tick(120_000);
    expect(sockets).toHaveLength(1);
    expect(getInstanceStatus('i')).toBe(null);
  });
});

describe('440 (connectionReplaced): sin bucle infinito', () => {
  it('reintenta 2 veces y luego se detiene en "replaced"; connect manual vuelve a intentar', async () => {
    await toConnected('r');
    for (let i = 0; i < 3; i++) {
      sockets.at(-1).emitClose(REASON.connectionReplaced);
      await tick(60_000);
      if (i < 2) {
        sockets.at(-1).emitOpen();
        await tick(300);
      }
    }
    expect(sockets).toHaveLength(3);
    expect(getInstanceStatus('r').status).toBe('replaced');
    await tick(300_000);
    expect(sockets).toHaveLength(3);

    const p = connectInstance('r');
    await tick(0);
    expect(sockets).toHaveLength(4);
    sockets[3].emitOpen();
    await tick(300);
    expect(await p).toEqual({ status: 'connected' });
  });

  it('un 440 tras una conexión estable (≥ 2 min) cuenta desde cero', async () => {
    await toConnected('s');
    for (let i = 0; i < 4; i++) {
      await tick(130_000); // estuvo conectada un buen rato
      sockets.at(-1).emitClose(REASON.connectionReplaced);
      await tick(60_000);
      sockets.at(-1).emitOpen();
      await tick(300);
    }
    expect(sockets).toHaveLength(5);
    expect(getInstanceStatus('s').status).toBe('connected');
  });
});

describe('webhooks del manager con LID', () => {
  it('messages: senderPhone y chatPhone desde remoteJidAlt', async () => {
    await toConnected('w');
    sockets[0].ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { id: 'L-1', remoteJid: '17927310987408@lid', remoteJidAlt: '573001112233@s.whatsapp.net', fromMe: false },
        message: { conversation: 'hola' },
        messageTimestamp: Math.floor(Date.now() / 1000),
      }],
    });
    await tick(0);
    expect(dispatch).toHaveBeenCalledWith('w', 'messages', expect.objectContaining({
      from: '17927310987408@lid', senderPhone: '573001112233', chatPhone: '573001112233',
    }), { own: false });
  });

  it('messages: LID resuelto con lidMapping.getPNForLID', async () => {
    await toConnected('w2');
    sockets[0].signalRepository.lidMapping.getPNForLID.mockResolvedValue('573004445566@s.whatsapp.net');
    sockets[0].ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { id: 'L-2', remoteJid: '1111@lid', fromMe: false }, message: { conversation: 'hola' } }],
    });
    await tick(0);
    expect(dispatch.mock.calls[0][2]).toMatchObject({ senderPhone: '573004445566', chatPhone: '573004445566' });
  });

  it('group.join / group.leave con participantes objeto (Baileys 7)', async () => {
    await toConnected('g2');
    sockets[0].ev.emit('group-participants.update', {
      id: '120363012345678901@g.us',
      action: 'add',
      participants: [{ id: '1111@lid', phoneNumber: '573001112233@s.whatsapp.net' }, { id: '573004445566@s.whatsapp.net' }],
    });
    sockets[0].ev.emit('group-participants.update', { id: '120363012345678901@g.us', action: 'remove', participants: ['2222@lid'] });
    sockets[0].ev.emit('group-participants.update', { id: '120363012345678901@g.us', action: 'promote', participants: ['2222@lid'] });
    await tick(0);
    expect(dispatch).toHaveBeenCalledWith('g2', 'group.join', {
      groupId: '120363012345678901@g.us',
      participants: [{ jid: '1111@lid', phone: '573001112233' }, { jid: '573004445566@s.whatsapp.net', phone: '573004445566' }],
    });
    expect(dispatch).toHaveBeenCalledWith('g2', 'group.leave', {
      groupId: '120363012345678901@g.us',
      participants: [{ jid: '2222@lid', phone: null }],
    });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});
