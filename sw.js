const CACHE = 'duo-trader-v28';
const NOTIFY_ASSETS_CACHE = 'duo-trader-notify-assets';
const NOTIFY_PREFS_CACHE = 'duo-trader-notify-prefs';
const PREFS_KEY = './duo-alerts-prefs.json';
const SALA_ZAP_PREFS_KEY = './duo-sala-zap-prefs.json';
const DEDUP_KEY = './duo-alerts-dedup.json';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll([
        './index.html',
        './manifest.webmanifest',
        './duo-logo.png',
        './duo-emblem.png',
        './duo-icon-512.png',
        './icon.svg'
      ]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k !== CACHE && k !== NOTIFY_ASSETS_CACHE && k !== NOTIFY_PREFS_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  try {
    const url = new URL(event.request.url);
    if (url.pathname.endsWith('/duo-signal-card.png')) {
      event.respondWith(
        caches.open(NOTIFY_ASSETS_CACHE).then((cache) =>
          cache.match('./duo-signal-card.png').then((res) => res || caches.match('./duo-logo.png'))
        )
      );
      return;
    }
  } catch (e) {}

  event.respondWith(
    fetch(event.request).then((response) => {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
      return response;
    }).catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});

async function readNotifyJson(key, fallback) {
  try {
    const cache = await caches.open(NOTIFY_PREFS_CACHE);
    const res = await cache.match(key);
    if (!res) return fallback;
    return await res.json();
  } catch (e) {
    return fallback;
  }
}

async function writeNotifyJson(key, data) {
  try {
    const cache = await caches.open(NOTIFY_PREFS_CACHE);
    await cache.put(key, new Response(JSON.stringify(data), {
      headers: { 'Content-Type': 'application/json' }
    }));
  } catch (e) {}
}

function formatBrtTimeNow() {
  try {
    return new Date().toLocaleTimeString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      minute: '2-digit'
    }) + ' (BRT)';
  } catch (e) {
    return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }
}

async function showFormattedSignalNotification(payload = {}) {
  const asset = String(payload.asset || 'XAU/USD').trim();
  const side = String(payload.side || 'COMPRA').trim().toUpperCase();
  const horario = String(payload.horario || payload.time || formatBrtTimeNow()).trim();
  const score = Number(payload.score || 0);
  const priceText = payload.priceText ? String(payload.priceText) : '';
  const isBuy = side === 'COMPRA';
  const title = payload.title || `${isBuy ? '🟢' : '🔴'} DUO TRADER • SINAL FORTE (${side})`;
  const lines = [
    `ATIVO: ${asset}`,
    `COMPRA OU VENDA: ${side}`,
    `HORÁRIO: ${horario}`
  ];
  if (score > 0 || priceText) {
    lines.push(`${score > 0 ? `Score ${score}/100` : 'Sinal Institucional'}${priceText ? ` • Ref ${priceText}` : ''}`);
  }
  const options = {
    body: lines.join('\n'),
    icon: './duo-icon-512.png',
    badge: './duo-emblem.png',
    image: payload.cardUrl || './duo-logo.png',
    tag: payload.tag || `duo-strong-${asset.replace(/[^a-z0-9]/gi, '_')}-${side}`,
    renotify: true,
    requireInteraction: true,
    vibrate: [240, 80, 240, 80, 360],
    timestamp: Date.now(),
    actions: [{ action: 'open_app', title: '📊 Abrir DUO TRADER' }],
    data: {
      url: './index.html',
      asset,
      side,
      horario,
      score
    }
  };
  return self.registration.showNotification(title, options);
}

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'DUO_SET_ALERTS_ENABLED') {
    event.waitUntil(writeNotifyJson(PREFS_KEY, {
      enabled: !!data.enabled,
      minScore: Number(data.minScore || 74),
      updatedAt: Date.now()
    }));
  } else if (data.type === 'DUO_SET_SALA_ZAP_CONFIG' && data.config) {
    event.waitUntil(writeNotifyJson(SALA_ZAP_PREFS_KEY, {
      ...data.config,
      updatedAt: Date.now()
    }));
  } else if (data.type === 'DUO_SHOW_SIGNAL_NOTIFICATION' && data.payload) {
    event.waitUntil(showFormattedSignalNotification(data.payload));
  }
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? (event.data.json ? event.data.json() : JSON.parse(event.data.text())) : {};
  } catch (e) {
    payload = { asset: 'XAU/USD', side: 'COMPRA', horario: formatBrtTimeNow() };
  }
  event.waitUntil(showFormattedSignalNotification(payload));
});

function swEma(vals, period) {
  const k = 2 / (period + 1);
  let prev = null;
  return vals.map((v) => {
    prev = prev === null ? v : v * k + prev * (1 - k);
    return prev;
  });
}

function swRsi(closes, period = 14) {
  if (closes.length <= period) return 50;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d;
    else l += -d;
  }
  let ag = g / period;
  let al = l / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

async function dispatchBackgroundSalaZap(zapCfg, sig) {
  if (!zapCfg || !zapCfg.enabled || !zapCfg.phoneDigits) return;
  const side = String(sig.side || 'COMPRA').toUpperCase();
  const isBuy = side === 'COMPRA';
  const text = [
    '⚡ *DUO TRADER • SALA ZAP* ⚡',
    '━━━━━━━━━━━━━━━━━━━━',
    `📊 *ATIVO:* ${sig.asset}`,
    `${isBuy ? '📈' : '📉'} *COMPRA OU VENDA:* ${side}`,
    `🕒 *HORÁRIO:* ${sig.horario}`,
    `🎯 *SCORE:* ${sig.score}/100`,
    `💰 *Ref/Entrada:* ${sig.priceText}`,
    '━━━━━━━━━━━━━━━━━━━━',
    '_Enviado automaticamente pela IA DUO TRADER_'
  ].join('\n');

  if (zapCfg.callMeBotKey) {
    const callUrl = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(zapCfg.phoneDigits)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(zapCfg.callMeBotKey)}`;
    try { await fetch(callUrl, { method: 'GET', mode: 'no-cors' }); } catch (e) {}
  }
  if (zapCfg.webhookUrl && /^https?:\/\//i.test(zapCfg.webhookUrl)) {
    try {
      await fetch(zapCfg.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'DUO_TRADER_SALA_ZAP',
          phone: zapCfg.phoneDigits,
          number: zapCfg.phoneDigits,
          appType: zapCfg.appType || 'common',
          message: text,
          text,
          signal: sig,
          timestamp: Date.now()
        })
      });
    } catch (e) {}
  }
}

async function runBackgroundStrongSignalScan() {
  const prefs = await readNotifyJson(PREFS_KEY, { enabled: false, minScore: 74 });
  const zapCfg = await readNotifyJson(SALA_ZAP_PREFS_KEY, { enabled: false });
  const alertsOn = !!(prefs && prefs.enabled);
  const zapOn = !!(zapCfg && zapCfg.enabled && zapCfg.phoneDigits && (zapCfg.callMeBotKey || zapCfg.webhookUrl));
  if (!alertsOn && !zapOn) return;

  const assets = [
    { asset: 'XAU/USD', product: 'PAXG-USD' },
    { asset: 'BTC/USD', product: 'BTC-USD' },
    { asset: 'ETH/USD', product: 'ETH-USD' },
    { asset: 'SOL/USD', product: 'SOL-USD' }
  ];
  const minScore = Number(prefs.minScore || 74);
  const dedup = await readNotifyJson(DEDUP_KEY, { keys: [], lastAt: 0 });
  const bucket = Math.floor(Date.now() / (15 * 60 * 1000));
  if (Date.now() - Number(dedup.lastAt || 0) < 5 * 60 * 1000) return;

  for (const cfg of assets) {
    try {
      const [r15, r60] = await Promise.all([
        fetch(`https://api.exchange.coinbase.com/products/${cfg.product}/candles?granularity=900`),
        fetch(`https://api.exchange.coinbase.com/products/${cfg.product}/candles?granularity=3600`)
      ]);
      if (!r15.ok || !r60.ok) continue;
      const d15 = (await r15.json()).slice().reverse();
      const d60 = (await r60.json()).slice().reverse();
      if (d15.length < 30 || d60.length < 30) continue;

      const c15 = d15.map((x) => Number(x[4]));
      const c60 = d60.map((x) => Number(x[4]));
      const e9_15 = swEma(c15, 9).at(-1);
      const e21_15 = swEma(c15, 21).at(-1);
      const e9_60 = swEma(c60, 9).at(-1);
      const e21_60 = swEma(c60, 21).at(-1);
      const rsi15 = swRsi(c15, 14);
      const price = c15.at(-1);

      const bull = e9_60 > e21_60 && e9_15 > e21_15 && rsi15 >= 52 && rsi15 <= 70 && price > e9_15;
      const bear = e9_60 < e21_60 && e9_15 < e21_15 && rsi15 <= 48 && rsi15 >= 30 && price < e9_15;
      if (!bull && !bear) continue;

      const side = bull ? 'COMPRA' : 'VENDA';
      const score = bull
        ? Math.min(92, Math.round(74 + (rsi15 - 50) * 0.6))
        : Math.min(92, Math.round(74 + (50 - rsi15) * 0.6));
      if (score < minScore) continue;

      const key = `${cfg.asset}|${side}|${bucket}`;
      const keys = Array.isArray(dedup.keys) ? dedup.keys : [];
      if (keys.includes(key)) continue;

      keys.push(key);
      await writeNotifyJson(DEDUP_KEY, { keys: keys.slice(-30), lastAt: Date.now() });
      const horario = formatBrtTimeNow();
      const priceText = price >= 100 ? price.toFixed(2) : price.toFixed(4);
      if (alertsOn) {
        await showFormattedSignalNotification({
          asset: cfg.asset,
          side,
          horario,
          score,
          priceText,
          tag: `duo-strong-${key}`
        });
      }
      if (zapOn) {
        await dispatchBackgroundSalaZap(zapCfg, { asset: cfg.asset, side, horario, score, priceText });
      }
      break;
    } catch (e) {}
  }
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'duo-strong-signal-scan') {
    event.waitUntil(runBackgroundStrongSignalScan());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
