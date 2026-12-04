// Sends varied demo events to a running instance: BASE_URL=... APP_KEY=A-SH-... npx tsx scripts/seed.ts
const BASE = process.env.BASE_URL ?? 'http://localhost:8787';
const KEY = process.env.APP_KEY!;
const oses = [['iOS', '17.1', 'iPhone15,2'], ['iOS', '16.6', 'iPhone13,1'], ['Android', '14', 'Pixel 8'], ['macOS', '14.2', 'MacBookPro18,3'], ['Windows', '11', '']];
const events = ['app_launched', 'screen_view', 'purchase', 'share', 'settings_opened'];
for (let u = 0; u < 60; u++) {
  const [osName, osVersion, deviceModel] = oses[Math.floor(Math.random() * oses.length)]!;
  const sessionId = String(Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 3600 * 12)) + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  const start = Date.now() - Math.floor(Math.random() * 20 * 3600_000);
  const n = 1 + Math.floor(Math.random() * 8);
  const body = Array.from({ length: n }, (_, i) => ({
    timestamp: new Date(start + i * 20_000).toISOString(),
    sessionId,
    eventName: events[Math.floor(Math.random() * events.length)],
    systemProps: { osName, osVersion, deviceModel, locale: 'en-US', appVersion: Math.random() > 0.3 ? '2.1.0' : '2.0.4', sdkVersion: 'seed@1', isDebug: false },
    props: { screen: ['home', 'cart', 'profile'][Math.floor(Math.random() * 3)], amount: Math.round(Math.random() * 100) / 4 },
  }));
  await fetch(`${BASE}/api/v0/events`, { method: 'POST', headers: { 'App-Key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
console.log('seeded');
