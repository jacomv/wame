// Convierte un mensaje de Baileys (messages.upsert) en el payload del evento
// `messages` del webhook. Separado de manager.js para poder probarlo sin socket.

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
 * resolvePhone(jid) → teléfono o null. En mensajes propios `from` es el chat
 * (el destinatario), igual que remoteJid.
 */
export function buildMessageData(msg, resolvePhone) {
  const { type, text } = extractContent(msg.message);
  if (!type) return null;

  const from = msg.key.remoteJid;
  // En grupos, `from` es el JID del grupo: el remitente real viene en
  // key.participant. Se reenvía junto al teléfono ya resuelto para que el
  // consumidor del webhook pueda identificar a la persona sin depender de
  // pushName, que cada quien cambia a voluntad.
  const participant = msg.key.participant || null;

  return {
    from,
    participant,
    senderPhone: participant ? resolvePhone(participant) : resolvePhone(from),
    pushName: msg.pushName || null,
    type,
    text,
    messageId: msg.key.id,
    fromMe: Boolean(msg.key.fromMe),
    messageTimestamp: toIsoTimestamp(msg.messageTimestamp),
    isGroup: from?.endsWith('@g.us') || false,
    isNewsletter: from?.endsWith('@newsletter') || false,
  };
}
