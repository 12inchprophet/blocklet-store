const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Client = require('@blocklet/server-js');
const BlockletConfig = require('@blocklet/sdk/lib/config');
const { types } = require('@ocap/mcrypto');
const { fromRandom } = require('@ocap/wallet');

const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000;
const DEFAULT_CHAIN_HOST = 'https://main.abtnetwork.io/api/';
const DEFAULT_LAUNCHER_AVATAR = '/logo.png';
const DEFAULT_LAUNCHER_EMAIL_DOMAIN = 'yourdebos.com';
const USER_AVATAR_URL_PREFIX = 'bn://avatar/';
const USER_AVATAR_PATH_PREFIX = '/.well-known/service/user/avatar/';
const DEBOS_BLOCKLET_DID = 'z8iZzXUyiJYiDZP3nhMVMN3eeXnZZ6dokUk2B';
const INSTALL_RECOVERY_GRACE_MS = 10 * 60 * 1000;
const DEFAULT_RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'appstore',
  'billing',
  'cdn',
  'dashboard',
  'debos',
  'docs',
  'help',
  'mail',
  'marketing',
  'status',
  'store',
  'support',
  'www',
]);

const sessions = new Map();
const claimedDomains = new Map();
let persistedSessionsLoaded = false;

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function getBlockletConfigEnv() {
  return BlockletConfig.env || {};
}

function configValue(env, ...keys) {
  const sources = env === process.env ? [getBlockletConfigEnv(), env] : [env];
  for (const key of keys) {
    const value = firstText(
      ...sources.flatMap((source) => [source?.[key], source?.preferences?.[key], source?.configs?.[key]])
    );
    if (value) return value;
  }
  return '';
}

function getSessionStorePath(env = process.env) {
  const dataDir = firstText(configValue(env, 'BLOCKLET_DATA_DIR', 'dataDir'), process.env.BLOCKLET_DATA_DIR);
  if (!dataDir) return '';
  return path.join(dataDir, 'launcher-sessions.json');
}

function serializeSession(session) {
  if (!session || typeof session !== 'object') return null;
  const { launchPromise, ...safeSession } = session;
  return safeSession;
}

function loadPersistedSessions(env = process.env) {
  if (persistedSessionsLoaded) return;
  persistedSessionsLoaded = true;

  const storePath = getSessionStorePath(env);
  if (!storePath || !fs.existsSync(storePath)) return;

  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    const now = Date.now();
    entries.forEach((session) => {
      if (!session?._id || (session.expiresAtMs && session.expiresAtMs <= now)) return;
      sessions.set(session._id, session);
    });
  } catch {
    // Session persistence is best-effort; expired or corrupt files should not block launching.
  }
}

function persistLauncherSessions(env = process.env) {
  const storePath = getSessionStorePath(env);
  if (!storePath) return;

  try {
    const now = Date.now();
    const data = {
      sessions: [...sessions.values()]
        .filter((session) => !session.expiresAtMs || session.expiresAtMs > now)
        .map(serializeSession)
        .filter(Boolean),
    };
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const tempPath = `${storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2));
    fs.renameSync(tempPath, storePath);
  } catch {
    // Launch sessions also live in memory, so disk persistence failure should not block the user.
  }
}

function parseBoolean(value, fallback = false) {
  const text = firstText(value).toLowerCase();
  if (!text) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function createPlaceholderDid(role = types.RoleType.ROLE_ACCOUNT) {
  return fromRandom({ role }).toAddress();
}

function createPlaceholderAssetDid() {
  return createPlaceholderDid(types.RoleType.ROLE_ASSET);
}

function decodeSecret(raw, encoding) {
  const secret = firstText(raw);
  const mode = firstText(encoding, 'utf8').toLowerCase();
  if (!secret) return null;
  if (mode === 'hex') return Buffer.from(secret, 'hex');
  if (mode === 'base64') return Buffer.from(secret, 'base64');
  return secret;
}

function toHttpUrl(value) {
  const text = firstText(value);
  if (!text) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function resolveChainHost(payload = {}, env = process.env) {
  const candidate = firstText(
    payload.chainHost,
    payload.chain_host,
    configValue(env, 'CHAIN_HOST', 'chainHost'),
    DEFAULT_CHAIN_HOST
  );
  return toHttpUrl(candidate)?.toString() || DEFAULT_CHAIN_HOST;
}

function normalizeLauncherInstallUrl(rawUrl) {
  const parsed = toHttpUrl(rawUrl);
  if (!parsed) return firstText(rawUrl);

  ['launcherUrl', 'launcher_url', 'launcherSessionId', 'launcher_session_id', 'chainHost', 'chain_host'].forEach(
    (key) => parsed.searchParams.delete(key)
  );

  return parsed.toString();
}

function refreshLauncherSessionFromPayload(session, payload = {}, env = process.env) {
  if (!session) return null;

  session.targetServerUrl = firstText(
    payload.targetServerUrl,
    payload.target_server_url,
    payload.serverUrl,
    payload.server_url,
    session.targetServerUrl
  );
  session.blockletMetaUrl = firstText(payload.blockletMetaUrl, payload.blocklet_meta_url, session.blockletMetaUrl);
  session.fallbackInstallUrl = firstText(
    payload.fallbackInstallUrl,
    payload.fallback_install_url,
    payload.installUrl,
    session.fallbackInstallUrl
  );
  session.launcherUrl = firstText(payload.launcherUrl, payload.launcher_url, session.launcherUrl);
  session.storeUrl = firstText(
    payload.storeUrl,
    payload.store_url,
    payload.launcherUrl,
    payload.launcher_url,
    session.storeUrl
  );
  session.chainHost = resolveChainHost(
    {
      chainHost: firstText(payload.chainHost, payload.chain_host, session.chainHost),
    },
    env
  );
  session.locale = firstText(payload.locale, session.locale, 'en');
  session.fallbackInstallUrl = normalizeLauncherInstallUrl(session.fallbackInstallUrl, session, env);
  return session;
}

function normalizeBaseDomain(value) {
  return firstText(value)
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/^\.+|\.+$/g, '');
}

function normalizeHostname(value) {
  const text = firstText(value);
  if (!text) return '';
  try {
    return new URL(text).hostname.toLowerCase();
  } catch {
    return text
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
  }
}

function slugifyCustomerName(value) {
  return firstText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function resolveDomainProvisioningConfig(env = process.env) {
  return {
    enabled: parseBoolean(configValue(env, 'DEBOS_LAUNCH_DOMAIN_ENABLED'), false),
    dryRun: parseBoolean(configValue(env, 'DEBOS_LAUNCH_DOMAIN_DRY_RUN'), false),
    baseDomain: normalizeBaseDomain(configValue(env, 'DEBOS_LAUNCH_DOMAIN_BASE', 'DEBOS_CUSTOMER_DOMAIN_BASE')),
    gqlEndpoint: configValue(env, 'DEBOS_LAUNCH_DOMAIN_GQL_ENDPOINT', 'BLOCKLET_ADMIN_GQL_ENDPOINT'),
    accessKeyId: configValue(env, 'DEBOS_LAUNCH_DOMAIN_ACCESS_KEY_ID', 'BLOCKLET_ADMIN_ACCESS_KEY_ID'),
    accessKeySecret: configValue(env, 'DEBOS_LAUNCH_DOMAIN_ACCESS_KEY_SECRET', 'BLOCKLET_ADMIN_ACCESS_KEY_SECRET'),
    accessKeySecretEncoding: firstText(
      configValue(env, 'DEBOS_LAUNCH_DOMAIN_ACCESS_KEY_SECRET_ENCODING'),
      configValue(env, 'BLOCKLET_ADMIN_ACCESS_KEY_SECRET_ENCODING'),
      'utf8'
    ),
    accessKeyType: configValue(env, 'DEBOS_LAUNCH_DOMAIN_ACCESS_KEY_TYPE', 'BLOCKLET_ADMIN_ACCESS_KEY_TYPE'),
    authToken: configValue(env, 'DEBOS_LAUNCH_DOMAIN_AUTH_TOKEN', 'BLOCKLET_ADMIN_AUTH_TOKEN'),
    force: parseBoolean(configValue(env, 'DEBOS_LAUNCH_DOMAIN_FORCE'), false),
    issueCert: parseBoolean(configValue(env, 'DEBOS_LAUNCH_DOMAIN_ISSUE_CERT'), false),
    reservedSlugs: configValue(env, 'DEBOS_LAUNCH_DOMAIN_RESERVED_SLUGS'),
    sessionTtlMs: parsePositiveInt(configValue(env, 'DEBOS_LAUNCH_DOMAIN_SESSION_TTL_MS'), DEFAULT_SESSION_TTL_MS),
  };
}

function validateCustomerSlug(slug, config = resolveDomainProvisioningConfig()) {
  const normalized = slugifyCustomerName(slug);
  if (!normalized) {
    return { ok: false, slug: normalized, error: 'Enter a business name or URL name.' };
  }
  if (normalized.length < 3) {
    return { ok: false, slug: normalized, error: 'Use at least 3 characters.' };
  }
  if (normalized.length > 40) {
    return { ok: false, slug: normalized, error: 'Use 40 characters or fewer.' };
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(normalized)) {
    return { ok: false, slug: normalized, error: 'Use letters, numbers, and hyphens only.' };
  }

  const reserved = new Set([
    ...DEFAULT_RESERVED_SLUGS,
    ...firstText(config.reservedSlugs)
      .split(',')
      .map((item) => slugifyCustomerName(item))
      .filter(Boolean),
  ]);
  if (reserved.has(normalized)) {
    return { ok: false, slug: normalized, error: 'That URL name is reserved. Try another name.' };
  }

  return { ok: true, slug: normalized };
}

function buildCustomerDomain(slug, baseDomain) {
  const cleanSlug = slugifyCustomerName(slug);
  const cleanBase = normalizeBaseDomain(baseDomain);
  if (!cleanSlug || !cleanBase) return '';
  return `${cleanSlug}.${cleanBase}`;
}

function deriveAdminGraphQLEndpoint(targetServerUrl) {
  const parsed = toHttpUrl(targetServerUrl);
  if (!parsed) return '';
  return `${parsed.origin}/.well-known/server/admin/api/gql`;
}

function normalizeBlockletAppUrl(appUrl, { targetServerUrl } = {}) {
  const parsedApp = toHttpUrl(appUrl);
  const parsedTarget = toHttpUrl(targetServerUrl);
  if (
    parsedApp &&
    parsedTarget &&
    parsedApp.hostname.endsWith('.did.abtnet.io') &&
    parsedTarget.hostname.endsWith('.ip.abtnet.io')
  ) {
    const blockletHost = parsedApp.hostname.slice(0, -'.did.abtnet.io'.length);
    parsedApp.protocol = parsedTarget.protocol;
    parsedApp.hostname = `${blockletHost}-${parsedTarget.hostname}`;
  }
  return parsedApp;
}

function toEmailLocalPart(value) {
  return firstText(value)
    .toLowerCase()
    .replace(/[^a-z0-9._+-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function resolveLauncherEmailDomain(env = process.env) {
  return (
    normalizeBaseDomain(
      configValue(env, 'DEBOS_LAUNCH_EMAIL_DOMAIN', 'DEBOS_LAUNCH_DOMAIN_BASE', 'DEBOS_CUSTOMER_DOMAIN_BASE')
    ) || DEFAULT_LAUNCHER_EMAIL_DOMAIN
  );
}

function buildLauncherEmail(user = {}, sessionId = '', env = process.env) {
  const explicit = firstText(user.email);
  if (explicit) return explicit;

  const fallbackId = toEmailLocalPart(firstText(user.did, user.userDid, sessionId, crypto.randomUUID()));
  return `launcher+${fallbackId || 'guest'}@${resolveLauncherEmailDomain(env)}`;
}

function normalizeLauncherAvatar(value) {
  const avatar = firstText(value);
  if (!avatar || avatar === '/images/abt.png') return DEFAULT_LAUNCHER_AVATAR;

  if (avatar.startsWith(USER_AVATAR_URL_PREFIX)) {
    const filename = avatar.slice(USER_AVATAR_URL_PREFIX.length).split(/[?#]/)[0];
    if (filename) return `${USER_AVATAR_PATH_PREFIX}${encodeURIComponent(filename)}?imageFilter=resize&w=48&h=48`;
  }

  return avatar;
}

function normalizeLauncherUser(user = {}, { sessionId = '' } = {}) {
  const email = buildLauncherEmail(user, sessionId);
  const fullName = firstText(user.fullName, user.name, 'DeBOS User');
  return {
    did: firstText(user.did, user.userDid),
    email,
    fullName,
    avatar: normalizeLauncherAvatar(user.avatar),
    phone: firstText(user.phone),
  };
}

function trimExpired(now = Date.now()) {
  loadPersistedSessions();
  for (const [id, session] of sessions.entries()) {
    if (session.expiresAtMs <= now) sessions.delete(id);
  }
}

function getSession(id) {
  trimExpired();
  return sessions.get(firstText(id)) || null;
}

function ensureSession(id, payload = {}, env = process.env) {
  const sessionId = firstText(id) || crypto.randomUUID();
  const existing = getSession(sessionId);
  if (existing) {
    const refreshed = refreshLauncherSessionFromPayload(existing, payload, env);
    persistLauncherSessions(env);
    return refreshed;
  }

  const config = resolveDomainProvisioningConfig(env);
  const now = Date.now();
  const session = {
    _id: sessionId,
    status: 20,
    statusText: 'launching',
    createdAt: new Date(now).toISOString(),
    expiresAtMs: now + config.sessionTtlMs,
    expirationDate: new Date(now + config.sessionTtlMs).toISOString(),
    targetServerUrl: firstText(
      payload.targetServerUrl,
      payload.target_server_url,
      payload.serverUrl,
      payload.server_url
    ),
    blockletMetaUrl: firstText(payload.blockletMetaUrl, payload.blocklet_meta_url),
    fallbackInstallUrl: firstText(payload.fallbackInstallUrl, payload.fallback_install_url, payload.installUrl),
    launcherUrl: firstText(payload.launcherUrl, payload.launcher_url),
    storeUrl: firstText(payload.storeUrl, payload.store_url, payload.launcherUrl, payload.launcher_url),
    chainHost: resolveChainHost(payload, env),
    locale: firstText(payload.locale, 'en'),
    userDid: firstText(payload.userDid, payload.user_did, createPlaceholderDid()),
    walletDid: firstText(payload.walletDid, payload.wallet_did, createPlaceholderDid()),
    nftDid: firstText(payload.nftDid, payload.nft_did, createPlaceholderAssetDid()),
    metadata: { source: 'debos-store-launcher' },
  };
  refreshLauncherSessionFromPayload(session, payload, env);
  sessions.set(session._id, session);
  persistLauncherSessions(env);
  return session;
}

function normalizeInstalledPayload(session, payload = {}) {
  const installed = payload && typeof payload === 'object' ? { ...payload } : {};
  const rawAppUrl = firstText(installed.appUrl, installed.app_url, installed.url);
  const normalizedAppUrl = normalizeBlockletAppUrl(rawAppUrl, {
    targetServerUrl: session?.targetServerUrl,
  });

  if (!normalizedAppUrl) return installed;

  const safeAppUrl = normalizedAppUrl.toString().replace(/\/+$/, '');
  if (safeAppUrl && rawAppUrl && safeAppUrl !== rawAppUrl.replace(/\/+$/, '')) {
    installed.originalAppUrl = rawAppUrl;
    installed.appUrl = safeAppUrl;
    installed.selfHostedAppUrlRewritten = true;
  } else {
    installed.appUrl = safeAppUrl;
  }

  return installed;
}

function markLauncherSessionInstalled(sessionId, payload = {}) {
  const session = ensureSession(sessionId, payload);
  session.status = 50;
  session.statusText = 'installed';
  session.installedAt = new Date().toISOString();
  session.targetServerUrl = firstText(
    session.targetServerUrl,
    payload.targetServerUrl,
    payload.target_server_url,
    payload.serverUrl,
    payload.server_url
  );
  session.installed = normalizeInstalledPayload(session, payload);
  sessions.set(session._id, session);
  persistLauncherSessions();
  return session;
}

function getLauncherSessionUser(session) {
  if (!session?.user) return null;
  return normalizeLauncherUser(session.user, { sessionId: session._id });
}

function setLauncherSessionUser(session, user = {}) {
  if (!session) return null;
  session.user = normalizeLauncherUser(user || session.user, { sessionId: session._id });
  session.userDid = firstText(session.user.did, session.userDid, createPlaceholderDid());
  session.walletDid = firstText(session.user.did, session.walletDid, createPlaceholderDid());
  persistLauncherSessions();
  return session.user;
}

function ensureLauncherIdentityFields(session) {
  if (!session) return null;
  session.userDid = firstText(session.user?.did, session.userDid, createPlaceholderDid());
  session.walletDid = firstText(session.user?.did, session.walletDid, createPlaceholderDid());
  session.nftDid = firstText(session.nftDid, session.nft_did, createPlaceholderAssetDid());
  session.chainHost = resolveChainHost({
    chainHost: firstText(session.controller?.chainHost, session.chainHost),
    chain_host: session.chain_host,
  });
  session.fallbackInstallUrl = normalizeLauncherInstallUrl(session.fallbackInstallUrl, session);
  session.controller = {
    id: firstText(session.controller?.id, session._id),
    nftId: firstText(session.controller?.nftId, session.nftDid),
    nftOwner: firstText(session.controller?.nftOwner, session.walletDid, session.userDid),
    chainHost: session.chainHost,
    launcherUrl: firstText(session.controller?.launcherUrl, session.launcherUrl, session.storeUrl),
    launcherSessionId: firstText(session.controller?.launcherSessionId, session._id),
    ownerDid: firstText(session.controller?.ownerDid, session.userDid),
  };
  return session;
}

function createDomainClient({ endpoint, config = resolveDomainProvisioningConfig() } = {}) {
  const client = new Client(endpoint, 'DeBOSStoreDomainProvisioner/1.0');
  if (config.accessKeyId && config.accessKeySecret && typeof client.setAuthAccessKey === 'function') {
    const accessKeyConfig = {
      accessKeyId: config.accessKeyId,
      accessKeySecret: decodeSecret(config.accessKeySecret, config.accessKeySecretEncoding),
    };
    if (config.accessKeyType) accessKeyConfig.type = config.accessKeyType;
    client.setAuthAccessKey(accessKeyConfig);
  } else if (config.authToken && typeof client.setAuthToken === 'function') {
    client.setAuthToken(config.authToken);
  }
  return client;
}

function extractBlocklets(result = {}) {
  return [
    ...(Array.isArray(result?.blocklets) ? result.blocklets : []),
    ...(Array.isArray(result?.getBlocklets?.blocklets) ? result.getBlocklets.blocklets : []),
    ...(Array.isArray(result?.data?.blocklets) ? result.data.blocklets : []),
    ...(Array.isArray(result?.data?.getBlocklets?.blocklets) ? result.data.getBlocklets.blocklets : []),
  ];
}

function extractRoutingSites(result = {}) {
  return [
    ...(Array.isArray(result?.sites) ? result.sites : []),
    ...(Array.isArray(result?.getRoutingSites?.sites) ? result.getRoutingSites.sites : []),
    ...(Array.isArray(result?.data?.sites) ? result.data.sites : []),
    ...(Array.isArray(result?.data?.getRoutingSites?.sites) ? result.data.getRoutingSites.sites : []),
  ];
}

function timestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 100000000000 ? value : value * 1000;
  const parsed = Date.parse(firstText(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function walkBlockletTree(blocklet = {}) {
  const children = Array.isArray(blocklet.children) ? blocklet.children : [];
  return [blocklet, ...children.flatMap((child) => walkBlockletTree(child))];
}

function findDeBOSComponent(blocklet = {}) {
  return walkBlockletTree(blocklet).find((item) => {
    const meta = item?.meta || {};
    return firstText(meta.did, meta.bundleDid) === DEBOS_BLOCKLET_DID || firstText(meta.name) === 'debos';
  });
}

function didMatchesLauncherSession(blocklet = {}, sessionId = '') {
  const expected = firstText(sessionId);
  if (!expected) return false;
  return walkBlockletTree(blocklet).some((item) => firstText(item?.controller?.launcherSessionId) === expected);
}

function blockletRecoverableAfterSession(blocklet = {}, session = {}) {
  const sessionStartMs = timestampMs(session.createdAt) || 0;
  if (!sessionStartMs) return true;
  const appTimeMs =
    timestampMs(blocklet.installedAt) || timestampMs(blocklet.updatedAt) || timestampMs(blocklet.createdAt);
  return !appTimeMs || appTimeMs >= sessionStartMs - INSTALL_RECOVERY_GRACE_MS;
}

function findRecoverableDeBOSBlocklet(blocklets = [], session = {}) {
  const candidates = blocklets
    .filter((blocklet) => findDeBOSComponent(blocklet))
    .filter((blocklet) => blockletRecoverableAfterSession(blocklet, session));

  const exact = candidates.find((blocklet) => didMatchesLauncherSession(blocklet, session._id));
  if (exact) return exact;

  return candidates.sort((a, b) => {
    const aTime = timestampMs(a.installedAt) || timestampMs(a.updatedAt) || timestampMs(a.createdAt);
    const bTime = timestampMs(b.installedAt) || timestampMs(b.updatedAt) || timestampMs(b.createdAt);
    return bTime - aTime;
  })[0];
}

function routingSiteTargetsApp(site = {}, appDid = '') {
  const expected = firstText(appDid);
  if (!expected) return false;
  if (firstText(site.domain) === `${expected}.blocklet-domain-group`) return true;
  const rules = Array.isArray(site.rules) ? site.rules : [];
  return rules.some((rule) => {
    const target = rule?.to || {};
    return firstText(target.did) === expected || firstText(target.componentId).startsWith(`${expected}/`);
  });
}

function preferSiteHostname(site = {}, preferredBaseDomain = '') {
  const hosts = siteHostnames(site);
  const baseDomain = normalizeBaseDomain(preferredBaseDomain);
  return (
    (baseDomain && hosts.find((host) => host.endsWith(`.${baseDomain}`))) ||
    hosts.find((host) => host.endsWith('.yourdebos.com')) ||
    hosts.find((host) => host.endsWith('.12inchapps.com')) ||
    hosts.find((host) => host.endsWith('.ip.abtnet.io')) ||
    hosts.find((host) => host.endsWith('.did.abtnet.io')) ||
    hosts.find((host) => !host.endsWith('.blocklet-domain-group')) ||
    ''
  );
}

function queryRecoverableBlocklets(client) {
  if (typeof client.doRawQuery === 'function') {
    return client.doRawQuery(`{
      getBlocklets(input: { includeRuntimeInfo: false, useCache: false }) {
        blocklets {
          appDid
          appPid
          installedAt
          updatedAt
          createdAt
          status
          meta { did name title version bundleDid bundleName }
          controller { launcherSessionId launcherUrl consumedAt ownerDid nftId }
          children {
            installedAt
            createdAt
            status
            mountPoint
            meta { did name title version bundleDid bundleName }
            children {
              installedAt
              createdAt
              status
              mountPoint
              meta { did name title version bundleDid bundleName }
            }
          }
        }
      }
    }`);
  }
  return client.getBlocklets({ input: { includeRuntimeInfo: false, useCache: false } });
}

async function findRoutingSiteForAppDid({ client, appDid }) {
  if (!firstText(appDid) || typeof client.getRoutingSites !== 'function') return null;
  const result = await client.getRoutingSites({ input: {} });
  return extractRoutingSites(result).find((site) => routingSiteTargetsApp(site, appDid)) || null;
}

function buildRecoveredInstalledPayload({ blocklet, site, session, config = {} }) {
  const debosComponent = findDeBOSComponent(blocklet) || {};
  const appDid = firstText(blocklet?.appDid, blocklet?.meta?.did);
  const hostname = preferSiteHostname(site || {}, config.baseDomain);
  const appUrl = hostname ? `https://${hostname}` : '';
  return {
    appDid,
    did: appDid,
    title: firstText(blocklet?.meta?.title, debosComponent?.meta?.title, 'DeBOS'),
    name: firstText(blocklet?.meta?.name, debosComponent?.meta?.name, 'debos'),
    version: firstText(debosComponent?.meta?.version, blocklet?.meta?.version),
    appUrl,
    routingSiteId: firstText(site?.id),
    site,
    targetServerUrl: session?.targetServerUrl,
    recoveredFromServer: true,
  };
}

async function recoverInstalledLauncherSession({
  session,
  config = resolveDomainProvisioningConfig(),
  client,
  clientFactory = createDomainClient,
} = {}) {
  if (!session) return { ok: false, status: 404, error: 'Launch session not found.' };
  if (session.installed) return { ok: true, session, alreadyInstalled: true };

  const endpoint = firstText(config.gqlEndpoint, deriveAdminGraphQLEndpoint(session.targetServerUrl));
  if (!endpoint) return { ok: false, status: 503, error: 'Blocklet Server GraphQL endpoint is not configured.' };

  try {
    const activeClient = client || clientFactory({ endpoint, config });
    const blockletResult = await queryRecoverableBlocklets(activeClient);
    const blocklet = findRecoverableDeBOSBlocklet(extractBlocklets(blockletResult), session);
    if (!blocklet) return { ok: false, status: 404, error: 'Waiting for DeBOS to finish installing.' };

    const site = await findRoutingSiteForAppDid({
      client: activeClient,
      appDid: firstText(blocklet.appDid, blocklet.meta?.did),
    });
    const recovered = markLauncherSessionInstalled(
      session._id,
      buildRecoveredInstalledPayload({ blocklet, site, session, config })
    );
    recovered.statusText = 'installed';
    return { ok: true, session: recovered, installed: recovered.installed };
  } catch (error) {
    session.lastRecoveryError = error?.message || 'Could not check the installed DeBOS app yet.';
    return { ok: false, status: 502, error: session.lastRecoveryError };
  }
}

function extractLaunchData(result = {}) {
  return result.data || result.launchBlockletByLauncher?.data || result.data?.launchBlockletByLauncher?.data || result;
}

function startLauncherInstall({
  session,
  user,
  config = resolveDomainProvisioningConfig(),
  client,
  clientFactory = createDomainClient,
} = {}) {
  if (!session) return { ok: false, status: 404, error: 'Launch session not found.' };
  if (session.installed) return { ok: true, session, alreadyInstalled: true };
  if (session.launchPromise) return { ok: true, session, alreadyStarted: true };
  if (!session.blockletMetaUrl) return { ok: false, status: 400, error: 'Blocklet metadata URL is missing.' };

  const launcherUser = normalizeLauncherUser(user || session.user, { sessionId: session._id });

  session.user = launcherUser;
  session.launcherUrl = firstText(session.launcherUrl, session.storeUrl);
  session.storeUrl = firstText(session.storeUrl, session.launcherUrl);

  if (!session.launcherUrl) return { ok: false, status: 400, error: 'Launcher URL is missing.' };

  const endpoint = firstText(config.gqlEndpoint, deriveAdminGraphQLEndpoint(session.targetServerUrl));
  if (!endpoint) {
    return { ok: false, status: 503, error: 'Blocklet Server GraphQL endpoint is not configured.' };
  }

  session.status = 30;
  session.statusText = 'installing';
  session.launchStartedAt = new Date().toISOString();

  session.launchPromise = (async () => {
    try {
      const activeClient = client || clientFactory({ endpoint, config });
      const result = await activeClient.launchBlockletByLauncher({
        input: {
          blockletMetaUrl: session.blockletMetaUrl,
          chainHost: session.chainHost,
          launcherSessionId: session._id,
          launcherUrl: session.launcherUrl,
          locale: session.locale,
          storeUrl: session.storeUrl,
          autoStart: true,
          onlyRequired: false,
        },
      });

      session.launchResult = extractLaunchData(result);
      if (!session.installed) {
        session.status = 40;
        session.statusText = 'waiting_for_install_callback';
      }
      return result;
    } catch (error) {
      session.status = 90;
      session.statusText = 'failed';
      session.error = error?.message || 'Failed to launch DeBOS.';
      throw error;
    } finally {
      session.launchFinishedAt = new Date().toISOString();
    }
  })();

  session.launchPromise.catch(() => {});
  return { ok: true, session, started: true };
}

function extractInstalledSiteId(installed = {}) {
  return firstText(installed.routingSiteId, installed.siteId, installed.site?.id, installed.routingSite?.id);
}

function extractInstalledHostnames(installed = {}) {
  return [
    installed.appUrl,
    installed.url,
    installed.app_url,
    installed.originalAppUrl,
    installed.host,
    installed.hostname,
    installed.domain,
  ]
    .map(normalizeHostname)
    .filter(Boolean);
}

function siteHostnames(site = {}) {
  const aliases = Array.isArray(site.domainAliases) ? site.domainAliases : [];
  return [
    site.domain,
    ...aliases.map((alias) => firstText(alias?.value, alias?.domain, alias?.domainAlias, alias?.hostname, alias?.host)),
  ]
    .map(normalizeHostname)
    .filter(Boolean);
}

async function findRoutingSiteId({ client, installed }) {
  const explicit = extractInstalledSiteId(installed);
  if (explicit) return explicit;

  const targetHosts = new Set(extractInstalledHostnames(installed));
  if (!targetHosts.size || typeof client.getRoutingSites !== 'function') return '';

  const result = await client.getRoutingSites({ input: {} });
  const sites = [
    ...(Array.isArray(result?.sites) ? result.sites : []),
    ...(Array.isArray(result?.data?.sites) ? result.data.sites : []),
    ...(Array.isArray(result?.getRoutingSites?.sites) ? result.getRoutingSites.sites : []),
    ...(Array.isArray(result?.data?.getRoutingSites?.sites) ? result.data.getRoutingSites.sites : []),
  ];

  const match = sites.find((site) => siteHostnames(site).some((host) => targetHosts.has(host)));
  return firstText(match?.id);
}

function reserveDomainForSession(domain, sessionId) {
  const key = normalizeHostname(domain);
  const existing = claimedDomains.get(key);
  if (existing && existing !== sessionId) return false;
  claimedDomains.set(key, sessionId);
  return true;
}

async function provisionLauncherDomain({
  session,
  name,
  slug,
  config = resolveDomainProvisioningConfig(),
  client,
  clientFactory = createDomainClient,
} = {}) {
  if (!session) return { ok: false, status: 404, error: 'Launch session not found.' };
  if (!session.installed) {
    return { ok: false, status: 409, error: 'DeBOS must finish installing before choosing a URL.' };
  }
  if (!config.enabled) return { ok: false, status: 503, error: 'Customer domain provisioning is not enabled.' };
  if (!config.baseDomain) return { ok: false, status: 503, error: 'Customer domain base is not configured.' };

  const validation = validateCustomerSlug(firstText(slug, name), config);
  if (!validation.ok) return { ok: false, status: 400, slug: validation.slug, error: validation.error };

  const domain = buildCustomerDomain(validation.slug, config.baseDomain);
  const appUrl = `https://${domain}`;
  if (!reserveDomainForSession(domain, session._id)) {
    return { ok: false, status: 409, slug: validation.slug, domain, error: 'That DeBOS URL is already claimed.' };
  }

  const endpoint = firstText(config.gqlEndpoint, deriveAdminGraphQLEndpoint(session.targetServerUrl));
  const domainState = {
    slug: validation.slug,
    domain,
    appUrl,
    status: config.dryRun ? 'reserved' : 'binding',
    updatedAt: new Date().toISOString(),
  };
  session.customerDomain = domainState;

  if (config.dryRun) return { ok: true, domain: domainState, dryRun: true };
  if (!endpoint) {
    session.customerDomain = {
      ...domainState,
      status: 'failed',
      error: 'Blocklet Server GraphQL endpoint is not configured.',
    };
    return { ok: false, status: 503, domain, error: session.customerDomain.error };
  }

  try {
    const activeClient = client || clientFactory({ endpoint, config });
    const siteId = await findRoutingSiteId({ client: activeClient, installed: session.installed });
    if (!siteId) throw new Error('Could not find the installed DeBOS routing site.');

    const result = await activeClient.addDomainAlias({
      input: {
        id: siteId,
        domainAlias: domain,
        force: config.force,
        inBlockletSetup: false,
        issueCert: config.issueCert,
        metadata: JSON.stringify({
          source: 'debos-store-launcher',
          launcherSessionId: session._id,
          installedAppUrl: firstText(session.installed.appUrl, session.installed.url),
        }),
      },
    });

    session.customerDomain = {
      ...domainState,
      status: 'bound',
      siteId,
      boundAt: new Date().toISOString(),
      resultCode: result?.code || result?.addDomainAlias?.code || result?.data?.addDomainAlias?.code || null,
    };
    session.installed.customDomain = domain;
    session.installed.customDomainUrl = appUrl;
    return { ok: true, domain: session.customerDomain, result };
  } catch (error) {
    session.customerDomain = {
      ...domainState,
      status: 'failed',
      error: error?.message || 'Failed to bind customer domain.',
    };
    return { ok: false, status: 502, domain, error: session.customerDomain.error };
  }
}

function toPublicLauncherSession(session) {
  if (!session) return null;
  ensureLauncherIdentityFields(session);
  return {
    _id: session._id,
    status: session.status,
    statusText: session.statusText,
    expirationDate: session.expirationDate,
    metadata: session.metadata,
    userDid: session.userDid,
    walletDid: session.walletDid,
    nftDid: session.nftDid,
    controller: session.controller,
    error: session.error,
    fallbackInstallUrl: session.fallbackInstallUrl,
    installedAt: session.installedAt,
    installed: session.installed,
    customerDomain: session.customerDomain,
  };
}

module.exports = {
  buildCustomerDomain,
  ensureSession,
  getLauncherSessionUser,
  getSession,
  markLauncherSessionInstalled,
  persistLauncherSessions,
  provisionLauncherDomain,
  recoverInstalledLauncherSession,
  resolveDomainProvisioningConfig,
  setLauncherSessionUser,
  startLauncherInstall,
  slugifyCustomerName,
  toPublicLauncherSession,
  validateCustomerSlug,
};
