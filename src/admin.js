// Owner-only usage stats: GET /admin (page) and GET /api/admin/stats (data, needs the admin key).
// The key travels in the URL fragment (#k=...) and an x-admin-key header, never in a query string.
// wrangler.toml holds only its SHA-256 (ADMIN_KEY_HASH); an ADMIN_KEY secret also works.

const DAY = 86400;
const noStore = { "cache-control": "no-store", "x-robots-tag": "noindex" };

async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authorized(req, env) {
  const key = req.headers.get("x-admin-key") || "";
  if (!key) return false;
  const want = env.ADMIN_KEY ? await sha256(env.ADMIN_KEY) : env.ADMIN_KEY_HASH;
  if (!want) return false;
  const got = await sha256(key);
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i % want.length);
  return diff === 0;
}

const utcDay = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

// Rooms made by the deploy smoke test (host "smoke", book "Smoke") are left out of every count.
const SMOKE = `SELECT r.id FROM rooms r JOIN members m ON m.room_id = r.id AND m.role = 'host'
  WHERE m.name = 'smoke' AND r.book_title = 'Smoke'`;

export async function stats(env) {
  const db = env.DB;
  const t = Math.floor(Date.now() / 1000);
  const d7 = utcDay(t - 6 * DAY), d14 = utcDay(t - 13 * DAY), d30 = utcDay(t - 29 * DAY);
  const one = (sql, ...b) => db.prepare(sql).bind(...b).first();
  const realMembers = `SELECT id FROM members WHERE room_id NOT IN (${SMOKE})`;
  const [devices, rooms, members, active, highlights, perDay] = await Promise.all([
    one(`SELECT COUNT(*) total,
        SUM(member_id IS NOT NULL) in_room,
        SUM(kosync_ts IS NOT NULL) sync_on,
        SUM(created_at >= ?) new7, SUM(created_at >= ?) new30 FROM devices`, t - 7 * DAY, t - 30 * DAY),
    one(`SELECT COUNT(*) total,
        SUM(start_ts IS NOT NULL) started,
        SUM(start_ts IS NOT NULL AND closed_ts IS NULL AND end_ts > ?) running,
        SUM(start_ts IS NOT NULL AND end_ts <= ?) finished,
        SUM(created_at >= ?) new7, SUM(created_at >= ?) new30
      FROM rooms WHERE id NOT IN (${SMOKE})`, t, t, t - 7 * DAY, t - 30 * DAY),
    one(`SELECT COUNT(*) total, SUM(role = 'guest') guests, SUM(created_at >= ?) new7, SUM(created_at >= ?) new30
      FROM members WHERE room_id NOT IN (${SMOKE})`, t - 7 * DAY, t - 30 * DAY),
    one(`SELECT COUNT(DISTINCT CASE WHEN day >= ? THEN member_id END) a7,
        COUNT(DISTINCT CASE WHEN day >= ? AND day < ? THEN member_id END) prev7,
        COUNT(DISTINCT member_id) a30, SUM(seconds) secs30
      FROM daily WHERE day >= ? AND member_id IN (${realMembers})`, d7, d14, d7, d30),
    one(`SELECT (SELECT COUNT(*) FROM shares WHERE room_id NOT IN (${SMOKE})) shared,
        (SELECT COUNT(*) FROM highlights WHERE deleted = 0) synced`),
    db.prepare(`SELECT day, COUNT(DISTINCT member_id) n FROM daily
      WHERE day >= ? AND member_id IN (${realMembers}) GROUP BY day ORDER BY day`).bind(d30).all(),
  ]);
  const byDay = new Map(perDay.results.map((r) => [r.day, r.n]));
  const days = [];
  for (let i = 29; i >= 0; i--) { const d = utcDay(t - i * DAY); days.push({ day: d, readers: byDay.get(d) || 0 }); }
  return { generated_at: t, devices, rooms, members, active, highlights, days };
}

export async function adminApi(req, env) {
  if (!(await authorized(req, env))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json", ...noStore } });
  }
  return new Response(JSON.stringify(await stats(env)), { headers: { "content-type": "application/json", ...noStore } });
}

export function adminPage() {
  return new Response(ADMIN_PAGE, { headers: { "content-type": "text/html; charset=utf-8", ...noStore, "referrer-policy": "no-referrer" } });
}

const ADMIN_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Dual Page stats</title>
<style>
:root{--ink:#1d1b18;--mute:#6b665e;--line:#d9d4ca;--bg:#f6f3ed;--card:#fff;--acc:#2f5d50}
*{box-sizing:border-box}body{margin:0;font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:520px;margin:0 auto;padding:20px 16px 60px}
h1{font-size:20px;letter-spacing:.08em;margin:0 0 4px}h2{font-size:15px;margin:0 0 10px;color:var(--mute);font-weight:600}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:0 0 14px}
.muted{color:var(--mute);font-size:14px}
input{width:100%;font:inherit;padding:10px;border:1px solid var(--line);border-radius:8px}
button{font:inherit;padding:10px 14px;border-radius:8px;border:1px solid var(--acc);background:var(--acc);color:#fff;cursor:pointer;margin-top:8px}
.hero{font-size:64px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
.delta{font-weight:600;font-size:14px;color:var(--acc)}.delta.down{color:#a3341f}.delta.same{color:var(--mute)}
svg{display:block;width:100%;height:90px;margin-top:14px}
.axis{display:flex;justify-content:space-between;font-size:12px;color:var(--mute);margin-top:4px}
.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid var(--line);font-size:15px}.row b{font-variant-numeric:tabular-nums}
.err{color:#a3341f}
</style></head><body><main>
<h1>DUAL PAGE · STATS</h1><p class="muted" id="sub">Owner only</p>
<div id="app"></div>
</main><script>
const app = document.getElementById("app");
let key = "";
try { key = new URLSearchParams(location.hash.slice(1)).get("k") || localStorage.getItem("dp_admin") || ""; } catch {}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const n = (x) => (x || 0).toLocaleString("en-US");
const row = (l, v) => '<div class="row"><span>' + esc(l) + '</span><b>' + n(v) + '</b></div>';
const md = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
function askKey(msg) {
  app.innerHTML = '<div class="card"><p>' + (msg ? '<span class="err">' + esc(msg) + '</span>' : 'Enter your admin key.') + '</p>'
    + '<input id="k" type="password" autocomplete="current-password"><button id="go">Open</button></div>';
  document.getElementById("go").onclick = () => { key = document.getElementById("k").value.trim(); load(); };
}
async function load() {
  if (!key) return askKey();
  const r = await fetch("/api/admin/stats", { headers: { "x-admin-key": key }, cache: "no-store" });
  if (r.status === 401) { try { localStorage.removeItem("dp_admin"); } catch {} return askKey("That key is not right."); }
  if (!r.ok) return askKey("Server error " + r.status);
  try { localStorage.setItem("dp_admin", key); } catch {}
  if (location.hash) history.replaceState(null, "", location.pathname);
  render(await r.json());
}
function render(s) {
  const D = s.devices, R = s.rooms, M = s.members, A = s.active, H = s.highlights;
  document.getElementById("sub").textContent = "Updated " + new Date(s.generated_at * 1000).toLocaleString() + " · test rooms from deploys are left out";
  const diff = (A.a7 || 0) - (A.prev7 || 0);
  const delta = diff > 0 ? '<div class="delta">▲ ' + n(diff) + ' more than last week</div>'
    : diff < 0 ? '<div class="delta down">▼ ' + n(-diff) + ' fewer than last week</div>'
    : '<div class="delta same">Same as last week</div>';
  const W = 300, H0 = 90, max = Math.max(1, ...s.days.map((d) => d.readers)), last = s.days.length - 1;
  const pts = s.days.map((d, i) => (i / last * W).toFixed(1) + "," + (H0 - 2 - d.readers / max * (H0 - 6)).toFixed(1));
  const chart = '<svg viewBox="0 0 ' + W + ' ' + H0 + '" preserveAspectRatio="none" role="img" aria-label="Readers per day, last 30 days">'
    + '<path d="M0,' + H0 + 'L' + pts.join("L") + 'L' + W + ',' + H0 + 'Z" fill="#a9c4b9" opacity=".5"/>'
    + '<polyline points="' + pts.join(" ") + '" fill="none" stroke="#2f5d50" stroke-width="2.5" vector-effect="non-scaling-stroke"/>'
    + s.days.map((d, i) => '<rect x="' + ((i - .5) / last * W) + '" y="0" width="' + (W / last) + '" height="' + H0 + '" fill="transparent"><title>' + md(d.day) + ': ' + d.readers + '</title></rect>').join("")
    + '</svg>';
  app.innerHTML =
    '<div class="card"><h2>Reading this week</h2><div class="hero">' + n(A.a7) + '</div>' + delta + chart
    + '<div class="axis"><span>' + md(s.days[0].day) + '</span><span>readers per day, 30 days</span><span>' + md(s.days[last].day) + '</span></div></div>'
    + '<div class="card"><h2>Everything else</h2>'
    + row("Read in the last 30 days", A.a30) + row("Hours read, 30 days", Math.round((A.secs30 || 0) / 3600))
    + row("Devices with the plugin", D.total) + row("New devices, last 7 days", D.new7) + row("Turned on highlight sharing", D.sync_on)
    + row("Rooms created", R.total) + row("Sprints started", R.started) + row("Sprints running now", R.running)
    + row("People joined", M.total) + row("Quotes shared", H.shared)
    + '</div>';
}
load();
</script></body></html>`;
