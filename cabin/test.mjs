// Runs the built cabin page in headless Chrome and checks the 3D viewer's Realistic view: that the page opens
// in it (and in the plain view with ?plain), that it leaves the plain view exactly as it was, swaps snow and
// grass with the season, loads its textures once, draws without shader or console errors, that the snow depth,
// the weather and the walk view do what their controls say, that footprints land and fill in, and that its frame-rate guard waits for the page
// to settle and steps down in order on desktop and phones.
// Most checks open the page with ?plain, so they start from a page that never turned the Realistic view on.
// Usage: npm run cabin:test   (run npm run cabin:build first; uses the installed Google Chrome, or CHROME_PATH)
// Exits 1 if any check fails. Checks compare renders made in the same browser, so they don't depend on the GPU.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { assemble, devtools, PAGE_OUT, REPO, sleep, waitFor } from './lib.mjs';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The checks run against public/mountain-house, so it has to match cabin/src.
if (readFileSync(PAGE_OUT, 'utf8') !== assemble()) {
  console.error('public/mountain-house/index.html is out of date with cabin/src. Run: npm run cabin:build');
  process.exit(1);
}

// A small static server for public/, so the page can fetch its textures (a file:// page cannot).
const PUBLIC = join(REPO, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(PUBLIC, path));
  try {
    if (!file.startsWith(PUBLIC) || !statSync(file).isFile()) throw new Error();
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  } catch {
    res.writeHead(404); res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_PAGE = `http://127.0.0.1:${server.address().port}/mountain-house/`;

// Page-side helpers, put in front of every check's code.
const HELPERS = `
var v = APP.viewer, st = v.state;
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function frames(n) { for (var i = 0; i < n; i++) await new Promise(function (r) { requestAnimationFrame(r); }); }
function real() { return v.debug().real; }
// turn the Realistic view on with its frame-rate guard held off (headless Chrome animates at 30 fps)
function realOn() { v.set('real', true); real().debug().guard.on = false; }
async function textures() { for (var i = 0; i < 200; i++) { if (real() && real().debug().M.snow.normalMap) return true; await wait(100); } return false; }
function season(s, hour) { st.season = s; v.setSun(s, hour == null ? 12 : hour); }
function design(o) { APP.o = Object.assign({}, MODEL.inputs.defaults, o || {}); APP.renderAll(); }
async function shots() { var out = []; for (var name of ['se', 'nw', 'garage', 'inside', 'plan']) { v.setView(name, true); await frames(2); out.push(v.shotAt(name, 480, 300)); } return out; }
function visible() { var m = real().debug().model; return { snow: m.groundSnow.visible, roofSnow: !!m.roofSnow.parent && m.roofSnow.parent.visible, grass: m.grass.some(function (g) { return g.visible; }) }; }
function guardState() { var g = real().debug(); return { step: g.guard.step, on: g.guard.on, grass: g.grassShare, precip: g.precipShare, post: g.usePost, cap: g.ratioCap, ratio: v.debug().renderer.getPixelRatio() }; }
`;

const dir = mkdtempSync(join(tmpdir(), 'cabin-test-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check',
  '--window-size=1400,1000', '--hide-scrollbars', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []), 'about:blank',
], { stdio: 'ignore' });
chrome.on('error', (e) => { console.error(`Could not start Chrome at ${CHROME}: ${e.message}. Set CHROME_PATH.`); process.exit(1); });

const results = [], errors = [];
let dt;
try {
  const port = await waitFor('Chrome to start', () => readFileSync(join(dir, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]);
  const target = await waitFor('a page', async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'));
  dt = await devtools(target.webSocketDebuggerUrl);
  await dt.send('Runtime.enable');
  // every console error and uncaught exception, from any page load, fails the run
  dt.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)); });
  dt.on('Runtime.exceptionThrown', (p) => errors.push((p.exceptionDetails.exception?.description || p.exceptionDetails.text).slice(0, 300)));

  async function load(query = '?plain') {
    await dt.send('Page.navigate', { url: URL_PAGE + query });
    await sleep(300);
    await waitFor('the 3D viewer', async () => (await dt.send('Runtime.evaluate', { expression: '!!(window.APP && APP.viewer)', returnByValue: true })).result.value, 60000);
    await run("document.getElementById('viewer').scrollIntoView(); await frames(3);");
  }
  async function run(code) {
    const r = await dt.send('Runtime.evaluate', { expression: `(async function(){ ${HELPERS}\n${code} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function check(name, fn) {
    try {
      const problem = await fn();
      results.push({ name, ok: !problem, detail: problem });
    } catch (e) {
      results.push({ name, ok: false, detail: e.message.split('\n')[0] });
    }
  }
  const differ = (a, b, views = ['se', 'nw', 'garage', 'inside', 'plan']) => {
    const bad = views.filter((_, i) => a[i] !== b[i]);
    return bad.length ? `plain view differs in: ${bad.join(', ')}` : '';
  };
  // a round trip made in one page load must leave the plain view the same as a fresh page with the same end state
  async function roundTrip(name, fresh, trip) {
    await check(name, async () => {
      await load(); const a = await run(`${fresh}\nreturn await shots();`);
      await load(); const b = await run(`${trip}\nreturn await shots();`);
      return differ(a, b);
    });
  }

  await load();
  const gpu = await run("var g = document.createElement('canvas').getContext('webgl2'), x = g && g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : (g ? 'WebGL2' : 'no WebGL2');");
  console.log(`Rime Cabin 3D checks in headless Chrome (${gpu})`);

  await check('The page opens in the Realistic view, and in the plain view with ?plain', async () => {
    await load('');
    const on = await run(`var b = document.querySelector('[data-toggle=real]'); return { pressed: b.getAttribute('aria-pressed'), real: st.real, textures: await textures() };`);
    await load('?plain');
    const off = await run(`var b = document.querySelector('[data-toggle=real]'); return { pressed: b.getAttribute('aria-pressed'), real: st.real, built: !!real() };`);
    const p = [];
    if (on.pressed !== 'true' || on.real !== true) p.push(`opened with Realistic ${on.real ? 'on' : 'off'} and its chip ${on.pressed === 'true' ? '' : 'not '}pressed`);
    if (!on.textures) p.push('the textures never arrived');
    if (off.pressed !== 'false' || off.real !== false || off.built) p.push('?plain still turned the Realistic view on');
    return p.join('; ');
  });

  await check('Plain view unchanged after Realistic on and off', async () => {
    await load();
    const r = await run(`var a = await shots(); realOn(); await textures(); season('summer'); season('winter'); await frames(3);
      v.set('real', false); await frames(3); return { a: a, b: await shots() };`);
    return differ(r.a, r.b);
  });
  await roundTrip('Round trip: season changed while on',
    "season('summer'); await frames(3);",
    "realOn(); await textures(); season('summer'); await frames(3); v.set('real', false); await frames(3);");
  await roundTrip('Round trip: design changed while on (crawlspace, no garage)',
    "season('summer'); design({ found: 'crawl', garage: false, entry: false }); await frames(3);",
    "season('summer'); realOn(); await textures(); design({ found: 'crawl', garage: false, entry: false }); await frames(3); v.set('real', false); await frames(3);");
  await roundTrip('Round trip: lean preset and back while on',
    'await frames(3);',
    "realOn(); await textures(); APP.o = Object.assign({}, MODEL.inputs.lean); APP.renderAll(); await frames(3); design(); await frames(3); v.set('real', false); await frames(3);");
  await roundTrip('Round trip: see-through set before the textures arrive',
    "v.set('see', true); await frames(3);",
    "realOn(); v.set('see', true); await textures(); await frames(3); v.set('real', false); await frames(3);");
  await roundTrip('Round trip: part selected while on',
    "v.select('EXT-BB'); await frames(3);",
    "realOn(); await textures(); v.select('EXT-BB'); await frames(3); v.set('real', false); await frames(3);");

  await roundTrip('Round trip: snow depth, snowfall and a walk while on',
    'await frames(3);',
    "realOn(); await textures(); v.setDepth(60); v.setWeather('precip', 3); v.walk(true); await frames(6); v.set('real', false); await frames(3);");

  await check('See-through walls stay see-through when the textures arrive', async () => {
    await load();
    const r = await run(`realOn(); v.set('see', true); await textures(); await frames(2); var bad = 0, n = 0;
      v.debug().built.groups.forEach(function (g) { if (!/^(EXT-BB|WAL-ZIPR|FND-SKIRT|GAR-BB|GAR-SHEATH)$/.test(g.userData.it) || !g.visible) return;
        g.traverse(function (o) { if (!o.material || !o.material.isMeshStandardMaterial) return; n++; if (o.material.opacity !== 0.12 || !o.material.transparent) bad++; }); });
      return { bad: bad, n: n };`);
    return r.n === 0 ? 'found no see-through walls' : r.bad ? `${r.bad} of ${r.n} wall materials lost their see-through settings` : '';
  });

  await check('Season buttons swap ground snow, roof snow and grass', async () => {
    await load();
    const r = await run(`function click(sel) { document.querySelector(sel).click(); }
      click('[data-toggle=real]'); real().debug().guard.on = false; click('[data-toggle=snow]'); await frames(2); var w = visible();
      click('[data-season=summer]'); await frames(2); var s = visible();
      click('[data-season=winter]'); await frames(2); var w2 = visible();
      return { winter: w, summer: s, winterAgain: w2 };`);
    const want = { winter: { snow: true, roofSnow: true, grass: false }, summer: { snow: false, roofSnow: false, grass: true }, winterAgain: { snow: true, roofSnow: false, grass: false } };
    const bad = Object.keys(want).filter((k) => JSON.stringify(r[k]) !== JSON.stringify(want[k]));
    return bad.map((k) => `${k}: ${JSON.stringify(r[k])}, expected ${JSON.stringify(want[k])}`).join('; ');
  });

  // the weather checks pause the page's frames and feed in a tenth of a second at a time
  const FEED = `realOn(); await frames(2); var R = real(), feed = R.frame, t = 1e7, cam = v.debug().camera; R.frame = function () {}; feed(t, cam);
    R.debug().guard.step = 3; // the guard has nothing left to do, so slow frames change nothing here
    function secs(s) { for (var i = 0; i < s * 10; i++) { t += 100; feed(t, cam); } }
    function W() { return R.debug().W; }`;
  const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

  await check('Snow depth moves the ground, the roof and the walk height together', async () => {
    await load();
    const r = await run(`realOn(); await frames(2); var R = real(), m = R.debug().model, g = m.groundSnow.geometry, out = {};
      // the mesh's own vertex at x 60, z 70: one row a foot from -138, one column a foot from -156
      var k = (70 + 138) * 297 + (60 + 156), P = [g.attributes.position].concat(g.morphAttributes.position);
      out.at = [P[0].getX(k), P[0].getZ(k)];
      [['thin', 2, 0], ['ref', 16, 1], ['deep', 72, 2], ['mid', 44, -1]].forEach(function (c) {
        v.setDepth(c[1]);
        out[c[0]] = { y: R.ground(60, 70).y, mesh: c[2] < 0 ? null : P[c[2]].getY(k), ground: m.groundSnow.morphTargetInfluences.slice(), roof: m.roofSnow.morphTargetInfluences.slice(), trees: R.debug().treeSnow };
      });
      out.normals = g.morphAttributes.normal.length; out.inside = R.ground(0, 0).blocked; out.open = R.ground(60, 70).blocked;
      return out;`);
    const p = [];
    if (r.at[0] !== 60 || r.at[1] !== 70) p.push(`the vertex read is at ${r.at}, not 60, 70`);
    for (const k of ['thin', 'ref', 'deep']) if (!near(r[k].y, r[k].mesh, 0.002)) p.push(`${k}: the walk height ${r[k].y} is not the mesh's ${r[k].mesh}`);
    const want = { thin: [0, 0], ref: [1, 0], deep: [0, 1], mid: [0.5, 0.5] };
    for (const k in want) for (const part of ['ground', 'roof']) if (!r[k][part].every((x, i) => near(x, want[k][i]))) p.push(`${k}: ${part} snow blend is ${r[k][part]}`);
    if (!(r.thin.y < 0.4 && r.ref.y > 0.8 && r.ref.y < 2.2 && r.deep.y > 4 && r.deep.y < 9 && r.mid.y > r.ref.y && r.mid.y < r.deep.y)) p.push(`depths in the open: ${[r.thin.y, r.ref.y, r.mid.y, r.deep.y].map((x) => x.toFixed(2))} ft`);
    if (!(r.thin.trees < r.ref.trees) || r.ref.trees !== 1) p.push(`tree snow ${r.thin.trees}, ${r.ref.trees}`);
    if (r.normals !== 2) p.push('the snow has no blended normals');
    if (!r.inside || r.open) p.push(`blocked inside the house: ${r.inside}, in the open: ${r.open}`);
    return p.join('; ');
  });

  await check('Snow builds up at the rate it falls, in winter only, and stops at 6 ft', async () => {
    await load();
    const r = await run(`${FEED} var out = {};
      v.setDepth(10); v.setWeather('precip', 1, 3600); secs(2); out.oneInch = W().depth;      // an inch a second at this speed
      v.setDepth(10); v.setWeather('precip', 3, 3600); secs(2); out.threeInch = W().depth;
      v.setDepth(10); v.setWeather('precip', 3, 1); secs(2); out.realTime = W().depth;
      v.setWeather('clear', 3, 3600); secs(2); out.clear = W().depth;
      season('summer'); v.setWeather('precip', 3, 3600); secs(2); out.summer = W().depth;
      season('winter'); v.setDepth(71); secs(2); out.cap = W().depth; out.state = st.depth; out.slider = document.getElementById('depth').value; out.read = document.getElementById('depth-out').textContent;
      R.frame = feed; return out;`);
    const p = [];
    if (!near(r.oneInch, 12)) p.push(`1 in/hr for 2 hours left ${r.oneInch} in, expected 12`);
    if (!near(r.threeInch, 16)) p.push(`3 in/hr for 2 hours left ${r.threeInch} in, expected 16`);
    if (!near(r.realTime, 10 + 3 * 2 / 3600, 0.0002)) p.push(`in real time, 2 seconds at 3 in/hr left ${r.realTime} in`);
    if (r.clear !== r.realTime) p.push('it built up under a clear sky');
    if (r.summer !== r.clear) p.push('it built up in summer');
    if (r.cap !== 72 || r.state !== 72 || r.slider !== '72' || r.read !== '72 in') p.push(`at the cap: depth ${r.cap}, state ${r.state}, slider ${r.slider}, readout ${r.read}`);
    return p.join('; ');
  });

  await check('Weather: overcast dims the sun, snow falls in winter and rain in summer, and clear puts it all back', async () => {
    await load();
    const r = await run(`${FEED} var d = R.debug(), sun = v.debug().scene.children.filter(function (o) { return o.isDirectionalLight; })[0];
      function now() { return { cover: W().cover, fall: W().fall, sun: sun.intensity, on: d.precip.visible, flakes: d.flakes[0].visible, drops: d.drops[0].visible, count: d.flakes[0].geometry.drawRange.count, fog: v.debug().scene.fog.far }; }
      var out = { clear: now() };
      v.setWeather('overcast'); secs(6); out.overcast = now();
      v.setWeather('precip', 0.75); secs(6); out.light = now();
      v.setWeather('precip', 3); secs(6); out.heavy = now();
      season('summer'); secs(1); out.rain = now();
      season('winter'); v.setWeather('clear'); secs(6); out.again = now();
      R.frame = feed; return out;`);
    const p = [], c = r.clear;
    if (c.cover !== 0 || c.on || c.fog !== 11000) p.push(`clear: ${JSON.stringify(c)}`);
    if (r.overcast.cover !== 1 || r.overcast.on || !(r.overcast.sun < c.sun * 0.1)) p.push(`overcast: ${JSON.stringify(r.overcast)}`);
    if (!r.light.on || !r.light.flakes || r.light.drops || r.light.fall !== 0.25) p.push(`light snow: ${JSON.stringify(r.light)}`);
    if (!(r.heavy.count > r.light.count * 2) || !(r.heavy.fog < r.light.fog) || !(r.heavy.fog < 2000)) p.push(`heavy snow: ${JSON.stringify(r.heavy)}, light: ${JSON.stringify(r.light)}`);
    if (!r.rain.on || r.rain.flakes || !r.rain.drops) p.push(`summer: ${JSON.stringify(r.rain)}`);
    if (['cover', 'fall', 'sun', 'on', 'fog'].some((k) => r.again[k] !== c[k])) p.push(`clear again: ${JSON.stringify(r.again)}, at first: ${JSON.stringify(c)}`);
    return p.join('; ');
  });

  await check('Weather controls: snowing loads the roof, summer turns it to rain, and the card hides with the plain view', async () => {
    await load();
    const r = await run(`function click(sel) { document.querySelector(sel).click(); } function el(id) { return document.getElementById(id); }
      var out = { hiddenPlain: el('wxcard').hidden }; click('[data-toggle=real]'); real().debug().guard.on = false; out.hiddenReal = el('wxcard').hidden;
      el('depth').value = 50; el('depth').dispatchEvent(new Event('input')); out.deepRoof = st.snow; click('[data-toggle=snow]');
      out.before = { rate: el('rate').disabled, lapse: document.querySelector('[data-lapse]').disabled };
      click('[data-wx=precip]'); el('rate').value = 2.5; el('rate').dispatchEvent(new Event('input')); click('[data-lapse="60"]');
      out.snowing = { wx: st.wx, rate: st.rate, lapse: st.lapse, roof: st.snow, read: el('rate-out').textContent, label: el('wx-precip').textContent, rateOff: el('rate').disabled };
      el('depth').value = 30; el('depth').dispatchEvent(new Event('input')); out.depth = { st: st.depth, real: real().debug().W.depth, read: el('depth-out').textContent };
      click('[data-season=summer]'); out.summer = { label: el('wx-precip').textContent, read: el('rate-out').textContent, depthOff: el('depth').disabled, roof: st.snow };
      click('[data-season=winter]'); out.winter = { roof: st.snow, pressed: document.querySelector('[data-wx=precip]').getAttribute('aria-pressed') };
      return out;`);
    const want = { hiddenPlain: true, hiddenReal: false, deepRoof: true, before: { rate: true, lapse: true },
      snowing: { wx: 'precip', rate: 2.5, lapse: 60, roof: true, read: '2.5 in/hr', label: 'Snowing', rateOff: false }, depth: { st: 30, real: 30, read: '30 in' },
      summer: { label: 'Rain', read: 'Heavy', depthOff: true, roof: false }, winter: { roof: true, pressed: 'true' } };
    return Object.keys(want).filter((k) => JSON.stringify(r[k]) !== JSON.stringify(want[k])).map((k) => `${k}: ${JSON.stringify(r[k])}, expected ${JSON.stringify(want[k])}`).join('; ');
  });

  await check('Walk view: eye height on the snow, keys move, walls stop, and a view chip hands the camera back', async () => {
    await load();
    const r = await run(`function key(type, code) { document.dispatchEvent(new KeyboardEvent(type, { code: code, bubbles: true })); }
      realOn(); await frames(3); v.setDepth(40); var cam = v.debug().camera, R = real(), out = {};
      document.querySelector('[data-walk]').click(); await frames(4);
      out.on = { walking: v.walking(), chip: document.querySelector('[data-walk]').getAttribute('aria-pressed'), pad: document.getElementById('walkpad').hidden, fov: cam.fov };
      var g = R.ground(cam.position.x, cam.position.z); out.eye = cam.position.y - (g.y - 0.85 * g.sink); out.sink = g.sink; out.snow = g.y; out.startBlocked = g.blocked;
      var d0 = Math.hypot(cam.position.x, cam.position.z); key('keydown', 'KeyW'); await wait(1000); key('keyup', 'KeyW'); await frames(2);
      out.walked = d0 - Math.hypot(cam.position.x, cam.position.z);
      // keep walking at the cabin: the wall stops it
      key('keydown', 'KeyW'); key('keydown', 'ShiftLeft'); await wait(6000); key('keyup', 'KeyW'); key('keyup', 'ShiftLeft'); await frames(2);
      out.stopped = { blocked: R.ground(cam.position.x, cam.position.z).blocked, inHouse: Math.abs(cam.position.x) < 16 && Math.abs(cam.position.z) < 12 };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frames(2);
      out.off = { walking: v.walking(), chip: document.querySelector('[data-walk]').getAttribute('aria-pressed'), pad: document.getElementById('walkpad').hidden, outside: document.querySelector('[data-view=se]').getAttribute('aria-pressed') };
      v.setView('se', true); await frames(3); out.back = cam.position.toArray().map(Math.round).join(',') + ' fov ' + cam.fov;
      v.walk(true); v.set('real', false); out.plain = v.walking();
      return out;`);
    const p = [];
    if (JSON.stringify(r.on) !== JSON.stringify({ walking: true, chip: 'true', pad: false, fov: 62 })) p.push(`on: ${JSON.stringify(r.on)}`);
    if (!near(r.eye, 5.5, 0.05) || !(r.snow > 1.5) || r.startBlocked) p.push(`eye ${r.eye} ft above the boots in snow ${r.snow} ft deep, start blocked: ${r.startBlocked}`);
    if (!(r.sink > 0.2 && r.sink < 0.6)) p.push(`boots sink ${r.sink} ft into 40 in of settled snow`);
    if (!(r.walked > 2 && r.walked < 6.5)) p.push(`a second of walking covered ${r.walked} ft, expected about 4.6`);
    if (r.stopped.blocked || r.stopped.inHouse) p.push(`walked through the wall: ${JSON.stringify(r.stopped)}`);
    if (JSON.stringify(r.off) !== JSON.stringify({ walking: false, chip: 'false', pad: true, outside: 'true' })) p.push(`after Esc: ${JSON.stringify(r.off)}`);
    if (!/ fov 40$/.test(r.back)) p.push(`the Outside view came back as ${r.back}`);
    if (r.plain) p.push('still walking in the plain view');
    return p.join('; ');
  });

  await check('Footprints: a foot every stride, left and right in turn, toes the way you face, none on gravel or in summer', async () => {
    await load();
    const r = await run(`function key(type, code) { document.dispatchEvent(new KeyboardEvent(type, { code: code, bubbles: true })); }
      realOn(); await frames(3); var R = real(), cam = v.debug().camera, out = {};
      function prints() { var f = R.debug().foot, a = f.a, l = []; for (var i = 0; i < f.n; i++) l.push({ x: a.aFoot.getX(i), z: a.aFoot.getY(i), yaw: a.aFoot.getZ(i), side: a.aFoot.getW(i), sink: a.aS.getX(i) }); return l; }
      v.walk(true); await frames(3); out.standing = prints().length;
      var p0 = cam.position.clone(); key('keydown', 'KeyW'); await wait(2500); key('keyup', 'KeyW'); await frames(3);
      out.walked = Math.hypot(cam.position.x - p0.x, cam.position.z - p0.z); out.camYaw = cam.rotation.y; out.list = prints();
      // plowed gravel: the first open point near the house with nothing to sink into
      var gravel = null; for (var x = -60; x < 60 && !gravel; x += 1) for (var z = -40; z < 40 && !gravel; z += 1) { var g = R.ground(x, z); if (!g.blocked && g.sink === 0) gravel = [x, z]; }
      out.gravel = gravel ? R.foot(gravel[0], gravel[1], 0, 1, false) : 'none found'; out.wall = R.foot(0, 0, 0, 1, false);
      season('summer'); out.summer = R.foot(p0.x, p0.z, 0, 1, false); out.summerShown = R.debug().foot.mesh.visible;
      season('winter'); out.winterShown = R.debug().foot.mesh.visible;
      return out;`);
    const p = [], l = r.list, ang = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    if (r.standing !== 2) p.push(`${r.standing} prints standing at the start, expected a pair`);
    const strides = Math.floor(r.walked / 2.4);
    if (!(l.length >= 2 + strides && l.length <= 2 + strides + 2)) p.push(`${l.length} prints after ${r.walked.toFixed(1)} ft`);
    if (l.some((f, i) => i && f.side === l[i - 1].side)) p.push(`feet do not alternate: ${l.map((f) => f.side).join(' ')}`);
    for (let i = 3; i < l.length - 2; i++) { const d = Math.hypot(l[i].x - l[i - 1].x, l[i].z - l[i - 1].z); if (!(d > 2.2 && d < 2.8)) p.push(`stride ${i}: ${d.toFixed(2)} ft`); }
    if (l.some((f) => Math.abs(ang(f.yaw - (r.camYaw + Math.PI - f.side * 0.12))) > 0.01)) p.push('toes do not point the way the walker faces');
    if (l.some((f) => !(f.sink > 2 && f.sink < 5))) p.push(`sinks in 16 in of settled snow: ${l.map((f) => f.sink.toFixed(1)).join(' ')}`);
    if (r.gravel !== false || r.wall !== false || r.summer !== false) p.push(`a print on gravel: ${r.gravel}, in a wall: ${r.wall}, in summer: ${r.summer}`);
    if (r.summerShown || !r.winterShown) p.push(`prints shown in summer: ${r.summerShown}, in winter: ${r.winterShown}`);
    return p.join('; ');
  });

  await check('Snow builds up on the plowed drive while it snows, and Plow it clears it, prints and all', async () => {
    await load();
    const r = await run(`${FEED}
      var x = null, z, out = {};
      function bare(a, b) { var g = R.ground(a, b); return !g.blocked && g.sink === 0; }
      for (var a = -100; a < 0 && x === null; a += 1) for (var b = -40; b < 40 && x === null; b += 1) if ([[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].every(function (o) { return bare(a + o[0], b + o[1]); })) { x = a; z = b; }
      if (x === null) return 'no plowed gravel found';
      var y0 = R.ground(x, z).y, f0 = W().fallen;
      v.setWeather('precip', 3, 360); secs(20);
      out.fell = W().fallen - f0; out.drive = W().drive; out.told = st.drive; out.rise = R.ground(x, z).y - y0; out.sink = R.ground(x, z).sink;
      out.print = R.foot(x, z, 0, 1, false); var i = R.debug().foot.n - 1, A = R.debug().foot.a; out.onDrive = A.aD.getW(i);
      v.setWeather('clear'); v.plow();
      out.after = { drive: W().drive, told: st.drive, rise: R.ground(x, z).y - y0, sink: A.aS.getX(i) };
      v.setWeather('precip', 3, 360); secs(10); out.again = A.aS.getX(i); out.uPlow = R.debug().foot.U.uPlow.value;
      season('summer'); out.summer = R.debug().foot.U.uPlow.value; season('winter');
      return out;`);
    if (typeof r === 'string') return r;
    const p = [];
    if (!(r.fell > 4) || Math.abs(r.drive - r.fell) > 0.01) p.push(`${r.drive.toFixed(2)} in on the drive after ${r.fell.toFixed(2)} in fell`);
    if (r.told !== Math.round(r.drive)) p.push(`the card says ${r.told} in, the drive has ${r.drive.toFixed(1)}`);
    if (Math.abs(r.rise - r.drive / 12) > 0.01) p.push(`the walker stands ${(r.rise * 12).toFixed(2)} in higher on ${r.drive.toFixed(2)} in`);
    if (!(r.sink > 0.2)) p.push(`a boot sinks ${(r.sink * 12).toFixed(1)} in into the drive's new snow`);
    if (r.print !== true || r.onDrive !== 1) p.push(`a print on the drive's snow: ${r.print}, on the drive: ${r.onDrive}`);
    const a = r.after;
    if (a.drive !== 0 || a.told !== 0 || Math.abs(a.rise) > 0.001 || a.sink !== 0) p.push(`after plowing: ${JSON.stringify(a)}`);
    if (r.again !== 0 || !(r.uPlow > 0.1)) p.push(`snow after the plow: the old print's sink ${r.again}, ${(r.uPlow * 12).toFixed(1)} in back on the drive`);
    if (r.summer !== 0) p.push(`the drive keeps ${r.summer} ft of snow in summer`);
    return p.join('; ');
  });

  await check('Footprints fill in as the snow falls, and fresh powder takes a boot deeper', async () => {
    await load();
    // how much the print changes the picture of it, seen from 3 ft straight above: the mean change of a pixel (0 to 255)
    // over a square about 1 ft across, drawn with and without the prints. A slumped print can be lighter or darker.
    const r = await run(`${FEED}
      var D = v.debug(), gl = D.renderer.getContext(), x = 40, z = 30, out = {};
      function seen() {
        var c = D.camera.clone(), y = R.ground(x, z).y, sz = new THREE.Vector2(), m = R.debug().foot.mesh; D.renderer.getDrawingBufferSize(sz);
        c.fov = 62; c.aspect = sz.x / sz.y; c.updateProjectionMatrix(); c.up.set(0, 0, -1); c.position.set(x, y + 3, z); c.lookAt(x, y, z); c.updateMatrixWorld();
        var k = Math.round(sz.y / 4);
        function grab() { D.renderer.render(D.scene, c); var px = new Uint8Array(4 * k * k); gl.readPixels(Math.round((sz.x - k) / 2), Math.round((sz.y - k) / 2), k, k, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; }
        var a = grab(); m.visible = false; var b = grab(), d = 0; m.visible = true;
        for (var i = 0; i < k * k; i++) for (var j = 0; j < 3; j++) d += Math.abs(a[i * 4 + j] - b[i * 4 + j]);
        return +(d / (3 * k * k)).toFixed(2);
      }
      out.made = R.foot(x, z, 0, 1, false); var a = R.debug().foot.a; out.sink = a.aS.getX(0); out.fresh = seen();
      v.setWeather('precip', 3, 3600); var f0 = W().fallen;
      secs(0.4); out.f1 = W().fallen - f0; out.soft = seen();
      secs(1.6); out.f2 = W().fallen - f0; out.filled = seen();
      out.deep = R.foot(x + 6, z, 0, -1, false) && a.aS.getX(1);
      var f3 = W().fallen; v.setDepth(W().depth + 10); out.slider = W().fallen - f3;
      return out;`);
    const p = [];
    if (!r.made || !(r.sink > 2 && r.sink < 5)) p.push(`print made: ${r.made}, ${r.sink} in deep`);
    if (!(r.fresh > 4)) p.push(`a fresh print changes the picture by ${r.fresh} levels`);
    if (!near(r.f1, 1.2, 0.01) || !near(r.f2, 6, 0.01)) p.push(`snow fallen ${r.f1}, ${r.f2} in, expected 1.2 and 6`);
    if (!(r.soft < r.fresh && r.soft > 0.4)) p.push(`after 1.2 in of new snow it changes ${r.soft} levels (fresh ${r.fresh})`);
    if (!(r.filled < 0.1)) p.push(`after 6 in it still changes ${r.filled} levels`);
    if (!(r.deep > r.sink + 4)) p.push(`a boot goes ${r.deep} in into 6 in of fresh snow, against ${r.sink} before`);
    if (!near(r.slider, 10, 0.01)) p.push(`adding 10 in with the slider counted ${r.slider} in as fallen`);
    return p.join('; ');
  });

  await check('Textures load once and are applied, however often Realistic is toggled', async () => {
    await load();
    // counted where three.js starts each image load, since the browser's memory cache hides repeat requests
    const r = await run(`var calls = [], load = THREE.ImageLoader.prototype.load;
      THREE.ImageLoader.prototype.load = function (url) { if (/assets\\/textures\\//.test(url)) calls.push(url); return load.apply(this, arguments); };
      // toggled while the first load is still under way, then again after it has finished
      realOn(); for (var i = 0; i < 4; i++) { v.set('real', false); realOn(); } var ok = await textures();
      for (i = 0; i < 2; i++) { v.set('real', false); realOn(); } await wait(500);
      THREE.ImageLoader.prototype.load = load;
      return { applied: ok, loads: calls.length, unique: calls.filter(function (f, i) { return calls.indexOf(f) === i; }).length };`);
    const want = readdirSync(join(REPO, 'public/mountain-house/assets/textures')).filter((f) => f.endsWith('.webp')).length;
    if (!r.applied) return 'the textures never arrived';
    return r.loads !== r.unique ? `${r.loads} texture loads for ${r.unique} files` : r.unique !== want ? `expected ${want} texture files, got ${r.unique}` : '';
  });

  await check('No shader or console errors through the viewer controls', async () => {
    await load();
    const before = errors.length;
    const r = await run(`realOn(); await textures();
      v.setExplode(0.6); await frames(2); v.setExplode(0); ['x', 'z', 'y'].forEach(function (a) { v.setCut(a, 10); }); await frames(2); v.setCut(null, 0);
      v.set('see', true); await frames(2); v.set('see', false); v.select('EXT-BB'); await frames(2); v.select(null);
      for (var h = 6; h <= 18; h += 3) { season('summer', h); await frames(1); } season('winter', 17.5); await frames(2); season('winter', 12);
      ['se', 'nw', 'inside', 'plan', 'garage', 'N', 'E'].forEach(function (name) { v.setView(name, true); }); await frames(2);
      design({ found: 'crawl', garage: false, entry: false, cover: false }); await frames(2); design(); await frames(2);
      v.flyby(); await wait(800); v.stopFlyby(); v.set('real', false); await frames(2); realOn(); await frames(2);
      v.setWeather('precip', 3); v.setDepth(72); await frames(4); v.walk(true); await frames(3); season('summer'); await frames(4);
      v.setWeather('overcast'); await frames(2); v.setView('se', true); season('winter'); v.setWeather('clear'); v.setDepth(2); await frames(2); v.setDepth(16);
      return v.debug().renderer.info.programs.filter(function (p) { return p.diagnostics && !p.diagnostics.runnable; }).map(function (p) { return p.name; });`);
    const logged = errors.slice(before);
    return [r.length ? `shader programs that failed to compile: ${r.join(', ')}` : '', logged.length ? `console errors: ${logged[0]}` : ''].filter(Boolean).join('; ');
  });

  // the guard: page frames are paused, and frames of a chosen length are fed in by hand
  const guardRun = `v.set('real', true); var r = real(), feed = r.frame, t = 1e7; r.frame = function () {};
    function frames60(n, ms) { for (var i = 0; i < n; i++) { t += ms; feed(t, v.debug().camera); } }
    await textures(); // the guard starts watching once they are in
    var out = {}; frames60(120, 1000 / 60); out.at60 = guardState();
    v.set('real', false); v.set('real', true); frames60(120, 20); out.at50 = guardState();
    v.set('real', false); v.set('real', true); frames60(90, 33.3); out.slow1 = guardState(); frames60(65, 33.3); out.slow2 = guardState();
    frames60(65, 33.3); out.slow3 = guardState(); frames60(65, 33.3); out.slow4 = guardState();
    v.set('real', false); out.off = guardState(); r.frame = feed; return out;`;
  function guardProblems(g, steps) {
    const p = [];
    if (g.at60.step !== 0 || g.at60.on) p.push(`at 60 fps it stepped down (${JSON.stringify(g.at60)})`);
    if (g.at50.step !== 0) p.push('at 50 fps it stepped down');
    steps.forEach((ok, i) => { const s = g['slow' + (i + 1)]; if (!ok(s)) p.push(`step ${i + 1} wrong: ${JSON.stringify(s)}`); });
    if (g.slow4.on || g.slow4.step !== 3) p.push('it did not stop after its last step');
    return p.join('; ');
  }
  await check('Frame-rate guard waits for the textures, or 6 s if they never come', async () => {
    await load();
    const g = await run(`var load = THREE.ImageLoader.prototype.load; THREE.ImageLoader.prototype.load = function () { return new Image(); }; // they never arrive
      v.set('real', true); var r = real(), feed = r.frame, t = 1e7; r.frame = function () {};
      function slow(n) { for (var i = 0; i < n; i++) { t += 40; feed(t, v.debug().camera); } }
      slow(200); var before = guardState(); await wait(6500); slow(90); var after = guardState();
      THREE.ImageLoader.prototype.load = load; r.frame = feed; return { before: before, after: after };`);
    if (g.before.step !== 0 || !g.before.on) return `it stepped down before the textures came: ${JSON.stringify(g.before)}`;
    if (g.after.step !== 1) return `it never started after 6 s: ${JSON.stringify(g.after)}`;
    return '';
  });

  await check('Frame-rate guard watches again when snow starts to fall', async () => {
    await load();
    const g = await run(`v.set('real', true); var r = real(), feed = r.frame, t = 1e7; r.frame = function () {};
      function fed(n, ms) { for (var i = 0; i < n; i++) { t += ms; feed(t, v.debug().camera); } }
      await textures(); fed(120, 1000 / 60); var out = { settled: guardState() };
      v.setWeather('overcast'); out.overcast = guardState().on; v.setWeather('precip', 3); out.snowing = guardState().on;
      fed(100, 33.3); out.slow = guardState(); r.frame = feed; return out;`);
    const p = [];
    if (g.settled.on || g.settled.step !== 0) p.push(`it had not settled at 60 fps: ${JSON.stringify(g.settled)}`);
    if (g.overcast || !g.snowing) p.push(`watching under overcast: ${g.overcast}, once it snows: ${g.snowing}`);
    if (g.slow.step !== 1 || g.slow.precip !== 0.5) p.push(`slow frames in snow: ${JSON.stringify(g.slow)}`);
    return p.join('; ');
  });

  await check('Frame-rate guard on desktop: half the grass, 1.5x pixels, then no post pass', async () => {
    await load();
    const g = await run(guardRun);
    return guardProblems(g, [(s) => s.step === 1 && s.grass === 0.5 && s.precip === 0.5 && s.post, (s) => s.step === 2 && s.cap === 1.5 && s.post, (s) => s.step === 3 && !s.post]);
  });

  await check('Phone version: 1.5x pixels, plain pixels back when off, guard steps', async () => {
    await dt.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await dt.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
      await load();
      const r = await run(`var plain = v.debug().renderer.getPixelRatio(); realOn(); var on = v.debug().renderer.getPixelRatio(), low = real().low; v.set('real', false);
        return { plain: plain, on: on, off: v.debug().renderer.getPixelRatio(), low: low };`);
      const p = [];
      if (!r.low) p.push('the phone version was not chosen');
      if (r.on !== 1.5) p.push(`pixel ratio with Realistic on is ${r.on}, expected 1.5`);
      if (r.off !== r.plain) p.push(`pixel ratio after turning off is ${r.off}, expected ${r.plain}`);
      const g = await run(guardRun);
      const gp = guardProblems(g, [(s) => s.step === 1 && s.grass === 0.5, (s) => s.step === 2 && s.ratio === 1, (s) => s.step === 3 && s.grass === 0.25]);
      if (gp) p.push(gp);
      // the phone's footprint shader (fewer steps, no shading from the walls) compiles and draws
      const f = await run(`realOn(); await frames(2); var R = real(); v.setDepth(16); var made = R.foot(40, 30, 0, 1, false); await frames(4);
        return { made: made, max: R.debug().foot.a.aFoot.count, bad: v.debug().renderer.info.programs.filter(function (q) { return q.diagnostics && !q.diagnostics.runnable; }).length };`);
      if (!f.made || f.max !== 400 || f.bad) p.push(`phone footprints: ${JSON.stringify(f)}`);
      return p.join('; ');
    } finally {
      await dt.send('Emulation.clearDeviceMetricsOverride');
      await dt.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
  });

  await check('No console errors or exceptions during the whole run', async () => (errors.length ? `${errors.length}, first: ${errors[0]}` : ''));
} finally {
  dt?.close();
  chrome.kill();
  await new Promise((r) => (chrome.exitCode !== null ? r() : chrome.once('exit', r)));
  server.close();
  rmSync(dir, { recursive: true, force: true });
}

results.forEach((r) => console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.detail}`}`));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
if (failed) process.exit(1);
