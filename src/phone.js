// Teléfono real detrás de un JID de WhatsApp.
//
// WhatsApp entrega cada vez más contactos con LID (`123…@lid`, un identificador
// opaco) en vez de con su número (`573001112233@s.whatsapp.net`). Baileys 7 trae
// la relación por tres vías, que se prueban en este orden:
//   1. El propio JID, si ya es de teléfono (@s.whatsapp.net).
//   2. El JID alterno de la clave del mensaje: key.remoteJidAlt (chat 1:1) o
//      key.participantAlt (participante de un grupo). Llega con el mensaje.
//   3. El almacén de LID ↔ teléfono de Baileys:
//      sock.signalRepository.lidMapping.getPNForLID(lid) (async).
//   4. El caché de contactos (sock.contacts), si existe: lo que se usaba antes.
// Si nada lo resuelve, null (el contacto aún no está sincronizado).

const PN_SUFFIX = '@s.whatsapp.net';

/** Dígitos de un JID de teléfono (sin dispositivo ni agente), o null si no lo es. */
export function jidToPhone(jid) {
  if (typeof jid !== 'string' || !jid.endsWith(PN_SUFFIX)) return null;
  const user = jid.slice(0, -PN_SUFFIX.length).split(':')[0].split('_')[0];
  return /^\d+$/.test(user) ? user : null;
}

export function isLidJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@lid');
}

/**
 * Teléfono (solo dígitos) de `jid`, o null.
 * @param {object|null} sock socket de Baileys (puede faltar)
 * @param {string} jid JID a resolver
 * @param {string} [alt] JID alterno que trae el mensaje (remoteJidAlt/participantAlt)
 */
export async function resolvePhone(sock, jid, alt) {
  const direct = jidToPhone(jid) || jidToPhone(alt);
  if (direct) return direct;
  if (!isLidJid(jid)) return null;

  const lidMapping = sock?.signalRepository?.lidMapping;
  if (typeof lidMapping?.getPNForLID === 'function') {
    try {
      const pn = jidToPhone(await lidMapping.getPNForLID(jid));
      if (pn) return pn;
    } catch (err) {
      console.warn(`[phone] getPNForLID(${jid}) falló: ${err.message}`);
    }
  }

  const contacts = sock?.contacts;
  if (contacts && typeof contacts === 'object') {
    for (const contact of Object.values(contacts)) {
      if (contact?.lid !== jid) continue;
      const pn = jidToPhone(contact.phoneNumber) || jidToPhone(contact.id);
      if (pn) return pn;
    }
  }
  return null;
}

/**
 * Participante de group-participants.update → { jid, phone }.
 * Baileys 7 los entrega como objetos ({ id, phoneNumber?, lid? }); versiones
 * anteriores, como strings. Se aceptan ambos y `jid` sigue siendo un string.
 */
export async function resolveParticipant(sock, participant) {
  const isObj = participant && typeof participant === 'object';
  const jid = isObj ? participant.id ?? null : participant ?? null;
  const alt = isObj ? participant.phoneNumber : undefined;
  return { jid, phone: jid ? await resolvePhone(sock, jid, alt) : null };
}
