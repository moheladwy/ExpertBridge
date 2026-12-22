// Paired, interleaved guest measurements: legacy Vite (4132) vs client-v2 Next (4130), same isolated API and data.
// Mobile profile: 390x844 @3x, 4x CPU slowdown, Lighthouse "slow 4G" (150 ms RTT, 1.6 Mbps down, 750 kbps up), cold cache.
import fs from "node:fs";
import { chromium } from "playwright";
const N = Number(process.env.RUNS || 7);
const apps = new Map([['vite', 'http://localhost:4132'], ['next', 'http://localhost:4130']]);
const allRoutes = [
  ['landing', '/'],
  ['feed', '/home'],
  ['post', '/posts/424dc474-4537-4064-95d8-798dc2c80575'],
  ['jobs', '/jobs'],
  ['job', '/job/078c3d35-88a2-49bf-b010-75d4c07c464b'],
  ['profile', '/profile/25200000-0000-4000-8000-000000000001'],
  ['search', '/search/u?query=worker'],
];
const routes = process.env.ROUTES ? allRoutes.filter(([n]) => process.env.ROUTES.split(',').includes(n)) : allRoutes;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

const measure = async (browser, base, path) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
  return sample(ctx, base, path).finally(() => ctx.close().catch(() => undefined));
};
async function sample(ctx, base, path) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const types = new Map(); let js = 0, total = 0; const failed = []; const errors = [];
  cdp.on('Network.responseReceived', (e) => types.set(e.requestId, [e.type, e.response.status, e.response.url]));
  cdp.on('Network.loadingFinished', (e) => { const t = types.get(e.requestId); total += e.encodedDataLength; if (t && t[0] === 'Script') js += e.encodedDataLength; if (t && t[1] >= 400) failed.push(t[1] + ' ' + new URL(t[2]).pathname.replace(/[0-9a-f-]{36}/g, ':id')); });
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 120)); });
  await page.addInitScript(() => {
    window.__m = { lcp: 0, cls: 0, long: [] };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  });
  const t0 = Date.now();
  const res = await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // Some legacy pages keep loading media for minutes on slow 4G; record that instead of aborting.
  let loadTimedOut = false;
  await page.waitForLoadState('load', { timeout: 60000 }).catch(() => { loadTimedOut = true; });
  if (loadTimedOut) errors.push('load event did not fire within 60 s after DOMContentLoaded');
  // Meaningful content: a visible top-level heading or article title.
  let content = null;
  try { await page.locator('main h1, h1, article h2, article h3').first().waitFor({ state: 'visible', timeout: 45000 }); content = Date.now() - t0; } catch {}
  await page.waitForTimeout(4000);
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const tbt = window.__m.long.filter(([s]) => fcp === null || s >= fcp).reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
    return { ttfb: nav.responseStart, fcp, lcp: window.__m.lcp, cls: window.__m.cls, tbt };
  });
  return { status: res.status(), ...m, content, jsKB: js / 1024, totalKB: total / 1024, failed, errors };
}

(async () => {
  const browser = await chromium.launch();
  const raw = [];
  try {
    for (let i = 0; i < N; i++)
      for (const [name, path] of routes)
        for (const app of i % 2 ? ['next', 'vite'] : ['vite', 'next']) {
          let r;
          try {
            r = await measure(browser, apps.get(app), path);
          } catch (e) {
            // A page that never reaches DOMContentLoaded is a failed sample, not a crashed run.
            r = { status: 0, ttfb: null, fcp: null, lcp: null, cls: null, tbt: null, content: null, jsKB: null, totalKB: null, failed: [], errors: ['navigation failed: ' + String(e.message).split('\n')[0].slice(0, 80)] };
          }
          raw.push({ run: i, route: name, app, ...r });
          fs.writeFileSync((process.env.OUT || 'perf') + '-raw.json', JSON.stringify(raw, null, 1));
        }
  } finally { await browser.close(); }
  fs.writeFileSync(process.env.OUT ? process.env.OUT + '-raw.json' : 'perf-raw.json', JSON.stringify(raw, null, 1));
  const keys = ['ttfb', 'fcp', 'lcp', 'content', 'tbt', 'cls', 'jsKB', 'totalKB'];
  const rows = [];
  for (const [name] of routes) {
    const row = { route: name };
    for (const app of ['vite', 'next']) {
      const rs = raw.filter((r) => r.route === name && r.app === app);
      const metrics = rs.map((r) => new Map(Object.entries(r)));
      for (const k of keys) row[app + '.' + k] = median(metrics.map((r) => r.get(k)).filter((v) => v !== null));
      row[app + '.status'] = [...new Set(rs.map((r) => r.status))].join('/');
      row[app + '.errors'] = [...new Set(rs.flatMap((r) => [...r.errors, ...r.failed]))];
    }
    rows.push(row);
  }
  fs.writeFileSync(process.env.OUT ? process.env.OUT + '-summary.json' : 'perf-summary.json', JSON.stringify({ runs: N, profile: 'mobile 390x844@3, CPU 4x, 150ms/1.6Mbps/750kbps, cold', rows }, null, 1));
  for (const r of rows)
    console.log(r.route.padEnd(8), ['lcp', 'content', 'tbt', 'cls', 'jsKB', 'ttfb'].map((k) => `${k} ${fmt(r['vite.' + k])}→${fmt(r['next.' + k])}`).join(' | '),
      '| errs', r['vite.errors'].length, '→', r['next.errors'].length);
})();
function fmt(v) { return v === null || v === undefined ? '-' : v < 1 ? v.toFixed(3) : Math.round(v); }
