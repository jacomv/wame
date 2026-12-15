import { readFile, writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import { randomUUID, createHmac } from 'crypto';

const WEBHOOKS_DIR = process.env.WEBHOOKS_DIR || './data/webhooks';
const VALID_EVENTS = new Set(['messages', 'group.join', 'group.leave']);
const DISPATCH_TIMEOUT = 5_000;

// Cache en memoria: instance → [ { id, url, events, createdAt, includeOwn?, secret? } ]
const store = new Map();

// ── Persistencia ────────────────────────────────────────────────
function filePath(instance) {
  return join(WEBHOOKS_DIR, `${instance}.json`);
}

async function load(instance) {
  if (store.has(instance)) return store.get(instance);
  try {
    const raw = await readFile(filePath(instance), 'utf-8');
    const hooks = JSON.parse(raw);
    store.set(instance, hooks);
    return hooks;
  } catch (err) {
    if (err.code === 'ENOENT') { const empty = []; store.set(instance, empty); return empty; }
    throw err;
  }
}

async function save(instance) {
  await mkdir(WEBHOOKS_DIR, { recursive: true });
  await writeFile(filePath(instance), JSON.stringify(store.get(instance) || [], null, 2));
}

// ── Validación ──────────────────────────────────────────────────
const SECRET_MIN = 16;
const SECRET_MAX = 256;

function validateTarget({ url, events }) {
  if (!url || typeof url !== 'string') throw new Error('Campo "url" requerido');
  try { new URL(url); } catch { throw new Error('URL inválida'); }
  if (!Array.isArray(events) || !events.length) throw new Error('Campo "events" requerido (array)');
  const invalid = events.filter(e => !VALID_EVENTS.has(e));
  if (invalid.length) throw new Error(`Eventos inválidos: ${invalid.join(', ')}. Válidos: ${[...VALID_EVENTS].join(', ')}`);
}

function validateIncludeOwn(includeOwn) {
  if (includeOwn !== undefined && typeof includeOwn !== 'boolean') {
    throw new Error('Campo "includeOwn" debe ser booleano');
  }
}

// undefined = no tocar; null o '' = quitar; string = poner.
function validateSecret(secret) {
  if (secret === undefined || secret === null || secret === '') return;
  if (typeof secret !== 'string') throw new Error('Campo "secret" debe ser un string');
  if (secret.length < SECRET_MIN || secret.length > SECRET_MAX) {
    throw new Error(`Campo "secret" debe tener entre ${SECRET_MIN} y ${SECRET_MAX} caracteres`);
  }
}

/** Vista pública de un webhook: el secret nunca sale, solo si existe. */
export function publicHook(hook) {
  const { secret, ...rest } = hook;
  return { ...rest, includeOwn: Boolean(hook.includeOwn), hasSecret: Boolean(secret) };
}

// ── CRUD ────────────────────────────────────────────────────────
export async function addWebhook(instance, { url, events, includeOwn, secret } = {}) {
  validateTarget({ url, events });
  validateIncludeOwn(includeOwn);
  validateSecret(secret);

  const hooks = await load(instance);
  const hook = { id: randomUUID(), url, events, createdAt: new Date().toISOString() };
  if (includeOwn) hook.includeOwn = true;
  if (secret) hook.secret = secret;
  hooks.push(hook);
  await save(instance);
  return publicHook(hook);
}

export async function listWebhooks(instance) {
  return (await load(instance)).map(publicHook);
}

/** Solo para uso interno (dispatch, prueba de webhooks): incluye el secret. */
export async function loadWebhooksWithSecrets(instance) {
  return load(instance);
}

export async function removeWebhook(instance, id) {
  const hooks = await load(instance);
  const idx = hooks.findIndex(h => h.id === id);
  if (idx === -1) return false;
  hooks.splice(idx, 1);
  await save(instance);
  return true;
}

// includeOwn y secret son opcionales: si no vienen, se conserva lo que había.
export async function updateWebhook(instance, id, { url, events, includeOwn, secret } = {}) {
  validateTarget({ url, events });
  validateIncludeOwn(includeOwn);
  validateSecret(secret);

  const hooks = await load(instance);
  const idx = hooks.findIndex(h => h.id === id);
  if (idx === -1) return null;
  const hook = { ...hooks[idx], url, events };
  if (includeOwn === true) hook.includeOwn = true;
  if (includeOwn === false) delete hook.includeOwn;
  if (secret === null || secret === '') delete hook.secret;
  else if (typeof secret === 'string') hook.secret = secret;
  hooks[idx] = hook;
  await save(instance);
  return publicHook(hook);
}

// ── Firma ───────────────────────────────────────────────────────
/**
 * Firma de un envío: HMAC-SHA256 en hex de `${timestamp}.${body}` con el
 * secret, donde timestamp son los segundos Unix de X-Wame-Timestamp y body el
 * cuerpo exacto (bytes UTF-8) del POST.
 */
export function signPayload(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function webhookHeaders(hook, body, now = Date.now()) {
  const headers = { 'Content-Type': 'application/json' };
  if (hook.secret) {
    const timestamp = String(Math.floor(now / 1000));
    headers['X-Wame-Timestamp'] = timestamp;
    headers['X-Wame-Signature'] = `sha256=${signPayload(hook.secret, timestamp, body)}`;
  }
  return headers;
}

// ── Dispatch (fire-and-forget) ──────────────────────────────────
// own: el evento es un mensaje propio; solo va a los webhooks con includeOwn.
export async function dispatch(instance, event, data, { own = false } = {}) {
  const hooks = await load(instance);
  const targets = hooks.filter(h => h.events.includes(event) && (!own || h.includeOwn));
  if (!targets.length) return;

  const payload = JSON.stringify({
    event,
    instance,
    timestamp: new Date().toISOString(),
    data,
  });

  for (const hook of targets) {
    fetch(hook.url, {
      method: 'POST',
      headers: webhookHeaders(hook, payload),
      body: payload,
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT),
    }).catch(err => {
      console.error(`[webhooks] Error dispatching ${event} to ${hook.url}: ${err.message}`);
    });
  }
}

export { VALID_EVENTS };
