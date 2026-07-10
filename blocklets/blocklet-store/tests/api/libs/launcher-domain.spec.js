import { describe, expect, it } from 'vitest';

const Config = require('@blocklet/sdk/lib/config');
const { isValid, toTypeInfoStr } = require('@arcblock/did');
const {
  ensureSession,
  getLauncherSessionUser,
  markLauncherSessionInstalled,
  recoverInstalledLauncherSession,
  resolveDomainProvisioningConfig,
  setLauncherSessionUser,
  startLauncherInstall,
  toPublicLauncherSession,
} = require('../../../api/libs/launcher-domain');

describe('launcher-domain', () => {
  it('starts a launcher install for DID wallet users without an email', async () => {
    const session = ensureSession(`launcher-no-email-${Date.now()}`, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      targetServerUrl: 'https://165-227-28-128.ip.abtnet.io',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });

    const result = await startLauncherInstall({
      session,
      user: {
        did: 'z1UserWithoutEmail',
        fullName: 'DID Wallet User',
        avatar: 'bn://avatar/mario.png',
      },
      config: {
        gqlEndpoint: 'https://165-227-28-128.ip.abtnet.io/.well-known/server/admin/api/gql',
      },
      clientFactory: () => ({
        launchBlockletByLauncher: async ({ input }) => ({ data: { input } }),
      }),
    });

    await session.launchPromise;

    const launcherUser = getLauncherSessionUser(session);
    expect(result.ok).toBe(true);
    expect(launcherUser.email).toBe('launcher+z1userwithoutemail@yourdebos.com');
    expect(launcherUser.fullName).toBe('DID Wallet User');
    expect(launcherUser.avatar).toBe('/.well-known/service/user/avatar/mario.png?imageFilter=resize&w=48&h=48');
    expect(session.statusText).toBe('waiting_for_install_callback');
  });

  it('keeps installed launcher session data public for callbacks and polling', () => {
    const sessionId = `launcher-installed-${Date.now()}`;

    ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      targetServerUrl: 'https://165-227-28-128.ip.abtnet.io',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });
    const session = markLauncherSessionInstalled(sessionId, {
      appUrl: 'https://bbqaexample.did.abtnet.io',
      title: "Mario's DeBOS",
    });

    const publicSession = toPublicLauncherSession(session);
    expect(publicSession._id).toBe(sessionId);
    expect(publicSession.statusText).toBe('installed');
    expect(publicSession.installed.title).toBe("Mario's DeBOS");
  });

  it('includes launcher controller metadata required by DID Wallet launch auth', () => {
    const sessionId = `launcher-wallet-${Date.now()}`;
    const session = ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      targetServerUrl: 'https://165-227-28-128.ip.abtnet.io',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });

    const publicSession = toPublicLauncherSession(session);
    expect(publicSession.userDid).toMatch(/^z/);
    expect(publicSession.walletDid).toMatch(/^z/);
    expect(publicSession.nftDid).toMatch(/^z/);
    expect(isValid(publicSession.userDid)).toBe(true);
    expect(isValid(publicSession.walletDid)).toBe(true);
    expect(isValid(publicSession.nftDid)).toBe(true);
    expect(toTypeInfoStr(publicSession.userDid).role).toBe('ROLE_ACCOUNT');
    expect(toTypeInfoStr(publicSession.walletDid).role).toBe('ROLE_ACCOUNT');
    expect(toTypeInfoStr(publicSession.nftDid).role).toBe('ROLE_ASSET');
    expect(publicSession.controller.nftId).toBe(publicSession.nftDid);
    expect(publicSession.controller.chainHost).toBe('https://main.abtnetwork.io/api/');
    expect(() => new URL(publicSession.controller.chainHost)).not.toThrow();
    expect(publicSession.controller.launcherSessionId).toBe(sessionId);
    expect(publicSession.controller.launcherUrl).toBe('https://appstore.12inchapps.com');
  });

  it('keeps cached standard installer URLs free of launcher auth metadata', () => {
    const sessionId = `launcher-stale-install-${Date.now()}`;
    const staleInstallUrl = `https://165-227-28-128.ip.abtnet.io/.well-known/server/admin/launch-blocklet/agreement?blocklet_meta_url=https%3A%2F%2Fappstore.12inchapps.com%2Fapi%2Fblocklets%2Fdebos%2Fblocklet.json&locale=en&launcherSessionId=${sessionId}&launcher_session_id=${sessionId}&launcherUrl=https%3A%2F%2Fappstore.12inchapps.com&launcher_url=https%3A%2F%2Fappstore.12inchapps.com&chainHost=https%3A%2F%2Fmain.abtnetwork.io%2Fapi%2F&chain_host=https%3A%2F%2Fmain.abtnetwork.io%2Fapi%2F`;

    const session = ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      fallbackInstallUrl: staleInstallUrl,
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });

    const fallbackInstallUrl = new URL(toPublicLauncherSession(session).fallbackInstallUrl);
    expect(fallbackInstallUrl.searchParams.get('launcherSessionId')).toBeNull();
    expect(fallbackInstallUrl.searchParams.get('launcher_session_id')).toBeNull();
    expect(fallbackInstallUrl.searchParams.get('launcherUrl')).toBeNull();
    expect(fallbackInstallUrl.searchParams.get('launcher_url')).toBeNull();
    expect(fallbackInstallUrl.searchParams.get('chainHost')).toBeNull();
    expect(fallbackInstallUrl.searchParams.get('chain_host')).toBeNull();
  });

  it('repairs cached launcher users that still reference the old missing logo path', () => {
    const sessionId = `launcher-stale-avatar-${Date.now()}`;
    const session = ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });
    setLauncherSessionUser(session, {
      email: 'launcher@example.test',
      fullName: 'Launcher User',
      avatar: '/images/abt.png',
    });

    expect(getLauncherSessionUser(session).avatar).toBe('/logo.png');
  });

  it('does not use synthetic launcher emails as display names', () => {
    const sessionId = `launcher-display-name-${Date.now()}`;
    const session = ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });

    setLauncherSessionUser(session, {
      did: 'z1DisplayNameFallback',
    });

    const user = getLauncherSessionUser(session);
    expect(user.email).toBe('launcher+z1displaynamefallback@yourdebos.com');
    expect(user.fullName).toBe('DeBOS User');
  });

  it('prefers the new yourdebos launch domain config over stale process env domain values', () => {
    const originalConfigEnv = Config.env;
    const originalLaunchDomain = process.env.DEBOS_LAUNCH_DOMAIN_BASE;
    const originalCustomerDomain = process.env.DEBOS_CUSTOMER_DOMAIN_BASE;

    try {
      process.env.DEBOS_LAUNCH_DOMAIN_BASE = '12inchapps.com';
      process.env.DEBOS_CUSTOMER_DOMAIN_BASE = '12inchapps.com';
      Config.env = {
        ...originalConfigEnv,
        preferences: {
          ...originalConfigEnv.preferences,
          DEBOS_LAUNCH_DOMAIN_BASE: 'yourdebos.com',
        },
      };

      expect(resolveDomainProvisioningConfig().baseDomain).toBe('yourdebos.com');
    } finally {
      Config.env = originalConfigEnv;
      if (originalLaunchDomain === undefined) {
        delete process.env.DEBOS_LAUNCH_DOMAIN_BASE;
      } else {
        process.env.DEBOS_LAUNCH_DOMAIN_BASE = originalLaunchDomain;
      }
      if (originalCustomerDomain === undefined) {
        delete process.env.DEBOS_CUSTOMER_DOMAIN_BASE;
      } else {
        process.env.DEBOS_CUSTOMER_DOMAIN_BASE = originalCustomerDomain;
      }
    }
  });

  it('recovers a standard installer launch from the newest DeBOS routing site', async () => {
    const sessionId = `launcher-recovered-${Date.now()}`;
    const session = ensureSession(sessionId, {
      blockletMetaUrl: 'https://appstore.12inchapps.com/api/blocklets/debos/blocklet.json',
      targetServerUrl: 'https://165-227-28-128.ip.abtnet.io',
      launcherUrl: 'https://appstore.12inchapps.com',
      storeUrl: 'https://appstore.12inchapps.com',
    });
    session.createdAt = new Date(Date.now() - 1000).toISOString();

    const client = {
      doRawQuery: async () => ({
        getBlocklets: {
          blocklets: [
            {
              appDid: 'zNewCustomerDebos',
              installedAt: new Date().toISOString(),
              meta: { did: 'zNewCustomerDebos', title: "Mario's DeBOS", name: 'zNewCustomerDebos' },
              children: [
                {
                  mountPoint: '/',
                  meta: {
                    did: 'z8iZzXUyiJYiDZP3nhMVMN3eeXnZZ6dokUk2B',
                    name: 'debos',
                    title: 'DeBOS',
                    version: '1.72.146',
                  },
                },
              ],
            },
          ],
        },
      }),
      getRoutingSites: async () => ({
        sites: [
          {
            id: 'site-id-for-customer-debos',
            domain: 'zNewCustomerDebos.blocklet-domain-group',
            domainAliases: [
              { value: 'legacy.12inchapps.com' },
              { value: 'newcustomer.yourdebos.com' },
              { value: 'bbqacustomer-165-227-28-128.ip.abtnet.io' },
            ],
            rules: [
              {
                to: {
                  did: 'zNewCustomerDebos',
                  componentId: 'zNewCustomerDebos/z8iZzXUyiJYiDZP3nhMVMN3eeXnZZ6dokUk2B',
                },
              },
            ],
          },
        ],
      }),
    };

    const result = await recoverInstalledLauncherSession({
      session,
      config: {
        gqlEndpoint: 'http://example.test/.well-known/server/admin/api/gql',
        baseDomain: 'yourdebos.com',
      },
      clientFactory: () => client,
    });

    expect(result.ok).toBe(true);
    expect(result.session.statusText).toBe('installed');
    expect(result.session.installed.routingSiteId).toBe('site-id-for-customer-debos');
    expect(result.session.installed.appUrl).toBe('https://newcustomer.yourdebos.com');
  });
});
