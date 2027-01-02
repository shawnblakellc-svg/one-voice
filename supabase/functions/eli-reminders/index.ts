// Eli's free weekday reminders for the Vineyard app: app alerts (web push) and email (Brevo free plan).
// Members sign up in the app. Nothing goes out until Pastor Shawn turns it on:
//   eli_reminder_settings.enabled = false by default. Test sends go only to the one sign-up asked for.
// The member list lives here, not in the Vineyard database, so reminders keep working if that database is paused.
import webpush from "npm:web-push@3.6.7";

const SB = Deno.env.get("SUPABASE_URL")!;
const SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BREVO = Deno.env.get("BREVO_API_KEY") ?? "";
const APP = Deno.env.get("ELI_APP_URL") ?? "https://vineyard-belle-glade.lovable.app";
const SELF = `${SB}/functions/v1/eli-reminders`;
const LOVABLE = /^https:\/\/[a-z0-9-]+\.(lovable\.app|lovableproject\.com)$/;

// Sabbath schedule, January to March 2027, from the church's schedule sheet (same as the app's Church schedule page).
const SABBATHS: [string, string][] = [
  ["2027-01-02", "Speaker: Sister Carlene"], ["2027-01-09", "Deacon Rose"], ["2027-01-16", "Speaker: Deacon Morrison"],
  ["2027-01-23", "Study Sabbath"], ["2027-01-30", "Speaker: Deacon Hutchinson"], ["2027-02-06", "Speaker: Pastor Shawn"],
  ["2027-02-13", "Speaker: Deacon Rose"], ["2027-02-20", "Study Sabbath"], ["2027-02-27", "Black History Program"],
  ["2027-03-06", "Women's month. Speaker: Sister Bernice (Miami)"], ["2027-03-13", ""],
];

type Sub = { token: string; name: string; email: string | null; want_email: boolean; email_confirmed: boolean; confirm_sent_at: string | null; push: webpush.PushSubscription | null; want_push: boolean; active: boolean; last_sent_on: string | null };
type Settings = { enabled: boolean; from_email: string | null; from_name: string; vapid_public: string; vapid_private: string; cron_key: string };

const db = (path: string, init: RequestInit = {}) =>
  fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) } });
async function settings(): Promise<Settings> { return (await (await db("eli_reminder_settings?id=eq.1")).json())[0]; }
async function patchSub(token: string, body: Record<string, unknown>) { await db(`eli_reminder_subs?token=eq.${token}`, { method: "PATCH", body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }) }); }

function cors(origin: string | null) {
  const ok = origin && (LOVABLE.test(origin) || origin === "https://shawnblakellc-svg.github.io") ? origin : APP;
  return { "Access-Control-Allow-Origin": ok, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "content-type, x-eli-key", Vary: "Origin" };
}
const json = (b: unknown, s: number, h: Record<string, string>) => new Response(JSON.stringify(b), { status: s, headers: { ...h, "Content-Type": "application/json" } });
const page = (title: string, text: string) => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.4rem">${title}</h1><p>${text}</p><p><a href="${APP}">Open the Vineyard app</a></p>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const validEmail = (e: string) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(e);

function todayET(now = new Date()) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now); }
function weekdayET(now = new Date()) { return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now); }
function niceDate(d: string) { return new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }); }

/** The weekday message: today's Bible in a year reading, this week's Sabbath, and Eli's question. */
async function message(today: string) {
  const lines: string[] = [];
  try {
    const plan = await (await fetch(`${APP}/plan.json`)).json();
    const d = plan.days.find((x: { date: string }) => x.date === today);
    if (d) lines.push(`Today's Bible in a year: Day ${d.day}, ${d.first.ref} with ${d.second.ref}.`);
  } catch { /* the reading line is left out if the plan can't load */ }
  const t = Date.parse(today + "T00:00:00Z");
  const sab = SABBATHS.find(([d]) => Date.parse(d + "T00:00:00Z") >= t);
  if (sab && Date.parse(sab[0] + "T00:00:00Z") - t <= 6 * 86400000) lines.push(`This Sabbath, ${niceDate(sab[0])} at 11 AM${sab[1] ? `: ${sab[1]}` : ""}.`);
  lines.push("Is there anything you need help with? Tell us in the app.");
  return { title: "Good morning from Eli", lines };
}

async function sendEmail(s: Settings, to: string, name: string, subject: string, html: string, text: string) {
  if (!BREVO || !s.from_email) return false;
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST", headers: { "api-key": BREVO, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: s.from_name, email: s.from_email }, to: [{ email: to, name }], subject, htmlContent: html, textContent: text }),
  });
  return r.ok;
}
async function sendConfirm(s: Settings, sub: Sub) {
  if (!sub.email) return false;
  const link = `${SELF}?confirm=${sub.token}`;
  const ok = await sendEmail(s, sub.email, sub.name, "Please confirm Eli's weekday reminders",
    `<p>Hi ${esc(sub.name)},</p><p>You asked for Eli's weekday reminders from the Vineyard app. Tap to confirm:</p><p><a href="${link}">Yes, send me the reminders</a></p><p>If you didn't ask for this, you can ignore this email.</p>`,
    `Hi ${sub.name},\n\nYou asked for Eli's weekday reminders from the Vineyard app. Confirm here: ${link}\n\nIf you didn't ask for this, you can ignore this email.`);
  if (ok) await patchSub(sub.token, { confirm_sent_at: new Date().toISOString() });
  return ok;
}

async function sendOne(s: Settings, sub: Sub, msg: { title: string; lines: string[] }) {
  const out = { push: false, email: false };
  if (sub.want_push && sub.push) {
    try {
      webpush.setVapidDetails(APP, s.vapid_public, s.vapid_private);
      await webpush.sendNotification(sub.push, JSON.stringify({ title: msg.title, body: msg.lines.join(" "), url: APP }));
      out.push = true;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await patchSub(sub.token, { push: null, want_push: false }); // the phone turned alerts off
    }
  }
  if (sub.want_email && sub.email && sub.email_confirmed) {
    const stop = `${SELF}?stop=${sub.token}`;
    out.email = await sendEmail(s, sub.email, sub.name, msg.title,
      `<p>Hi ${esc(sub.name)},</p>${msg.lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${APP}">Open the Vineyard app</a></p><p style="color:#666;font-size:13px">You get this because you asked for Eli's reminders in the Vineyard app. <a href="${stop}">Stop these reminders</a></p>`,
      `Hi ${sub.name},\n\n${msg.lines.join("\n")}\n\nOpen the Vineyard app: ${APP}\n\nStop these reminders: ${stop}`);
  }
  return out;
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("Origin"));
  if (req.method === "OPTIONS") return new Response(null, { headers: h });
  const url = new URL(req.url);

  // Links inside the emails
  const confirm = url.searchParams.get("confirm"), stop = url.searchParams.get("stop");
  if (req.method === "GET" && confirm && /^[0-9a-f-]{36}$/.test(confirm)) {
    await patchSub(confirm, { email_confirmed: true });
    return page("You're all set", "Eli will send you a short reminder on weekday mornings. Every email has a link to stop them.");
  }
  if (req.method === "GET" && stop && /^[0-9a-f-]{36}$/.test(stop)) {
    await patchSub(stop, { active: false, want_email: false, want_push: false, push: null });
    return page("Reminders stopped", "You won't get Eli's reminders any more. You can turn them back on in the app.");
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405, h);

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "bad request" }, 400, h); }
  const s = await settings();

  if (b.action === "key") return json({ vapid_public: s.vapid_public, enabled: s.enabled }, 200, h);

  if (b.action === "subscribe") {
    const name = String(b.name ?? "").trim().slice(0, 80);
    const email = String(b.email ?? "").trim().toLowerCase().slice(0, 254);
    const wantEmail = !!b.wantEmail && !!email, wantPush = !!b.wantPush && !!b.push;
    if (!name) return json({ error: "Please add your name." }, 400, h);
    if (wantEmail && !validEmail(email)) return json({ error: "Please check your email address." }, 400, h);
    if (!wantEmail && !wantPush) return json({ error: "Pick email, app alerts or both." }, 400, h);
    const token = typeof b.token === "string" && /^[0-9a-f-]{36}$/.test(b.token) ? b.token : null;
    const row: Record<string, unknown> = { name, email: wantEmail ? email : null, want_email: wantEmail, want_push: wantPush, push: wantPush ? b.push : null, active: true, updated_at: new Date().toISOString() };
    let sub: Sub | undefined;
    if (token) {
      const old: Sub | undefined = (await (await db(`eli_reminder_subs?token=eq.${token}`)).json())[0];
      if (old) { if (old.email !== row.email) row.email_confirmed = false; sub = (await (await db(`eli_reminder_subs?token=eq.${token}`, { method: "PATCH", body: JSON.stringify(row) })).json())[0]; }
    }
    if (!sub) sub = (await (await db("eli_reminder_subs", { method: "POST", body: JSON.stringify(row) })).json())[0];
    if (!sub) return json({ error: "Couldn't save just now. Please try again." }, 500, h);
    let confirmSent = false;
    if (s.enabled && sub.want_email && !sub.email_confirmed) confirmSent = await sendConfirm(s, sub); // only once reminders are turned on
    return json({ token: sub.token, emailConfirmed: sub.email_confirmed, confirmSent, enabled: s.enabled }, 200, h);
  }

  if (b.action === "unsubscribe" && typeof b.token === "string" && /^[0-9a-f-]{36}$/.test(b.token)) {
    await patchSub(b.token, { active: false, want_email: false, want_push: false, push: null });
    return json({ ok: true }, 200, h);
  }

  // Everything below is for the daily job and for tests, and needs the church's own key.
  if (req.headers.get("x-eli-key") !== s.cron_key) return json({ error: "not allowed" }, 403, h);

  if (b.action === "status") {
    const subs: Sub[] = await (await db("eli_reminder_subs?active=eq.true&select=want_email,email_confirmed,want_push,push")).json();
    return json({ enabled: s.enabled, email_ready: !!(BREVO && s.from_email), signups: subs.length, app_alerts: subs.filter((x) => x.want_push && x.push).length, emails_confirmed: subs.filter((x) => x.want_email && x.email_confirmed).length, emails_waiting: subs.filter((x) => x.want_email && !x.email_confirmed).length }, 200, h);
  }

  const today = todayET(), msg = await message(today);
  if (b.action === "preview") return json({ today, ...msg }, 200, h);

  if (b.action === "test" && typeof b.token === "string") {
    const sub: Sub | undefined = (await (await db(`eli_reminder_subs?token=eq.${b.token}`)).json())[0];
    if (!sub) return json({ error: "no such sign-up" }, 404, h);
    const testSub = { ...sub, email_confirmed: true };
    return json(await sendOne(s, testSub, { ...msg, title: "Test: " + msg.title }), 200, h);
  }

  if (b.action === "send") {
    if (!s.enabled) return json({ sent: 0, reason: "off" }, 200, h);
    if (["Sat", "Sun"].includes(weekdayET())) return json({ sent: 0, reason: "weekend" }, 200, h);
    const subs: Sub[] = await (await db(`eli_reminder_subs?active=eq.true&or=(last_sent_on.is.null,last_sent_on.lt.${today})`)).json();
    let push = 0, email = 0, confirms = 0;
    for (const sub of subs) {
      if (sub.want_email && !sub.email_confirmed && !sub.confirm_sent_at && (await sendConfirm(s, sub))) confirms++;
      const r = await sendOne(s, sub, msg);
      if (r.push) push++;
      if (r.email) email++;
      await patchSub(sub.token, { last_sent_on: today });
    }
    return json({ today, push, email, confirms }, 200, h);
  }
  return json({ error: "unknown action" }, 400, h);
});
