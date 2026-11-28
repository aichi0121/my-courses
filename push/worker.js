import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as webPush from 'web-push';

const origin = 'https://aichi0121.github.io';
const site = origin + '/my-courses/';
const project = 'course-management-70758';
const keys = createRemoteJWKSet(new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
));
const cors = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Cache-Control': 'no-store'
};

function endpointIsValid(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (url.hostname === 'web.push.apple.com' || url.hostname.endsWith('.web.push.apple.com'));
  } catch {
    return false;
  }
}

function validEvents(events) {
  if (!Array.isArray(events) || events.length > 4000) return null;
  const clean = [];
  for (const item of events) {
    if (!item || typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
        typeof item.name !== 'string' || typeof item.batch !== 'string') return null;
    clean.push({ date: item.date, name: item.name.slice(0, 100), batch: item.batch.slice(0, 40) });
  }
  return JSON.stringify(clean);
}

function validSubscription(subscription, endpoint) {
  return subscription?.endpoint === endpoint &&
    typeof subscription.keys?.p256dh === 'string' && /^[\w-]{87}$/.test(subscription.keys.p256dh) &&
    typeof subscription.keys?.auth === 'string' && /^[\w-]{22}$/.test(subscription.keys.auth);
}

async function send(env, subscription, title, body) {
  const message = webPush.generateRequestDetails(subscription, JSON.stringify({ title, body }), {
    TTL: 3600,
    vapidDetails: {
      subject: site,
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY
    }
  });
  const headers = new Headers(message.headers);
  headers.delete('Content-Length');
  const response = await fetch(message.endpoint, {
    method: 'POST', headers, body: message.body, redirect: 'manual'
  });
  if (response.body) await response.body.cancel();
  return response.status;
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: cors });
}

export default {
  async fetch(request, env) {
    if (request.headers.get('Origin') !== origin) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return reply({}, 405);

    let uid;
    try {
      const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'],
        issuer: 'https://securetoken.google.com/' + project,
        audience: project,
        requiredClaims: ['exp', 'iat', 'sub']
      });
      uid = payload.sub;
      if (!uid) return reply({}, 401);
    } catch {
      return reply({}, 401);
    }

    let input;
    try {
      const body = await request.text();
      if (body.length > 1000000) return reply({}, 413);
      input = JSON.parse(body);
      if (!input || typeof input !== 'object') return reply({}, 400);
    } catch {
      return reply({}, 400);
    }

    const action = new URL(request.url).pathname;
    const { endpoint, subscription } = input;
    if (action === '/sync-status') {
      const active = await env.DB.prepare('SELECT 1 FROM devices WHERE uid = ? LIMIT 1').bind(uid).first();
      return reply({ enabled: !!active });
    }
    if (action === '/sync' || action === '/enable') {
      const events = validEvents(input.events);
      if (events === null) return reply({}, 400);
      if (action === '/sync') {
        await env.DB.prepare('UPDATE schedules SET events = ? WHERE uid = ?').bind(events, uid).run();
        return reply({ ok: true });
      }
      if (!endpointIsValid(endpoint) || !validSubscription(subscription, endpoint)) return reply({}, 400);
      const owned = await env.DB.prepare('SELECT uid FROM devices WHERE endpoint = ?').bind(endpoint).first();
      if (owned && owned.uid !== uid) return reply({}, 409);
      const safeSubscription = { endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } };
      await env.DB.batch([
        env.DB.prepare('INSERT INTO schedules (uid, events) VALUES (?, ?) ON CONFLICT(uid) DO UPDATE SET events = excluded.events').bind(uid, events),
        env.DB.prepare('INSERT INTO devices (endpoint, uid, subscription) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET subscription = excluded.subscription WHERE devices.uid = excluded.uid').bind(endpoint, uid, JSON.stringify(safeSubscription))
      ]);
      return reply({ enabled: true });
    }

    if (!endpointIsValid(endpoint)) return reply({}, 400);
    const device = env.DB.prepare('SELECT subscription FROM devices WHERE endpoint = ? AND uid = ?').bind(endpoint, uid);
    const remove = env.DB.prepare('DELETE FROM devices WHERE endpoint = ? AND uid = ?').bind(endpoint, uid);
    if (action === '/status') return reply({ enabled: !!(await device.first()) });
    if (action === '/disable') {
      await env.DB.batch([
        remove,
        env.DB.prepare('DELETE FROM schedules WHERE uid = ? AND NOT EXISTS (SELECT 1 FROM devices WHERE uid = ?)').bind(uid, uid)
      ]);
      return reply({ enabled: false });
    }
    if (action === '/test') {
      const row = await device.first();
      if (!row) return reply({}, 404);
      const now = Date.now();
      const claimed = await env.DB.prepare('UPDATE devices SET tested_at = ? WHERE endpoint = ? AND uid = ? AND tested_at < ?')
        .bind(now, endpoint, uid, now - 10000).run();
      if (!claimed.meta.changes) return reply({}, 429);
      const status = await send(env, JSON.parse(row.subscription), '課程通知測試', '收到這則通知，表示這台 iPhone 已開啟課程推播。');
      if (status === 404 || status === 410) {
        await env.DB.batch([
          remove,
          env.DB.prepare('DELETE FROM schedules WHERE uid = ? AND NOT EXISTS (SELECT 1 FROM devices WHERE uid = ?)').bind(uid, uid)
        ]);
        return reply({}, 410);
      }
      return status >= 200 && status < 300 ? reply({ ok: true }) : reply({}, 502);
    }
    return reply({}, 404);
  },

  async scheduled(controller, env) {
    const date = new Date(controller.scheduledTime + 8 * 3600000).toISOString().slice(0, 10);
    const { results } = await env.DB.prepare(
      'SELECT endpoint, devices.uid, subscription, events FROM devices JOIN schedules ON devices.uid = schedules.uid WHERE sent_date IS NULL OR sent_date <> ?'
    ).bind(date).all();
    for (const row of results) {
      const due = JSON.parse(row.events).filter(event => event.date === date);
      if (!due.length) continue;
      const body = due.slice(0, 4).map(event => event.name + '｜' + event.batch).join('\n') +
        (due.length > 4 ? '\n另有 ' + (due.length - 4) + ' 筆' : '');
      try {
        const status = await send(env, JSON.parse(row.subscription), '今天的課程安排', body);
        if (status >= 200 && status < 300) {
          await env.DB.prepare('UPDATE devices SET sent_date = ? WHERE endpoint = ? AND uid = ?').bind(date, row.endpoint, row.uid).run();
        }
        if (status === 404 || status === 410) {
          await env.DB.batch([
            env.DB.prepare('DELETE FROM devices WHERE endpoint = ? AND uid = ?').bind(row.endpoint, row.uid),
            env.DB.prepare('DELETE FROM schedules WHERE uid = ? AND NOT EXISTS (SELECT 1 FROM devices WHERE uid = ?)').bind(row.uid, row.uid)
          ]);
        }
      } catch {
        // Leave the device eligible for the next scheduled attempt.
      }
    }
  }
};
