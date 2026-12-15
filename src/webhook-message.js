// Convierte un mensaje de Baileys (messages.upsert) en el payload del evento
// `messages` del webhook. Separado de manager.js para poder probarlo sin socket.
import { describeMedia } from './media-refs.js';

// Los mensajes propios que envía este mismo socket (POST /send, MCP) llegan con
// upsertType 'append' (emitOwnEvents). También llegan como 'append' los que
// WhatsApp entrega al reconectar ("offline"), que no son nuevos: por eso un
// propio 'append' solo se entrega si es reciente.
export const OWN_APPEND_MAX_AGE_S = 120;

/** messageTimestamp de Baileys (número, Long o string, en segundos) → segundos o null. */
export function timestampSeconds(ts) {
  if (ts === null || ts === undefined) return null;
  const n = typeof ts === 'object' && typeof ts.toNumber === 'function' ? ts.toNumber() : Number(ts);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** messageTimestamp → ISO 8601 (UTC) o null. */
export function toIsoTimestamp(ts) {
  const s = timestampSeconds(ts);
  return s === null ? null : new Date(s * 1000).toISOString();
}

/**
 * Tipo y texto de un mensaje. El texto de una foto, video o documento es su
 * pie (caption); el tipo sigue siendo el del medio. Devuelve type null para lo
 * que el webhook no entrega (reacciones, stickers, encuestas, protocolo…).
 */
export function extractContent(message) {
  if (!message) return { type: null, text: null };
  const plain = message.conversation || message.extendedTextMessage?.text || null;
  if (plain) return { type: 'text', text: plain };

  // Los documentos con pie llegan envueltos en documentWithCaptionMessage.
  const doc = message.documentMessage
    || message.documentWithCaptionMessage?.message?.documentMessage
    || null;

  if (message.imageMessage) return { type: 'image', text: message.imageMessage.caption || null };
  if (message.audioMessage) return { type: 'audio', text: null };
  if (doc) return { type: 'document', text: doc.caption || null };
  if (message.videoMessage) return { type: 'video', text: message.videoMessage.caption || null };
  return { type: null, text: null };
}

/**
 * ¿Qué hacer con un mensaje del upsert?
 *  - 'incoming': mensaje de otra persona, nuevo (upsertType 'notify').
 *  - 'own': mensaje propio nuevo (escrito desde el celular u otro dispositivo,
 *    o enviado por esta API). Solo se entrega a webhooks con includeOwn.
 *  - 'skip': historial, mensajes atrasados al reconectar, etc.
 */
export function classifyUpsert(msg, upsertType, nowSeconds = Date.now() / 1000) {
  if (!msg?.key) return 'skip';
  if (!msg.key.fromMe) return upsertType === 'notify' ? 'incoming' : 'skip';
  if (upsertType === 'notify') return 'own';
  if (upsertType === 'append') {
    const ts = timestampSeconds(msg.messageTimestamp);
    if (ts !== null && nowSeconds - ts <= OWN_APPEND_MAX_AGE_S) return 'own';
  }
  return 'skip';
}

/**
 * Payload `data` del evento `messages`, o null si el mensaje no se entrega.
 * resolvePhone(jid, altJid) → teléfono o null (puede ser async). altJid es el
 * JID alterno que trae la clave (remoteJidAlt / participantAlt), con el que se
 * resuelven los contactos que llegan con LID.
 *
 *  - chatPhone: teléfono del chat 1:1 (el contacto, también en mensajes
 *    propios); null en grupos y canales.
 *  - senderPhone: en grupos, el teléfono de quien escribió (participant); en
 *    chats 1:1, el mismo chatPhone (como siempre: en mensajes propios es el
 *    teléfono del destinatario).
 *  - media: { mimetype, fileName, fileLength, seconds?, isVoiceNote?,
 *    downloadPath } en fotos, audios, videos y documentos; null en el resto.
 *    Solo va si se pasa `instance` (manager.js lo pasa siempre).
 */
export async function buildMessageData(msg, resolvePhone, { instance } = {}) {
  const { type, text } = extractContent(msg.message);
  if (!type) return null;

  const from = msg.key.remoteJid;
  const isGroup = from?.endsWith('@g.us') || false;
  const isNewsletter = from?.endsWith('@newsletter') || false;
  // En grupos, `from` es el JID del grupo: el remitente real viene en
  // key.participant. Se reenvía junto al teléfono ya resuelto para que el
  // consumidor del webhook pueda identificar a la persona sin depender de
  // pushName, que cada quien cambia a voluntad.
  const participant = msg.key.participant || null;

  const chatPhone = isGroup || isNewsletter || !from
    ? null
    : (await resolvePhone(from, msg.key.remoteJidAlt)) ?? null;
  const senderPhone = participant
    ? (await resolvePhone(participant, msg.key.participantAlt)) ?? null
    : (isGroup || isNewsletter ? null : chatPhone);

  return {
    from,
    participant,
    senderPhone,
    chatPhone,
    pushName: msg.pushName || null,
    type,
    text,
    messageId: msg.key.id,
    fromMe: Boolean(msg.key.fromMe),
    messageTimestamp: toIsoTimestamp(msg.messageTimestamp),
    isGroup,
    isNewsletter,
    ...(instance ? { media: describeMedia(msg.message, instance, msg.key.id) } : {}),
  };
}
