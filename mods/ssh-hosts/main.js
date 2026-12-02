// SSH Hosts: a host manager that lives in its own tab.
// One list: the hosts you used last on top, then every group as a section that folds.
// Right: the selected host (connect, split, browse files, copy, edit), the host form, or Import / Export.
// A press selects a row, a double press or Enter connects, Shift+Enter splits, F browses its files
// over SFTP (the sftp mod) in a tab, Shift+F in a split.
// Hosts live in <appHome>/data/ssh-hosts.json.
//
// Speed. The rows are plain elements built in render(), which runs only after cx.notify() and
// live-data changes. A virtual list's row renderer runs inside layout passes instead, and it
// cannot hold per-row handlers. Everything a row shows is worked out once per change of the
// hosts, the search, the folds or the display mode (model()), so a render only builds elements.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { run, hc, exec, window, terminals, focused, shared, setShared, theme, settings, appHome, home, readTextFile, writeTextFile, notify, nextCommand, pickFolder } from "herdr";
import { fromLiteTerm, mergeHosts, toLiteTerm } from "./liteterm.js";

const ICON = (n) => `mods/ssh-hosts/${n}.svg`;
const CLEAR = "#00000000";
const RECENT_MAX = 4; // cards in the Recent strip
const ROW_MAX = 400; // rows built at once; a search finds the rest
const FIELDS = [
  ["label", "Label", "prod-api"],
  ["host", "Address", "203.0.113.10 or example.com"],
  ["user", "Username", "root"],
  ["password", "Password", "Typed for you when ssh asks"],
  ["port", "Port", "22"],
  ["group", "Group", "Production"],
  ["identity", "Key file", "~/.ssh/id_ed25519"],
];
const AUTHS = [
  ["default", "Default", "ssh uses your agent, ~/.ssh keys or ~/.ssh/config, and asks for a password if it needs one."],
  ["password", "Password", "Saved as plain text in data/ssh-hosts.json and typed once when ssh asks for it."],
  ["key", "Key file", "Passed to ssh with -i."],
];

// Named hosts from ~/.ssh/config (no wildcard patterns).
function parseConfig(text) {
  const out = [];
  let cur = null;
  for (const raw of (text ?? "").split("\n")) {
    const m = raw.trim().match(/^([^\s#=]+)\s*=?\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "host") {
      const name = value.split(/\s+/).find((h) => h && !/[*?!]/.test(h));
      cur = name ? { label: name, alias: name, host: "", user: "", port: "", identity: "", group: "ssh config" } : null;
      if (cur) out.push(cur);
    } else if (key === "match") cur = null;
    else if (cur && key === "hostname") cur.host = value;
    else if (cur && key === "user") cur.user = value;
    else if (cur && key === "port") cur.port = value;
    else if (cur && key === "identityfile") cur.identity = value;
  }
  return out;
}

function sshArgv(h) {
  if (h.alias) return ["ssh", h.alias];
  const argv = ["ssh"];
  if (h.port && h.port !== "22") argv.push("-p", String(h.port));
  if (h.identity) argv.push("-i", h.identity.replace(/^~/, home()));
  argv.push(h.user ? `${h.user}@${h.host}` : h.host);
  return argv;
}
const shellLine = (argv) => argv.map((a) => (/^[\w@%+=:,./~-]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, "\\$1")}"`)).join(" ");

const target = (h) => (h.alias && !h.host ? h.alias : `${h.user ? h.user + "@" : ""}${h.host}${h.port && h.port !== "22" ? ":" + h.port : ""}`);
const authOf = (h) => (h.identity ? "key" : h.password ? "password" : "default");
const expand = (p) => String(p ?? "").trim().replace(/^~(?=$|[\\/])/, home());
const groupOf = (h) => h.group || "Ungrouped";
// Natural, case-blind order: "web-2" before "web-10".
const sortKey = (s) => String(s ?? "").toLowerCase().replace(/\d+/g, (d) => d.padStart(10, "0"));

// Two letters for the avatar. A bare address gets none: the avatar shows a server instead of "12".
function initials(text) {
  const s = String(text ?? "").trim();
  if (!s || /^[\d.:[\]]+$/.test(s)) return null;
  const parts = s.split(/[\s._\-:@/]+/).filter(Boolean);
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function ago(ms, short) {
  if (!ms) return short ? "" : "Never";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return short ? "now" : "Just now";
  const [n, unit] = s < 3600 ? [Math.floor(s / 60), "m"] : s < 86400 ? [Math.floor(s / 3600), "h"] : [Math.floor(s / 86400), "d"];
  if (short) return n > 99 && unit === "d" ? `${Math.floor(n / 30)}mo` : `${n}${unit}`;
  return `${n}${unit} ago`;
}

function hash(text) {
  let x = 0;
  for (const ch of String(text ?? "")) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x;
}

// Dummy names are chosen from the host's place in the list, never from its real text.
const DUMMY_LABELS = ["web-01", "db-primary", "api-edge", "cache-01", "worker-02", "mail-01", "git-01", "monitor", "bastion", "files-01", "staging-app", "backup-01", "queue-01", "search-01", "edge-01", "metrics"];
const DUMMY_USERS = ["deploy", "ubuntu", "app", "svc", "admin"];
const DUMMY_GROUPS = ["Production", "Staging", "Internal", "Lab", "Shared"];
const PRIVACY_MODES = ["normal", "blur", "dummy"];
const MASKED_FIELDS = ["label", "host", "user", "group", "identity"];

function dummyPick(list, index) {
  const base = list[index % list.length];
  const lap = Math.floor(index / list.length);
  return lap ? `${base}-${lap + 1}` : base;
}
const dummyLabel = (index) => dummyPick(DUMMY_LABELS, index);
const dummyUser = (index) => DUMMY_USERS[index % DUMMY_USERS.length];
const dummyAddress = (index) => `10.${(index % 8) + 1}.${(index % 16) + 1}.${(index % 200) + 10}`;

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

// A typed or pasted name: example.com, or https://example.com:443/path.
function domainOf(raw) {
  let s = String(raw ?? "").trim().toLowerCase();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(s)) return null;
  if (IPV4.test(s)) return null;
  return s;
}

function parseAddresses(text) {
  const ips = new Set();
  const v4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
  const v6 = /\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi;
  const body = String(text ?? "");
  for (const m of body.matchAll(v4)) ips.add(m[0]);
  for (const m of body.matchAll(v6)) ips.add(m[0].toLowerCase());
  return [...ips];
}

// One address per line. Windows uses the system resolver; elsewhere, nslookup after the "Name:" line
// so the resolver's own address is not treated as the answer.
async function resolveName(name) {
  try {
    if (window()?.platform === "windows") {
      const script = `foreach ($t in 'A','AAAA') { Resolve-DnsName -Name '${name}' -Type $t -ErrorAction SilentlyContinue | ForEach-Object { $_.IPAddress } }`;
      const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
      return parseAddresses(r.stdout);
    }
    const r = await exec("nslookup", [name]);
    const text = `${r.stdout}\n${r.stderr}`;
    const at = text.search(/^Name:/im);
    return at < 0 ? [] : parseAddresses(text.slice(at).replace(/^Name:.*$/im, ""));
  } catch {
    return null;
  }
}

// Our own data file ({ hosts: [...] }) can be imported too, not only LiteTerm's.
function ownHosts(text) {
  try {
    const d = JSON.parse(text);
    if (Array.isArray(d?.hosts) && d.hosts.length && d.hosts.every((h) => h && (h.host || h.alias))) return d.hosts.map((h) => ({ ...h }));
  } catch {}
  return null;
}

function store(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function keep(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

export default class SshHosts extends View {
  init(_props, cx) {
    this.hosts = [];
    this.rev = 0; // goes up on every change to this.hosts; model() rebuilds on it
    this.cache = null;
    this.raw = null; // file text as last read, for writeTextFile's check
    this.loaded = false;
    this.query = "";
    this.selected = null; // index into this.hosts
    this.panel = null; // null (details) | "form" | "transfer"
    this.size = null;
    this.undo = null; // { entry, index, id }
    this.copied = null; // index whose command was just copied
    this.error = "";
    this.focusedField = null;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    let folded = [];
    try { folded = JSON.parse(store("folded", "[]")); } catch {}
    this.folded = new Set(Array.isArray(folded) ? folded : []);
    this.foldRev = 0;

    // Import / Export
    this.busy = false;
    this.note = "";
    this.noteError = false;
    this.overwrite = null; // path the next Export may replace
    this.pathInput = this.field({ placeholder: "C:\\Users\\you\\Downloads\\liteterm-hosts.json", value: [home(), "Downloads", "liteterm-hosts.json"].join(this.sep()) }, "path", cx);
    this.pathInput.on("change", (_e, cx) => { this.overwrite = null; cx.notify(); });
    this.pathInput.on("submit", (_e, cx) => this.importFile(this.pathInput.value(), cx));

    // DNS: a typed domain also finds saved hosts on the same server.
    this.dns = new Map(); // hostname -> addresses
    this.dnsPending = new Map();
    this.lookup = null; // { name, status: wait|loading|done|error, ips }
    this.lookupGen = 0;
    this.lookupWait = 0;

    this.search = this.field({ placeholder: "Search by name, address, user or group" }, "search", cx);
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      this.scheduleLookup(cx);
      if (this.query.trim()) {
        const first = this.model().rows[0];
        if (first !== undefined) { this.selected = first; this.scroll.scroll_to_item(0); }
      }
      cx.notify();
    });
    this.search.on("submit", (e, cx) => {
      const m = this.model();
      const i = this.current(m) ?? m.rows[0];
      if (i !== undefined && i !== null) this.connect(this.hosts[i], e?.shift ? "split" : "tab", cx);
    });

    // Host form
    this.editing = null; // index being edited, or null for a new host
    this.values = {};
    this.auth = "default";
    this.showPassword = false;
    this.errors = {};
    this.inputs = {};
    const hidden = this.viewMode() !== "normal";
    for (const [key, , ph] of FIELDS) {
      const s = this.field({ placeholder: ph }, key, cx);
      if (key === "password" || (hidden && MASKED_FIELDS.includes(key))) s.set_masked(true);
      s.on("change", (_e, cx) => { this.values[key] = s.value(); if (this.errors[key]) delete this.errors[key]; cx.notify(); });
      s.on("submit", (_e, cx) => this.save(cx));
      this.inputs[key] = s;
    }

    this.pending = []; // ssh terminals waiting for their password prompt
    cx.timer.every(500, (cx) => this.tick(cx));
    cx.timer.every(60000, (cx) => cx.notify()); // "3m ago" labels

    cx.spawn(async (cx) => {
      this.raw = await readTextFile(this.file()).catch(() => null);
      try { this.hosts = this.raw ? JSON.parse(this.raw).hosts ?? [] : []; } catch { this.hosts = []; }
      this.loaded = true;
      this.changed();
      cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.search.focus();
        cx.notify();
      }
    });
    cx.timer.after(120, () => this.search.focus());
  }

  field(options, name, _cx) {
    const s = InputState.new(options);
    s.on("focus", (_e, cx) => { this.focusedField = name; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focusedField === name) this.focusedField = null; cx.notify(); });
    return s;
  }

  file() { return `${appHome()}/data/ssh-hosts.json`; }
  sep() { return window()?.platform === "windows" ? "\\" : "/"; }
  changed() { this.rev += 1; }

  async persist() {
    const text = JSON.stringify({ hosts: this.hosts }, null, 2);
    try {
      await writeTextFile(this.file(), text, this.raw);
      this.raw = text;
      this.error = "";
    } catch (e) {
      this.error = `Couldn't save: ${e}`;
    }
  }

  saveLater(cx) {
    cx.spawn(async (cx) => { await this.persist(); cx.notify(); });
  }

  // ---- privacy ----

  // Display mode: normal, blur, or dummy. Shared across copies and kept between runs.
  // Older installs stored `true` for blur.
  viewMode() {
    const v = shared("ssh-hosts.privacy");
    if (v === true || v === "blur") return "blur";
    if (v === "dummy") return "dummy";
    return "normal";
  }

  cyclePrivacy() {
    const next = PRIVACY_MODES[(PRIVACY_MODES.indexOf(this.viewMode()) + 1) % PRIVACY_MODES.length];
    setShared("ssh-hosts.privacy", next === "normal" ? false : next);
    const hidden = next !== "normal";
    for (const key of MASKED_FIELDS) this.inputs[key].set_masked(hidden);
  }

  sessionName(h) {
    const mode = this.viewMode();
    if (mode === "blur") return "ssh session";
    if (mode === "dummy") return dummyLabel(Math.max(0, this.hosts.indexOf(h)));
    return h.label || target(h);
  }

  // ---- data ----

  groupColor(t, name) {
    const palette = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi1, t.ansi12, t.ansi13, t.ansi14, t.ansi10].filter(Boolean);
    return palette.length ? palette[hash(name || "Ungrouped") % palette.length] : t.accent;
  }

  // Everything the list shows, worked out once per change. Cached on a key, so a render that
  // follows a click, a key or a live-data change reuses it.
  model(t = theme(), mode = this.viewMode()) {
    const look = this.lookup;
    const key = [this.rev, mode, this.query, look ? `${look.name}:${look.status}:${look.ips.join(",")}` : "", this.foldRev,
      Math.floor(Date.now() / 60000), t.ansi4, t.ansi1, t.accent].join("|");
    if (this.cache?.key === key) return this.cache;

    const hosts = this.hosts;
    const groupNames = [];
    for (const h of hosts) if (!groupNames.includes(groupOf(h))) groupNames.push(groupOf(h));
    const shownGroup = (g) => (mode === "dummy" ? dummyPick(DUMMY_GROUPS, Math.max(0, groupNames.indexOf(g))) : g);

    const view = hosts.map((h, i) => {
      const g = groupOf(h);
      const s = mode === "dummy"
        ? { label: dummyLabel(i), target: `${dummyUser(i)}@${dummyAddress(i)}`, host: dummyAddress(i), user: dummyUser(i), identity: h.identity ? "~/.ssh/id_ed25519" : "" }
        : { label: h.label || target(h), target: target(h), host: h.host || h.alias || "", user: h.user || "", identity: h.identity || "" };
      return {
        ...s,
        port: h.port || "22",
        group: shownGroup(g),
        hidden: mode === "blur",
        mark: mode === "blur" ? null : initials(s.label),
        color: this.groupColor(t, g),
        tint: this.groupColor(t, g) + "24",
        auth: authOf(h),
        ago: ago(h.lastUsed, true),
        agoLong: ago(h.lastUsed, false),
        sort: sortKey(h.label || target(h)),
      };
    });

    const tokens = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const searching = tokens.length > 0;
    const name = domainOf(this.query);
    const found = name && look?.name === name && look.status === "done" ? new Set(look.ips) : null;
    const via = new Map();
    const match = [];
    hosts.forEach((h, i) => {
      if (found && this.sharesAddress(h, found)) {
        match.push(i);
        if ((h.host || "").trim().toLowerCase() !== name) via.set(i, `${name} is on this server`);
        return;
      }
      if (!searching) { match.push(i); return; }
      const hay = [h.label, h.host, h.user, h.group, h.alias, h.port].map((v) => String(v ?? "").toLowerCase()).join(" ");
      if (tokens.every((tok) => hay.includes(tok))) match.push(i);
    });

    // Sections: groups A to Z, Ungrouped last; hosts A to Z inside each.
    const byGroup = new Map();
    for (const i of match) {
      const g = groupOf(hosts[i]);
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g).push(i);
    }
    const sections = [...byGroup.entries()]
      .map(([g, list]) => ({
        key: g,
        name: shownGroup(g),
        color: this.groupColor(t, g),
        hosts: list.sort((a, b) => (view[a].sort < view[b].sort ? -1 : view[a].sort > view[b].sort ? 1 : a - b)),
        folded: !searching && this.folded.has(g),
      }))
      .sort((a, b) => (a.key === "Ungrouped") - (b.key === "Ungrouped") || (sortKey(a.key) < sortKey(b.key) ? -1 : 1));

    const recent = searching || hosts.length < 6 ? [] : hosts
      .map((h, i) => [h.lastUsed ?? 0, i])
      .filter(([at]) => at > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, RECENT_MAX)
      .map(([, i]) => i);

    // The scroll area's children, in order. A row's place here is what scroll_to_item takes.
    const order = [];
    const rows = [];
    const childOf = new Map();
    let cut = 0;
    if (recent.length) order.push({ kind: "recent" });
    sections.forEach((s, n) => {
      order.push({ kind: "head", s, first: n === 0 && !recent.length });
      if (s.folded) return;
      for (const i of s.hosts) {
        if (rows.length >= ROW_MAX) { cut += 1; continue; }
        childOf.set(i, order.length);
        order.push({ kind: "row", i });
        rows.push(i);
      }
    });
    if (cut) order.push({ kind: "more", n: cut });

    this.cache = { key, mode, view, via, match: new Set(match), sections, recent, order, rows, childOf, searching, name };
    return this.cache;
  }

  // The selected host, while the search still shows it.
  current(m) {
    return this.selected !== null && m.match.has(this.selected) ? this.selected : null;
  }

  sharesAddress(h, ips) {
    const addr = (h.host || "").trim().toLowerCase();
    if (!addr) return false;
    if (ips.has(addr)) return true;
    const known = this.dns.get(addr);
    return Array.isArray(known) && known.some((ip) => ips.has(ip));
  }

  // Wait until typing pauses, then resolve the domain and any saved hostnames.
  scheduleLookup(cx) {
    const name = domainOf(this.query);
    this.lookupWait += 1;
    const wait = this.lookupWait;
    if (!name) { this.lookup = null; this.lookupGen += 1; return; }
    this.lookup = { name, status: "wait", ips: this.dns.get(name) ?? [] };
    cx.timer.after(350, (cx) => {
      if (wait !== this.lookupWait) return;
      this.resolveQuery(name, cx);
    });
  }

  addresses(name) {
    if (this.dns.has(name)) return Promise.resolve(this.dns.get(name));
    if (this.dnsPending.has(name)) return this.dnsPending.get(name);
    const pending = resolveName(name).then((ips) => {
      this.dnsPending.delete(name);
      if (ips) this.dns.set(name, ips);
      return ips;
    });
    this.dnsPending.set(name, pending);
    return pending;
  }

  resolveQuery(name, cx) {
    const gen = ++this.lookupGen;
    this.lookup = { name, status: "loading", ips: this.dns.get(name) ?? [] };
    cx.notify();
    cx.spawn(async (cx) => {
      const ips = await this.addresses(name);
      const names = [...new Set(this.hosts.map((h) => (h.host || "").trim().toLowerCase())
        .filter((n) => n && n !== name && !IPV4.test(n) && !n.includes(":")))];
      for (let i = 0; i < names.length; i += 4) {
        await Promise.all(names.slice(i, i + 4).map((n) => this.addresses(n)));
        if (gen !== this.lookupGen) return;
      }
      if (gen !== this.lookupGen) return;
      this.lookup = { name, status: ips ? "done" : "error", ips: ips ?? [] };
      cx.notify();
    });
  }

  clearSearch() {
    this.search.set_value("");
    this.query = "";
    this.lookup = null;
    this.lookupGen += 1;
  }

  // ---- actions ----

  connect(h, place, cx) {
    if (!h) return;
    h.lastUsed = Date.now();
    this.changed();
    this.saveLater(cx);
    const argv = sshArgv(h);
    const known = h.password ? new Set(terminals().map((t) => t.address)) : null;
    const before = focused()?.terminal ?? null;
    if (place === "split") run("pane.split", { direction: "right", argv });
    else run("tab.new", { name: this.sessionName(h), argv });
    // A saved password: find the terminal ssh started (the new, focused one) and type the
    // password once when ssh asks for it. The first host-key question is left to the person.
    if (h.password) this.pending.push({ known, before, address: null, password: h.password, started: Date.now(), busy: false });
    cx.notify();
  }

  // The host's files in the sftp mod. The props are saved with the layout, so the password stays
  // out of them: the sftp tab reads it from data/ssh-hosts.json when it connects.
  files(h, place, cx) {
    if (!h) return;
    h.lastUsed = Date.now();
    this.changed();
    this.saveLater(cx);
    const props = { host: { label: h.label ?? "", host: h.host ?? "", user: h.user ?? "", port: h.port ?? "", identity: h.identity ?? "", alias: h.alias ?? "", group: h.group ?? "" } };
    if (place === "split") run("pane.split", { direction: "right", mod: "sftp", props });
    else run("tab.new", { name: `${this.sessionName(h)} · Files`, mod: "sftp", props });
    cx.notify();
  }

  tick(cx) {
    if (!this.pending.length) return;
    // Once only, ever: a wrong password is retyped by hand. A finished entry must never be read
    // again: right after the password goes in, the screen still ends in "password:" until ssh
    // prints its banner, and a second read would type the password into the remote shell.
    this.pending = this.pending.filter((p) => !p.dead);
    for (const p of this.pending) {
      if (p.busy || p.dead) continue;
      if (Date.now() - p.started > 120000) { p.dead = true; continue; }
      if (!p.address) {
        const f = focused()?.terminal;
        if (f && f !== p.before && !p.known.has(f)) p.address = f;
        else continue;
      }
      p.busy = true;
      cx.spawn(async () => {
        try {
          const r = await hc(["read", p.address]);
          if (p.dead) return;
          if (r.code !== 0) { p.dead = true; return; }
          const lines = r.stdout.split("\n").map((l) => l.trimEnd()).filter(Boolean);
          const last = lines[lines.length - 1] ?? "";
          if (/password[^\n]*:\s*$/i.test(last) && !/passphrase/i.test(last)) {
            p.dead = true; // before the send, so no other read can get here
            await hc(["send", "--force", "--", p.address, p.password]);
          }
        } catch { p.dead = true; } finally { p.busy = false; }
      });
    }
  }

  copyCommand(i, cx) {
    const h = this.hosts[i];
    if (!h) return;
    cx.write_to_clipboard(shellLine(sshArgv(h)));
    this.copied = i;
    cx.timer.after(1600, (cx) => { if (this.copied === i) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // A press on a row: select at once (on the press, not the release), connect on the second.
  press(i, e, cx) {
    if ((e?.click_count ?? 1) >= 2) { this.connect(this.hosts[i], e?.modifiers?.shift ? "split" : "tab", cx); return; }
    this.selected = i;
    if (this.panel === "form") this.panel = null;
    this.handle.focus();
    cx.notify();
  }

  reveal(i) {
    const at = this.model().childOf.get(i);
    if (at !== undefined) this.scroll.scroll_to_item(at);
  }

  move(delta, cx) {
    const rows = this.model().rows;
    if (!rows.length) return;
    const at = rows.indexOf(this.selected);
    const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + delta));
    this.selected = rows[next];
    this.reveal(this.selected);
    cx.notify();
  }

  toggleFold(g, cx) {
    if (this.folded.has(g)) this.folded.delete(g);
    else this.folded.add(g);
    this.foldRev += 1;
    keep("folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  foldAll(fold, cx) {
    this.folded = fold ? new Set(this.hosts.map(groupOf)) : new Set();
    this.foldRev += 1;
    keep("folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  edit(index, cx, preset, focusKey) {
    this.panel = "form";
    this.editing = index;
    this.errors = {};
    this.error = "";
    this.showPassword = false;
    this.inputs.password.set_masked(true);
    const h = preset ?? (index === null ? { group: "" } : this.hosts[index]);
    for (const [key] of FIELDS) {
      this.values[key] = h[key] ?? "";
      this.inputs[key].set_value(h[key] ?? "");
    }
    this.auth = authOf(h);
    cx.notify();
    cx.timer.after(80, () => this.inputs[focusKey ?? (index === null ? "host" : "label")].focus());
  }

  duplicate(i, cx) {
    const h = this.hosts[i];
    if (!h) return;
    this.edit(null, cx, { ...h, host: h.host || h.alias, label: `${h.label || target(h)} copy` }, "label");
  }

  // The domain is not saved. Open the form with its name and address filled in.
  addResolved(ip, cx) {
    const name = domainOf(this.query) ?? "";
    this.edit(null, cx, { label: name, host: ip, port: "22", group: "" }, "user");
  }

  closePanel(cx) {
    this.panel = null;
    this.errors = {};
    this.error = "";
    cx.notify();
    cx.timer.after(30, () => this.handle.focus());
  }

  save(cx) {
    const v = this.values;
    const old = this.editing !== null ? this.hosts[this.editing] : null;
    const alias = old?.alias;
    const errors = {};
    if (!v.host?.trim() && !alias) errors.host = "Enter an address or hostname.";
    if (v.port?.trim() && !(/^\d{1,5}$/.test(v.port.trim()) && Number(v.port) > 0 && Number(v.port) < 65536)) errors.port = "Port must be a number from 1 to 65535.";
    if (this.auth === "key" && !v.identity?.trim()) errors.identity = "Enter the path to a private key.";
    if (this.auth === "password" && !v.password) errors.password = "Enter the password, or pick Default.";
    this.errors = errors;
    if (Object.keys(errors).length) {
      cx.notify();
      const first = ["host", "port", "password", "identity"].find((k) => errors[k]);
      if (first) this.inputs[first].focus();
      return;
    }
    // Keep what the form doesn't show (os, lastUsed, alias).
    const entry = old ? { ...old } : {};
    for (const [key] of FIELDS) entry[key] = key === "password" ? (v[key] ?? "") : (v[key] ?? "").trim();
    if (this.auth !== "password") delete entry.password;
    if (this.auth !== "key") entry.identity = "";
    if (this.auth === "default") delete entry.authMethod;
    else entry.authMethod = this.auth;
    if (!entry.password) delete entry.password;
    if (alias) entry.alias = alias;
    if (!entry.label) entry.label = entry.host || alias;
    if (this.editing === null) { this.hosts.push(entry); this.selected = this.hosts.length - 1; }
    else { this.hosts[this.editing] = entry; this.selected = this.editing; }
    // A host saved into a folded group would vanish from sight: open that group.
    if (this.folded.delete(groupOf(entry))) { this.foldRev += 1; keep("folded", JSON.stringify([...this.folded])); }
    this.panel = null;
    this.changed();
    this.saveLater(cx);
    this.reveal(this.selected);
    cx.notify();
    cx.timer.after(30, () => this.handle.focus());
  }

  remove(index, cx) {
    const entry = this.hosts[index];
    if (!entry) return;
    // Pick the neighbour in the visible order before the list shifts.
    const m = this.model();
    const label = m.view[index]?.label ?? "";
    const rows = m.rows;
    const at = rows.indexOf(index);
    const next = at < 0 ? null : rows[at + 1] ?? rows[at - 1] ?? null;
    this.hosts.splice(index, 1);
    this.selected = next === null ? null : next > index ? next - 1 : next;
    if (this.panel === "form") this.panel = null;
    const id = Date.now();
    this.undo = { entry, index, id, label };
    this.changed();
    cx.timer.after(8000, (cx) => { if (this.undo?.id === id) { this.undo = null; cx.notify(); } });
    this.saveLater(cx);
    cx.notify();
  }

  restore(cx) {
    if (!this.undo) return;
    const { entry, index } = this.undo;
    this.hosts.splice(Math.min(index, this.hosts.length), 0, entry);
    this.selected = this.hosts.indexOf(entry);
    this.undo = null;
    this.changed();
    this.saveLater(cx);
    cx.notify();
  }

  importConfig(cx) {
    cx.spawn(async (cx) => {
      const found = parseConfig(await readTextFile(`${home()}/.ssh/config`).catch(() => null));
      const have = new Set(this.hosts.map((h) => h.alias).filter(Boolean));
      const fresh = found.filter((f) => !have.has(f.alias));
      this.hosts.push(...fresh);
      if (fresh.length) { this.changed(); await this.persist(); }
      this.note = fresh.length ? `Imported ${fresh.length} host${fresh.length === 1 ? "" : "s"} from ~/.ssh/config.` : found.length ? "Every host in ~/.ssh/config is already here." : "No named hosts in ~/.ssh/config.";
      this.noteError = false;
      // With the Import / Export panel shut, the result goes out as a toast instead.
      if (this.panel !== "transfer") { notify({ title: "SSH hosts", body: this.note, level: "info" }); this.note = ""; }
      cx.notify();
    });
  }

  openTransfer(cx) {
    this.panel = this.panel === "transfer" ? null : "transfer";
    this.note = "";
    this.noteError = false;
    this.overwrite = null;
    cx.notify();
  }

  importFile(path, cx) {
    const p = expand(path);
    if (!p) { this.note = "Enter the path of a .json file."; this.noteError = true; cx.notify(); return; }
    this.busy = true;
    this.note = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(p);
        if (text == null) throw new Error("There's no file at that path.");
        let incoming;
        try { incoming = fromLiteTerm(text); } catch (e) { incoming = ownHosts(text); if (!incoming) throw e; }
        const { added, skipped } = mergeHosts(this.hosts, incoming);
        this.hosts.push(...added);
        if (added.length) { this.changed(); await this.persist(); }
        const s = (n) => (n === 1 ? "" : "s");
        this.note = added.length
          ? `Imported ${added.length} host${s(added.length)}${skipped ? `, skipped ${skipped} already saved` : ""}.`
          : skipped ? `All ${skipped} host${s(skipped)} in that file are already saved.` : "That file has no hosts.";
        this.noteError = false;
      } catch (e) {
        this.note = String(e?.message ?? e);
        this.noteError = true;
      }
      this.busy = false;
      cx.notify();
    });
  }

  exportFile(path, cx) {
    const p = expand(path);
    if (!p) { this.note = "Enter where to save the .json file."; this.noteError = true; cx.notify(); return; }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const existing = await readTextFile(p).catch(() => null);
        if (existing != null && this.overwrite !== p) {
          this.overwrite = p;
          this.note = "A file already exists there. Press Export again to replace it.";
          this.noteError = true;
        } else {
          await writeTextFile(p, toLiteTerm(this.hosts), existing);
          this.overwrite = null;
          const withPw = this.hosts.filter((h) => h.password).length;
          this.note = `Exported ${this.hosts.length} host${this.hosts.length === 1 ? "" : "s"}.${withPw ? ` ${withPw} include a plain-text password: keep the file private.` : ""}`;
          this.noteError = false;
        }
      } catch (e) {
        this.note = `Couldn't export: ${e?.message ?? e}`;
        this.noteError = true;
      }
      this.busy = false;
      cx.notify();
    });
  }

  browse(cx) {
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Use this folder" });
      if (!dir) return;
      const name = expand(this.pathInput.value()).split(/[\\/]/).pop() || "liteterm-hosts.json";
      this.pathInput.set_value(`${dir.replace(/[\\/]$/, "")}${this.sep()}${/\.json$/i.test(name) ? name : "liteterm-hosts.json"}`);
      this.overwrite = null;
      cx.notify();
    });
  }

  key(e, cx) {
    const k = e.key;
    const m = e.modifiers ?? {};
    const cmd = m.control || m.platform;
    const typing = this.focusedField !== null && this.focusedField !== "search";
    const stop = (fn) => { cx.stop_propagation(); fn(); cx.notify(); };

    if (this.panel === "form") {
      if (k === "escape") return stop(() => this.closePanel(cx));
      if (cmd && (k === "enter" || k === "s")) return stop(() => this.save(cx));
      return;
    }
    if (this.panel === "transfer" && k === "escape") return stop(() => this.closePanel(cx));
    if (typing) return;

    if (cmd && k === "f") return stop(() => this.search.focus());
    if (cmd && k === "n") return stop(() => this.edit(null, cx));
    if (k === "down" || (k === "j" && !this.focusedField)) return stop(() => this.move(1, cx));
    if (k === "up" || (k === "k" && !this.focusedField)) return stop(() => this.move(-1, cx));
    if (k === "pagedown") return stop(() => this.move(8, cx));
    if (k === "pageup") return stop(() => this.move(-8, cx));
    if (k === "escape") {
      if (this.undo) return stop(() => { this.undo = null; });
      if (this.query) return stop(() => this.clearSearch());
      if (this.focusedField === "search") return stop(() => this.handle.focus());
      if (this.selected !== null) return stop(() => { this.selected = null; });
      return;
    }
    if (this.focusedField === "search") return; // Enter there is the input's submit

    const i = this.current(this.model());
    if (cmd && k === "z" && this.undo) return stop(() => this.restore(cx));
    if (cmd && k === "c" && i !== null) return stop(() => this.copyCommand(i, cx));
    if (cmd) return;
    if (k === "/") return stop(() => this.search.focus());
    if (k === "n") return stop(() => this.edit(null, cx));
    if (i === null) return;
    if (k === "enter") return stop(() => this.connect(this.hosts[i], m.shift ? "split" : "tab", cx));
    if (k === "f") return stop(() => this.files(this.hosts[i], m.shift ? "split" : "tab", cx));
    if (k === "e") return stop(() => this.edit(i, cx));
    if (k === "d") return stop(() => this.duplicate(i, cx));
    if (k === "c") return stop(() => this.copyCommand(i, cx));
    if (k === "delete" || k === "backspace") return stop(() => this.remove(i, cx));
  }

  // ---- pieces ----

  // There is no native blur, so hidden text is replaced by a soft bar of a similar width.
  // The real text is never drawn, so a screenshot cannot recover it.
  bar(t, text, size, max = 190) {
    const w = Math.min(max, Math.max(36, String(text ?? "").length * size * 0.58));
    return div().h(size + 4).flex().items_center().child(div().w(w).h(size * 0.7).rounded(size * 0.35).bg(t.muted + "38"));
  }

  text(t, hidden, value, size, color, extra) {
    if (hidden) return this.bar(t, value, size);
    const el = div().text_size(size).text_color(color).truncate().min_w(0).child(String(value ?? ""));
    return extra ? extra(el) : el;
  }

  avatar(t, v, size) {
    const box = h_flex().size(size).flex_none().rounded(Math.round(size * 0.3)).justify_center().bg(v.tint).text_color(v.color);
    return v.mark
      ? box.text_size(Math.round(size * 0.4)).font_semibold().child(v.mark)
      : box.child(svg(ICON("server")).size(Math.round(size * 0.5)));
  }

  kbd(t, text) {
    return div().h(18).px(5).rounded(4).flex().items_center().flex_none().border_1().border_color(t.border).bg(t.raised)
      .text_size(10.5).text_color(t.muted).child(text);
  }

  button(t, id, text, kind, action, icon, hint) {
    const primary = kind === "primary";
    const danger = kind === "danger";
    const fg = primary ? t.accent_foreground : danger ? t.blocked : t.foreground;
    return h_flex().id(id).h(32).px(12).gap(7).items_center().justify_center().min_w(0).rounded(8).cursor_pointer()
      .border_1().border_color(primary ? t.accent : danger ? t.blocked + "55" : t.border).bg(primary ? t.accent : t.raised)
      .text_color(fg).text_size(12.5).font_medium()
      .hover((s) => (primary ? s.opacity(0.92) : s.bg(danger ? t.blocked + "1f" : t.hover).border_color(danger ? t.blocked + "88" : t.input)))
      .active((s) => s.opacity(0.78))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); })
      .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(14).flex_none()))
      .child(div().min_w(0).truncate().child(text))
      .when(Boolean(hint), (el) => el.child(div().text_size(10.5).font_normal().opacity(0.6).child(hint)));
  }

  iconButton(t, id, icon, action, label, active, danger, size = 32) {
    return div().id(id).size(size).rounded(8).flex().items_center().justify_center().flex_none().cursor_pointer()
      .bg(active ? t.accent + "22" : CLEAR)
      .text_color(danger ? t.blocked : active ? t.accent : t.muted)
      .tooltip(label).accessibility_label(label)
      .hover((s) => s.bg(danger ? t.blocked + "1f" : t.hover).text_color(danger ? t.blocked : active ? t.accent : t.foreground))
      .active((s) => s.opacity(0.72))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(Math.round(size * 0.47)));
  }

  input(t, key, state, extra) {
    const err = this.errors[key];
    const focus = this.focusedField === key;
    const el = Input.new(state).h(34).px(10).rounded(8).border_1()
      .border_color(err ? t.blocked : focus ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground);
    return extra ? extra(el) : el;
  }

  // ---- list ----

  toolbar(t, mode) {
    const focus = this.focusedField === "search";
    const icon = mode === "blur" ? "eye-off" : mode === "dummy" ? "ghost" : "eye";
    const tip = mode === "normal" ? "Showing real hosts. Click to blur them."
      : mode === "blur" ? "Hosts are blurred. Click for dummy names."
      : "Showing dummy names. Click for real hosts.";
    return h_flex().h(56).px(16).gap(8).items_center().flex_none()
      .child(h_flex().flex_1().min_w(0).h(36).pl(12).pr(6).gap(9).rounded(10).border_1()
        .border_color(focus ? t.accent : t.border).bg(focus ? t.background : t.surface)
        .child(svg(ICON("search")).size(15).flex_none().text_color(focus ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.search).h(32).text_size(13).text_color(t.foreground)))
        .when(Boolean(this.query), (el) => el.child(this.iconButton(t, "search-clear", "x", () => { this.clearSearch(); this.search.focus(); }, "Clear search (Esc)", false, false, 24)))
        .when(!this.query && !focus, (el) => el.child(this.kbd(t, "/"))))
      .child(div().w(4))
      .child(this.iconButton(t, "ssh-privacy", icon, () => this.cyclePrivacy(), tip, mode !== "normal"))
      .child(this.iconButton(t, "ssh-transfer", "swap", (cx) => this.openTransfer(cx), "Import / Export", this.panel === "transfer"))
      .child(this.button(t, "ssh-new", "New host", "primary", (_e, cx) => this.edit(null, cx), "plus"));
  }

  listHead(t, m) {
    const total = this.hosts.length;
    const looking = m.name && this.lookup?.name === m.name && (this.lookup.status === "wait" || this.lookup.status === "loading");
    const allFolded = m.sections.length > 0 && m.sections.every((s) => s.folded);
    return h_flex().h(34).px(20).gap(8).items_center().flex_none()
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(m.searching ? "Results" : "Hosts"))
      .child(div().text_size(12).text_color(t.dim).child(m.searching ? `${m.match.size} of ${total}` : String(total)))
      .when(Boolean(looking), (el) => el.child(div().text_size(12).text_color(t.muted).child(`· looking up ${m.name}…`)))
      .child(div().flex_1())
      .when(!m.searching && m.sections.length > 1, (el) => el.child(
        h_flex().id("fold-all").h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.opacity(0.75))
          .on_click((_e, cx) => this.foldAll(!allFolded, cx))
          .child(svg(ICON(allFolded ? "unfold" : "fold")).size(12))
          .child(allFolded ? "Open all groups" : "Fold all groups")));
  }

  recentStrip(t, m) {
    return v_flex().flex_none().pt(4).pb(6).gap(8)
      .child(h_flex().h(22).px(10).gap(7).items_center()
        .child(svg(ICON("clock")).size(12).text_color(t.dim))
        .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Recent"))
        .child(div().text_size(11.5).text_color(t.dim).child("click to connect")))
      .child(h_flex().px(4).gap(8).children(m.recent.map((i) => {
        const v = m.view[i];
        return h_flex().id(`recent-${i}`).flex_1().min_w(0).max_w(300).h(54).pl(10).pr(12).gap(10).items_center().rounded(10)
          .border_1().border_color(t.border).bg(t.surface).cursor_pointer()
          .hover((s) => s.bg(t.hover).border_color(t.input)).active((s) => s.opacity(0.8))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((e, cx) => this.connect(this.hosts[i], e?.modifiers?.shift ? "split" : "tab", cx))
          .child(this.avatar(t, v, 30))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(this.text(t, v.hidden, v.label, 12.5, t.foreground, (el) => el.font_semibold()))
            .child(div().text_size(11).text_color(t.dim).truncate().child(v.agoLong)))
          .child(svg(ICON("play")).size(12).flex_none().text_color(t.dim));
      })));
  }

  sectionHead(t, m, s, first) {
    const n = s.hosts.length;
    return h_flex().id(`group-${s.key}`).h(30).mt(first ? 0 : 8).px(10).gap(8).items_center().flex_none().rounded(7)
      .when(!m.searching, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).active((st) => st.opacity(0.8))
        .on_click((_e, cx) => this.toggleFold(s.key, cx))
        .child(svg(ICON(s.folded ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim)))
      .child(div().size(7).flex_none().rounded(4).bg(s.color))
      .child(m.mode === "blur" ? this.bar(t, s.name, 11.5, 110) : div().text_size(12).font_semibold().text_color(s.folded ? t.muted : t.foreground).truncate().child(s.name))
      .child(div().text_size(11.5).text_color(t.dim).child(String(n)));
  }

  // Built once per render for every visible host, so it is kept to as few calls as it can be:
  // the row sets the text size and colour its parts inherit.
  row(t, m, i, labelW, hover) {
    const v = m.view[i];
    const sel = this.selected === i;
    const via = m.via.get(i);
    let el = h_flex().id(`host-${i}`).h(40).pl(10).pr(sel ? 6 : 12).gap(12).flex_none().rounded(8).cursor_pointer()
      .text_size(12).text_color(sel ? t.muted : t.dim)
      .on_mouse_down("left", (e, cx) => this.press(i, e, cx));
    el = (sel ? el.bg(t.selected) : el.hover(hover)).child(this.avatar(t, v, 26));
    if (v.hidden) {
      el = el.child(div().w(labelW).flex_none().child(this.bar(t, v.label, 13, labelW)))
        .child(via ? div().flex_1().text_color(t.accent).child("On this server") : div().flex_1().min_w(0).child(this.bar(t, v.target, 11.5)));
    } else {
      el = el.child(div().w(labelW).flex_none().truncate().text_size(13).font_medium().text_color(t.foreground).child(v.label))
        .child(via
          ? div().flex_1().min_w(0).truncate().text_color(t.accent).child(m.mode === "normal" ? via : "On this server")
          : div().flex_1().min_w(0).truncate().font_family(this.mono).child(v.target));
    }
    if (sel) {
      return el
        .child(this.button(t, `row-connect-${i}`, "Connect", "primary", (e, cx) => this.connect(this.hosts[i], e?.modifiers?.shift ? "split" : "tab", cx), "play", "↵").h(28).px(10))
        .child(this.iconButton(t, `row-files-${i}`, "folder", (cx) => this.files(this.hosts[i], "tab", cx), "Browse files (F)", false, false, 28))
        .child(this.iconButton(t, `row-split-${i}`, "split", (cx) => this.connect(this.hosts[i], "split", cx), "Open in a split (Shift+Enter)", false, false, 28));
    }
    return el
      .child(v.auth === "default" ? div().w(16).flex_none() : svg(ICON(v.auth === "key" ? "key" : "lock")).size(13).mx(1.5).flex_none())
      .child(div().w(34).flex_none().text_size(11).text_right().child(v.ago));
  }

  emptyState(t, m) {
    const name = m.name;
    const lookup = name && this.lookup?.name === name ? this.lookup : null;
    const looking = lookup && (lookup.status === "wait" || lookup.status === "loading");
    const offers = lookup?.status === "done" && !m.match.size ? lookup.ips : [];
    if (offers.length) {
      return v_flex().px(20).pt(12).gap(12).max_w(560)
        .child(div().text_size(14).font_semibold().child(`${name} is not in your hosts`))
        .child(div().text_size(12.5).text_color(t.dim).child("Add one of its addresses, then fill in a username and how to log in."))
        .child(v_flex().gap(8).children(offers.map((ip, n) =>
          h_flex().id(`offer-${n}`).h(52).px(12).gap(12).items_center().rounded(10).border_1().border_color(t.border).bg(t.surface)
            .child(div().size(32).rounded(9).flex().items_center().justify_center().flex_none().bg(t.accent + "22").text_color(t.accent).child(svg(ICON("globe")).size(16)))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_size(13).font_semibold().font_family(this.mono).truncate().child(ip))
              .child(div().text_size(12).text_color(t.dim).child(name)))
            .child(this.button(t, `offer-add-${n}`, "Add host", "primary", (_e, cx) => this.addResolved(ip, cx), "plus")))));
    }
    let title = "No host matches";
    let body = "Try fewer words, or type a domain name to find hosts on the same server.";
    let action = null;
    if (!this.hosts.length) {
      title = "No hosts yet";
      body = "Add a server, or bring in the ones you already have.";
      action = h_flex().gap(8).pt(10)
        .child(this.button(t, "empty-new", "New host", "primary", (_e, cx) => this.edit(null, cx), "plus"))
        .child(this.button(t, "empty-import", "Import ~/.ssh/config", "plain", (_e, cx) => this.importConfig(cx), "file"))
        .child(this.button(t, "empty-transfer", "Import a file", "plain", (_e, cx) => this.openTransfer(cx), "download"));
    } else if (looking) { title = `Looking up ${name}…`; body = "Checking it against your saved hosts."; }
    else if (lookup?.status === "error") { title = `Couldn't look up ${name}`; body = "Check the name, or search by the address you saved."; }
    else if (lookup?.status === "done" && !lookup.ips.length) { title = `No address for ${name}`; body = "That name did not resolve."; }
    else if (this.query.trim()) action = h_flex().pt(10).child(this.button(t, "empty-clear", "Clear search", "plain", (_e, cx) => { this.clearSearch(); cx.notify(); }, "x"));
    return v_flex().pt(64).px(24).items_center().gap(6)
      .child(div().size(52).mb(6).rounded(14).flex().items_center().justify_center().bg(t.raised).text_color(t.dim).child(svg(ICON(looking ? "globe" : "server")).size(24)))
      .child(div().text_size(14).font_semibold().child(title))
      .child(div().max_w(360).text_size(12.5).line_height("18px").text_color(t.dim).text_center().child(body))
      .when(Boolean(action), (el) => el.child(action));
  }

  main(t, m, listW) {
    const labelW = listW < 640 ? 150 : Math.min(300, Math.max(190, Math.floor(listW * 0.32)));
    const hover = (s) => s.bg(t.hover);
    let body;
    if (!this.loaded) body = div().p(20).text_size(12.5).text_color(t.dim).child("Loading…");
    else if (!m.match.size) body = v_flex().id("ssh-empty").flex_1().min_h(0).overflow_y_scroll().child(this.emptyState(t, m));
    else {
      const children = m.order.map((o) => {
        if (o.kind === "row") return this.row(t, m, o.i, labelW, hover);
        if (o.kind === "head") return this.sectionHead(t, m, o.s, o.first);
        if (o.kind === "recent") return this.recentStrip(t, m);
        return div().h(40).px(12).flex().items_center().flex_none().text_size(12).text_color(t.dim)
          .child(`${o.n} more. Search to find them.`);
      });
      body = v_flex().id("ssh-list").flex_1().min_h(0).px(10).pb(72).gap(2).overflow_y_scrollbar().track_scroll(this.scroll).children(children);
    }
    return v_flex().flex_1().min_w(0).h_full().relative()
      .child(this.toolbar(t, m.mode))
      .when(this.loaded && this.hosts.length > 0, (el) => el.child(this.listHead(t, m)))
      .child(body)
      .when(Boolean(this.error) && this.panel !== "form", (el) => el.child(div().px(20).py(8).text_size(12).text_color(t.blocked).child(this.error)))
      .when(Boolean(this.undo), (el) => el.child(this.undoBar(t, m)));
  }

  undoBar(t, m) {
    return div().absolute().bottom(16).left(0).right(0).flex().justify_center()
      .child(h_flex().h(42).pl(14).pr(6).gap(12).items_center().rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
        .child(svg(ICON("trash")).size(14).text_color(t.muted))
        .child(h_flex().gap(5).items_center().text_size(12.5)
          .child("Deleted")
          .child(m.mode === "blur" ? this.bar(t, this.undo.label, 12, 90) : div().font_semibold().max_w(220).truncate().child(this.undo.label)))
        .child(this.button(t, "ssh-undo", "Undo", "plain", (_e, cx) => this.restore(cx), "undo", "Ctrl+Z").h(30)));
  }

  // ---- right panel ----

  infoRow(t, label, value, hidden, mono) {
    return h_flex().min_h(32).gap(10).items_center()
      .child(div().w(84).flex_none().text_size(12).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).flex().justify_end()
        .child(hidden ? this.bar(t, value, 12, 140)
          : div().text_size(12.5).text_color(t.foreground).truncate().when(Boolean(mono), (e) => e.font_family(this.mono)).child(value || "—")));
  }

  details(t, m) {
    const i = this.current(m);
    if (i === null) return this.idle(t);
    const h = this.hosts[i];
    const v = m.view[i];
    const authText = h.alias && !h.host ? "From ~/.ssh/config" : v.auth === "key" ? "Key file" : v.auth === "password" ? "Saved password" : "Default";
    const command = m.mode === "dummy" ? `ssh ${v.target}` : shellLine(sshArgv(h));
    const copied = this.copied === i;
    return v_flex().size_full()
      .child(v_flex().id("ssh-detail").flex_1().min_h(0).overflow_y_scroll().p(18).gap(18)
        .child(h_flex().gap(12).items_center()
          .child(this.avatar(t, v, 44))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(this.text(t, v.hidden, v.label, 16, t.foreground, (e) => e.font_semibold()))
            .child(h_flex().gap(6).items_center().min_w(0)
              .child(div().size(6).flex_none().rounded(3).bg(v.color))
              .child(this.text(t, v.hidden, v.group, 12, t.muted)))))
        .child(v_flex().gap(8)
          .child(this.button(t, "ssh-connect", "Connect", "primary", (_e, cx) => this.connect(h, "tab", cx), "play", "Enter").w_full().h(38))
          .child(this.button(t, "ssh-split", "Open in a split", "plain", (_e, cx) => this.connect(h, "split", cx), "split", "Shift+Enter").w_full())
          .child(this.button(t, "ssh-files", "Browse files", "plain", (e, cx) => this.files(h, e?.modifiers?.shift ? "split" : "tab", cx), "folder", "F").w_full()))
        .child(v_flex().px(12).py(4).rounded(10).bg(t.background).border_1().border_color(t.border)
          .child(this.infoRow(t, "Address", v.host, v.hidden, true))
          .child(this.infoRow(t, "Username", v.user, v.hidden, true))
          .child(this.infoRow(t, "Port", v.port, false, true))
          .child(this.infoRow(t, "Login", v.auth === "key" ? v.identity : authText, v.auth === "key" && v.hidden, v.auth === "key"))
          .child(this.infoRow(t, "Last used", v.agoLong, false))
          .when(Boolean(h.os) && h.os !== "unknown", (el) => el.child(this.infoRow(t, "System", h.os, false))))
        .child(v_flex().gap(6)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Command"))
          .child(h_flex().id("ssh-command").min_h(36).pl(10).pr(4).gap(8).items_center().rounded(8).bg(t.background).border_1().border_color(t.border)
            .child(div().flex_1().min_w(0).child(v.hidden
              ? this.bar(t, command, 11.5, 160)
              : div().text_size(11.5).font_family(this.mono).text_color(t.muted).truncate().child(command)))
            .child(this.iconButton(t, "ssh-copy", copied ? "check" : "copy", (cx) => this.copyCommand(i, cx), copied ? "Copied" : "Copy command (C)", copied, false, 28)))))
      .child(h_flex().p(12).gap(6).items_center().flex_none().border_t(1).border_color(t.border)
        .child(this.button(t, "ssh-edit", "Edit", "plain", (_e, cx) => this.edit(i, cx), "pencil", "E").flex_1())
        .child(this.iconButton(t, "ssh-dup", "duplicate", (cx) => this.duplicate(i, cx), "Duplicate (D)"))
        .child(this.iconButton(t, "ssh-del", "trash", (cx) => this.remove(i, cx), "Delete (Del) — you can undo", false, true)));
  }

  idle(t) {
    const line = (keys, what) => h_flex().h(26).gap(10).items_center()
      .child(h_flex().w(96).gap(4).flex_none().children(keys.map((k) => this.kbd(t, k))))
      .child(div().text_size(12).text_color(t.muted).child(what));
    return v_flex().size_full().p(18).gap(18)
      .child(v_flex().pt(36).items_center().gap(6)
        .child(div().size(44).rounded(12).flex().items_center().justify_center().bg(t.raised).text_color(t.dim).child(svg(ICON("terminal")).size(20)))
        .child(div().text_size(13.5).font_semibold().child("No host selected"))
        .child(div().max_w(240).text_size(12).line_height("17px").text_color(t.dim).text_center().child("Press a host to see it. Press twice, or Enter, to connect.")))
      .child(v_flex().px(8)
        .child(line(["↑", "↓"], "Move"))
        .child(line(["Enter"], "Connect"))
        .child(line(["Shift", "Enter"], "Connect in a split"))
        .child(line(["F"], "Browse files (SFTP)"))
        .child(line(["/"], "Search"))
        .child(line(["N"], "New host")));
  }

  label(t, text, err) {
    return h_flex().pt(12).pb(5).gap(6).items_center()
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child(text))
      .when(Boolean(err), (el) => el.child(div().flex_1().text_right().text_size(11).text_color(t.blocked).truncate().child(err)));
  }

  section(t, title) {
    return div().pt(20).pb(2).text_size(11).font_semibold().text_color(t.dim).child(title);
  }

  formPanel(t, mode) {
    const old = this.editing !== null ? this.hosts[this.editing] : null;
    const aliasOnly = Boolean(old?.alias && !old?.host);
    const groupChips = mode === "normal" ? [...new Set(this.hosts.map(groupOf))].filter((g) => g !== "Ungrouped" && g !== (this.values.group ?? "").trim()).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1)).slice(0, 12) : [];
    const authHelp = AUTHS.find(([k]) => k === this.auth)?.[2] ?? "";
    return v_flex().size_full()
      .child(h_flex().h(56).px(18).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(15).font_semibold().child(this.editing === null ? "New host" : "Edit host"))
        .child(this.iconButton(t, "form-close", "x", (cx) => this.closePanel(cx), "Close (Esc)")))
      .child(v_flex().id("form-scroll").flex_1().min_h(0).overflow_y_scroll().px(18).pb(18)
        .child(this.section(t, "Connection"))
        .child(h_flex().gap(10).items_start()
          .child(v_flex().flex_1().min_w(0)
            .child(this.label(t, "Address", this.errors.host))
            .child(this.input(t, "host", this.inputs.host)))
          .child(v_flex().w(78).flex_none()
            .child(this.label(t, "Port"))
            .child(this.input(t, "port", this.inputs.port))))
        .when(Boolean(this.errors.port), (el) => el.child(div().pt(5).text_size(11.5).text_color(t.blocked).child(this.errors.port)))
        .when(aliasOnly, (el) => el.child(div().pt(5).text_size(11.5).text_color(t.dim).child(`Connects with "ssh ${mode === "normal" ? old.alias : "…"}" from ~/.ssh/config. Leave the address empty to keep it that way.`)))
        .child(this.label(t, "Username"))
        .child(this.input(t, "user", this.inputs.user))
        .child(this.section(t, "Login"))
        .child(h_flex().mt(8).p(3).gap(3).rounded(9).bg(t.raised)
          .children(AUTHS.map(([k, name]) => div().id(`auth-${k}`).flex_1().h(28).rounded(7).flex().items_center().justify_center().cursor_pointer()
            .text_size(12).bg(this.auth === k ? t.background : CLEAR).text_color(this.auth === k ? t.foreground : t.muted)
            .when(this.auth === k, (e) => e.font_semibold().border_1().border_color(t.border))
            .when(this.auth !== k, (e) => e.hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) => {
              this.auth = k;
              delete this.errors.password; delete this.errors.identity;
              cx.notify();
              if (k !== "default") cx.timer.after(40, () => this.inputs[k === "key" ? "identity" : "password"].focus());
            })
            .child(name))))
        .when(this.auth === "password", (el) => el
          .child(this.label(t, "Password", this.errors.password))
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).child(this.input(t, "password", this.inputs.password)))
            .child(this.iconButton(t, "pw-eye", this.showPassword ? "eye-off" : "eye", () => {
              this.showPassword = !this.showPassword;
              this.inputs.password.set_masked(!this.showPassword);
            }, this.showPassword ? "Hide password" : "Show password", this.showPassword))))
        .when(this.auth === "key", (el) => el
          .child(this.label(t, "Key file", this.errors.identity))
          .child(this.input(t, "identity", this.inputs.identity)))
        .child(div().pt(8).text_size(11.5).line_height("16px").text_color(t.dim).child(authHelp))
        .child(this.section(t, "Organize"))
        .child(this.label(t, "Label"))
        .child(this.input(t, "label", this.inputs.label))
        .child(this.label(t, "Group"))
        .child(this.input(t, "group", this.inputs.group))
        .when(groupChips.length > 0, (el) => el.child(h_flex().pt(8).gap(6).flex_wrap()
          .children(groupChips.map((g) => h_flex().id(`chip-${g}`).h(24).px(9).gap(6).items_center().rounded(12).cursor_pointer()
            .border_1().border_color(t.border).bg(t.surface).text_size(11.5).text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.values.group = g; this.inputs.group.set_value(g); cx.notify(); })
            .child(div().size(6).rounded(3).bg(this.groupColor(t, g)))
            .child(g))))))
      .when(Boolean(this.error), (el) => el.child(div().px(18).pb(6).text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().p(12).gap(8).items_center().flex_none().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(11).text_color(t.dim).child("Ctrl+Enter saves"))
        .child(this.button(t, "ssh-cancel", "Cancel", "plain", (_e, cx) => this.closePanel(cx)))
        .child(this.button(t, "ssh-save", this.editing === null ? "Add host" : "Save", "primary", (_e, cx) => this.save(cx), "check")));
  }

  transferPanel(t) {
    const pathFocus = this.focusedField === "path";
    return v_flex().size_full()
      .child(h_flex().h(56).px(18).items_center().flex_none().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(15).font_semibold().child("Import / Export"))
        .child(this.iconButton(t, "transfer-close", "x", (cx) => this.closePanel(cx), "Close (Esc)")))
      .child(v_flex().id("transfer-scroll").flex_1().min_h(0).overflow_y_scroll().p(18).gap(14)
        .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child("Move hosts in and out as a LiteTerm hosts file (.json). You can also drop a .json file anywhere on this tab."))
        .child(v_flex().gap(6)
          .child(div().text_size(11.5).font_medium().text_color(t.muted).child("File"))
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).child(Input.new(this.pathInput).h(34).px(10).rounded(8).border_1()
              .border_color(pathFocus ? t.accent : t.input).bg(t.background).text_size(12).text_color(t.foreground)))
            .child(this.iconButton(t, "ssh-browse", "folder", (cx) => this.browse(cx), "Choose a folder"))))
        .child(h_flex().gap(8)
          .child(this.button(t, "ssh-do-import", "Import", "primary", (_e, cx) => this.importFile(this.pathInput.value(), cx), "download").flex_1())
          .child(this.button(t, "ssh-do-export", this.overwrite ? "Replace file" : "Export", this.overwrite ? "danger" : "plain", (_e, cx) => this.exportFile(this.pathInput.value(), cx), "upload").flex_1()))
        .when(this.busy, (el) => el.child(div().text_size(12).text_color(t.muted).child("Working…")))
        .when(Boolean(this.note) && !this.busy, (el) => el.child(
          h_flex().p(10).gap(8).items_start().rounded(8).bg((this.noteError ? t.blocked : t.working) + "1a")
            .child(svg(ICON(this.noteError ? "x" : "check")).size(14).flex_none().mt(1).text_color(this.noteError ? t.blocked : t.working))
            .child(div().flex_1().min_w(0).text_size(12).line_height("17px").text_color(t.foreground).child(this.note))))
        .child(div().h(1).bg(t.border))
        .child(v_flex().gap(8)
          .child(div().text_size(11.5).font_medium().text_color(t.muted).child("From this computer"))
          .child(this.button(t, "ssh-import-config", "Import ~/.ssh/config", "plain", (_e, cx) => this.importConfig(cx), "file").w_full())))
      .child(div().p(18).flex_none().text_size(11.5).line_height("16px").text_color(t.dim)
        .child("Import skips hosts you already have (same label, address, user and port). Saved passwords are stored and exported as plain text."));
  }

  render() {
    const t = theme();
    const mode = this.viewMode();
    const m = this.model(t, mode);
    if (this.selected !== null && !this.hosts[this.selected]) this.selected = null;
    const look = settings();
    // Addresses and commands use the terminal's own font.
    this.mono = look?.font || "JetBrains Mono";
    const zoom = look?.zoom || 1;
    const width = (this.size?.width ?? 1200) / zoom;
    const wide = width >= 760;
    const sheet = this.panel;
    const rightW = sheet === "form" ? 372 : 340;
    const right = sheet === "form" ? this.formPanel(t, mode) : sheet === "transfer" ? this.transferPanel(t) : wide ? this.details(t, m) : null;
    const showList = !sheet || wide;
    return h_flex().id("ssh-hosts").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_drop((e, cx) => {
        const p = (e.paths ?? []).find((x) => /\.json$/i.test(x));
        if (!p) return;
        this.panel = "transfer";
        this.pathInput.set_value(p);
        this.importFile(p, cx);
      })
      .size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .when(showList, (el) => el.child(this.main(t, m, width - (right ? rightW : 0))))
      .when(Boolean(right), (el) => el.child(v_flex().when(showList, (e) => e.w(rightW).flex_none()).when(!showList, (e) => e.flex_1())
        .h_full().bg(t.chrome).border_l(1).border_color(t.border).child(right)));
  }
}
