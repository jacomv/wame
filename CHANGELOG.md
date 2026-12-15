# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.10.0] — 2026-12-15

Received photos, voice notes, audio, videos and documents can now be
downloaded, so a CRM fed by the `messages` webhook can attach the actual file
instead of showing "[image]". WAME stores only a small reference, never the
file. Everything is additive: existing payload fields, webhooks and sending by
URL are unchanged.

### Added

- **`media`** in `messages` webhook payloads: `{ mimetype, fileName, fileLength,
  seconds?, isVoiceNote?, downloadPath }` for `image`, `audio`, `video` and
  `document` messages (incoming and own); `null` for text.
- **`GET /instances/:name/messages/:messageId/media`**: downloads the file from
  WhatsApp on demand, decrypts it and streams it back with `Content-Type`,
  `Content-Disposition` and `Content-Length`. Same auth as other instance
  endpoints. If WhatsApp has dropped the file, WAME asks the phone to re-upload
  it once (30 s max). Errors: `404` (no or expired reference), `410` (gone),
  `413` (too large), `502` (download failed), `503` (gone and instance offline).
- Media references are stored in SQLite (`media_refs`, ~1 KB each) only for
  messages delivered to at least one webhook, saved before the webhook is sent,
  and purged after `MEDIA_REF_TTL_HOURS` (default 168 = 7 days). They are
  removed when the instance is deleted.
- `MEDIA_DOWNLOAD_MAX_MB` (default 100): largest file the endpoint serves.

## [1.9.1] — 2026-12-15

Fixes found while syncing a CRM through the `messages` webhook: contacts that
arrive with a LID had no phone number, one instance could end up with two
sockets fighting each other, and a single slow webhook response lost the
event. All changes are additive: existing payload fields keep their meaning.

### Added

- **`chatPhone`** in `messages` webhook payloads: the phone number (digits) of
  the direct chat's contact, for incoming and own (`fromMe`) messages; `null`
  in groups and channels.
- **Webhook retries**: network errors, timeouts and `5xx`/`429` responses are
  retried 3 times (after 2 s, 10 s and 30 s), each attempt with a fresh
  `X-Wame-Timestamp` and signature. `4xx` responses are not retried. Each
  retry and the final give-up are logged. Delivery stays asynchronous.
- Instance status **`replaced`**: shown when another session with the same
  credentials keeps taking over the connection (close reason 440).

### Changed

- Webhook timeout per attempt raised from 5 to 10 seconds.
- After three consecutive 440 (connection replaced) closes, the instance stops
  reconnecting instead of looping; `connect` or `restart` resumes it. A 440
  after at least 2 minutes of stable connection starts the count again.

### Fixed

- **`senderPhone` was `null` for contacts identified by LID** (`…@lid`) in
  direct chats and groups. It is now resolved from the message's alternate JID
  (`remoteJidAlt` / `participantAlt`), Baileys' LID↔phone mapping store, and
  finally the contact cache.
- **`group.join` / `group.leave`** with Baileys 7, which delivers participants
  as objects: the handler failed on them. `participants[].jid` is a string again
  and `phone` is resolved, LIDs included.
- **Duplicate sockets for one instance** (seen as a `440` loop after linking by
  QR): `connect` while the instance was showing a QR, a `restart` whose old
  socket closed late, or a manual `connect` during a scheduled reconnect could
  each start a second socket. Now there is a single socket per instance:
  `connect` returns the current state (`qr`, `connected`) or waits for the
  socket being created, replaced sockets are closed and their events ignored
  (no state changes, reconnects or duplicate webhooks), and pending reconnect
  timers are cancelled before a new socket starts.

## [1.9.0] — 2026-12-15

Adds an MCP server so AI assistants can use WhatsApp through OAuth, and makes
webhooks complete enough to sync a CRM: your own messages, signed deliveries,
the real message time, captions, and the message ID of every send. Everything
is opt-in or additive: existing webhooks keep working unchanged.

### Added

- **Own messages in webhooks** (`includeOwn: true` on a webhook, off by
  default). Messages written from this account (the phone, another linked
  device or this API) are delivered as `messages` events with
  `fromMe: true`; `from` is then the chat (the recipient). History and the
  backlog replayed on reconnect are never delivered. Messages sent through the
  API are delivered too: deduplicate by `messageId`.
- **Signed webhooks** (optional `secret`, 16–256 characters). Each POST carries
  `X-Wame-Timestamp` (Unix seconds) and
  `X-Wame-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">`.
  The secret is never returned: webhook listings show `hasSecret` instead.
  `POST /webhooks/test` signs its test payload as well. Without a secret the
  request is exactly as before.
- **`messageId` in send responses**: `POST /instances/:name/send` and
  `POST /instances/:name/newsletters/:jid/send` now answer
  `{ ok: true, messageId }`. The MCP `send_text`/`send_media` results include
  it too.
- **`messageTimestamp`** (ISO 8601) in `messages` webhook payloads: when the
  message was sent on WhatsApp. The envelope `timestamp` is still the time of
  the webhook delivery. Payloads also carry `fromMe` (`false` for incoming).
- **Captions as text**: an image, video or document with a caption arrives
  with the caption in `text` (`type` stays `image`/`video`/`document`).
  Documents with a caption (`documentWithCaptionMessage`), previously dropped,
  are now delivered.
- The panel's webhook dialog has "Include my own messages" and an optional
  signing secret with a generator; the list marks webhooks as `own`/`signed`.
- **Per-account AI apps switch** in Connected apps. Turning it off blocks every
  MCP token, code exchange, refresh and new consent for that account at once,
  without deleting authorizations; turning it back on restores them (refresh
  tokens are not consumed while off). Other accounts are unaffected.
- **Revoke all** in Connected apps, behind a confirmation modal.

- **MCP server for AI assistants** (`MCP_ENABLED=true`, `PUBLIC_URL`). A remote
  MCP server over Streamable HTTP at `/mcp`, so Claude, ChatGPT and other
  agents can use WhatsApp without receiving a permanent API key.
  - OAuth 2.1 with Authorization Code + PKCE (S256), dynamic client
    registration, authorization-server and protected-resource metadata,
    resource indicators, `iss` on the redirect and token revocation.
    Access tokens last 1 hour; refresh tokens rotate, and reusing one revokes
    the whole authorization.
  - Consent screen: the user signs in with their Wame account, sees which
    client asks, and chooses the instances and permissions it gets.
    `messages:send` is never preselected.
  - Per-instance permissions (`instances:read`, `messages:send`,
    `messages:read`, `groups:read`, `contacts:read`, `webhooks:read`), checked
    on every call together with instance ownership. Reducing or revoking an
    authorization takes effect on the next request.
  - Tools: `list_instances`, `get_instance_status`, `send_text`, `send_media`,
    `list_groups`, `get_group_participants`, `check_whatsapp_number`,
    `list_message_logs`, `list_webhooks`. No administrative tools; the QR
    code is never exposed; channels cannot be published to.
  - `send_media` only fetches public URLs (private, loopback, link-local and
    metadata addresses blocked, each redirect validated) and checks size and
    content type first.
  - **Connected apps** in the panel: client, instances, permissions, last use
    and last action, with immediate revocation.
  - Client secrets, codes and tokens are stored only as SHA-256 hashes.
    Authorization events and tool calls are audited without message content,
    recipients or secrets.
  - Isolated test environment (`docker-compose.mcp-test.yml`) and an end-to-end
    script with a real MCP client (`scripts/mcp-e2e.mjs`).

### Changed

- Sending, status, groups and number checks moved to `src/services/instances.js`,
  shared by the REST routes and the MCP tools. REST responses are unchanged.
- Deleting an instance also removes it from every MCP authorization.
- Webhook objects returned by the API include `includeOwn` and `hasSecret`.
- The panel's test webhook payload includes `fromMe` and `messageTimestamp`.

## [1.8.0] — 2026-11-07

Hardens authentication: the web panel moves to revocable session cookies, API
keys are stored hashed and rotated with the password, and sign-up closes after
the first account.

### Security

- **Panel sessions.** The web panel signs in with email and password and keeps
  a 12-hour `HttpOnly`, `SameSite=Strict` cookie (`Secure` over HTTPS). Only a
  SHA-256 digest of the token is stored; logout revokes it on the server and a
  page reload restores a still-valid session. The API key is no longer kept in
  the browser.
- **CSRF protection.** Writes authenticated by the cookie must carry a
  same-origin `Origin` header; a missing, foreign or opaque origin gets 403.
  Clients that send `x-api-key` are unaffected, and an explicit `x-api-key`
  always wins over a cookie.
- **Hashed API keys.** Account keys are stored as SHA-256 digests. Existing
  plaintext keys are migrated on first start and keep working.
- **Key rotation.** `POST /auth/api-key/rotate` (and **Rotate API key** in the
  panel) issues a new key after confirming the password. The old key stops
  working immediately; the new one is shown once.
- **Sign-up closed by default.** With `ALLOW_REGISTRATION` unset, the first
  account can sign up and sign-up closes as soon as it exists; the admin key can
  still create accounts. `true` keeps it open, `false` closes it even for the
  first account.
- **Stronger passwords.** New passwords need at least 12 characters. Existing
  passwords keep working.
- **Brute-force lockout.** Besides 10 auth requests/min per IP, 10 failed
  logins for one email (or 10 failed rotations for one account) within 15
  minutes return 429, whatever the client IP or `X-Forwarded-For`.
- **`TRUST_PROXY`.** Sets how many proxies are trusted for `X-Forwarded-*`.
  Defaults to `1` (behind Traefik/Nginx, as before); set `false` when the port is
  exposed directly so clients cannot spoof their IP.
- **No stack traces.** Malformed JSON answers `400 {"error":"JSON inválido"}`
  and unexpected errors a generic JSON 500. The Docker image runs with
  `NODE_ENV=production`.

### Changed

- `POST /auth/register` and `POST /auth/login` no longer return `apiKey`; they
  set the session cookie instead. New endpoints: `GET /auth/session`,
  `POST /auth/logout`, `POST /auth/api-key/rotate`.
- The panel no longer has an "API key" sign-in tab. Key rotation uses a modal
  with a masked password field and a **Copy** button, translated to English and
  Spanish.
- `.env.example` leaves `ALLOW_REGISTRATION` unset and documents `TRUST_PROXY`.
- New isolated test environment (`docker-compose.test.yml`, port 3100 on
  localhost) and acceptance guide in `docs/TEST-ENVIRONMENT-PR28.md`.

### Upgrading

- **Back up `wame.db` first.** The key migration is one-way: 1.7.0 cannot read
  hashed keys. To roll back, restore the backup together with the 1.7.0 image.
- **The admin key no longer opens the panel.** Sign in with an account. If the
  install has no account yet, create one right after upgrading (the first
  sign-up is public), or set `ALLOW_REGISTRATION=false` and create it with the
  admin key.
- **Integrations keep working** with their current account keys and the admin
  key. A key can no longer be read back from the panel: whoever lost theirs
  must rotate it and update their integrations.
- **Sign-up closes.** Installs that relied on the old default (open sign-up)
  must set `ALLOW_REGISTRATION=true` to keep it.
- Behind a reverse proxy, make sure it forwards `X-Forwarded-Proto` so the
  cookie gets `Secure` and the `Origin` check sees `https`.

## [1.7.0] — 2026-11-05

Closes two holes in account isolation.

### Security

- **Instances with no owner are admin-only.** Until now any registered account
  could use an instance with no owner — one created with the admin key, or
  connected before the account system existed — and send from that number,
  read its groups, change its webhooks or delete it. Now only the admin key can
  reach it, and an account can no longer claim it by calling `/connect`.
  An account still claims a name nobody has used, and it does so before
  connecting, so two accounts racing on the same new name cannot both get it.

- **`ALLOW_REGISTRATION`.** Set it to `false` to stop public sign-up:
  `POST /auth/register` then answers 403 unless it carries the admin key, and
  the UI hides the register tab (it reads the new `GET /auth/config`). The
  default stays `true` so existing installs keep working.

### Fixed

- **Video thumbnails.** The Docker image now ships `ffmpeg`. Baileys shells out
  to it to grab the first frame of a video as the inline chat thumbnail; without
  it that call always failed, silently, and videos went out with no preview.
  Merged after the 1.6.0 tag, so it first ships here.

### Changed

- The webhook routes used their own copy of the ownership check; they now use
  the shared one in `src/utils/guards.js`, so all instance routes apply the
  same rule.

### Upgrading

An account that has been using an instance with no owner loses access to it.
There is no endpoint to assign an owner; insert the row directly in the
database (`INSERT INTO instance_owners (instance_name, account_id) VALUES
('name', <account id>)`), or have the account connect a new instance of its own.

## [1.6.0] — 2026-09-15

Adds video to the send API. Until now the only way to put a video into a chat
was `type: "document"`, which delivers it as a file attachment: no inline
preview, no play button, and the recipient has to download it before knowing
what it is.

### Added

- **`type: "video"` on `POST /instances/:name/send`.** Takes the same `url` as
  the other media types (HTTP/HTTPS only, validated against `file://` and
  friends like every other media URL), an optional `caption`, and a `mimetype`
  defaulting to `video/mp4`.

- **`gifPlayback`.** Sends the video as a looping, auto-playing clip with no
  audio track and no play button. WhatsApp has no GIF format on the wire — what
  the app shows as a GIF is an MP4 with this flag set — so the caller must send
  an MP4, not a `.gif` file. A `.gif` URL arrives as a still or not at all.

- **`ptv`.** Sends the video as a round video note. WhatsApp expects a square
  clip of 60 seconds or less; a non-square one is centre-cropped by the client.
  `ptv` and `gifPlayback` are mutually exclusive and rejected together, and
  `ptv` rejects a `caption` outright, because a video note has nowhere to show
  one — accepting it silently would drop text the caller believed it had sent.

  No transcoding is done server-side. Unlike `image`, which is downloaded and
  normalized through `sharp` so Baileys can derive a thumbnail, the video is
  streamed from its URL and WhatsApp derives the preview from the container —
  so H.264/AAC in an `.mp4` is what reliably previews on every client.

## [1.5.0] — 2026-09-10

Makes the sender of a group message identifiable. Until now a webhook consumer
receiving a group message had no reliable way to tell who wrote it, and no way
to ask WhatsApp about a group member it had just been handed.

### Added

- **`participant` and `senderPhone` in the `messages` webhook payload.** In a
  group, `from` is the group's JID, so the only trace of the author was
  `pushName` — a profile name its owner changes at will, that need not be
  unique within a group, and that has no relation to the contact name the
  operator has saved. Observed in a live group: the members' actual pushNames
  were `dvilla`, `JJTorres` and `henrryuchamocha`, none of which resembles the
  saved contact. Any automation that has to know *who* spoke — an admin-only
  bot, a participation counter, a moderator, a ticket queue — had nothing
  dependable to key on.

  `participant` carries `key.participant` verbatim (`null` in direct chats) and
  `senderPhone` the number resolved through the existing `resolvePhone()`,
  which already handles participants delivered as `@lid`. Both are additive:
  a consumer reading only `from` and `pushName` is unaffected.

### Fixed

- **`@lid` JIDs were rejected by the API that hands them out.**
  `validatePhoneOrJid()` accepted `@s.whatsapp.net` and `@g.us` only, while
  `GET /instances/:name/groups/:id/participants` returns every member as
  `@lid` — that is how WhatsApp addresses group participants now. Feeding one
  of those JIDs straight back into `GET /profile-picture` answered
  `400 Formato de JID inválido`. Any lookup keyed on a JID obtained from a
  group was unreachable.

  Note that WhatsApp itself still answers `profilePictureUrl()` with `null` for
  a `@lid`, so this unblocks the validation, not the picture.

### Note on 1.4.0

`1.4.0` shipped in `package.json` and in this file on 2026-09-07 but was never
tagged, so `releases/latest` — which `updater.js` polls — still pointed at
`v1.3.0` and no running instance was told the LID addressing fix existed. It is
tagged retroactively alongside this release.

## [1.4.0] — 2026-09-07

Upgrades Baileys to 7.0.0-rc14. This fixes messages stuck on "Esperando el
mensaje" for contacts WhatsApp has migrated to LID addressing — which, on the
6.7.x branch, has no fix at all.

### Fixed

- **Messages never delivered to LID-addressed contacts.** Confirmed from a live
  instance, not inferred:

  ```
  [retry] devocional msg=3EB08BDCEF665C0A9195A7 attempt=1/5 to=17927310987408@lid participant=12829671309370@lid addressing=LID cache=HIT
  [retry] devocional msg=3EB08BDCEF665C0A9195A7 attempt=2/5 to=17927310987408@lid participant=17927310987408@lid addressing=LID cache=HIT — el reenvío anterior no se descifró
  ```

  The send was logged against `573004211788@s.whatsapp.net`, but the retry
  receipts came back addressed by LID. WAME encrypted to the phone-number
  identity while the recipient decrypted expecting the LID one, and Baileys
  6.7.x ships **no LID↔PN mapping to translate between them** — `lib/Signal/`
  contains no `lid-mapping.js` on that branch. `cache=HIT` on both attempts
  rules out the message cache, and the resend used a session rebuilt from fresh
  prekeys (`assertSessions(jids, force)` refetches unconditionally), which rules
  out the crypto. Only the addressing was left.

  7.x adds `LIDMappingStore` and wires `getLIDForPN` into the retry path, and
  turns on `enableAutoSessionRecreation` and `enableRecentMessageCache` by
  default.

### Changed

- **Baileys pinned to the exact version `7.0.0-rc14`**, not a range. It is a
  prerelease, so a range could silently pull an rc15 with unknown changes.
  Upstream now tags 6.7.24 as `legacy` and 7.0.0-rc as `latest`, so 6.7.x is
  not a branch that will grow LID support.
- **`check-number` reads `lid` from two places.** 6.7.x returned it inside
  `onWhatsApp()`; 7.x does not — the mapping now lives in
  `signalRepository.lidMapping`. The route tries both, so it works on either
  version and degrades to `null` rather than failing the request.

### Verified before merging

- All seven Baileys exports WAME imports, and all ten `SocketConfig` options it
  passes, exist unchanged in 7.x. `newsletterMetadata`,
  `groupFetchAllParticipating` and `profilePictureUrl` keep their signatures.
  Node engine is `>=20` in both.
- **No QR re-scan needed.** `socket.js:764` emits `creds.update` with the
  account's own LID on login, and `socket.js:855` applies it with
  `Object.assign(creds, update)` — the same object reference
  `useSQLiteAuthState` serializes, so `saveCreds()` persists it. The new
  `lid-mapping`, `device-list` and `tctoken` key types store plain values, which
  the generic `${type}-${id}` JSON store already handles without changes.
- 99 tests pass. A real socket was constructed against WhatsApp under 7.x with
  WAME's exact config and completed the Noise handshake through to QR emission.
- **Not verified, and unverifiable without production traffic:** restoring an
  authenticated 6.7.x session under 7.x, and actual delivery to the LID contact.
  Rollback is `npm pkg set` back to `~6.7.24` plus `npm install`. Extra credential
  fields and key types written by 7.x are simply never queried by 6.7.x, so
  rolling back does not invalidate the session — it returns to the previous
  behaviour, not to a worse one.

## [1.3.1] — 2026-09-07

Diagnostic release. "Esperando el mensaje" was reported again on 1.3.0 and
took several rounds of cross-referencing timestamps by hand to get to a
"probably", because the logs could not answer the question.

### Added

- **Every retry receipt is now logged**, one line per request, unconditionally:

  ```
  [retry] devocional msg=3EB0A1 attempt=2/5 to=…@s.whatsapp.net participant=…@lid addressing=LID cache=HIT
  ```

  `attempt=N/5` is the field that was missing. It distinguishes "the retry never
  arrived" from "it arrived and the original was gone" from "we resent it and it
  failed again" — three causes with three different fixes, previously
  indistinguishable. It also warns when Baileys reaches `maxMsgRetryCount` and
  silently stops resending, which is where a stuck message actually dies.

  `addressing` classifies the target as `PN`/`LID`/`GROUP`/`NEWSLETTER`. This
  matters because the libsignal session dumps already present in the logs print
  crypto material — `registrationId`, `remoteIdentityKey`, raw buffers — and
  **never a JID**, so they cannot answer which address is being encrypted to.

- **`BAILEYS_LOG_LEVEL`** (default `silent`, no behaviour change) exposes the
  Baileys logger for deeper inspection. The `[retry]` lines are deliberately
  *not* behind it: the libsignal dumps are `console.info` from
  `session_record.js:273` and cannot be silenced by pino anyway, so the useful
  lines should not be the ones that are off.

- **`check-number` now returns `lid`.** `onWhatsApp()` returns the contact's LID
  identity alongside `jid` and the route was discarding it. Baileys 6.7.x ships
  no LID↔PN mapping at all (`lib/Signal/lid-mapping.js` exists only in
  7.0.0-rc), so a LID-addressed contact is a plausible cause of recipient-side
  decryption failure — and this is the field that shows it.

### Notes

No fix for the underlying stuck-message cause, because it is not yet confirmed.
This release is what makes it confirmable in one look instead of forty minutes.

## [1.3.0] — 2026-09-07

Adds WhatsApp channels (newsletters). You can now publish text, images, audio
and documents to a channel the account administers, through the same instance
that already sends direct and group messages.

### Added

- **Channel endpoints** under `/instances/:name/newsletters`: register a channel
  by JID or invite code, list registered channels, read a channel's metadata and
  role, publish to it, and unregister it. Full reference in
  [API_DOCS.md](./API_DOCS.md#channels-newsletters).
- **A local channel registry** (SQLite `newsletters` table). This is not a
  design preference — Baileys cannot enumerate the channels an account belongs
  to. It has `groupFetchAllParticipating()` for groups and
  `communityFetchAllParticipating()` for communities, but no channel
  equivalent, in neither 6.7.x nor the 7.0.0-rc branch, and WhatsApp does not
  include channels in the history sync WAME requests. So a channel is added
  once by JID or invite and refreshed from then on.
- **Publishing-role check.** Only `ADMIN` and `OWNER` may post to a channel.
  The role is verified live before each publish, so a `SUBSCRIBER` gets a `403`
  explaining why instead of the opaque server error WhatsApp returns.
- **`NEWSLETTER_INBOUND`** environment variable (default `false`). Channel
  messages reaching the `messages` webhook is opt-in: an account typically
  follows dozens of third-party channels, and every post in every one of them
  would fire the webhook. Publishing works regardless of this setting. Incoming
  message payloads now carry `isNewsletter`.

### Fixed

- **Channels were actively unreachable.** `manager.js` passed
  `shouldIgnoreJid: (jid) => jid?.endsWith('@newsletter')`, so anything
  channel-related was dropped on arrival. It is now tied to
  `NEWSLETTER_INBOUND` — and, since `shouldIgnoreJid` only filters inbound
  traffic, publishing was never affected by it.
- **`^6.7.16` resolved to a three-year-old build.** The Baileys maintainers
  mispublished `6.17.16` (an old CommonJS build, 4 March 2025, 35 minutes
  before `6.7.16`). Semver reads `6.17.16` as newer than every `6.7.x`, so it
  is the highest version matching `^6.7.16` — a fresh `npm install` pulled it
  instead of `6.7.24`. Docker builds using `npm ci` were protected by the
  lockfile; anyone running `npm install` or `npm update` was not. The range is
  now `~6.7.24`, which cannot reach it.

### Changed

- **Baileys 6.7.21 → 6.7.24.** Two upstream fixes, no API changes: spoofed
  self-only protocol messages (history sync, app-state key share, LID
  migration) are now dropped unless they come from our own device, and `fromMe`
  is checked against both the PN and LID identities so peer-routed self stanzas
  are no longer misread as someone else's.
- `requireOwnership` and the send rate limiter moved to `src/utils/guards.js`.
  Channel publishing shares the `SEND_RATE_LIMIT` budget with
  `POST /instances/:name/send` deliberately — a second limiter would have
  doubled the effective send quota.

## [1.2.0] — 2026-07-27

Adds version visibility to the dashboard. Until now there was no way to tell
which version an instance was running without shelling into the container,
which made bug reports hard to act on and deploys hard to confirm.

### Added

- **Version shown in the dashboard sidebar**, linking to the changelog.
- **Update notice.** When a newer release exists on GitHub, the sidebar shows a
  banner with the version, the exact update command
  (`docker compose pull && docker compose up -d`) and a link to the release
  notes. It is a notification only — there is deliberately no in-app updater,
  since self-updating a container requires mounting the Docker socket, which
  would hand host-level access to anyone who compromises the panel.
- **`GET /version`** returning the running version and update status. It
  requires authentication on purpose: `/health` is public, and announcing the
  version there tells anyone which known vulnerabilities to try.
- **`UPDATE_CHECK`** environment variable (default `true`). Set it to `false`
  and the install makes no outbound calls at all — this also covers the
  dependency check, which previously phoned npm on every boot with no opt-out.

### Fixed

- **The update checker recommended prereleases.** `isNewer()` parsed
  `7.0.0-rc13` into `NaN` components and reported it as a newer stable release,
  so startup logs were suggesting an upgrade to a Baileys release candidate on a
  production gateway. Prereleases are now never offered as updates, and a stable
  release correctly supersedes a prerelease of the same version.

### Changed

- GitHub release lookups are cached for 6 hours, so many dashboard loads cost a
  single API call and stay well inside the unauthenticated rate limit. Failures
  are silent by design — the panel works the same with no internet.

## [1.1.0] — 2026-07-27

Reliability release. Fixes the long-standing bug where some messages never
reached the recipient and stayed stuck on **"Waiting for this message. This may
take a while."** Two earlier attempts (`0f88b5f`, `c0ab187`) addressed parts of
the problem; this release fixes the actual root causes.

### Fixed

- **Messages permanently stuck on "Waiting for this message".** When a recipient
  can't decrypt a message, their device sends a retry receipt and Baileys asks
  for the original through `getMessage()` to re-encrypt and resend it. The
  message cache was only populated for `messages.upsert` events of type
  `notify`, but Baileys emits **your own outgoing messages with type `append`**.
  Outgoing messages therefore never entered the cache, `getMessage()` always
  returned `undefined`, and nothing was ever resent.
- **Silent loss of Signal session keys.** `useMultiFileAuthState` rewrites each
  key file with a plain `writeFile` — no temp-file + rename, no fsync. A process
  killed mid-write leaves truncated JSON, and its read path swallows the parse
  error and returns `null`, which Baileys reads as "this key does not exist".
  The Signal session with that contact was silently lost, and every subsequent
  message to them got stuck forever.
- **CI red since 1.0.2.** The image test still asserted the pre-1.0.2 behaviour
  and reached out to a live URL. It now mocks the download and covers the
  current server-side JPEG conversion. The suite is green again (52 tests).
- **Shutdown racing Docker's SIGKILL.** The forced-exit timer was 10s, exactly
  matching Docker's default stop grace period, so a restart could kill the
  process mid-write. It is now 5s, the database is closed (checkpointing the
  WAL) on both the clean and forced paths, and a second signal no longer runs
  the shutdown twice.

### Added

- **SQLite-backed auth state** (`src/auth-state.js`), replacing
  `useMultiFileAuthState`. Key writes run inside a transaction on WAL, so an
  interrupted write rolls back instead of leaving half-written data. Existing
  file-based sessions are **migrated automatically on first start — no QR
  rescan required**; the original files are kept as a backup and never
  re-imported.
- **Persistent message cache** (`src/message-cache.js`). An in-memory LRU
  (1000 entries) backed by SQLite, so a process or container restart no longer
  loses pending retries. Expired rows are purged at startup and every 10
  minutes.
- **`MSG_CACHE_TTL_HOURS`** environment variable (default `24`) controlling how
  long a sent message is retained for retries. Lower it to reduce how long
  message content stays in the database.
- **`stop_grace_period: 30s`** in `docker-compose.yml`, giving the clean
  shutdown room to finish before Docker sends SIGKILL.
- Test coverage for the auth state and the message cache (20 new tests),
  including that `Buffer` values such as `mediaKey` and `waveform` survive the
  SQLite round-trip intact.

### Changed

- Failures that used to be invisible are now logged: an unreadable auth key, a
  retry receipt for a message missing from the cache, and an unparseable cached
  message. Previously a stuck message left no trace at all.
- The message cache TTL went from 5 minutes to 24 hours (configurable), since
  retry receipts arrive whenever the recipient's device comes back online.

### Upgrade notes

`docker compose pull && docker compose up -d`. No manual steps and no QR rescan.
**Back up the `/data` volume first**: the session migration is one-way in
practice — rolling back to 1.0.x will read the JSON files as they were at
migration time, missing any keys written afterwards.

## [1.0.2] — 2026-05-06

### Added

- Automatic `jpegThumbnail` and dimension generation for image messages, so
  previews render correctly without the caller supplying them.

## [1.0.1] — 2026-05-06

### Added

- Multi-tenant account system with registration and login; each account gets its
  own API key and only sees its own instances.
- `check-number`, `restart` and `profile-picture` endpoints.
- Restart button in the dashboard UI.

### Fixed

- Allow callers to supply a custom `jpegThumbnail` and image dimensions.
- Resolve `@lid` participants to phone numbers in group webhooks.
- Use a valid browser ID and add a `getMessage` handler, both aimed at the
  "Waiting for this message" error (fully resolved in 1.1.0).
- Harden the Baileys socket for stability and lower memory usage.
- Sync `package-lock.json` so `npm ci` works in CI.

## [1.0.0] — 2026-03-12

Initial release.

### Added

- Send text, image, audio and document messages over a REST API.
- Webhooks for incoming messages and group participant changes.
- Multi-instance support with QR pairing and session persistence.
- Embedded SQLite, no external services required.
- Dependency update checker, security hardening and rate limiting.
- Automatic phone-number normalization to JID format.

[Unreleased]: https://github.com/jacomv/wame/compare/v1.10.0...HEAD
[1.10.0]: https://github.com/jacomv/wame/compare/v1.9.1...v1.10.0
[1.9.1]: https://github.com/jacomv/wame/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/jacomv/wame/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/jacomv/wame/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/jacomv/wame/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/jacomv/wame/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/jacomv/wame/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/jacomv/wame/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/jacomv/wame/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Jacobisaldana/wame/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/Jacobisaldana/wame/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/Jacobisaldana/wame/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Jacobisaldana/wame/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Jacobisaldana/wame/releases/tag/v1.0.0
