// 1.9.1: teléfono real de los contactos que llegan con LID (senderPhone y
// chatPhone), también en group.join / group.leave.
import { describe, it, expect, vi } from 'vitest';
import { jidToPhone, resolvePhone, resolveParticipant } from '../src/phone.js';
import { buildMessageData } from '../src/webhook-message.js';

const LID = '17927310987408@lid';
const PN = '573001112233@s.whatsapp.net';

const sockWith = ({ mapping, contacts } = {}) => ({
  signalRepository: mapping === undefined ? undefined : {
    lidMapping: { getPNForLID: vi.fn(async (lid) => mapping[lid] ?? null) },
  },
  contacts,
});

describe('jidToPhone', () => {
  it('extrae los dígitos de un JID de teléfono, sin dispositivo', () => {
    expect(jidToPhone(PN)).toBe('573001112233');
    expect(jidToPhone('573001112233:12@s.whatsapp.net')).toBe('573001112233');
  });
  it('no es teléfono: LID, grupo, canal, vacío', () => {
    expect(jidToPhone(LID)).toBe(null);
    expect(jidToPhone('120363012345678901@g.us')).toBe(null);
    expect(jidToPhone('120363099999999999@newsletter')).toBe(null);
    expect(jidToPhone(undefined)).toBe(null);
  });
});

describe('resolvePhone: orden de las fuentes', () => {
  it('1. el JID ya es de teléfono: no consulta nada más', async () => {
    const sock = sockWith({ mapping: {} });
    expect(await resolvePhone(sock, PN, LID)).toBe('573001112233');
    expect(sock.signalRepository.lidMapping.getPNForLID).not.toHaveBeenCalled();
  });

  it('2. LID con JID alterno (remoteJidAlt / participantAlt)', async () => {
    const sock = sockWith({ mapping: { [LID]: '579999999999@s.whatsapp.net' } });
    expect(await resolvePhone(sock, LID, PN)).toBe('573001112233');
    expect(sock.signalRepository.lidMapping.getPNForLID).not.toHaveBeenCalled();
  });

  it('3. LID sin alterno: almacén lidMapping.getPNForLID', async () => {
    const sock = sockWith({ mapping: { [LID]: '573001112233:3@s.whatsapp.net' } });
    expect(await resolvePhone(sock, LID)).toBe('573001112233');
    expect(sock.signalRepository.lidMapping.getPNForLID).toHaveBeenCalledWith(LID);
  });

  it('un alterno que no es de teléfono no sirve: sigue con el almacén', async () => {
    const sock = sockWith({ mapping: { [LID]: PN } });
    expect(await resolvePhone(sock, LID, '1234@lid')).toBe('573001112233');
  });

  it('4. caché de contactos como último recurso (también si el almacén falla)', async () => {
    const contacts = { [PN]: { id: PN, lid: LID } };
    expect(await resolvePhone(sockWith({ mapping: {}, contacts }), LID)).toBe('573001112233');

    const broken = { signalRepository: { lidMapping: { getPNForLID: async () => { throw new Error('db'); } } }, contacts };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await resolvePhone(broken, LID)).toBe('573001112233');
    console.warn.mockRestore();
  });

  it('contacto con id LID y phoneNumber (forma de Baileys 7)', async () => {
    const contacts = { [LID]: { id: LID, lid: LID, phoneNumber: PN } };
    expect(await resolvePhone({ contacts }, LID)).toBe('573001112233');
  });

  it('sin forma de resolverlo: null', async () => {
    expect(await resolvePhone(sockWith({ mapping: {} }), LID)).toBe(null);
    expect(await resolvePhone(null, LID)).toBe(null);
    expect(await resolvePhone({}, '120363012345678901@g.us')).toBe(null);
  });
});

describe('payload de messages: senderPhone y chatPhone', () => {
  const resolver = (sock) => (jid, alt) => resolvePhone(sock, jid, alt);
  const base = (key, extra = {}) => ({
    key: { id: 'M-1', fromMe: false, ...key },
    message: { conversation: 'hola' },
    pushName: 'Ana',
    messageTimestamp: 1765800000,
    ...extra,
  });

  it('entrante 1:1 con LID y remoteJidAlt (el caso visto en vivo)', async () => {
    const data = await buildMessageData(base({ remoteJid: LID, remoteJidAlt: PN }), resolver(sockWith()));
    expect(data).toMatchObject({ from: LID, participant: null, senderPhone: '573001112233', chatPhone: '573001112233', isGroup: false });
  });

  it('entrante 1:1 con LID sin alterno: lo resuelve el almacén', async () => {
    const sock = sockWith({ mapping: { [LID]: PN } });
    const data = await buildMessageData(base({ remoteJid: LID }), resolver(sock));
    expect(data.senderPhone).toBe('573001112233');
    expect(data.chatPhone).toBe('573001112233');
  });

  it('propio (fromMe) a un chat con LID: chatPhone es el del contacto', async () => {
    const msg = base({ remoteJid: LID, remoteJidAlt: PN, fromMe: true });
    const data = await buildMessageData(msg, resolver(sockWith()));
    expect(data).toMatchObject({ fromMe: true, from: LID, chatPhone: '573001112233', senderPhone: '573001112233' });
  });

  it('grupo: senderPhone del participante (participantAlt) y chatPhone null', async () => {
    const msg = base({ remoteJid: '120363012345678901@g.us', participant: LID, participantAlt: PN });
    const data = await buildMessageData(msg, resolver(sockWith()));
    expect(data).toMatchObject({ isGroup: true, participant: LID, senderPhone: '573001112233', chatPhone: null });
  });

  it('canal: ambos null', async () => {
    const msg = base({ remoteJid: '120363099999999999@newsletter' });
    const data = await buildMessageData(msg, resolver(sockWith()));
    expect(data).toMatchObject({ isNewsletter: true, senderPhone: null, chatPhone: null });
  });

  it('LID sin resolver: null, sin romper el resto del payload', async () => {
    const data = await buildMessageData(base({ remoteJid: LID }), resolver(sockWith({ mapping: {} })));
    expect(data).toMatchObject({ from: LID, senderPhone: null, chatPhone: null, text: 'hola' });
  });
});

describe('group.join / group.leave: participantes', () => {
  it('objetos de Baileys 7 con phoneNumber', async () => {
    expect(await resolveParticipant(sockWith(), { id: LID, phoneNumber: PN, admin: null }))
      .toEqual({ jid: LID, phone: '573001112233' });
  });

  it('objeto con LID sin phoneNumber: almacén', async () => {
    const sock = sockWith({ mapping: { [LID]: PN } });
    expect(await resolveParticipant(sock, { id: LID })).toEqual({ jid: LID, phone: '573001112233' });
  });

  it('strings (forma anterior) siguen funcionando', async () => {
    expect(await resolveParticipant(sockWith(), PN)).toEqual({ jid: PN, phone: '573001112233' });
    expect(await resolveParticipant(sockWith({ mapping: {} }), LID)).toEqual({ jid: LID, phone: null });
  });
});
