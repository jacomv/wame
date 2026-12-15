import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import { existsSync } from 'fs';
import { mkdir } from 'fs/promises';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import { dispatch, hasWebhookTargets } from './webhooks.js';
import { classifyUpsert, buildMessageData } from './webhook-message.js';
import { useSQLiteAuthState, clearAuthState, listStoredInstances } from './auth-state.js';
import { cacheMessage, getCachedMessage, clearMessageCache } from './message-cache.js';
import { clearNewsletters } from './newsletters.js';
import { saveMediaRef, clearMediaRefs } from './media-refs.js';
import { recordRetry, clearRetryLog } from './retry-log.js';
import { resolvePhone, resolveParticipant } from './phone.js';

const SESSION_DIR = process.env.SESSION_DIR || './data/sessions';
const QR_TIMEOUT_MS = 60_000; // Timeout para esperar QR/conexión

// Silenciado por omisión: Baileys en 'debug' es muy ruidoso para producción.
// Pero silenciarlo del todo dejaba ciego el diagnóstico de "Esperando el
// mensaje": los avisos de que llegó un retry receipt, de que se forzó una
// sesión nueva o de que un mensaje no se pudo descifrar salen todos del logger
// de Baileys, no del nuestro. BAILEYS_LOG_LEVEL=debug los saca a la luz.
const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'silent' });

// Publicar en un canal funciona siempre: shouldIgnoreJid solo filtra lo que
// entra (messages-recv, chats), nunca lo que se envía.
//
// Recibir es lo que va apagado por omisión: una cuenta suele seguir decenas de
// canales de terceros, y cada publicación de cada uno dispararía el webhook
// 'messages'. Quien quiera esos eventos lo activa explícitamente.
const NEWSLETTER_INBOUND = process.env.NEWSLETTER_INBOUND === 'true';

// Map de instancias activas: name → { sock, status, qr, phone, connectedAt }
// Regla: UN solo socket vivo por instancia. El socket "actual" es el que está
// en este mapa; cualquier otro (reemplazado por restart, por una reconexión o
// por un logout) se retira con retireSocket() y sus eventos se ignoran.
const instances = new Map();
// Instancias cuyo socket se está creando (la parte async previa a makeWASocket)
const reconnecting = new Set();
// Map de timers de reconexión pendientes para poder cancelarlos
const reconnectTimers = new Map();
// Contador de reintentos para backoff exponencial
const reconnectAttempts = new Map();
// Cierres consecutivos por 440 (connectionReplaced): otra sesión con las mismas
// credenciales tomó el control. Reconectar sin límite hace que las dos se
// expulsen mutuamente en bucle; tras REPLACED_MAX_RETRIES se deja de intentar.
const replacedCount = new Map();
const REPLACED_MAX_RETRIES = 2;
// Una conexión que aguantó abierta este tiempo antes del 440 cuenta como sana:
// el contador vuelve a empezar.
const REPLACED_STABLE_MS = 120_000;
// Sockets retirados: sus eventos (close al terminar, mensajes rezagados) no
// deben tocar el estado ni disparar reconexiones.
const retired = new WeakSet();

const RECONNECT_STEP_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;

function cancelReconnect(name) {
  const timer = reconnectTimers.get(name);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(name);
  }
}

/** Cierra el socket actual de la instancia (si lo hay) sin que dispare reconexión. */
function retireSocket(name, { logout = false } = {}) {
  cancelReconnect(name);
  const sock = instances.get(name)?.sock;
  if (!sock || retired.has(sock)) return null;
  retired.add(sock);
  if (logout) return sock.logout().catch(() => { try { sock.end(); } catch (_) {} });
  try { sock.end(); } catch (_) {}
  return null;
}

function isCurrentSocket(name, sock) {
  return !retired.has(sock) && instances.get(name)?.sock === sock;
}

// Espera a que la instancia muestre un QR, quede conectada o pase el tiempo.
function waitForState(name) {
  return new Promise((resolve) => {
    let elapsed = 0;
    const check = setInterval(() => {
      elapsed += 300;
      const inst = instances.get(name);

      if (inst?.status === 'connected') {
        clearInterval(check);
        resolve({ status: 'connected' });
      } else if (inst?.status === 'qr') {
        clearInterval(check);
        resolve({ status: 'qr', qr: inst.qr });
      } else if (inst && !inst.sock && !reconnecting.has(name)) {
        // logged_out / replaced: el socket ya no existe, no hay nada que esperar
        clearInterval(check);
        resolve({ status: inst.status });
      } else if (elapsed >= QR_TIMEOUT_MS) {
        clearInterval(check);
        resolve({ status: 'timeout', error: 'Tiempo de espera agotado para QR/conexión' });
      }
    }, 300);
  });
}

export async function connectInstance(name) {
  const current = instances.get(name);
  // Ya hay un socket vivo: devolver su estado, nunca crear otro.
  if (current?.sock && !retired.has(current.sock)) {
    if (current.status === 'connected') return { status: 'connected' };
    if (current.status === 'qr') return { status: 'qr', qr: current.qr };
    return waitForState(name); // 'connecting'
  }
  // Otro connect está creando el socket en este momento
  if (reconnecting.has(name)) return waitForState(name);
  // Tras un logout o un 440 solo se reconecta a mano: el contador empieza de nuevo.
  if (current && !current.sock) replacedCount.delete(name);
  reconnecting.add(name);
  // Un reintento programado queda sustituido por esta conexión
  cancelReconnect(name);

  try {
    await createSocket(name);
  } finally {
    reconnecting.delete(name);
  }
  return waitForState(name);
}

async function createSocket(name) {
  const sessionPath = path.join(SESSION_DIR, name);
  await mkdir(sessionPath, { recursive: true });
  const { state, saveCreds } = await useSQLiteAuthState(name, sessionPath);
  const { version } = await fetchLatestBaileysVersion();

  // Por si acaso (p. ej. un restart que llegó mientras tanto): el socket
  // anterior se cierra antes de crear el nuevo.
  retireSocket(name);

  const sock = makeWASocket({
    version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    printQRInTerminal: false,
    browser: ['Chrome (Linux)', '', ''],
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    shouldIgnoreJid: (jid) => (NEWSLETTER_INBOUND ? false : jid?.endsWith('@newsletter') || false),
    getMessage: async (key) => {
      const msg = getCachedMessage(name, key.id);
      // Baileys pide el mensaje para responder a un retry receipt. Registrar
      // cada petición —con el participant y el número de intento— es lo único
      // que distingue las tres causas de "Esperando el mensaje". Ver src/retry-log.js.
      recordRetry({ instance: name, key, cacheHit: !!msg });
      return msg;
    },
  });

  // Entrada inicial en el mapa
  instances.set(name, { sock, status: 'connecting', qr: null, phone: null, connectedAt: null });

  sock.ev.on('creds.update', saveCreds);

  // Descartar historial sincronizado para no saturar memoria
  sock.ev.on('messaging-history.set', () => {
    console.log(`[${name}] Historial recibido y descartado (no se almacena)`);
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;
    // Socket reemplazado o retirado: sus eventos ya no cuentan. Si sigue vivo
    // (no debería), se cierra para que no compita con el actual.
    if (!isCurrentSocket(name, sock)) {
      if (connection !== 'close' && !retired.has(sock)) {
        console.warn(`[${name}] Socket obsoleto seguía activo; cerrándolo`);
        retired.add(sock);
        try { sock.end(); } catch (_) {}
      }
      return;
    }
    const inst = instances.get(name);

    if (qr) {
      const qrImage = await QRCode.toDataURL(qr);
      if (!isCurrentSocket(name, sock)) return;
      instances.set(name, { ...instances.get(name), status: 'qr', qr: qrImage });
      console.log(`[${name}] QR generado, esperando escaneo...`);
    }

    if (connection === 'open') {
      const phone = sock.user?.id?.split(':')[0] ?? null;
      instances.set(name, { ...inst, status: 'connected', qr: null, phone, connectedAt: new Date().toISOString() });
      reconnectAttempts.delete(name);
      console.log(`[${name}] Conectado como ${phone}`);
    }

    if (connection === 'close') {
      const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
      retired.add(sock); // este socket ya terminó
      let shouldReconnect = reason !== DisconnectReason.loggedOut;

      if (reason === DisconnectReason.connectionReplaced) {
        const stable = inst.connectedAt && Date.now() - Date.parse(inst.connectedAt) >= REPLACED_STABLE_MS;
        const count = stable ? 1 : (replacedCount.get(name) ?? 0) + 1;
        replacedCount.set(name, count);
        if (count > REPLACED_MAX_RETRIES) shouldReconnect = false;
      }

      console.log(`[${name}] Desconectado. Razón: ${reason}. Reconectar: ${shouldReconnect}`);

      if (shouldReconnect) {
        instances.delete(name);
        const attempts = (reconnectAttempts.get(name) ?? 0) + 1;
        reconnectAttempts.set(name, attempts);
        const delay = Math.min(attempts * RECONNECT_STEP_MS, RECONNECT_MAX_MS); // 5s, 10s, 15s... máx 60s
        console.log(`[${name}] Reintento #${attempts} en ${delay / 1000}s`);
        cancelReconnect(name);
        const timer = setTimeout(() => {
          reconnectTimers.delete(name);
          connectInstance(name).catch((e) => console.error(`[${name}] Error al reconectar:`, e));
        }, delay);
        reconnectTimers.set(name, timer);
      } else if (reason === DisconnectReason.connectionReplaced) {
        reconnectAttempts.delete(name);
        console.warn(`[${name}] Otra sesión con las mismas credenciales tomó el control (440) ${replacedCount.get(name)} veces seguidas. No se reconecta: usa connect o restart cuando la otra se haya cerrado.`);
        instances.set(name, { sock: null, status: 'replaced', qr: null, phone: inst.phone, connectedAt: null });
      } else {
        instances.set(name, { sock: null, status: 'logged_out', qr: null, phone: null, connectedAt: null });
      }
    }
  });

  // ── Webhook: mensajes ──────────────────────────────
  sock.ev.on('messages.upsert', ({ messages, type: upsertType }) => {
    // Cachear siempre para los retries de getMessage: Baileys emite los mensajes
    // propios con type 'append', no 'notify'. Sin esto, un retry receipt del
    // receptor no encuentra el mensaje y queda en "Esperando el mensaje".
    for (const msg of messages) {
      if (msg.key.id && msg.message) {
        cacheMessage(name, msg.key.id, msg.message);
      }
    }

    // Un socket obsoleto no entrega webhooks (serían duplicados).
    if (!isCurrentSocket(name, sock)) return;

    // Webhook: mensajes nuevos de otras personas y, para los webhooks con
    // includeOwn, también los propios. Nunca historial.
    const now = Date.now() / 1000;
    for (const msg of messages) {
      const kind = classifyUpsert(msg, upsertType, now);
      if (kind === 'skip') continue;
      // Lo publicado en un canal (por la API) sigue la misma regla que lo que
      // entra de canales: solo con NEWSLETTER_INBOUND.
      if (kind === 'own' && !NEWSLETTER_INBOUND && msg.key.remoteJid?.endsWith('@newsletter')) continue;
      const own = kind === 'own';
      // Resolver el teléfono puede consultar el almacén LID (async): cada
      // mensaje se procesa por su cuenta, sin frenar a los demás.
      buildMessageData(msg, (jid, alt) => resolvePhone(sock, jid, alt), { instance: name })
        .then(async (data) => {
          if (!data) return; // Ignorar reacciones, stickers, polls, etc.
          // Medio: guardar la referencia ANTES de avisar, para que el receptor
          // pueda descargarlo en cuanto llegue el webhook. Solo si algún
          // webhook lo va a recibir (sin webhooks no hay a quién darle la ruta).
          if (data.media && await hasWebhookTargets(name, 'messages', { own })) {
            saveMediaRef(name, msg);
          }
          return dispatch(name, 'messages', data, { own });
        })
        .catch((err) => console.error(`[${name}] Error preparando webhook de mensaje: ${err.message}`));
    }
  });

  // ── Webhook: cambios de participantes en grupos ────────────
  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    if (!isCurrentSocket(name, sock)) return;
    const event = action === 'add' ? 'group.join' : action === 'remove' ? 'group.leave' : null;
    if (!event) return;
    try {
      const resolved = await Promise.all((participants || []).map(p => resolveParticipant(sock, p)));
      await dispatch(name, event, { groupId: id, participants: resolved });
    } catch (err) {
      console.error(`[${name}] Error preparando webhook ${event}: ${err.message}`);
    }
  });
}

export function getSocket(name) {
  return instances.get(name)?.sock ?? null;
}

export function getAllStatus() {
  return Array.from(instances.entries()).map(([name, inst]) => ({
    name,
    status: inst.status,
    phone: inst.phone,
    connectedAt: inst.connectedAt,
  }));
}

/** ¿Existe ya esta instancia, en memoria o con sesión guardada (SQLite o disco)? */
export function instanceExists(name) {
  if (instances.has(name)) return true;
  if (listStoredInstances().includes(name)) return true;
  return existsSync(path.join(SESSION_DIR, name));
}

export function getInstanceStatus(name) {
  const inst = instances.get(name);
  if (!inst) return null;
  return {
    name,
    status: inst.status,
    qr: inst.qr,
    phone: inst.phone,
    connectedAt: inst.connectedAt,
  };
}

export async function disconnectInstance(name) {
  const inst = instances.get(name);
  if (!inst) return false;

  // Cancela la reconexión pendiente y retira el socket: su close no reconecta.
  await retireSocket(name, { logout: true });

  instances.delete(name);
  reconnectAttempts.delete(name);
  replacedCount.delete(name);
  clearMessageCache(name);
  clearMediaRefs(name);
  clearAuthState(name);
  clearNewsletters(name);
  clearRetryLog(name);

  // Borrar archivos de sesión
  const { rm } = await import('fs/promises');
  const sessionPath = path.join(SESSION_DIR, name);
  await rm(sessionPath, { recursive: true, force: true });

  return true;
}

// Al arrancar, reconectar instancias que tengan sesión guardada
export async function restoreExistingSessions() {
  const { readdir } = await import('fs/promises');

  // Sesiones ya migradas viven en SQLite; las que aún no, solo en disco.
  const names = new Set(listStoredInstances());
  try {
    const entries = await readdir(SESSION_DIR, { withFileTypes: true });
    for (const d of entries) {
      if (d.isDirectory()) names.add(d.name);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err; // ENOENT: nada en disco, seguimos con las de SQLite
  }

  for (const name of names) {
    console.log(`[manager] Restaurando sesión: ${name}`);
    connectInstance(name).catch((e) => console.error(`[manager] Error restaurando ${name}:`, e));
  }
}

/** Reiniciar instancia: desconectar sin borrar sesión y reconectar */
export async function restartInstance(name) {
  const inst = instances.get(name);
  if (!inst) return null;

  // Cancela la reconexión pendiente y retira el socket: su close (que llega
  // después) ya no reconecta ni pisa al socket nuevo.
  retireSocket(name);

  instances.delete(name);
  reconnectAttempts.delete(name);
  replacedCount.delete(name);

  // Reconectar con la sesión existente
  return connectInstance(name);
}

/** Apagado limpio: desconectar todos los sockets */
export async function shutdown() {
  // Cancelar todos los timers de reconexión
  for (const [name, timer] of reconnectTimers) {
    clearTimeout(timer);
    reconnectTimers.delete(name);
    console.log(`[manager] Reconexión de ${name} cancelada`);
  }

  for (const [name, inst] of instances) {
    if (inst.sock) {
      retireSocket(name);
      console.log(`[manager] ${name} desconectado`);
    }
  }
  instances.clear();
  reconnecting.clear();
  reconnectAttempts.clear();
  replacedCount.clear();
}
