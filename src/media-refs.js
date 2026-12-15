import { BufferJSON } from '@whiskeysockets/baileys';
import db from './db.js';

// Referencias para descargar más tarde los medios recibidos (fotos, audios,
// videos, documentos). WAME no guarda el archivo: solo lo necesario para que
// downloadMediaMessage de Baileys lo pida a WhatsApp y lo descifre en el
// momento (mediaKey, directPath, url, mimetype…), más la clave del mensaje, que
// hace falta para pedir una re-subida si WhatsApp ya lo borró de su CDN.
// Ocupa ~1 KB por mensaje y vence sola (MEDIA_REF_TTL_HOURS, 7 días).
const TTL_HOURS = Number(process.env.MEDIA_REF_TTL_HOURS || 168);
export const MEDIA_REF_TTL_MS = TTL_HOURS * 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS media_refs (
    instance TEXT NOT NULL,
    msg_id TEXT NOT NULL,
    message TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (instance, msg_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_media_refs_expires ON media_refs(expires_at);
`);

const upsertStmt = db.prepare(
  `INSERT INTO media_refs (instance, msg_id, message, expires_at) VALUES (?, ?, ?, ?)
   ON CONFLICT(instance, msg_id) DO UPDATE SET message = excluded.message, expires_at = excluded.expires_at`
);
const updateMessageStmt = db.prepare('UPDATE media_refs SET message = ? WHERE instance = ? AND msg_id = ?');
const selectStmt = db.prepare('SELECT message, expires_at FROM media_refs WHERE instance = ? AND msg_id = ?');
const deleteStmt = db.prepare('DELETE FROM media_refs WHERE instance = ? AND msg_id = ?');
const deleteInstanceStmt = db.prepare('DELETE FROM media_refs WHERE instance = ?');
const purgeStmt = db.prepare('DELETE FROM media_refs WHERE expires_at <= ?');

// Campos del proto que necesita la descarga (y la re-subida) más los que se
// muestran en el webhook. El resto (miniatura, waveform, contexto…) sobra.
const KEEP_FIELDS = [
  'url', 'directPath', 'mediaKey', 'mediaKeyTimestamp', 'fileSha256', 'fileEncSha256',
  'mimetype', 'fileLength', 'fileName', 'seconds', 'ptt',
];

/** Long, string o número de Baileys → número entero o null. */
export function toNumber(value) {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'object' && typeof value.toNumber === 'function' ? value.toNumber() : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parte de medio de un mensaje: { messageType, content } o null. Mismos tipos
 * que entrega el webhook (extractContent): imagen, audio, video y documento,
 * incluido el documento con pie (documentWithCaptionMessage).
 */
export function findMediaContent(message) {
  if (!message) return null;
  if (message.imageMessage) return { messageType: 'imageMessage', content: message.imageMessage };
  if (message.audioMessage) return { messageType: 'audioMessage', content: message.audioMessage };
  if (message.videoMessage) return { messageType: 'videoMessage', content: message.videoMessage };
  const doc = message.documentMessage || message.documentWithCaptionMessage?.message?.documentMessage;
  if (doc) return { messageType: 'documentMessage', content: doc };
  return null;
}

/** Ruta del endpoint de descarga de un mensaje. */
export function mediaDownloadPath(instance, msgId) {
  return `/instances/${encodeURIComponent(instance)}/messages/${encodeURIComponent(msgId)}/media`;
}

/**
 * Objeto `media` del webhook, o null si el mensaje no trae medio.
 * seconds e isVoiceNote solo aparecen en audio y video.
 */
export function describeMedia(message, instance, msgId) {
  const found = findMediaContent(message);
  if (!found) return null;
  const { messageType, content } = found;
  const media = {
    mimetype: content.mimetype || null,
    fileName: content.fileName || null,
    fileLength: toNumber(content.fileLength),
  };
  if (messageType === 'audioMessage' || messageType === 'videoMessage') {
    media.seconds = toNumber(content.seconds);
  }
  if (messageType === 'audioMessage') media.isVoiceNote = Boolean(content.ptt);
  media.downloadPath = mediaDownloadPath(instance, msgId);
  return media;
}

/** Reduce un mensaje de Baileys a lo que hace falta para descargar su medio. */
function slimMessage(msg) {
  const found = findMediaContent(msg.message);
  if (!found || !found.content.mediaKey || !(found.content.directPath || found.content.url)) return null;
  const content = {};
  for (const field of KEEP_FIELDS) {
    if (found.content[field] !== undefined && found.content[field] !== null) content[field] = found.content[field];
  }
  const { remoteJid, fromMe, id, participant } = msg.key;
  const key = { remoteJid, fromMe: Boolean(fromMe), id };
  if (participant) key.participant = participant;
  return { key, message: { [found.messageType]: content } };
}

/**
 * Guarda la referencia de un mensaje con medio. Devuelve true si la guardó
 * (false si el mensaje no trae medio descargable). Nunca lanza.
 */
export function saveMediaRef(instance, msg, now = Date.now()) {
  const slim = msg?.key?.id ? slimMessage(msg) : null;
  if (!slim) return false;
  try {
    upsertStmt.run(instance, msg.key.id, JSON.stringify(slim, BufferJSON.replacer), now + MEDIA_REF_TTL_MS);
    return true;
  } catch (err) {
    console.error(`[media-refs] ${instance}: no se pudo guardar la referencia de ${msg.key.id} (${err.message})`);
    return false;
  }
}

/**
 * Referencia vigente: { key, message, mimetype, fileName, fileLength } o null
 * si no existe o venció (la vencida se borra al leerla).
 */
export function getMediaRef(instance, msgId, now = Date.now()) {
  const row = selectStmt.get(instance, msgId);
  if (!row) return null;
  if (row.expires_at <= now) {
    deleteStmt.run(instance, msgId);
    return null;
  }
  let stored;
  try {
    stored = JSON.parse(row.message, BufferJSON.reviver);
  } catch (err) {
    console.error(`[media-refs] ${instance}: referencia ${msgId} ilegible (${err.message})`);
    deleteStmt.run(instance, msgId);
    return null;
  }
  const { content } = findMediaContent(stored.message) || {};
  if (!content) return null;
  return {
    key: stored.key,
    message: stored.message,
    mimetype: content.mimetype || 'application/octet-stream',
    fileName: content.fileName || null,
    fileLength: toNumber(content.fileLength),
  };
}

/** Tras una re-subida, guarda el directPath/url nuevos (conserva el vencimiento). */
export function updateMediaRef(instance, msg) {
  const slim = slimMessage(msg);
  if (!slim) return;
  updateMessageStmt.run(JSON.stringify(slim, BufferJSON.replacer), instance, msg.key.id);
}

/** Borra las referencias de una instancia (al eliminarla). */
export function clearMediaRefs(instance) {
  deleteInstanceStmt.run(instance);
}

/** Elimina las referencias vencidas. Devuelve cuántas borró. */
export function purgeExpiredMediaRefs(now = Date.now()) {
  return purgeStmt.run(now).changes;
}

const purged = purgeExpiredMediaRefs();
if (purged > 0) console.log(`[media-refs] ${purged} referencias de medios vencidas eliminadas al arrancar`);

// unref: la limpieza periódica no debe mantener vivo el proceso al apagarse.
setInterval(purgeExpiredMediaRefs, PURGE_INTERVAL_MS).unref();
