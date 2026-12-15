// Descarga de medios recibidos a partir de su referencia (src/media-refs.js).
// El archivo se pide a WhatsApp en el momento, se descifra al vuelo y se
// devuelve como stream: no se escribe en disco ni se junta entero en memoria.
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { Transform } from 'stream';
import { getMediaRef, updateMediaRef } from '../media-refs.js';
import { ServiceError } from './instances.js';

export const MEDIA_MAX_BYTES = Number(process.env.MEDIA_DOWNLOAD_MAX_MB || 100) * 1024 * 1024;
// La re-subida la hace el celular vinculado: si no responde, no se espera más.
export const REUPLOAD_TIMEOUT_MS = 30_000;
// Respuestas del CDN de WhatsApp que significan "ya no lo tengo".
const GONE_STATUSES = new Set([404, 410]);

/** Código HTTP de un error de Baileys (Boom guarda el suyo en output.statusCode). */
function httpStatusOf(err) {
  return err?.output?.statusCode ?? err?.status ?? err?.statusCode ?? null;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Corta el stream si pasa de maxBytes (por si fileLength no venía o mentía). */
function sizeGuard(maxBytes) {
  let total = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) return cb(new ServiceError(413, `El archivo supera el límite de ${Math.round(maxBytes / 1048576)} MB`));
      cb(null, chunk);
    },
  });
}

/**
 * Abre la descarga de un medio. Devuelve { stream, mimetype, fileName, fileLength }.
 * Errores (ServiceError): 404 sin referencia o vencida, 413 demasiado grande,
 * 410 WhatsApp ya no lo tiene (ni tras pedir la re-subida), 503 hace falta
 * re-subirlo y la instancia no está conectada, 502 cualquier otro fallo.
 *
 * Baileys trae su propio reintento con re-subida, pero en 7.0.0-rc14 no se
 * activa nunca (mira error.status, y Boom lo guarda en output.statusCode) y
 * espera la respuesta del celular sin límite: por eso se hace aquí.
 */
export async function openMediaDownload(instance, msgId, {
  sock = null,
  maxBytes = MEDIA_MAX_BYTES,
  reuploadTimeoutMs = REUPLOAD_TIMEOUT_MS,
  download = downloadMediaMessage,
} = {}) {
  const ref = getMediaRef(instance, msgId);
  if (!ref) throw new ServiceError(404, 'No hay archivo descargable para ese mensaje (no tenía medio o la referencia venció)');
  if (ref.fileLength !== null && ref.fileLength > maxBytes) {
    throw new ServiceError(413, `El archivo pesa ${ref.fileLength} bytes y supera el límite de ${Math.round(maxBytes / 1048576)} MB`);
  }

  let msg = { key: ref.key, message: ref.message };
  let stream;
  try {
    stream = await download(msg, 'stream', {});
  } catch (err) {
    if (!GONE_STATUSES.has(httpStatusOf(err))) {
      throw new ServiceError(502, `No se pudo descargar el archivo de WhatsApp: ${err.message}`);
    }
    // El CDN ya no lo tiene: se pide una vez al celular que lo vuelva a subir.
    if (!sock || typeof sock.updateMediaMessage !== 'function') {
      throw new ServiceError(503, 'WhatsApp ya no tiene el archivo en su servidor y la instancia no está conectada para pedir que se reenvíe; reintenta cuando esté conectada');
    }
    try {
      msg = await withTimeout(sock.updateMediaMessage(msg), reuploadTimeoutMs, 'el celular no respondió a tiempo');
      updateMediaRef(instance, msg);
      stream = await download(msg, 'stream', {});
    } catch (retryErr) {
      throw new ServiceError(410, `WhatsApp ya no tiene el archivo y no se pudo recuperar (${retryErr.message})`);
    }
  }

  return {
    stream: stream.pipe(sizeGuard(maxBytes)),
    source: stream,
    mimetype: ref.mimetype,
    fileName: ref.fileName,
    fileLength: ref.fileLength,
  };
}

const EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov',
  'application/pdf': 'pdf',
};

/** Nombre del archivo: el original si lo hay; si no, <messageId>.<extensión>. */
export function downloadFileName(fileName, mimetype, msgId) {
  if (fileName) return fileName;
  const base = String(mimetype || '').split(';')[0].trim().toLowerCase();
  const ext = EXTENSIONS[base];
  return ext ? `${msgId}.${ext}` : msgId;
}

/**
 * Content-Disposition con nombre ASCII de respaldo y filename* (RFC 6266/5987)
 * para nombres con tildes u otros caracteres.
 */
export function contentDisposition(fileName) {
  const clean = String(fileName).replace(/[\r\n"\\/]/g, '_');
  const ascii = clean.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
