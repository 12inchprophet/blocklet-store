const express = require('express');
const Config = require('@blocklet/sdk/lib/config');
const { service } = require('../libs/auth');

const {
  ensureSession,
  getLauncherSessionUser,
  getSession,
  markLauncherSessionInstalled,
  persistLauncherSessions,
  recoverInstalledLauncherSession,
  setLauncherSessionUser,
  startLauncherInstall,
  toPublicLauncherSession,
} = require('../libs/launcher-domain');

const router = express.Router();

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getStorePublicUrl(req) {
  const configured = firstText(Config.env?.appUrl, process.env.BLOCKLET_APP_URL, process.env.PUBLIC_APP_URL);
  if (configured) return configured.replace(/\/+$/, '');
  const protocol = req.get('x-forwarded-proto') || req.protocol || 'https';
  const host = req.get('x-forwarded-host') || req.get('host');
  return `${protocol}://${host}`.replace(/\/+$/, '');
}

function getInstalledAppUrl(session) {
  return firstText(session?.installed?.customDomainUrl, session?.installed?.appUrl, session?.installed?.url);
}

function getNestedProfileValue(user, key) {
  return firstText(user?.[key], user?.profile?.[key], user?.info?.[key], user?.account?.[key]);
}

async function getStoredUserProfile(did) {
  if (!did) return null;
  try {
    const { user } = await service.getUser(did);
    return user || null;
  } catch {
    return null;
  }
}

async function getRequestUser(req) {
  const did = firstText(getNestedProfileValue(req.user, 'did'), req.user?.userDid, req.headers['x-user-did']);
  const storedUser = await getStoredUserProfile(did);
  const fullNameHeader = firstText(req.headers['x-user-fullname']);
  const fullName = fullNameHeader ? decodeURIComponent(fullNameHeader) : '';

  return {
    did,
    email: firstText(
      getNestedProfileValue(req.user, 'email'),
      getNestedProfileValue(storedUser, 'email'),
      req.headers['x-user-email']
    ),
    fullName: firstText(
      getNestedProfileValue(req.user, 'fullName'),
      getNestedProfileValue(req.user, 'name'),
      getNestedProfileValue(storedUser, 'fullName'),
      getNestedProfileValue(storedUser, 'name'),
      fullName
    ),
    avatar: firstText(
      getNestedProfileValue(req.user, 'avatar'),
      getNestedProfileValue(req.user, 'picture'),
      getNestedProfileValue(req.user, 'photoURL'),
      getNestedProfileValue(storedUser, 'avatar'),
      getNestedProfileValue(storedUser, 'picture'),
      getNestedProfileValue(storedUser, 'photoURL'),
      req.headers['x-user-avatar']
    ),
    phone: firstText(getNestedProfileValue(req.user, 'phone'), getNestedProfileValue(storedUser, 'phone')),
  };
}

function deriveTargetServerUrl(value) {
  const text = firstText(value);
  if (!text) return '';
  try {
    return new URL(text).origin;
  } catch {
    return '';
  }
}

function renderLaunchPage({ req, res, session, error = '', status = 200, showFallback = true, message = '' }) {
  const publicSession = toPublicLauncherSession(session);
  const installedAppUrl = getInstalledAppUrl(publicSession);
  const fallbackInstallUrl = showFallback ? firstText(publicSession?.fallbackInstallUrl, req.query.install_url) : '';
  const pollUrl = `/api/launches/${encodeURIComponent(session?._id || req.query.launcherSessionId || '')}`;
  const escapedPollUrl = escapeHtml(pollUrl);
  const escapedInstalledAppUrl = escapeHtml(installedAppUrl);
  const escapedFallbackUrl = escapeHtml(fallbackInstallUrl);
  const bodyMessage = firstText(message);

  res.status(status).type('html').send(`<!doctype html>
<html lang="${escapeHtml(firstText(session?.locale, req.query.locale, 'en'))}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Launching DeBOS</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f7f9; color: #15181e; }
    main { width: min(560px, calc(100vw - 32px)); background: #fff; border: 1px solid #dfe3ea; border-radius: 8px; padding: 28px; box-shadow: 0 16px 42px rgba(20, 28, 38, 0.08); }
    h1 { margin: 0 0 10px; font-size: 24px; line-height: 1.2; font-weight: 700; }
    p { margin: 0 0 16px; color: #596171; line-height: 1.5; }
    a, button { color: #185fbf; font-weight: 700; }
    .error { margin: 0 0 16px; border: 1px solid #f0b4a9; background: #fff2f0; color: #a33221; border-radius: 6px; padding: 10px 12px; }
    .fallback { margin-top: 18px; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>Launching DeBOS</h1>
    <div id="launch-error" class="error"${error ? '' : ' hidden'}>${escapeHtml(error)}</div>
    ${
      installedAppUrl
        ? `<p>DeBOS is installed. Opening your new instance...</p><p><a href="${escapedInstalledAppUrl}">Open DeBOS</a></p>`
        : `<p>${escapeHtml(bodyMessage || 'Opening the Blocklet Server launcher for DeBOS.')}</p>${
            bodyMessage ? '' : '<p>Sign in there if prompted, then continue the install.</p>'
          }`
    }
    ${
      fallbackInstallUrl
        ? `<p class="fallback">If this does not continue, <a href="${escapedFallbackUrl}">open the standard Blocklet Server installer</a>.</p>`
        : ''
    }
  </main>
  <script>
    const pollUrl = ${JSON.stringify(escapedPollUrl)};
    const knownInstalledAppUrl = ${JSON.stringify(escapedInstalledAppUrl)};
    const errorEl = document.getElementById('launch-error');
    if (knownInstalledAppUrl) {
      window.location.replace(knownInstalledAppUrl);
    } else if (pollUrl) {
      const poll = async () => {
        try {
          const response = await fetch(pollUrl, { credentials: 'same-origin' });
          if (!response.ok) return;
          const data = await response.json();
          const appUrl = data.redirectUrl || data.appUrl || data.launch?.installed?.customDomainUrl || data.launch?.installed?.appUrl || data.launch?.installed?.url;
          if (appUrl) {
            window.location.replace(appUrl);
            return;
          }
          if (data.launch?.statusText === 'failed') {
            if (errorEl) {
              errorEl.hidden = false;
              errorEl.textContent = data.launch.error || 'DeBOS launch failed.';
            }
          }
        } catch (error) {
          // The visible fallback link stays available if polling cannot run.
        }
      };
      setInterval(poll, 2500);
      poll();
    }
  </script>
</body>
</html>`);
}

function renderManualDomainGuidePage({ req, res, session, status = 200 }) {
  const locale = firstText(session?.locale, req.query.locale, 'en');
  const appUrl = getInstalledAppUrl(session);

  res.status(status).type('html').send(`<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Retired DeBOS Store Setup Page</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f7f9; color: #15181e; }
    main { width: min(560px, calc(100vw - 32px)); background: #fff; border: 1px solid #dfe3ea; border-radius: 8px; padding: 28px; box-shadow: 0 16px 42px rgba(20, 28, 38, 0.08); }
    h1 { margin: 0 0 10px; font-size: 24px; line-height: 1.2; font-weight: 700; }
    p { margin: 0 0 20px; color: #596171; line-height: 1.5; }
    label { display: block; margin: 16px 0 6px; font-size: 13px; font-weight: 700; color: #303743; }
    input { box-sizing: border-box; width: 100%; min-height: 42px; border: 1px solid #c9d0dc; border-radius: 6px; padding: 9px 11px; font: inherit; }
    button { margin-top: 18px; min-height: 42px; border: 0; border-radius: 6px; padding: 0 16px; background: #185fbf; color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
    .error { margin: 0 0 16px; border: 1px solid #f0b4a9; background: #fff2f0; color: #a33221; border-radius: 6px; padding: 10px 12px; }
    .success { margin: 0 0 16px; border: 1px solid #a9d8b7; background: #f1fbf4; color: #206735; border-radius: 6px; padding: 10px 12px; }
    .hint { margin-top: 10px; font-size: 13px; color: #687183; }
    a { color: #185fbf; font-weight: 700; }
  </style>
</head>
<body>
  <main>
    <h1>This Store setup page is retired</h1>
    <p>DeBOS launches now use the standard Blocklet Server launcher flow.</p>
    ${appUrl ? `<p><a href="${escapeHtml(appUrl)}">Open DeBOS</a></p>` : ''}
  </main>
</body>
</html>`);
}

async function recoverSessionInstall(req, session) {
  if (!session || session.installed) return session;
  const result = await recoverInstalledLauncherSession({ session });
  return result.ok ? result.session : session;
}

function markInstalled(req, res) {
  const session = markLauncherSessionInstalled(req.params.id, req.body);
  const redirectUrl = getInstalledAppUrl(session);
  const launch = toPublicLauncherSession(session);
  return res.json({
    ok: true,
    launch,
    app: launch,
    session: launch,
    appUrl: redirectUrl || undefined,
    redirectUrl: redirectUrl || undefined,
  });
}

function buildLauncherSessionResponse(req, session) {
  const redirectUrl = getInstalledAppUrl(session);
  const launch = toPublicLauncherSession(session);
  return {
    ok: true,
    launch,
    app: launch,
    session: launch,
    appUrl: redirectUrl || undefined,
    redirectUrl: redirectUrl || undefined,
  };
}

async function getLauncherSession(req, res) {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Launch session not found.' });
  const recovered = await recoverSessionInstall(req, session);
  return res.json(buildLauncherSessionResponse(req, recovered));
}

function getLauncherUser(req, res) {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Launch session not found.' });
  const user = getLauncherSessionUser(session);
  if (!user) return res.status(404).json({ error: 'Launch session user not found.' });
  return res.json({
    ok: true,
    user,
    email: user.email,
    emailVerified: true,
    name: user.fullName,
    did: user.did,
  });
}

function getLauncherInstallUser(session, requestUser, existingUser) {
  if (requestUser?.did) return requestUser;
  if (existingUser) return existingUser;
  return {
    did: firstText(session?.userDid),
    fullName: 'DeBOS User',
    avatar: '/logo.png',
  };
}

async function startDeBOSLaunch(req, res) {
  const launcherSessionId = firstText(req.query.launcherSessionId, req.query.launcher_session_id);
  const fallbackInstallUrl = firstText(req.query.install_url);

  // Compatibility route for old Store bundles/bookmarked tabs. The current client opens
  // the Blocklet Server launcher directly. Do not protect this route with Store auth:
  // that sends users to Store DID Connect before the launcher and breaks the smooth flow.
  if (fallbackInstallUrl) return res.redirect(302, fallbackInstallUrl);

  const requestUser = await getRequestUser(req);

  const session = ensureSession(launcherSessionId, {
    blockletMetaUrl: req.query.blocklet_meta_url,
    targetServerUrl: firstText(req.query.target_server_url, deriveTargetServerUrl(fallbackInstallUrl)),
    fallbackInstallUrl,
    chainHost: firstText(req.query.chainHost, req.query.chain_host),
    launcherUrl: getStorePublicUrl(req),
    storeUrl: getStorePublicUrl(req),
    locale: req.query.locale,
  });

  if (session.installed) {
    const appUrl = getInstalledAppUrl(session);
    if (appUrl) return res.redirect(302, appUrl);
    return renderLaunchPage({ req, res, session, showFallback: false });
  }

  const existingUser = getLauncherSessionUser(session);
  if (requestUser.did) {
    setLauncherSessionUser(session, requestUser);
  }

  const launchResult = await startLauncherInstall({
    session,
    user: getLauncherInstallUser(session, requestUser, existingUser),
  });

  if (!launchResult.ok) {
    persistLauncherSessions();
    return renderLaunchPage({
      req,
      res,
      session,
      error: launchResult.error || 'DeBOS launch failed.',
      status: launchResult.status || 502,
      showFallback: false,
    });
  }

  persistLauncherSessions();
  return renderLaunchPage({ req, res, session, showFallback: false });
}

function claimDomain(req, res) {
  // Store-side custom URL binding is intentionally disabled. Users launch the instance
  // first, then add e.g. alpha70.yourdebos.com in that instance's Blocklet dashboard.
  return res.status(410).json({
    error:
      'The Store does not bind DeBOS custom URLs. Open the launched instance in Blocklet Server and add the custom URL there.',
  });
}

async function getDomainSetupPage(req, res) {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).type('html').send('Launch session not found.');
  const recovered = await recoverSessionInstall(req, session);
  return renderManualDomainGuidePage({ req, res, session: recovered });
}

async function getLauncherOverviewPage(req, res) {
  const session = getSession(req.params.id);
  if (!session)
    return res.status(404).type('html').send('Launch session not found. Start a fresh DeBOS launch from the Store.');
  const recovered = await recoverSessionInstall(req, session);
  if (recovered.installed) {
    const appUrl = getInstalledAppUrl(recovered);
    if (appUrl) return res.redirect(302, appUrl);
  }
  const error = recovered.statusText === 'failed' ? recovered.error || 'DeBOS launch failed.' : '';
  return renderLaunchPage({
    req,
    res,
    session: recovered,
    error,
    status: 200,
  });
}

async function submitDomainSetupPage(req, res) {
  const session = await recoverSessionInstall(req, getSession(req.params.id));
  return renderManualDomainGuidePage({ req, res, session, status: 410 });
}

router.get(['/api/launches/:id', '/api/apps/:id'], getLauncherSession);
router.get(['/api/launches/:id/user', '/api/apps/:id/user'], getLauncherUser);
router.post(['/api/launches/:id/installed', '/api/apps/:id/installed'], markInstalled);
router.put(['/api/launches/:id/installed', '/api/apps/:id/installed'], markInstalled);
router.post('/api/launches/:id/domain', claimDomain);
router.post('/api/apps/:id/domain', claimDomain);
router.get('/launch/debos/start', startDeBOSLaunch);
router.get(['/u/apps/:id', '/u/apps/:id/overview'], getLauncherOverviewPage);
router.get('/launch/domain/:id', getDomainSetupPage);
router.post('/launch/domain/:id', submitDomainSetupPage);

module.exports = router;
