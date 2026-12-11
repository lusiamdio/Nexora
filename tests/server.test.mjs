import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const superAdminPasskey = 'test-administrative-passkey-123';

test('production API protects admin rotation and validates inputs without payment webhook secrets', async (t) => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const child = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SUPERADMIN_PASSKEY: superAdminPasskey,
    },
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'server should start');

  const post = (path, headers, payload) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });

  // 1. Bootstrap status reports env_configured when SUPERADMIN_PASSKEY is set
  const statusRes = await fetch(`${base}/api/admin/bootstrap-status`);
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.mode, 'env_configured');

  // 2. Unauthenticated rotation fails closed with 401
  assert.equal((await post('/api/admin/rotate-keys', {}, { passkey: superAdminPasskey })).status, 401);

  // 3. Invalid passkey rejected with 403; valid passkey mints session token
  assert.equal((await post('/api/admin/verify-passkey', {}, { passkey: 'wrong-passkey' })).status, 403);
  const authRes = await post('/api/admin/verify-passkey', {}, { passkey: superAdminPasskey });
  assert.equal(authRes.status, 200);
  const authJson = await authRes.json();
  assert.ok(authJson.token);

  // 4. Authenticated rotation enforces secondary passkey & blocks private/non-HTTPS SSRF URLs
  assert.equal(
    (await post('/api/admin/rotate-keys', { 'X-Admin-Token': authJson.token }, { passkey: 'wrong-passkey' })).status,
    403
  );
  assert.equal(
    (
      await post(
        '/api/admin/rotate-keys',
        { 'X-Admin-Token': authJson.token },
        { passkey: superAdminPasskey, newUrl: 'http://127.0.0.1/' }
      )
    ).status,
    400
  );

  // 5. Public Maps config endpoint sets no-store and reflects configuration state
  const mapsCfgRes = await fetch(`${base}/api/config/maps`);
  assert.equal(mapsCfgRes.status, 200);
  assert.equal(mapsCfgRes.headers.get('cache-control'), 'no-store');
  const mapsCfgJson = await mapsCfgRes.json();
  assert.equal(typeof mapsCfgJson.configured, 'boolean');

  // 6. Maps and Search grounding endpoints enforce required inputs
  assert.equal((await post('/api/ai/venue-maps-intel', {}, {})).status, 400);
  assert.equal((await post('/api/ai/search-intel', {}, {})).status, 400);

  // 7. Credit token signing and verification reject invalid payloads and tampered signatures
  assert.equal((await post('/api/tokens/credits/sign', {}, { email: 'bad-email', tokensAmount: 100 })).status, 400);
  assert.equal((await post('/api/tokens/credits/sign', {}, { email: 'fan@nexora.events', tokensAmount: -50 })).status, 400);

  const signRes = await post(
    '/api/tokens/credits/sign',
    {},
    { email: 'fan@nexora.events', txType: 'mint_cashback', tokensAmount: 2500, currency: 'ZAR', reference: 'NX-TEST-01' }
  );
  assert.equal(signRes.status, 200);
  const signJson = await signRes.json();
  assert.ok(signJson.tokenSignature?.startsWith('nxr1.'));

  const verifyValidRes = await post('/api/tokens/credits/verify', {}, { tokenSignature: signJson.tokenSignature });
  assert.equal(verifyValidRes.status, 200);
  const verifyValidJson = await verifyValidRes.json();
  assert.equal(verifyValidJson.valid, true);
  assert.equal(verifyValidJson.payload.tokensAmount, 2500);
  assert.equal(verifyValidJson.payload.email, 'fan@nexora.events');

  const tampered = `${signJson.tokenSignature.slice(0, -4)}AAAA`;
  assert.equal((await post('/api/tokens/credits/verify', {}, { tokenSignature: tampered })).status, 403);

  // 8. Credit token SQL migration download endpoint returns idempotent migration SQL
  const sqlRes = await fetch(`${base}/api/supabase/credit-tokens-migration`);
  assert.equal(sqlRes.status, 200);
  const sqlText = await sqlRes.text();
  assert.ok(sqlText.includes('credit_token_wallets'));

  // 9. Alchemy status, input validation & unconfigured fail-closed checks
  const alchemyStatusRes = await fetch(`${base}/api/alchemy/status`);
  assert.equal(alchemyStatusRes.status, 200);
  assert.equal(alchemyStatusRes.headers.get('cache-control'), 'no-store');
  const alchemyStatusJson = await alchemyStatusRes.json();
  assert.equal(typeof alchemyStatusJson.alchemyConfigured, 'boolean');
  assert.equal(typeof alchemyStatusJson.openaiConfigured, 'boolean');

  assert.equal((await post('/api/alchemy/transfers', {}, { address: 'not-an-address' })).status, 400);
  assert.equal((await fetch(`${base}/api/alchemy/nfts?owner=invalid`)).status, 400);

  if (!alchemyStatusJson.alchemyConfigured) {
    assert.equal(
      (await post('/api/alchemy/transfers', {}, { address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' })).status,
      503
    );
    assert.equal(
      (await fetch(`${base}/api/alchemy/nfts?owner=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045`)).status,
      503
    );
  }

  // 10. Alchemy, OpenAI, and EFT webhooks fail closed when secrets are unset or headers missing
  assert.equal((await post('/api/webhooks/alchemy', {}, { event: 'test' })).status, 503);
  assert.equal((await post('/api/webhooks/openai', {}, { event: 'test' })).status, 503);
  assert.equal((await post('/api/webhooks/eft', {}, { event: 'transfers#state-change' })).status, 503);

  const eftSqlRes = await fetch(`${base}/api/supabase/eft-t4-settlement-migration`);
  assert.equal(eftSqlRes.status, 200);
  const eftSqlText = await eftSqlRes.text();
  assert.ok(eftSqlText.includes('add_business_days'));

  // 11. MailerLite endpoints enforce validation, admin auth, and fail closed when unconfigured
  const mlStatusRes = await fetch(`${base}/api/mailerlite/status`);
  assert.equal(mlStatusRes.status, 200);
  assert.equal(mlStatusRes.headers.get('cache-control'), 'no-store');
  const mlStatusJson = await mlStatusRes.json();
  assert.equal(typeof mlStatusJson.configured, 'boolean');

  assert.equal((await post('/api/mailerlite/subscribers', {}, { email: 'not-an-email' })).status, 400);
  if (!mlStatusJson.configured) {
    assert.equal((await post('/api/mailerlite/subscribers', {}, { email: 'fan@nexora.events' })).status, 503);
  }
  assert.equal((await fetch(`${base}/api/mailerlite/subscribers`)).status, 401);
  assert.equal((await fetch(`${base}/api/mailerlite/groups`)).status, 401);

  // 12. SEO crawlability endpoints serve robots.txt, expanded sitemap.xml, 301 redirects & SSR head tags
  const robotsRes = await fetch(`${base}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  assert.ok((robotsRes.headers.get('content-type') || '').includes('text/plain'));
  const robotsBody = await robotsRes.text();
  assert.ok(robotsBody.includes('User-agent: *'));
  assert.ok(robotsBody.includes('Allow: /events/'));
  assert.ok(robotsBody.includes('Disallow: /api/'));
  assert.ok(robotsBody.includes('Sitemap:'));

  const sitemapRes = await fetch(`${base}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  assert.ok((sitemapRes.headers.get('content-type') || '').includes('application/xml'));
  const sitemapBody = await sitemapRes.text();
  assert.ok(sitemapBody.includes('<urlset'));
  assert.ok(sitemapBody.includes('/terms'));
  assert.ok(!sitemapBody.includes('cape-town-vibes-festival-2026'));

  const legacyEventRedirect = await fetch(`${base}/?event=live-event-slug`, { redirect: 'manual' });
  assert.equal(legacyEventRedirect.status, 301);
  assert.equal(legacyEventRedirect.headers.get('location'), '/events/live-event-slug');

  const singularRedirect = await fetch(`${base}/event/live-summit-2026`, { redirect: 'manual' });
  assert.equal(singularRedirect.status, 301);
  assert.equal(singularRedirect.headers.get('location'), '/events/live-summit-2026');

  const termsRedirect = await fetch(`${base}/legal/terms`, { redirect: 'manual' });
  assert.equal(termsRedirect.status, 301);
  assert.equal(termsRedirect.headers.get('location'), '/terms');

  const eventHtmlRes = await fetch(`${base}/events/live-event-slug`);
  if (eventHtmlRes.status === 200) {
    const eventHtml = await eventHtmlRes.text();
    assert.ok(eventHtml.includes('Live Event Tickets'));
    assert.ok(eventHtml.includes('/events/live-event-slug'));
  }

  // 13. Quicket endpoints enforce validation, usertoken auth guards, and fail closed when unconfigured
  const quicketStatusRes = await fetch(`${base}/api/quicket/status`);
  assert.equal(quicketStatusRes.status, 200);
  assert.equal(quicketStatusRes.headers.get('cache-control'), 'no-store');
  const quicketStatusJson = await quicketStatusRes.json();
  assert.equal(typeof quicketStatusJson.configured, 'boolean');
  assert.equal(typeof quicketStatusJson.userTokenConfigured, 'boolean');
  assert.equal(typeof quicketStatusJson.ready, 'boolean');
  assert.equal(quicketStatusJson.baseUrl, 'https://api.quicket.co.za');

  assert.equal((await fetch(`${base}/api/quicket/events/not-numeric`)).status, 400);
  if (!quicketStatusJson.configured) {
    assert.equal((await fetch(`${base}/api/quicket/events`)).status, 503);
  }

  // Private usertoken routes reject unauthenticated (401) and forged JWTs (403)
  assert.equal((await fetch(`${base}/api/quicket/me`)).status, 401);
  assert.equal((await fetch(`${base}/api/quicket/my-events`)).status, 401);
  assert.equal((await fetch(`${base}/api/quicket/events/12345/guests`)).status, 401);
  assert.equal((await fetch(`${base}/api/quicket/events/12345/orders`)).status, 401);
  assert.equal((await post('/api/quicket/events/12345/checkin', {}, { ticketId: 'TK1' })).status, 401);
  assert.equal((await post('/api/quicket/events/12345/discountcodes', {}, { code: 'VIP20', discountPercentage: 20 })).status, 401);

  assert.equal(
    (await fetch(`${base}/api/quicket/me`, { headers: { Authorization: 'Bearer forged.jwt' } })).status,
    403
  );
  assert.equal(
    (await fetch(`${base}/api/quicket/my-events`, { headers: { Authorization: 'Bearer forged.jwt' } })).status,
    403
  );

  // Authenticated input validation & fail-closed checks
  assert.equal(
    (await fetch(`${base}/api/quicket/events/not-numeric/orders`, { headers: { 'X-Admin-Token': authJson.token } })).status,
    400
  );
  assert.equal(
    (await post('/api/quicket/events/12345/checkin', { 'X-Admin-Token': authJson.token }, {})).status,
    400
  );
  assert.equal(
    (
      await post(
        '/api/quicket/events/12345/discountcodes',
        { 'X-Admin-Token': authJson.token },
        { code: '!', discountPercentage: 20 }
      )
    ).status,
    400
  );
  if (!quicketStatusJson.ready) {
    assert.equal(
      (await fetch(`${base}/api/quicket/me`, { headers: { 'X-Admin-Token': authJson.token } })).status,
      503
    );
    assert.equal(
      (await fetch(`${base}/api/quicket/my-events`, { headers: { 'X-Admin-Token': authJson.token } })).status,
      503
    );
  }

  // 14. Unknown API route returns 404
  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
});

test('webhook endpoints verify HMAC signatures cleanly and reject tampered payloads', async (t) => {
  const crypto = await import('node:crypto');
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const mockAlchemySecret = 'mock-alchemy-webhook-signing-key';
  const mockOpenAiSecretRaw = 'mock-openai-webhook-secret-32bytes!';
  const mockOpenAiSecretEnv = `whsec_${Buffer.from(mockOpenAiSecretRaw, 'utf8').toString('base64')}`;
  const mockZernioWebhookSecret = 'mock-zernio-webhook-secret-key-base64=';

  const child = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SUPERADMIN_PASSKEY: superAdminPasskey,
      ALCHEMY_WEBHOOK_ID: 'wh_mock_123',
      ALCHEMY_WEBHOOK_SIGNING_KEY: mockAlchemySecret,
      OPENAI_WEBHOOK_SECRET: mockOpenAiSecretEnv,
      ZERNIO_WEBHOOK_SECRET: mockZernioWebhookSecret,
    },
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'webhook test server should start');

  // Alchemy valid vs invalid signature
  const alchemyBody = JSON.stringify({ webhookId: 'wh_mock_123', type: 'ADDRESS_ACTIVITY' });
  const alchemySig = crypto.createHmac('sha256', mockAlchemySecret).update(alchemyBody).digest('hex');

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/alchemy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-alchemy-signature': 'deadbeef' },
        body: alchemyBody,
      })
    ).status,
    403
  );

  const alchemyOk = await fetch(`${base}/api/webhooks/alchemy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-alchemy-signature': alchemySig },
    body: alchemyBody,
  });
  assert.equal(alchemyOk.status, 200);

  // OpenAI Standard Webhooks valid vs invalid signature
  const msgId = 'msg_test_01';
  const ts = String(Math.floor(Date.now() / 1000));
  const openAiBody = JSON.stringify({ type: 'response.completed' });
  const openAiSig = crypto
    .createHmac('sha256', Buffer.from(mockOpenAiSecretRaw, 'utf8'))
    .update(`${msgId}.${ts}.${openAiBody}`)
    .digest('base64');

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/openai`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'webhook-id': msgId,
          'webhook-timestamp': ts,
          'webhook-signature': 'v1,invalidSig==',
        },
        body: openAiBody,
      })
    ).status,
    403
  );

  const openAiOk = await fetch(`${base}/api/webhooks/openai`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': msgId,
      'webhook-timestamp': ts,
      'webhook-signature': `v1,${openAiSig}`,
    },
    body: openAiBody,
  });
  assert.equal(openAiOk.status, 200);

  // Zernio Webhook HMAC-SHA256 valid vs missing/invalid + duplicate delivery ID detection
  const zernioBody = JSON.stringify({ id: 'zevt_001', event: 'message.received' });
  const zernioSig = crypto.createHmac('sha256', mockZernioWebhookSecret).update(zernioBody).digest('hex');

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/zernio`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: zernioBody,
      })
    ).status,
    401
  );

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/zernio`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-zernio-signature': 'invalid' },
        body: zernioBody,
      })
    ).status,
    403
  );

  const zernioOk = await fetch(`${base}/api/webhooks/zernio`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-zernio-signature': zernioSig,
      'x-zernio-event': 'message.received',
      'x-zernio-event-id': 'zevt_001',
    },
    body: zernioBody,
  });
  assert.equal(zernioOk.status, 200);
  const zernioOkJson = await zernioOk.json();
  assert.equal(zernioOkJson.received, true);
  assert.equal(zernioOkJson.duplicate, false);

  const zernioDup = await fetch(`${base}/api/webhooks/zernio`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-zernio-signature': zernioSig,
      'x-zernio-event': 'message.received',
      'x-zernio-event-id': 'zevt_001',
    },
    body: zernioBody,
  });
  assert.equal((await zernioDup.json()).duplicate, true);
});

test('admin rotate-all-keys rotates session and credit signing secrets and invalidates prior tokens', async (t) => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const child = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SUPERADMIN_PASSKEY: superAdminPasskey,
    },
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'rotation test server should start');

  const post = (path, headers, payload) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });

  // Unauthenticated inventory blocked
  assert.equal((await fetch(`${base}/api/admin/key-inventory`)).status, 401);

  // Sign in and mint an initial credit token
  const authRes = await post('/api/admin/verify-passkey', {}, { passkey: superAdminPasskey });
  const authJson = await authRes.json();
  const initialAdminToken = authJson.token;

  const invRes1 = await fetch(`${base}/api/admin/key-inventory`, {
    headers: { 'X-Admin-Token': initialAdminToken },
  });
  assert.equal(invRes1.status, 200);
  assert.equal(invRes1.headers.get('cache-control'), 'no-store');
  const inv1 = await invRes1.json();
  assert.equal(inv1.keyRotationGeneration, 1);

  const preRotateCredit = await (
    await post(
      '/api/tokens/credits/sign',
      {},
      { email: 'rotate@nexora.events', txType: 'mint_cashback', tokensAmount: 1000, currency: 'ZAR' }
    )
  ).json();
  assert.equal(
    (await post('/api/tokens/credits/verify', {}, { tokenSignature: preRotateCredit.tokenSignature })).status,
    200
  );

  // Wrong secondary passkey cannot trigger rotation
  assert.equal(
    (
      await post('/api/admin/rotate-all-keys', { 'X-Admin-Token': initialAdminToken }, { passkey: 'bad-passkey' })
    ).status,
    403
  );

  // Valid full rotation succeeds, increments generation, and mints fresh admin token
  const rotRes = await post(
    '/api/admin/rotate-all-keys',
    { 'X-Admin-Token': initialAdminToken },
    { passkey: superAdminPasskey }
  );
  assert.equal(rotRes.status, 200);
  const rotJson = await rotRes.json();
  assert.equal(rotJson.success, true);
  assert.equal(rotJson.keyRotationGeneration, 2);
  assert.ok(rotJson.nextAdminToken);
  assert.notEqual(
    rotJson.internalFingerprints.adminSessionSecret,
    inv1.internalFingerprints.adminSessionSecret
  );
  assert.notEqual(
    rotJson.internalFingerprints.creditTokenSecret,
    inv1.internalFingerprints.creditTokenSecret
  );

  // Old admin session token and pre-rotation credit token are immediately invalidated
  assert.equal(
    (await fetch(`${base}/api/admin/key-inventory`, { headers: { 'X-Admin-Token': initialAdminToken } })).status,
    401
  );
  assert.equal(
    (await post('/api/tokens/credits/verify', {}, { tokenSignature: preRotateCredit.tokenSignature })).status,
    403
  );

  // New admin token & newly signed credit tokens work cleanly
  assert.equal(
    (await fetch(`${base}/api/admin/key-inventory`, { headers: { 'X-Admin-Token': rotJson.nextAdminToken } })).status,
    200
  );
  const postRotateCredit = await (
    await post(
      '/api/tokens/credits/sign',
      {},
      { email: 'rotate@nexora.events', txType: 'mint_cashback', tokensAmount: 1000, currency: 'ZAR' }
    )
  ).json();
  assert.equal(
    (await post('/api/tokens/credits/verify', {}, { tokenSignature: postRotateCredit.tokenSignature })).status,
    200
  );
});

test('security headers, prototype pollution filtering, and partitioned cookie consent work cleanly', async (t) => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const child = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SUPERADMIN_PASSKEY: superAdminPasskey,
    },
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'privacy/protection test server should start');

  // 1. Security headers on API responses
  const healthRes = await fetch(`${base}/api/health`);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-permitted-cross-domain-policies'), 'none');
  assert.equal(healthRes.headers.get('x-xss-protection'), '0');
  assert.equal(healthRes.headers.get('x-frame-options'), null);
  assert.ok((healthRes.headers.get('content-security-policy') || '').includes("default-src 'none'"));

  // 2. Unauthenticated GET returns dynamic runtime cookie catalog
  const initialCatalogRes = await fetch(`${base}/api/privacy/cookie-consent`);
  assert.equal(initialCatalogRes.status, 200);
  const initialCatalogJson = await initialCatalogRes.json();
  assert.equal(initialCatalogJson.consented, false);
  assert.ok(Array.isArray(initialCatalogJson.catalog) && initialCatalogJson.catalog.length >= 4);
  assert.ok(initialCatalogJson.catalog.every((item) => item.id && item.cookieName && item.host));

  // 3. Cookie consent enforces CSRF Origin / X-Requested-With check
  const forgedConsentRes = await fetch(`${base}/api/privacy/cookie-consent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ functional: true, analytics: true, marketing: false }),
  });
  assert.equal(forgedConsentRes.status, 403);

  // 4. Valid consent with custom selectedCookies stores signed HttpOnly; Secure; SameSite=None; Partitioned cookie
  const consentRes = await fetch(`${base}/api/privacy/cookie-consent`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'NexoraWeb',
    },
    body: JSON.stringify({
      necessary: true,
      functional: true,
      analytics: false,
      marketing: false,
      selectedCookies: {
        nexora_csrf_guard: true,
        nexora_consent: false,
        nexora_currency_theme: true,
        nexora_perf_telemetry: false,
      },
    }),
  });
  assert.equal(consentRes.status, 200);
  const setCookie = consentRes.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('nexora_consent='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));
  assert.ok(setCookie.includes('SameSite=None'));
  assert.ok(setCookie.includes('Partitioned'));

  const cookiePair = setCookie.split(';')[0];

  // 5. Server verifies signed consent cookie, preserves per-cookie selections, and rejects tampered cookie
  const readConsentRes = await fetch(`${base}/api/privacy/cookie-consent`, {
    headers: { Cookie: cookiePair },
  });
  assert.equal(readConsentRes.status, 200);
  const readConsentJson = await readConsentRes.json();
  assert.equal(readConsentJson.consented, true);
  assert.equal(readConsentJson.preferences.necessary, true);
  assert.equal(readConsentJson.preferences.functional, true);
  assert.equal(readConsentJson.preferences.analytics, false);
  assert.equal(readConsentJson.preferences.selectedCookies.nexora_csrf_guard, true);
  assert.equal(readConsentJson.preferences.selectedCookies.nexora_consent, false);
  assert.equal(readConsentJson.preferences.selectedCookies.nexora_currency_theme, true);
  assert.ok(Array.isArray(readConsentJson.catalog) && readConsentJson.catalog.length >= 4);

  const tamperedCookieRes = await fetch(`${base}/api/privacy/cookie-consent`, {
    headers: { Cookie: `${cookiePair}tampered` },
  });
  assert.equal((await tamperedCookieRes.json()).consented, false);

  // 6. Prototype pollution keys in JSON bodies are stripped cleanly
  const protoRes = await fetch(`${base}/api/tokens/credits/sign`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"email":"guard@nexora.events","tokensAmount":100,"__proto__":{"polluted":true}}',
  });
  assert.equal(protoRes.status, 200);
  assert.equal(({}).polluted, undefined);

  // 7. DELETE clears the cookie
  const delRes = await fetch(`${base}/api/privacy/cookie-consent`, {
    method: 'DELETE',
    headers: { 'x-requested-with': 'NexoraWeb' },
  });
  assert.equal(delRes.status, 200);
  assert.ok((delRes.headers.get('set-cookie') || '').includes('Max-Age=0'));

  // 8. Zernio email gateway status, admin guards, and dual ticket email validation
  const zernioStatusRes = await fetch(`${base}/api/zernio/status`);
  assert.equal(zernioStatusRes.status, 200);
  const zernioStatusJson = await zernioStatusRes.json();
  assert.equal(typeof zernioStatusJson.configured, 'boolean');
  assert.ok(zernioStatusJson.baseUrl.startsWith('https://'));

  assert.equal((await fetch(`${base}/api/zernio/accounts`)).status, 401);
  assert.equal(
    (
      await fetch(`${base}/api/email/send-ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customerEmail: 'fan@nexora.events',
          eventTitle: 'Live Summit Test Event',
          orderReference: 'NX-123456-AB',
        }),
      })
    ).status,
    403
  );

  const ticketEmailRes = await fetch(`${base}/api/email/send-ticket`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'NexoraWeb',
    },
    body: JSON.stringify({
      customerEmail: 'fan@nexora.events',
      customerName: 'Thabo',
      eventTitle: 'Live Summit Test Event',
      orderReference: 'NX-123456-AB',
      tickets: [{ ticketCode: 'NX-TKT-001', tierName: 'VIP' }],
    }),
  });
  assert.equal(ticketEmailRes.status, 200);
  const ticketEmailJson = await ticketEmailRes.json();
  assert.equal(typeof ticketEmailJson.delivered, 'boolean');
  assert.ok(ticketEmailJson.providersConfigured);
});

test('payment gateway endpoints support only Stripe and enforce validation, HMAC signatures, and payout auth', async (t) => {
  const crypto = await import('node:crypto');
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const mockStripeWebhookSecret = 'whsec_mock_stripe_secret_54321';
  const mockEftWebhookSecret = 'mock_eft_webhook_secret_98765';

  const childEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    SUPERADMIN_PASSKEY: superAdminPasskey,
    STRIPE_WEBHOOK_SECRET: mockStripeWebhookSecret,
    EFT_WEBHOOK_SECRET: mockEftWebhookSecret,
  };
  delete childEnv.STRIPE_SECRET_KEY;

  const child = spawn(process.execPath, ['server.ts'], {
    env: childEnv,
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'payment test server should start');

  const post = (path, headers, payload) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });

  // 1. Gateway status accurately reflects Stripe capabilities without leaking secrets
  const statusRes = await fetch(`${base}/api/payments/status`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.headers.get('cache-control'), 'no-store');
  const statusJson = await statusRes.json();
  assert.deepEqual(Object.keys(statusJson.providers).sort(), ['stripe_card']);
  assert.equal(statusJson.providers.stripe_card, false);
  assert.equal(statusJson.webhooks.stripe_card, true);
  assert.equal(statusJson.payouts.enabled, false);
  assert.equal(statusJson.stripeKeyConfigured, false);
  assert.equal(statusJson.stripeKeyStatus, 'missing');

  const intStatusRes = await fetch(`${base}/api/integrations/status`);
  assert.equal(intStatusRes.status, 200);
  assert.equal(intStatusRes.headers.get('cache-control'), 'no-store');
  const intStatusJson = await intStatusRes.json();
  assert.equal(intStatusJson.stripe.active, false);
  assert.equal(intStatusJson.stripe.status, 'missing');
  assert.equal(intStatusJson.stripe.webhookConfigured, true);
  assert.equal(typeof intStatusJson.supabase.configured, 'boolean');

  // 2. Removed legacy gateways (including mpesa) are rejected with 400 and validation + SSRF checks apply to Stripe
  for (const legacyProvider of ['mpesa', 'paystack', 'flutterwave', 'ozow', 'paypal', 'invalid']) {
    assert.equal((await post('/api/payments/initialize', {}, { provider: legacyProvider })).status, 400);
  }

  assert.equal(
    (
      await post('/api/payments/initialize', {}, {
        provider: 'stripe_card',
        orderReference: 'NX-999999-AB',
        email: 'fan@nexora.events',
        amountMinor: 0,
        currency: 'ZAR',
      })
    ).status,
    400
  );
  assert.equal(
    (
      await post('/api/payments/initialize', {}, {
        provider: 'stripe_card',
        orderReference: 'NX-999999-AB',
        email: 'fan@nexora.events',
        amountMinor: 15000,
        currency: 'ZAR',
        callbackUrl: 'http://127.0.0.1/callback',
      })
    ).status,
    400
  );

  const stripeUnconfiguredRes = await post('/api/payments/initialize', {}, {
    provider: 'stripe_card',
    orderReference: 'NX-999999-AC',
    email: 'fan@nexora.events',
    amountMinor: 15000,
    currency: 'USD',
  });
  assert.equal(stripeUnconfiguredRes.status, 503);
  assert.equal((await stripeUnconfiguredRes.json()).code, 'PSP_NOT_CONFIGURED');

  // 3. Removed legacy webhook routes (including mpesa) are unavailable (404)
  for (const legacyWebhook of ['/api/webhooks/mpesa', '/api/webhooks/paystack', '/api/webhooks/flutterwave', '/api/webhooks/ozow']) {
    assert.equal((await post(legacyWebhook, {}, { event: 'charge.success' })).status, 404);
  }

  // 4. Stripe webhook timestamped HMAC-SHA256 verification + duplicate replay protection
  const stripeTs = String(Math.floor(Date.now() / 1000));
  const stripePayload = JSON.stringify({
    id: 'evt_stripe_01',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_123', client_reference_id: 'NX-STR-01', payment_intent: 'pi_123' } },
  });
  const stripeSig = crypto
    .createHmac('sha256', mockStripeWebhookSecret)
    .update(`${stripeTs}.${stripePayload}`)
    .digest('hex');

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/stripe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: stripePayload,
      })
    ).status,
    401
  );
  assert.equal(
    (
      await fetch(`${base}/api/webhooks/stripe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': `t=${stripeTs},v1=deadbeef` },
        body: stripePayload,
      })
    ).status,
    403
  );
  const stripeOk = await fetch(`${base}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${stripeTs},v1=${stripeSig}` },
    body: stripePayload,
  });
  assert.equal(stripeOk.status, 200);
  const stripeOkJson = await stripeOk.json();
  assert.equal(stripeOkJson.received, true);
  assert.equal(stripeOkJson.duplicate, false);

  const stripeDup = await fetch(`${base}/api/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${stripeTs},v1=${stripeSig}` },
    body: stripePayload,
  });
  assert.equal(stripeDup.status, 200);
  assert.equal((await stripeDup.json()).duplicate, true);

  // 5. Organizer payout disbursement requires authentication, validates fields, and fails closed without STRIPE_SECRET_KEY
  assert.equal(
    (
      await post('/api/payouts/disburse', {}, {
        organizerId: 'org-test-1',
        amountMinor: 50000,
        currency: 'USD',
        bankName: 'Stripe Connect',
        accountNumber: 'acct_1234567890',
        accountHolder: 'Nexora Organizer',
      })
    ).status,
    401
  );

  assert.equal(
    (
      await post('/api/payouts/disburse', { Authorization: 'Bearer forged.jwt.token' }, {
        organizerId: 'org-test-1',
        amountMinor: 50000,
        currency: 'USD',
        bankName: 'Stripe Connect',
        accountNumber: 'acct_1234567890',
        accountHolder: 'Nexora Organizer',
      })
    ).status,
    403
  );

  const adminAuthRes = await post('/api/admin/verify-passkey', {}, { passkey: superAdminPasskey });
  const adminToken = (await adminAuthRes.json()).token;

  assert.equal(
    (
      await post('/api/payouts/disburse', { 'X-Admin-Token': adminToken }, {
        organizerId: 'org-test-1',
        amountMinor: 50000,
        currency: 'USD',
        bankName: 'Stripe Connect',
        accountNumber: '12',
        accountHolder: 'Nexora Organizer',
      })
    ).status,
    400
  );

  const usdPayoutRes = await post('/api/payouts/disburse', { 'X-Admin-Token': adminToken }, {
    organizerId: 'org-test-1',
    amountMinor: 50000,
    currency: 'USD',
    bankName: 'Stripe Connect',
    accountNumber: 'acct_1234567890',
    accountHolder: 'Nexora Organizer',
  });
  assert.equal(usdPayoutRes.status, 503);
  assert.equal((await usdPayoutRes.json()).code, 'PAYOUT_PSP_NOT_CONFIGURED');

  // 7. Real-Time EFT Directory, Server Bank Verification, T+4 Hold Enforcement, Sweep & Signed Webhook
  const eftBanksRes = await fetch(`${base}/api/eft/banks?country=ZA`);
  assert.equal(eftBanksRes.status, 200);
  const eftBanksJson = await eftBanksRes.json();
  assert.ok(Array.isArray(eftBanksJson.banks) && eftBanksJson.banks.length > 0);
  assert.equal(eftBanksJson.eft.settlementBusinessDays, 4);

  // Reject bad US ABA routing and bad SEPA IBAN checksum
  assert.equal(
    (
      await post('/api/eft/verify-account', {}, {
        bankName: 'Chase Bank',
        accountHolder: 'Nexora US LLC',
        accountNumber: '123456789',
        confirmAccountNumber: '123456789',
        branchCode: '021000022',
        country: 'US',
        currency: 'USD',
      })
    ).status,
    400
  );
  assert.equal(
    (
      await post('/api/eft/verify-account', {}, {
        bankName: 'Deutsche Bank',
        accountHolder: 'Nexora EU GmbH',
        accountNumber: 'DE00370400440532013000',
        confirmAccountNumber: 'DE00370400440532013000',
        country: 'EU',
        currency: 'EUR',
      })
    ).status,
    400
  );

  // Accept valid South African BankservAfrica EFT & valid German SEPA IBAN Mod-97
  const zaVerifyRes = await post('/api/eft/verify-account', {}, {
    bankName: 'First National Bank (FNB)',
    accountHolder: 'Nexora Events Pty Ltd',
    accountNumber: '62819402819',
    confirmAccountNumber: '62819402819',
    branchCode: '250655',
    swiftCode: 'FIRNZAJJ',
    country: 'ZA',
    currency: 'ZAR',
  });
  assert.equal(zaVerifyRes.status, 200);
  const zaVerifyJson = await zaVerifyRes.json();
  assert.equal(zaVerifyJson.verified, true);
  assert.equal(zaVerifyJson.normalizedBranchCode, '250655');

  const euVerifyRes = await post('/api/eft/verify-account', {}, {
    bankName: 'Commerzbank',
    accountHolder: 'Nexora EU GmbH',
    accountNumber: 'DE89370400440532013000',
    confirmAccountNumber: 'DE89370400440532013000',
    swiftCode: 'COBADEFFXXX',
    country: 'EU',
    currency: 'EUR',
  });
  assert.equal(euVerifyRes.status, 200);
  assert.equal((await euVerifyRes.json()).verified, true);

  // T+4 Settlement status & sweep auth checks
  const eftStatusRes = await fetch(`${base}/api/eft/settlements/status`);
  assert.equal(eftStatusRes.status, 200);
  const eftStatusJson = await eftStatusRes.json();
  assert.equal(eftStatusJson.settlementBusinessDays, 4);

  assert.equal((await post('/api/eft/settlements/sweep', {}, { organizerId: 'org-test-1' })).status, 401);
  assert.equal(
    (await post('/api/eft/settlements/sweep', { Authorization: 'Bearer forged.jwt' }, { organizerId: 'org-test-1' })).status,
    403
  );
  const sweepOk = await post('/api/eft/settlements/sweep', { 'X-Admin-Token': adminToken }, { organizerId: 'org-test-1' });
  assert.equal(sweepOk.status, 200);
  assert.equal((await sweepOk.json()).settlementBusinessDays, 4);

  // Enforce 4-business-day hold when event ended only 24h ago; allow through to gateway when ended 10 days ago (> 4 bd)
  const oneDayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const tenDaysAgoIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();

  const holdRes = await post('/api/payouts/disburse', { 'X-Admin-Token': adminToken }, {
    organizerId: 'org-test-1',
    amountMinor: 50000,
    currency: 'ZAR',
    bankName: 'First National Bank (FNB)',
    accountNumber: '62819402819',
    accountHolder: 'Nexora Events Pty Ltd',
    branchCode: '250655',
    country: 'ZA',
    eventEndDates: [oneDayAgoIso],
  });
  assert.equal(holdRes.status, 409);
  assert.equal((await holdRes.json()).code, 'EFT_T4_HOLD_ACTIVE');

  const clearedRes = await post('/api/payouts/disburse', { 'X-Admin-Token': adminToken }, {
    organizerId: 'org-test-1',
    amountMinor: 50000,
    currency: 'ZAR',
    bankName: 'First National Bank (FNB)',
    accountNumber: '62819402819',
    accountHolder: 'Nexora Events Pty Ltd',
    branchCode: '250655',
    country: 'ZA',
    eventEndDates: [tenDaysAgoIso],
  });
  assert.equal(clearedRes.status, 503);
  assert.equal((await clearedRes.json()).code, 'PAYOUT_PSP_NOT_CONFIGURED');

  // EFT Webhook HMAC-SHA256 verification & replay detection
  const eftWebhookBody = JSON.stringify({
    deliveryId: 'eft_evt_001',
    transferReference: 'eft_stripe_tr_12345',
    event_type: 'transfers#state-change',
    status: 'outgoing_payment_sent',
  });
  const eftSig = crypto
    .createHmac('sha256', mockEftWebhookSecret)
    .update(eftWebhookBody)
    .digest('hex');

  assert.equal(
    (
      await fetch(`${base}/api/webhooks/eft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: eftWebhookBody,
      })
    ).status,
    401
  );
  assert.equal(
    (
      await fetch(`${base}/api/webhooks/eft`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-eft-signature': 'deadbeef' },
        body: eftWebhookBody,
      })
    ).status,
    403
  );
  const eftOk = await fetch(`${base}/api/webhooks/eft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-eft-signature': eftSig },
    body: eftWebhookBody,
  });
  assert.equal(eftOk.status, 200);
  const eftOkJson = await eftOk.json();
  assert.equal(eftOkJson.received, true);
  assert.equal(eftOkJson.duplicate, false);
  assert.equal(eftOkJson.status, 'completed');

  const eftDup = await fetch(`${base}/api/webhooks/eft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-eft-signature': eftSig },
    body: eftWebhookBody,
  });
  assert.equal(eftDup.status, 200);
  assert.equal((await eftDup.json()).duplicate, true);
});

test('community pulse endpoints validate photos/handles/comments and assign a 7-day expiry', async (t) => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const child = spawn(process.execPath, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SUPERADMIN_PASSKEY: superAdminPasskey,
    },
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'community pulse test server should start');

  const getRes = await fetch(`${base}/api/community/highlights`);
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.ok(Array.isArray(getJson.highlights));

  // Reject missing X-Requested-With / cross-site post
  assert.equal(
    (
      await fetch(`${base}/api/community/highlights`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).status,
    403
  );

  // Reject unsafe SVG/URL image payload
  assert.equal(
    (
      await fetch(`${base}/api/community/highlights`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'NexoraWeb' },
        body: JSON.stringify({
          authorName: 'Thabo',
          authorHandle: 'thabo_za',
          platform: 'instagram',
          quote: 'Amazing sound and stage lighting!',
          imageUrl: 'javascript:alert(1)',
        }),
      })
    ).status,
    400
  );

  // Valid creation normalizes @handle and sets exact 7-day expiresAt window
  const createRes = await fetch(`${base}/api/community/highlights`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'NexoraWeb' },
    body: JSON.stringify({
      authorName: 'Thabo Mokoena',
      authorHandle: 'thabo_za',
      platform: 'instagram',
      quote: 'Unforgettable live set and effortless QR check-in at the gate.',
      imageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
      city: 'Cape Town',
      rating: 5,
    }),
  });
  assert.equal(createRes.status, 201);
  const createdJson = await createRes.json();
  assert.equal(createdJson.highlight.authorHandle, '@thabo_za');
  const ttlMs =
    new Date(createdJson.highlight.expiresAt).getTime() -
    new Date(createdJson.highlight.createdAt).getTime();
  assert.ok(Math.abs(ttlMs - 7 * 24 * 60 * 60 * 1000) < 5000);
});

test('event publish email and authoritative order routes enforce CSRF, validation, and fail-closed gateway guards', async (t) => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));

  const childEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    SUPERADMIN_PASSKEY: superAdminPasskey,
  };
  delete childEnv.SUPABASE_SERVICE_ROLE_KEY;
  delete childEnv.STRIPE_SECRET_KEY;

  const child = spawn(process.execPath, ['server.ts'], {
    env: childEnv,
    stdio: 'ignore',
  });
  t.after(() => child.kill());

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(50);
  }
  assert.ok(ready, 'orders and email test server should start');

  const postWithHeaders = (path, headers, payload) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload),
    });

  // 1. /api/email/send-event-published rejects missing X-Requested-With / Origin (403) and invalid inputs (400)
  assert.equal(
    (
      await postWithHeaders('/api/email/send-event-published', {}, {
        organizerEmail: 'org@nexora.events',
        eventTitle: 'Cape Town Live Fest',
      })
    ).status,
    403
  );
  assert.equal(
    (
      await postWithHeaders('/api/email/send-event-published', { 'x-requested-with': 'NexoraWeb' }, {
        organizerEmail: 'invalid-email',
        eventTitle: 'Cape Town Live Fest',
      })
    ).status,
    400
  );
  assert.equal(
    (
      await postWithHeaders('/api/email/send-event-published', { 'x-requested-with': 'NexoraWeb' }, {
        organizerEmail: 'org@nexora.events',
        eventTitle: 'X',
      })
    ).status,
    400
  );

  const publishEmailOk = await postWithHeaders(
    '/api/email/send-event-published',
    { 'x-requested-with': 'NexoraWeb' },
    {
      organizerEmail: 'org@nexora.events',
      organizerName: 'Steyn Organizer',
      eventTitle: 'Cape Town Live Fest 2027',
      eventSlug: 'cape-town-live-fest-2027',
      tierCount: 3,
    }
  );
  assert.equal(publishEmailOk.status, 200);
  const publishEmailJson = await publishEmailOk.json();
  assert.equal(typeof publishEmailJson.delivered, 'boolean');

  // 2. /api/orders/create enforces CSRF (403) and fails closed without SUPABASE_SERVICE_ROLE_KEY (503)
  assert.equal((await postWithHeaders('/api/orders/create', {}, {})).status, 403);
  assert.equal(
    (
      await postWithHeaders('/api/orders/create', { 'x-requested-with': 'NexoraWeb' }, {
        eventId: '11111111-1111-4111-8111-111111111111',
        customerName: 'Guest Buyer',
        customerEmail: 'guest@nexora.events',
        items: [{ tierId: '22222222-2222-4222-8222-222222222222', quantity: 1 }],
      })
    ).status,
    503
  );

  // 3. /api/orders/finalize enforces CSRF (403) and fails closed without SUPABASE_SERVICE_ROLE_KEY (503)
  assert.equal((await postWithHeaders('/api/orders/finalize', {}, {})).status, 403);
  assert.equal(
    (
      await postWithHeaders('/api/orders/finalize', { 'x-requested-with': 'NexoraWeb' }, {
        orderId: '33333333-3333-4333-8333-333333333333',
      })
    ).status,
    503
  );

  // 4. /api/orders/recover-stripe-return enforces CSRF (403), sessionId/ref format (400), and Stripe gateway presence (503)
  assert.equal((await postWithHeaders('/api/orders/recover-stripe-return', {}, {})).status, 403);
  assert.equal(
    (
      await postWithHeaders('/api/orders/recover-stripe-return', { 'x-requested-with': 'NexoraWeb' }, {
        sessionId: 'bad_session',
        orderReference: 'NX-123456',
      })
    ).status,
    400
  );
  assert.equal(
    (
      await postWithHeaders('/api/orders/recover-stripe-return', { 'x-requested-with': 'NexoraWeb' }, {
        sessionId: 'cs_test_1234567890abcdef',
        orderReference: 'NX-123456-AB',
      })
    ).status,
    503
  );
});

