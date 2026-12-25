// ВОЛЖСКАЯ 57 — вход через российские сервисы (OAuth 2.0): VK ID, Yandex ID, Госуслуги.
// Ключи задаются переменными окружения (секреты не хранятся в БД):
//   OAUTH_VKID_CLIENT_ID / OAUTH_VKID_CLIENT_SECRET
//   OAUTH_YANDEX_CLIENT_ID / OAUTH_YANDEX_CLIENT_SECRET
//   OAUTH_GOSUSLUGI_CLIENT_ID / OAUTH_GOSUSLUGI_CLIENT_SECRET
//     + OAUTH_GOSUSLUGI_INFO_URL (ESIA отдаёт данные только через корпоративный шлюз,
//       поэтому URL обмена токеном и профиля задаются явно)
//   BASE_URL — адрес сайта для redirect_uri (по умолчанию http://localhost:PORT)
// Провайдер считается настроенным, если заданы его ключи; иначе /start отвечает 503 —
// без имитации входа. Аккаунт связывается по номеру телефона (обязателен у провайдера).
'use strict';

// локальные HTTP-помощники (те же таймауты, что в notify)
function postJson(url, data, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = JSON.stringify(data);
    const req = require('https').request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers }, timeout: 15000 }, res => {
      let buf = ''; res.on('data', d => { buf += d; }); res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Тайм-аут запроса к провайдеру')));
    req.write(body); req.end();
  });
}
function postForm(url, params) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = new URLSearchParams(params).toString();
    const req = require('https').request(u, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }, timeout: 15000 }, res => {
      let buf = ''; res.on('data', d => { buf += d; }); res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Тайм-аут запроса к провайдеру')));
    req.write(body); req.end();
  });
}

const PROVIDERS = {
  vkid: {
    name: 'VK ID',
    envPrefix: 'OAUTH_VKID',
    authorizeUrl: env => 'https://id.vk.com/authorize',
    authParams: (env, redirectUri, state) => ({
      response_type: 'code', client_id: env.OAUTH_VKID_CLIENT_ID, redirect_uri: redirectUri,
      state, scope: 'phone email'
    }),
    configured: env => Boolean(env.OAUTH_VKID_CLIENT_ID && env.OAUTH_VKID_CLIENT_SECRET),
    async exchange(env, code, redirectUri) {
      const r = await postJson('https://id.vk.com/oauth2_auth/token', {
        grant_type: 'authorization_code', code, client_id: env.OAUTH_VKID_CLIENT_ID,
        client_secret: env.OAUTH_VKID_CLIENT_SECRET, redirect_uri: redirectUri
      });
      const j = safeJson(r);
      if (r.status !== 200 || !j.access_token) throw new Error('VK ID: ' + (j.error_description || j.error || `HTTP ${r.status}`));
      const info = await postJson('https://id.vk.com/oauth2_get_user_info', {
        access_token: j.access_token, client_id: env.OAUTH_VKID_CLIENT_ID, client_secret: env.OAUTH_VKID_CLIENT_SECRET
      });
      const ij = safeJson(info);
      const u = Array.isArray(ij.user) ? ij.user[0] : ij.user;
      if (!u) throw new Error('VK ID: не удалось получить профиль пользователя');
      return {
        phone: u.phone || '', name: [u.first_name, u.last_name].filter(Boolean).join(' ').trim(),
        providerId: String(u.vk_user_id ?? u.id ?? j.user_id ?? '')
      };
    }
  },
  yandex: {
    name: 'Yandex ID',
    envPrefix: 'OAUTH_YANDEX',
    authorizeUrl: () => 'https://oauth.yandex.ru/authorize',
    authParams: (env, redirectUri, state) => ({
      response_type: 'code', client_id: env.OAUTH_YANDEX_CLIENT_ID, redirect_uri: redirectUri, state
    }),
    configured: env => Boolean(env.OAUTH_YANDEX_CLIENT_ID && env.OAUTH_YANDEX_CLIENT_SECRET),
    async exchange(env, code, redirectUri) {
      const r = await postForm('https://oauth.yandex.ru/token', {
        grant_type: 'authorization_code', code, client_id: env.OAUTH_YANDEX_CLIENT_ID, client_secret: env.OAUTH_YANDEX_CLIENT_SECRET
      });
      const j = safeJson(r);
      if (r.status !== 200 || !j.access_token) throw new Error('Yandex ID: ' + (j.error_description || j.error || `HTTP ${r.status}`));
      const info = await postJson(`https://login.yandex.ru/info?oauth_token=${encodeURIComponent(j.access_token)}`, {});
      const ij = safeJson(info);
      if (!ij.id && !ij.login) throw new Error('Yandex ID: не удалось получить профиль пользователя');
      return {
        phone: ij.phone?.number || '', // телефон есть только в расширенных правах; без него вход невозможен
        name: ij.real_name || ij.display_name || ij.login || '',
        providerId: String(ij.id ?? ij.login ?? '')
      };
    }
  },
  gosuslugi: {
    name: 'Госуслуги',
    envPrefix: 'OAUTH_GOSUSLUGI',
    authorizeUrl: env => env.OAUTH_GOSUSLUGI_AUTH_URL || 'https://esia-portal1.prod.gosuslugi.ru/aas/oauth2/ac',
    authParams: (env, redirectUri, state) => ({
      response_type: 'code', client_id: env.OAUTH_GOSUSLUGI_CLIENT_ID, redirect_uri: redirectUri, state, scope: 'fullname mobile'
    }),
    configured: env => Boolean(env.OAUTH_GOSUSLUGI_CLIENT_ID && env.OAUTH_GOSUSLUGI_CLIENT_SECRET && env.OAUTH_GOSUSLUGI_INFO_URL),
    async exchange(env, code, redirectUri) {
      const r = await postForm(env.OAUTH_GOSUSLUGI_TOKEN_URL || 'https://esia-portal1.prod.gosuslugi.ru/aas/oauth2/bearer', {
        grant_type: 'authorization_code', code, client_id: env.OAUTH_GOSUSLUGI_CLIENT_ID,
        client_secret: env.OAUTH_GOSUSLUGI_CLIENT_SECRET, redirect_uri: redirectUri
      });
      const j = safeJson(r);
      if (r.status !== 200 || !j.access_token) throw new Error('Госуслуги: ' + (j.error_description || j.error || `HTTP ${r.status}`));
      const info = await postJson(env.OAUTH_GOSUSLUGI_INFO_URL, {}, { Authorization: `Bearer ${j.access_token}` });
      const ij = safeJson(info);
      return {
        phone: ij.phone || ij.mobile || ij.phone_number || '',
        name: [ij.first_name || ij.firstName, ij.last_name || ij.lastName].filter(Boolean).join(' ').trim(),
        providerId: String(ij.id ?? ij.sub ?? ij.oid ?? '')
      };
    }
  }
};

function safeJson(r) { try { return JSON.parse(r.body); } catch { return {}; } }

function providerList(env) {
  return Object.entries(PROVIDERS).map(([code, p]) => ({ code, name: p.name, configured: p.configured(env) }));
}
function get(code) { return PROVIDERS[code] || null; }
function isConfigured(code, env = process.env) { const p = get(code); return Boolean(p && p.configured(env)); }
function redirectUri(code, env = process.env) {
  const base = (env.BASE_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, '');
  return `${base}/api/auth/oauth/${code}/callback`;
}
function buildAuthUrl(code, env = process.env, state = '') {
  const p = get(code);
  const u = new URL(p.authorizeUrl(env));
  for (const [k, v] of Object.entries(p.authParams(env, redirectUri(code, env), state))) u.searchParams.set(k, v);
  return u.toString();
}

module.exports = { PROVIDERS, providerList, get, isConfigured, redirectUri, buildAuthUrl };
