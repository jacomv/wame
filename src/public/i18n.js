const TRANSLATIONS = {
  en: {
    // Login
    'login.subtitle':          'Admin panel',
    'login.tab.apikey':        'API Key',
    'login.tab.email':         'Email',
    'login.tab.register':      'Register',
    'login.api_key':           'API Key',
    'login.password':          'Password',
    'login.password.min':      'Min 12 characters',
    'login.btn':               'Sign in',
    'login.btn.register':      'Create account',
    'login.error.invalid':     'Invalid API key',
    'login.error.fields':      'All fields are required',
    'login.error.password_short': 'Password must be at least 12 characters',
    'login.error.rate_limit':  'Too many attempts. Please wait.',
    'login.error.server':      'Server error',
    'login.error.connect':     'Could not connect: ',

    // Sidebar / nav
    'nav.instances':           'Instances',
    'nav.logs':                'Logs',
    'nav.apps':                'Connected apps',
    'sidebar.authenticated':   'Authenticated',

    // Connected apps (MCP)
    'apps.title':              'Connected apps',
    'apps.intro':              'AI assistants (MCP clients) you authorized to use your instances. Revoking takes effect immediately.',
    'apps.empty':              'No connected apps. Add Wame as an MCP server in Claude, ChatGPT or another client to authorize one.',
    'apps.instances':          'Instances',
    'apps.scopes':             'Permissions',
    'apps.authorized':         'Authorized',
    'apps.last_used':          'Last used',
    'apps.never':              'never',
    'apps.last_action':        'Last action',
    'apps.revoke':             'Revoke',
    'apps.revoke.title':       'Revoke access',
    'apps.revoke.text':        'This application will immediately lose access to your instances:',
    'apps.revoke.confirm':     'Revoke',
    'apps.revoked':            'Access revoked',
    'apps.instance_gone':      'no longer yours',
    'apps.switch':             'Allow AI apps on my account',
    'apps.switch.on':          'On — authorized apps can use your instances',
    'apps.switch.off':         'Off — every app is blocked and no new ones can be authorized',
    'apps.disabled_banner':    'AI apps are turned off. Every connected app is blocked right now; turn the switch back on to restore them.',
    'apps.enabled_toast':      'AI apps turned on',
    'apps.disabled_toast':     'AI apps turned off',
    'apps.revoke_all':         'Revoke all',
    'apps.revoke_all.title':   'Revoke all apps',
    'apps.revoke_all.text':    'Every connected app will lose access at once. To use them again you will have to authorize each one from the beginning.',
    'apps.revoked_all':        'Apps revoked:',

    // API key rotation
    'rotate.btn':              'Rotate API key',
    'rotate.title':            'Rotate API key',
    'rotate.warning':          'The current key will stop working immediately. Update your integrations with the new one.',
    'rotate.password':         'Confirm your password',
    'rotate.confirm':          'Rotate key',
    'rotate.new_key':          'New API key',
    'rotate.copy_now':         'Copy it now: it will not be shown again.',
    'rotate.copy':             'Copy',
    'rotate.copied':           'API key copied',
    'rotate.done':             'Done',
    'rotate.error.password':   'Enter your password',

    // Version / updates
    'version.label':           'Version',
    'version.unknown':         'Version unknown',
    'update.available':        'v{v} available',
    'update.how':              'Update with:',

    // Instances view
    'instances.title':         'Instances',
    'instances.new':           'New instance',
    'instances.empty':         'No active instances — create a new one',
    'instances.view_detail':   'View detail',
    'instances.connected':     'Connected',

    // Status badges
    'status.connected':        'Connected',
    'status.connecting':       'Connecting…',
    'status.qr':               'Scan QR',
    'status.logged_out':       'Disconnected',
    'status.replaced':         'Taken over by another session',
    'status.disconnected':     'Disconnected',

    // Instance detail
    'detail.info':             'Information',
    'detail.status':           'Status',
    'detail.number':           'Number',
    'detail.connected_since':  'Connected since',
    'detail.webhooks':         'Webhooks',
    'detail.webhooks.add':     'Add',
    'detail.webhooks.empty':   'No webhooks configured',
    'detail.disconnect':       'Disconnect',
    'detail.reconnect':        'Reconnect',
    'detail.restart':          'Restart',
    'detail.delete':           'Delete',

    // QR
    'qr.label':                'Scan with WhatsApp',
    'qr.hint':                 'QR expires in ~20 seconds',

    // New instance modal
    'modal.new.title':         'New instance',
    'modal.new.name':          'Name',
    'modal.new.placeholder':   'e.g. sales, support, main',
    'modal.new.connect':       'Connect',

    // Webhook modal
    'modal.wh.title':          'Add webhook',
    'modal.wh.title.edit':     'Edit webhook',
    'modal.wh.url':            'Endpoint URL',
    'modal.wh.url.ph':         'https://your-server.com/webhook',
    'modal.wh.events':         'Events',
    'modal.wh.msg':            'Messages',
    'modal.wh.msg.desc':       'Text, images, video, audio, documents',
    'modal.wh.join':           'Group join',
    'modal.wh.join.desc':      'Someone joins a group',
    'modal.wh.leave':          'Group leave',
    'modal.wh.leave.desc':     'Someone leaves a group',
    'modal.wh.own':            'Include my own messages',
    'modal.wh.own.desc':       'Also sends messages written from this account (phone, other devices or the API) with fromMe: true',
    'modal.wh.secret':         'Signing secret (optional)',
    'modal.wh.secret.ph':      'At least 16 characters',
    'modal.wh.secret.keep':    'Configured — leave empty to keep it',
    'modal.wh.secret.gen':     'Generate',
    'modal.wh.secret.desc':    'Each POST is signed with X-Wame-Signature (HMAC-SHA256). Copy it now: it is not shown again.',
    'modal.wh.secret.remove':  'Remove the current secret',
    'detail.webhooks.own':     'own',
    'detail.webhooks.signed':  'signed',
    'val.secret_short':        'The secret must have at least 16 characters',
    'modal.wh.save':           'Save',

    // Common buttons
    'btn.cancel':              'Cancel',
    'btn.refresh':             'Refresh',
    'btn.back':                'Back',

    // Logs
    'logs.title':              'Message logs',
    'logs.col.instance':       'Instance',
    'logs.col.destination':    'Destination',
    'logs.col.type':           'Type',
    'logs.col.status':         'Status',
    'logs.col.date':           'Date',
    'logs.empty':              'No records yet',

    // Toasts
    'toast.webhook.added':     'Webhook added',
    'toast.webhook.updated':   'Webhook updated',
    'toast.webhook.deleted':   'Webhook deleted',
    'toast.instance.deleted':  'Instance deleted',
    'toast.session.expired':   'Session expired',
    'toast.qr.ready':          'QR ready — scan with WhatsApp',

    // Confirms & validation
    'confirm.disconnect':      'Disconnect and delete instance',
    'confirm.webhook.delete':  'Delete this webhook?',
    'val.enter_name':          'Enter a name',
    'val.invalid_name':        'Only letters, numbers, hyphens and underscores',
    'val.enter_url':           'Enter the webhook URL',
    'val.select_event':        'Select at least one event',
    'val.already_connected':   'already connected',
  },

  es: {
    'login.subtitle':          'Panel de administración',
    'login.tab.apikey':        'API Key',
    'login.tab.email':         'Email',
    'login.tab.register':      'Registro',
    'login.api_key':           'API Key',
    'login.password':          'Contraseña',
    'login.password.min':      'Mínimo 12 caracteres',
    'login.btn':               'Ingresar',
    'login.btn.register':      'Crear cuenta',
    'login.error.invalid':     'API key incorrecta',
    'login.error.fields':      'Todos los campos son requeridos',
    'login.error.password_short': 'La contraseña debe tener al menos 6 caracteres',
    'login.error.rate_limit':  'Demasiados intentos. Espera un momento.',
    'login.error.server':      'Error del servidor',
    'login.error.connect':     'No se pudo conectar: ',

    'nav.instances':           'Instancias',
    'nav.logs':                'Logs',
    'nav.apps':                'Aplicaciones conectadas',
    'sidebar.authenticated':   'Autenticado',

    'apps.title':              'Aplicaciones conectadas',
    'apps.intro':              'Asistentes de IA (clientes MCP) que autorizaste para usar tus instancias. Revocar tiene efecto inmediato.',
    'apps.empty':              'No hay aplicaciones conectadas. Agrega Wame como servidor MCP en Claude, ChatGPT u otro cliente para autorizar una.',
    'apps.instances':          'Instancias',
    'apps.scopes':             'Permisos',
    'apps.authorized':         'Autorizada',
    'apps.last_used':          'Último uso',
    'apps.never':              'nunca',
    'apps.last_action':        'Última acción',
    'apps.revoke':             'Revocar',
    'apps.revoke.title':       'Revocar acceso',
    'apps.revoke.text':        'Esta aplicación perderá de inmediato el acceso a tus instancias:',
    'apps.revoke.confirm':     'Revocar',
    'apps.revoked':            'Acceso revocado',
    'apps.instance_gone':      'ya no es tuya',
    'apps.switch':             'Permitir aplicaciones de IA en mi cuenta',
    'apps.switch.on':          'Activado: las aplicaciones autorizadas pueden usar tus instancias',
    'apps.switch.off':         'Desactivado: todas las aplicaciones están bloqueadas y no se pueden autorizar nuevas',
    'apps.disabled_banner':    'Las aplicaciones de IA están desactivadas. Todas las aplicaciones conectadas están bloqueadas; vuelve a activar el interruptor para restablecerlas.',
    'apps.enabled_toast':      'Aplicaciones de IA activadas',
    'apps.disabled_toast':     'Aplicaciones de IA desactivadas',
    'apps.revoke_all':         'Revocar todas',
    'apps.revoke_all.title':   'Revocar todas las aplicaciones',
    'apps.revoke_all.text':    'Todas las aplicaciones conectadas perderán el acceso de inmediato. Para volver a usarlas tendrás que autorizar cada una desde el principio.',
    'apps.revoked_all':        'Aplicaciones revocadas:',

    'rotate.btn':              'Rotar API key',
    'rotate.title':            'Rotar API key',
    'rotate.warning':          'La clave actual dejará de funcionar de inmediato. Actualiza tus integraciones con la nueva.',
    'rotate.password':         'Confirma tu contraseña',
    'rotate.confirm':          'Rotar clave',
    'rotate.new_key':          'Nueva API key',
    'rotate.copy_now':         'Cópiala ahora: no se volverá a mostrar.',
    'rotate.copy':             'Copiar',
    'rotate.copied':           'API key copiada',
    'rotate.done':             'Listo',
    'rotate.error.password':   'Escribe tu contraseña',

    // Versión / actualizaciones
    'version.label':           'Versión',
    'version.unknown':         'Versión desconocida',
    'update.available':        'v{v} disponible',
    'update.how':              'Actualiza con:',

    'instances.title':         'Instancias',
    'instances.new':           'Nueva instancia',
    'instances.empty':         'No hay instancias activas — crea una nueva',
    'instances.view_detail':   'Ver detalle',
    'instances.connected':     'Conectado',

    'status.connected':        'Conectado',
    'status.connecting':       'Conectando…',
    'status.qr':               'Escanear QR',
    'status.logged_out':       'Desconectado',
    'status.replaced':         'Otra sesión tomó el control',
    'status.disconnected':     'Desconectado',

    'detail.info':             'Información',
    'detail.status':           'Estado',
    'detail.number':           'Número',
    'detail.connected_since':  'Conectado desde',
    'detail.webhooks':         'Webhooks',
    'detail.webhooks.add':     'Agregar',
    'detail.webhooks.empty':   'Sin webhooks configurados',
    'detail.disconnect':       'Desconectar',
    'detail.reconnect':        'Reconectar',
    'detail.restart':          'Reiniciar',
    'detail.delete':           'Eliminar',

    'qr.label':                'Escanea con WhatsApp',
    'qr.hint':                 'El QR expira en ~20 segundos',

    'modal.new.title':         'Nueva instancia',
    'modal.new.name':          'Nombre',
    'modal.new.placeholder':   'ej: ventas, soporte, principal',
    'modal.new.connect':       'Conectar',

    'modal.wh.title':          'Agregar webhook',
    'modal.wh.title.edit':     'Editar webhook',
    'modal.wh.url':            'URL del endpoint',
    'modal.wh.url.ph':         'https://tu-servidor.com/webhook',
    'modal.wh.events':         'Eventos',
    'modal.wh.msg':            'Mensajes',
    'modal.wh.msg.desc':       'Texto, imágenes, video, audio, documentos',
    'modal.wh.join':           'Entrada a grupo',
    'modal.wh.join.desc':      'Alguien se une a un grupo',
    'modal.wh.leave':          'Salida de grupo',
    'modal.wh.leave.desc':     'Alguien sale de un grupo',
    'modal.wh.own':            'Incluir mis propios mensajes',
    'modal.wh.own.desc':       'Envía también los mensajes escritos desde esta cuenta (celular, otros dispositivos o la API) con fromMe: true',
    'modal.wh.secret':         'Secreto de firma (opcional)',
    'modal.wh.secret.ph':      'Mínimo 16 caracteres',
    'modal.wh.secret.keep':    'Configurado: déjalo vacío para conservarlo',
    'modal.wh.secret.gen':     'Generar',
    'modal.wh.secret.desc':    'Cada POST se firma con X-Wame-Signature (HMAC-SHA256). Cópialo ahora: no se vuelve a mostrar.',
    'modal.wh.secret.remove':  'Quitar el secreto actual',
    'detail.webhooks.own':     'propios',
    'detail.webhooks.signed':  'firmado',
    'val.secret_short':        'El secreto debe tener al menos 16 caracteres',
    'modal.wh.save':           'Guardar',

    'btn.cancel':              'Cancelar',
    'btn.refresh':             'Actualizar',
    'btn.back':                'Volver',

    'logs.title':              'Logs de mensajes',
    'logs.col.instance':       'Instancia',
    'logs.col.destination':    'Destino',
    'logs.col.type':           'Tipo',
    'logs.col.status':         'Estado',
    'logs.col.date':           'Fecha',
    'logs.empty':              'Sin registros aún',

    'toast.webhook.added':     'Webhook agregado',
    'toast.webhook.updated':   'Webhook actualizado',
    'toast.webhook.deleted':   'Webhook eliminado',
    'toast.instance.deleted':  'Instancia eliminada',
    'toast.session.expired':   'Sesión expirada',
    'toast.qr.ready':          'QR listo — escanea con WhatsApp',

    'confirm.disconnect':      '¿Desconectar y eliminar instancia',
    'confirm.webhook.delete':  '¿Eliminar este webhook?',
    'val.enter_name':          'Ingresa un nombre',
    'val.invalid_name':        'Solo letras, números, guiones y guiones bajos',
    'val.enter_url':           'Ingresa la URL del webhook',
    'val.select_event':        'Selecciona al menos un evento',
    'val.already_connected':   'ya conectado',
  },
};

// ── Core ─────────────────────────────────────────────────────────
let _lang = localStorage.getItem('wame_lang') || 'en';

function t(key) {
  return TRANSLATIONS[_lang]?.[key] ?? TRANSLATIONS['en']?.[key] ?? key;
}

function setLang(lang) {
  if (!TRANSLATIONS[lang]) return;
  _lang = lang;
  localStorage.setItem('wame_lang', lang);
  applyTranslations();
  document.querySelectorAll('.lang-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.lang === lang);
  });
}

function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => {
    el.placeholder = t(el.dataset.i18nPh);
  });
}

function getLang() { return _lang; }
