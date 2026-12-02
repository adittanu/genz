// SFTP: the files of one saved SSH host, in a tab or a split of its own.
// Opened from SSH Hosts with props { host: { label, host, user, port, identity, alias, group } }.
// The password is never in the props (they are saved with the layout): it is read from
// data/ssh-hosts.json when the tab connects.
//
// sftp-helper (helper.cs) keeps the connection open, so a folder opens in one round trip instead
// of a new ssh login. The mod builds it once with the C# compiler that comes with Windows, starts it
// in the background and talks to it over HTTP on 127.0.0.1. It uses the sftp of Git for Windows.
//
// Speed: a folder can hold thousands of files, so the rows are a virtual list: only the rows on
// screen are built, on each frame that draws them (about 20 small calls a row). The list's model is
// cached per change of the folder, the filter, the sort or hidden files. A row has no handlers of its
// own (a virtual list doesn't allow them): the list reports which row was clicked, and the press just
// before it says whether it was a double click or came with Ctrl or Shift.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { run, hc, exec, window, terminals, focused, shared, theme, settings, appHome, home, readTextFile, pickFiles, pickFolder, nextCommand, props } from "herdr";
import * as fs from "fs/promises";

const ICON = (n) => `mods/sftp/${n}.svg`;
const CLEAR = "#00000000";
const HELPER_VERSION = "1";
const ROW_H = 32;
const NEW_ROW = "/new"; // the key of the "new folder" row (a real name never has a slash)

// ---- the helper (one per app, shared by every SFTP tab) ----

const helperBox = (globalThis[Symbol.for("herdr.sftp.helper")] ??= { info: null, starting: null });
const winPath = (p) => String(p).replace(/\//g, "\\");

async function startHelper() {
  const dir = winPath(`${appHome()}/data/sftp`);
  const exe = `${dir}\\sftp-helper-${HELPER_VERSION}.exe`;
  const begin = () => exec(exe, ["start", dir], { timeout: 15000 });
  let r = await begin().catch(() => null);
  if (!r || r.code !== 0) {
    // First run (or a new version): build it.
    try { await fs.mkdir(dir, { recursive: true }); } catch {}
    const src = winPath(`${appHome()}/mods/sftp/helper.cs`);
    let built = null;
    for (const fw of ["Framework64", "Framework"]) {
      const csc = `C:\\Windows\\Microsoft.NET\\${fw}\\v4.0.30319\\csc.exe`;
      built = await exec(csc, ["/nologo", "/optimize+", "/r:System.Web.Extensions.dll", `/out:${exe}`, src], { timeout: 120000 })
        .catch((e) => ({ code: -1, stdout: String(e?.message ?? e), stderr: "" }));
      if (built.code === 0) break;
    }
    if (built?.code !== 0) throw new Error(`helper: Couldn't build the SFTP helper. ${(built?.stdout || built?.stderr || "").trim().split("\n").slice(-2).join(" ")}`);
    r = await begin();
    if (r.code !== 0) throw new Error(`helper: ${(r.stderr || r.stdout || "The SFTP helper didn't start.").trim()}`);
  }
  return JSON.parse(r.stdout);
}

function helper(fresh) {
  if (!fresh && helperBox.info) return Promise.resolve(helperBox.info);
  if (!helperBox.starting) {
    helperBox.starting = startHelper()
      .then((info) => { helperBox.info = info; return info; })
      .finally(() => { helperBox.starting = null; });
  }
  return helperBox.starting;
}

// One call. A helper that went away (it quits after 15 idle minutes) is started again once.
async function call(op, body) {
  let info = await helper(false);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`http://127.0.0.1:${info.port}/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, token: info.token, op }),
      });
      const r = await res.json();
      if (r?.code === "bad-token" && attempt === 0) { helperBox.info = null; info = await helper(true); continue; }
      return r;
    } catch (e) {
      if (attempt > 0) throw e;
      helperBox.info = null;
      info = await helper(true);
    }
  }
}

// ---- small things ----

const join = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const parentOf = (p) => { const s = p.replace(/\/+$/, ""); const at = s.lastIndexOf("/"); return at <= 0 ? "/" : s.slice(0, at); };
const baseOf = (p) => { const s = p.replace(/\/+$/, ""); return s.slice(s.lastIndexOf("/") + 1) || "/"; };
const localBase = (p) => String(p).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const sortKey = (s) => String(s ?? "").toLowerCase().replace(/\d+/g, (d) => d.padStart(10, "0"));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function fmtSize(n) {
  if (n == null || n < 0) return "";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtTime(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date();
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  if (d.getFullYear() !== now.getFullYear()) return `${day}, ${d.getFullYear()}`;
  return `${day}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const TEXT = /\.(txt|md|log|conf|cfg|ini|env|ya?ml|json|xml|csv|toml|properties|service|sql|lock)$/i;
const CODE = /\.(m?[jt]sx?|cjs|py|rb|php|go|rs|java|kt|c|h|cpp|hpp|cs|sh|bash|zsh|fish|ps1|lua|pl|swift|vue|svelte|html?|css|scss|less)$/i;
const ARCHIVE = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|deb|rpm|jar|war|iso)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|tiff?)$/i;
function iconFor(e) {
  if (e.type === "d") return "folder";
  if (e.type === "l") return "folder-symlink";
  if (ARCHIVE.test(e.name)) return "file-archive";
  if (IMAGE.test(e.name)) return "file-image";
  if (CODE.test(e.name)) return "file-code";
  if (TEXT.test(e.name) || /^\.|^(Dockerfile|Makefile|README|LICENSE)/i.test(e.name)) return "file-text";
  return "file";
}

function initials(text) {
  const s = String(text ?? "").trim();
  if (!s || /^[\d.:[\]]+$/.test(s)) return null;
  const parts = s.split(/[\s._\-:@/]+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : (parts[0][0] + parts[1][0]).toUpperCase();
}
function hash(text) {
  let x = 0;
  for (const ch of String(text ?? "")) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x;
}

// A login or command that went wrong, in words.
function explain(raw) {
  const text = String(raw ?? "").replace(/^(needs-git|timeout|helper):\s*/, "");
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^Warning: Permanently added/.test(l));
  const detail = lines.slice(-2).join("\n");
  const has = (re) => re.test(text);
  if (/^needs-git/.test(raw)) return { kind: "git", title: "SFTP needs Git for Windows", body: "Its sftp is the one that can stay connected in the background. Install Git for Windows, then try again.", detail: "" };
  if (/^helper:/.test(raw)) return { kind: "helper", title: "The SFTP helper didn't start", body: "It is built once with the C# compiler that comes with Windows.", detail };
  if (has(/Permission denied|Authentication failed|Too many authentication failures|No more authentication methods/i))
    return { kind: "auth", title: "The server didn't accept the login", body: "", detail };
  if (has(/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i))
    return { kind: "hostkey", title: "The server's key has changed", body: "ssh won't connect to a server whose key no longer matches ~/.ssh/known_hosts. If the server was rebuilt, remove its old key with ssh-keygen -R <address>, then try again.", detail };
  if (has(/Could not resolve hostname|Name or service not known|No such host|nodename nor servname/i))
    return { kind: "dns", title: "Couldn't find that server", body: "Check the address in SSH Hosts.", detail };
  if (has(/Connection refused/i)) return { kind: "refused", title: "The server refused the connection", body: "Nothing answers ssh on that port.", detail };
  if (has(/timed out|didn't answer|took too long/i)) return { kind: "timeout", title: "The server didn't answer", body: "It may be off, or a firewall is in the way.", detail };
  if (has(/Received message too long|Bad packet length|message too long/i))
    return { kind: "noisy", title: "The server's shell prints text at login", body: "That breaks SFTP. Make ~/.bashrc (or the shell's startup file) print nothing when it isn't interactive.", detail };
  if (has(/subsystem request failed|sftp-server.*(not found|No such file)|exec request failed/i))
    return { kind: "nosftp", title: "This server doesn't offer SFTP", body: "Its ssh has no sftp subsystem.", detail };
  if (has(/Connection closed|Connection reset|dropped|Broken pipe/i)) return { kind: "lost", title: "The connection dropped", body: "", detail };
  return { kind: "other", title: "Couldn't connect", body: "", detail: detail || text };
}

function sshTarget(h) {
  if (h.alias && !h.host) return h.alias;
  return h.user ? `${h.user}@${h.host ?? ""}` : String(h.host ?? "");
}
// window() is not there yet while a layout is restored at startup; the home folder says it as well.
function onWindows() {
  const p = window()?.platform;
  return p ? p === "windows" : /^[A-Za-z]:[\\/]/.test(String(home() ?? ""));
}
const expandHome = (p) => String(p ?? "").trim().replace(/^~(?=$|[\\/])/, home());
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function store(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function keep(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

export default class Sftp extends View {
  init(initial, cx) {
    this.host = { ...((props() ?? initial)?.host ?? {}) };
    this.hostKey = this.host.alias && !this.host.host ? this.host.alias : `${this.host.user ?? ""}@${this.host.host ?? ""}:${this.host.port || "22"}`;
    this.sid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.down = null; // the last press on the list: click count and modifiers for the click that follows
    this.size = null;

    // Connection
    this.state = "starting"; // starting | connecting | ready | auth | error
    this.problem = null; // explain() result
    this.home = "";
    this.typed = null; // a password typed into this tab (never saved)

    // Folder
    this.path = "";
    this.entries = [];
    this.listRev = 0;
    this.cache = null;
    this.loading = false;
    this.listError = null;
    this.navGen = 0;
    this.back = [];
    this.forward = [];
    this.selected = new Set();
    this.cursor = null;
    this.anchor = null;
    this.showHidden = store("hidden", "0") === "1";
    this.sortBy = store("sortBy", "name");
    this.sortDir = Number(store("sortDir", "1")) || 1;

    // Editing in place, questions, transfers
    this.renaming = null; // a name, or "" for a new folder
    this.confirm = null; // { kind: "delete", items } | { kind: "replace", paths, clash }
    this.note = null; // { text, error }
    this.jobs = [];
    this.seen = new Set();
    this.polling = false;
    this.pending = []; // terminals waiting for their password prompt
    this.focusedField = null;

    this.filter = this.field({ placeholder: "Filter, or type a path" }, "filter");
    this.filter.on("change", (_e, cx) => { this.cursorToFirst(); cx.notify(); });
    this.filter.on("submit", (_e, cx) => this.submitFilter(cx));
    this.nameInput = this.field({ placeholder: "Name" }, "name");
    this.nameInput.on("submit", (_e, cx) => this.commitName(cx));
    this.password = this.field({ placeholder: "Password" }, "password");
    this.password.set_masked(true);
    this.password.on("submit", (_e, cx) => this.loginWith(cx));

    cx.timer.every(500, (cx) => this.tick(cx));
    cx.spawn(async (cx) => this.connect(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.handle.focus();
        cx.notify();
      }
    });
    cx.timer.after(100, () => this.handle.focus());
  }

  async close() {
    try { await call("close", { id: this.sid }); } catch {}
  }

  field(options, name) {
    const s = InputState.new(options);
    s.on("focus", (_e, cx) => { this.focusedField = name; cx.notify(); });
    s.on("blur", (_e, cx) => {
      if (this.focusedField === name) this.focusedField = null;
      if (name === "name" && this.renaming !== null) this.commitName(cx);
      cx.notify();
    });
    return s;
  }

  viewMode() {
    const v = shared("ssh-hosts.privacy");
    if (v === true || v === "blur") return "blur";
    if (v === "dummy") return "dummy";
    return "normal";
  }

  sep() { return onWindows() ? "\\" : "/"; }
  downloads() { return store("downloadDir", "") || [home(), "Downloads"].join(this.sep()); }

  // ---- connection ----

  // The saved host as it is now (the props are a copy from when the tab opened), with its password.
  async savedHost() {
    const want = this.host;
    try {
      const hosts = JSON.parse(await readTextFile(`${appHome()}/data/ssh-hosts.json`))?.hosts ?? [];
      const same = (a, b) => String(a ?? "") === String(b ?? "");
      const base = (h) => same(h.host, want.host) && same(h.user, want.user) && same(h.port || "22", want.port || "22") && same(h.alias, want.alias);
      return hosts.find((h) => base(h) && same(h.label, want.label)) ?? hosts.find(base) ?? null;
    } catch {
      return null;
    }
  }

  async connect(cx) {
    if (!onWindows()) {
      this.state = "error";
      this.problem = { kind: "platform", title: "The file browser runs on Windows for now", body: "Open sftp in a terminal instead.", detail: "" };
      cx.notify();
      return;
    }
    this.state = this.state === "ready" ? "ready" : "connecting";
    this.problem = null;
    cx.notify();
    try {
      const saved = await this.savedHost();
      const h = { ...this.host, ...(saved ?? {}) };
      this.conn = h;
      const password = this.typed ?? saved?.password ?? "";
      let r;
      for (let i = 0; i < 8; i++) {
        r = await call("open", {
          id: this.sid, target: sshTarget(h), port: String(h.port || ""), identity: h.identity ? expandHome(h.identity) : "", password,
        });
        if (!(r?.ok && r.state === "connecting")) break;
      }
      if (!r?.ok || r.state !== "ready") {
        this.problem = explain(r?.error ?? "The server didn't answer.");
        this.state = this.problem.kind === "auth" ? "auth" : "error";
        this.authHadPassword = Boolean(password);
        if (this.state === "auth") cx.timer.after(60, () => this.password.focus());
        cx.notify();
        return;
      }
      this.home = r.home || "/";
      this.state = "ready";
      const start = this.path || store(`path:${this.hostKey}`, "") || this.home;
      await this.go(start, cx, { push: false, fallback: this.home });
    } catch (e) {
      this.problem = explain(String(e?.message ?? e));
      this.state = "error";
      cx.notify();
    }
  }

  loginWith(cx) {
    const pw = this.password.value();
    if (!pw) return;
    this.typed = pw;
    this.password.set_value("");
    cx.spawn(async (cx) => this.connect(cx));
  }

  // Ops on the session. A helper that was restarted forgot it: open again, then retry once.
  async request(op, body, cx) {
    let r = await call(op, { id: this.sid, ...body });
    if (r?.code === "no-session") {
      await this.connect(cx);
      if (this.state !== "ready") return r;
      r = await call(op, { id: this.sid, ...body });
    }
    if (r?.code === "lost") {
      this.problem = explain(r.error || "The connection dropped.");
      this.state = "error";
      cx.notify();
    }
    return r;
  }

  // ---- folders ----

  async go(path, cx, opts = {}) {
    const { push = true, select = null, fallback = null, keepScroll = false } = opts;
    const gen = ++this.navGen;
    const hadError = this.listError;
    this.loading = true;
    this.listError = null;
    cx.notify();
    const r = await this.request("list", { path }, cx);
    if (gen !== this.navGen) return;
    this.loading = false;
    if (!r?.ok) {
      if (fallback && fallback !== path) return this.go(fallback, cx, { push: false });
      // A link to a file isn't an error: open() downloads it.
      const notDir = r?.code === "cd" && /not a directory/i.test(r?.error ?? "");
      if (!notDir && this.state === "ready") {
        const why = String(r?.error || "Couldn't open that folder.").replace(/^Can't change directory: /, "").replace(/^realpath /, "");
        // Leaving a folder that is on screen: stay in it and say why. Only a folder that can't be
        // listed any more (or the first one) gives way to the error screen.
        if (this.path && path !== this.path && !hadError) this.flash(`Couldn't open ${path}: ${why.replace(/^.*: /, "")}`, true, cx);
        else { this.listError = why; this.selected = new Set(); this.cursor = null; this.confirm = null; this.renaming = null; }
      }
      cx.notify();
      return r;
    }
    if (push && this.path && this.path !== r.path) { this.back.push(this.path); this.forward = []; }
    const changedFolder = this.path !== r.path;
    this.path = r.path;
    keep(`path:${this.hostKey}`, r.path);
    this.entries = r.entries.map((e) => ({
      ...e, key: sortKey(e.name), icon: iconFor(e), sizeText: e.type === "d" ? "" : fmtSize(e.size), timeText: fmtTime(e.mtime),
    }));
    this.listRev += 1;
    const names = new Set(this.entries.map((e) => e.name));
    if (changedFolder) {
      this.selected = new Set(select && names.has(select) ? [select] : []);
      this.cursor = select && names.has(select) ? select : null;
      this.anchor = this.cursor;
      this.confirm = null;
      this.renaming = null;
      if (this.filter.value()) this.filter.set_value("");
    } else {
      this.selected = new Set([...this.selected].filter((n) => names.has(n)));
      if (select && names.has(select)) { this.selected = new Set([select]); this.cursor = select; this.anchor = select; }
      if (this.cursor && !names.has(this.cursor)) this.cursor = null;
    }
    const m = this.model();
    if (this.cursor) this.reveal(this.cursor);
    else if (changedFolder && !keepScroll && m.rows.length) this.scroll.scroll_to_item(0);
    cx.notify();
    return r;
  }

  refresh(cx, select) {
    if (this.state !== "ready" || !this.path) return;
    cx.spawn(async (cx) => this.go(this.path, cx, { push: false, select, keepScroll: true }));
  }

  up(cx) {
    if (!this.path || this.path === "/") return;
    const from = baseOf(this.path);
    cx.spawn(async (cx) => this.go(parentOf(this.path), cx, { select: from }));
  }

  goBack(cx) {
    const to = this.back.pop();
    if (!to) return;
    this.forward.push(this.path);
    cx.spawn(async (cx) => this.go(to, cx, { push: false }));
  }

  goForward(cx) {
    const to = this.forward.pop();
    if (!to) return;
    this.back.push(this.path);
    cx.spawn(async (cx) => this.go(to, cx, { push: false }));
  }

  // A folder opens; a link is tried as a folder first; a file downloads.
  open(name, cx) {
    const e = this.entries.find((x) => x.name === name);
    if (!e) return;
    const path = join(this.path, e.name);
    if (e.type === "d") { cx.spawn(async (cx) => this.go(path, cx)); return; }
    if (e.type === "l") {
      cx.spawn(async (cx) => {
        const r = await this.go(path, cx);
        if (r && !r.ok && r.code === "cd" && /not a directory/i.test(r.error ?? "")) this.download([e], cx);
      });
      return;
    }
    this.download([e], cx);
  }

  submitFilter(cx) {
    const text = this.filter.value().trim();
    if (/^[~/]/.test(text)) {
      const path = text === "~" ? this.home : text.startsWith("~/") ? join(this.home, text.slice(2)) : text;
      this.filter.set_value("");
      this.handle.focus();
      cx.spawn(async (cx) => this.go(path.replace(/\/+$/, "") || "/", cx));
      return;
    }
    const m = this.model();
    const name = this.cursor && m.index.has(this.cursor) ? this.cursor : m.rows[0]?.name;
    if (name) this.open(name, cx);
  }

  // ---- the list ----

  filterText() {
    const q = this.filter.value().trim();
    return /^[~/]/.test(q) ? "" : q.toLowerCase();
  }

  model() {
    const q = this.filterText();
    const key = [this.listRev, q, this.showHidden, this.sortBy, this.sortDir].join("|");
    if (this.cache?.key === key) return this.cache;
    let list = this.showHidden ? this.entries : this.entries.filter((e) => !e.name.startsWith("."));
    const hiddenCount = this.entries.length - list.length;
    if (q) list = list.filter((e) => e.name.toLowerCase().includes(q));
    const by = this.sortBy, dir = this.sortDir;
    const rows = list.slice().sort((a, b) => {
      const fa = a.type === "d" ? 0 : 1, fb = b.type === "d" ? 0 : 1;
      if (fa !== fb) return fa - fb;
      let c = by === "size" ? a.size - b.size : by === "mtime" ? a.mtime - b.mtime : 0;
      if (!c) c = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      return c * dir;
    });
    const index = new Map(rows.map((r, i) => [r.name, i]));
    this.cache = { key, rows, index, hiddenCount, filtered: Boolean(q) };
    return this.cache;
  }

  cursorToFirst() {
    const m = this.model();
    if (this.filterText() && m.rows.length) { this.cursor = m.rows[0].name; this.selected = new Set([this.cursor]); this.anchor = this.cursor; this.scroll.scroll_to_item(0); }
  }

  reveal(name) {
    const at = this.model().index.get(name);
    if (at !== undefined) this.scroll.scroll_to_item(at + (this.renaming === "" ? 1 : 0));
  }

  // The list reports the row on release; the press before it carries the click count and modifiers.
  clickRow(key, cx) {
    if (key === NEW_ROW || (this.renaming !== null && key === this.renaming)) return; // a click in the name field
    const d = this.down && Date.now() - this.down.at < 2000 ? this.down : null;
    this.down = null;
    this.press(key, { click_count: d?.click_count ?? 1, modifiers: d?.modifiers ?? {} }, cx);
  }

  press(name, e, cx) {
    const m = e?.modifiers ?? {};
    const toggle = m.control || m.platform;
    if ((e?.click_count ?? 1) >= 2 && !toggle && !m.shift) { this.open(name, cx); return; }
    if (this.renaming !== null) this.commitName(cx);
    this.confirm = null;
    if (toggle) {
      if (this.selected.has(name)) this.selected.delete(name);
      else this.selected.add(name);
      this.anchor = name;
    } else if (m.shift && this.anchor) {
      this.selectRange(this.anchor, name);
    } else {
      this.selected = new Set([name]);
      this.anchor = name;
    }
    this.cursor = name;
    this.handle.focus();
    cx.notify();
  }

  selectRange(from, to) {
    const m = this.model();
    const a = m.index.get(from), b = m.index.get(to);
    if (a === undefined || b === undefined) { this.selected = new Set([to]); return; }
    const [lo, hi] = a < b ? [a, b] : [b, a];
    this.selected = new Set(m.rows.slice(lo, hi + 1).map((r) => r.name));
  }

  move(delta, extend, cx) {
    const m = this.model();
    if (!m.rows.length) return;
    const at = this.cursor !== null ? m.index.get(this.cursor) ?? -1 : -1;
    const next = at < 0 ? (delta > 0 ? 0 : m.rows.length - 1) : Math.max(0, Math.min(m.rows.length - 1, at + delta));
    const name = m.rows[next].name;
    if (extend && this.anchor) this.selectRange(this.anchor, name);
    else { this.selected = new Set([name]); this.anchor = name; }
    this.cursor = name;
    this.confirm = null;
    this.reveal(name);
    cx.notify();
  }

  selection() {
    return this.entries.filter((e) => this.selected.has(e.name));
  }

  setSort(by, cx) {
    if (this.sortBy === by) this.sortDir = -this.sortDir;
    else { this.sortBy = by; this.sortDir = by === "name" ? 1 : -1; }
    keep("sortBy", this.sortBy);
    keep("sortDir", String(this.sortDir));
    cx.notify();
  }

  toggleHidden(cx) {
    this.showHidden = !this.showHidden;
    keep("hidden", this.showHidden ? "1" : "0");
    cx.notify();
  }

  // ---- changes ----

  // Rename in place (name), or a new folder (name ""). The part before the extension is selected.
  startRename(name, cx, value = name) {
    this.confirm = null;
    this.renaming = name;
    this.nameInput.set_value(value);
    cx.notify();
    cx.timer.after(40, () => {
      this.nameInput.focus();
      const dot = value.lastIndexOf(".");
      const ascii = /^[\x20-\x7e]*$/.test(value);
      this.nameInput.set_selected_range({ start: 0, end: ascii && dot > 0 ? dot : value.length });
    });
  }

  newFolder(cx) {
    if (this.state !== "ready") return;
    this.selected = new Set();
    this.cursor = null;
    this.startRename("", cx, "New folder");
    this.scroll.scroll_to_item(0);
  }

  commitName(cx) {
    if (this.renaming === null || this.committing) return;
    const from = this.renaming;
    const to = this.nameInput.value().trim();
    this.renaming = null;
    cx.timer.after(20, () => this.handle.focus());
    cx.notify();
    if (!to || to === from) return;
    if (to.includes("/") || to === "." || to === "..") { this.flash(`"${to}" can't be a name.`, true, cx); return; }
    if (this.entries.some((e) => e.name === to)) { this.flash(`${to} already exists here.`, true, cx); return; }
    this.committing = true;
    cx.spawn(async (cx) => {
      try {
        const r = from === ""
          ? await this.request("mkdir", { path: join(this.path, to) }, cx)
          : await this.request("rename", { from: join(this.path, from), to: join(this.path, to) }, cx);
        if (!r?.ok) this.flash(r?.error || "That didn't work.", true, cx);
        else await this.go(this.path, cx, { push: false, select: to, keepScroll: true });
      } finally {
        this.committing = false;
      }
    });
  }

  askDelete(cx) {
    const items = this.selection();
    if (!items.length) return;
    this.renaming = null;
    this.confirm = { kind: "delete", items };
    cx.notify();
  }

  doDelete(cx) {
    const items = this.confirm?.items ?? [];
    this.confirm = null;
    cx.notify();
    if (!items.length) return;
    cx.spawn(async (cx) => {
      const r = await this.request("remove", { items: items.map((e) => ({ path: join(this.path, e.name), dir: e.type === "d" })) }, cx);
      if (!r?.ok && r?.error) this.flash(r.error, true, cx);
      if (r?.jobs?.length) this.poll(cx);
      await this.go(this.path, cx, { push: false, keepScroll: true });
    });
  }

  download(items, cx, dir) {
    if (!items.length) return;
    const target = dir ?? this.downloads();
    cx.spawn(async (cx) => {
      const r = await this.request("get", {
        dir: target, items: items.map((e) => ({ path: join(this.path, e.name), dir: e.type === "d", size: e.size })),
      }, cx);
      if (!r?.ok) this.flash(r?.error || "Couldn't start the download.", true, cx);
      else this.poll(cx);
    });
  }

  downloadTo(cx) {
    const items = this.selection();
    if (!items.length) return;
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Download here" });
      if (!dir) return;
      keep("downloadDir", dir);
      this.download(items, cx, dir);
    });
  }

  upload(cx, paths) {
    if (this.state !== "ready") return;
    cx.spawn(async (cx) => {
      const list = paths ?? (await pickFiles({ prompt: "Upload", multiple: true }));
      if (!list?.length) return;
      const names = new Set(this.entries.map((e) => e.name));
      const clash = list.filter((p) => names.has(localBase(p)));
      if (clash.length) { this.confirm = { kind: "replace", paths: list, clash }; cx.notify(); return; }
      this.put(list, cx);
    });
  }

  put(paths, cx) {
    this.confirm = null;
    if (!paths.length) { cx.notify(); return; }
    cx.spawn(async (cx) => {
      const r = await this.request("put", { dir: this.path, paths }, cx);
      if (!r?.ok) this.flash(r?.error || "Couldn't start the upload.", true, cx);
      else this.poll(cx);
    });
  }

  copyPaths(cx) {
    const items = this.selection();
    const text = items.length ? items.map((e) => join(this.path, e.name)).join("\n") : this.path;
    cx.write_to_clipboard(text);
    this.flash(items.length > 1 ? `Copied ${items.length} paths.` : "Copied the path.", false, cx);
  }

  flash(text, error, cx) {
    const id = Date.now();
    this.note = { text: String(text).split("\n").slice(0, 3).join("\n"), error, id };
    cx.timer.after(error ? 6000 : 1800, (cx) => { if (this.note?.id === id) { this.note = null; cx.notify(); } });
    cx.notify();
  }

  // ---- transfers ----

  poll(cx) {
    if (this.polling) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const r = await call("jobs", { id: this.sid });
          if (!r?.ok) break;
          this.jobs = r.jobs;
          let refresh = false;
          for (const j of r.jobs) {
            const active = j.state === "queued" || j.state === "running";
            if (active || this.seen.has(j.id)) continue;
            this.seen.add(j.id);
            if ((j.kind === "put" || j.kind === "delete") && (parentOf(j.remote) === this.path || j.remote === this.path)) refresh = true;
          }
          if (refresh) await this.go(this.path, cx, { push: false, keepScroll: true });
          cx.notify();
          if (!r.jobs.some((j) => j.state === "queued" || j.state === "running")) break;
          await cx.sleep(400);
        }
      } catch {} finally {
        this.polling = false;
      }
    });
  }

  cancelJob(id, cx) {
    cx.spawn(async (cx) => { await call("cancel", { id: this.sid, job: id }); this.poll(cx); });
  }

  dismissJob(id, cx) {
    this.jobs = this.jobs.filter((j) => (id ? j.id !== id : j.state === "queued" || j.state === "running"));
    cx.notify();
    cx.spawn(async () => { await call("dismiss", { id: this.sid, job: id ?? "" }); });
  }

  showLocal(path) {
    exec("explorer.exe", [`/select,${path}`]).catch(() => {});
  }

  // ---- terminals ----

  sshBase(h) {
    const argv = [];
    if (h.alias && !h.host) return [h.alias];
    if (h.port && h.port !== "22") argv.push("-p", String(h.port));
    if (h.identity) argv.push("-i", expandHome(h.identity));
    argv.push(sshTarget(h));
    return argv;
  }

  // A shell on the server, in this folder, beside this tab.
  terminalHere(cx) {
    const h = this.conn ?? this.host;
    const where = this.path || this.home;
    const argv = ["ssh", "-t", ...this.sshBase(h), `cd ${shq(where)} && exec "$SHELL" -l`];
    this.launch(argv, "split", cx);
  }

  // The plain sftp prompt in a terminal: the way in when the browser can't connect.
  sftpTerminal(cx) {
    const h = this.conn ?? this.host;
    const argv = ["sftp"];
    if (h.alias && !h.host) argv.push(h.alias);
    else {
      if (h.port && h.port !== "22") argv.push("-P", String(h.port));
      if (h.identity) argv.push("-i", expandHome(h.identity));
      argv.push(sshTarget(h));
    }
    this.launch(argv, "tab", cx);
  }

  launch(argv, place, cx) {
    cx.spawn(async () => {
      const saved = await this.savedHost();
      const password = this.typed ?? saved?.password ?? "";
      const known = password ? new Set(terminals().map((t) => t.address)) : null;
      const before = focused()?.terminal ?? null;
      const name = this.viewMode() === "normal" ? this.host.label || sshTarget(this.host) : "ssh session";
      if (place === "split") run("pane.split", { direction: "down", argv });
      else run("tab.new", { name, argv });
      if (password) this.pending.push({ known, before, address: null, password, started: Date.now(), busy: false });
    });
  }

  // As in SSH Hosts: type a saved password once, when ssh asks for it.
  tick(cx) {
    if (!this.pending.length) return;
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
            p.dead = true;
            await hc(["send", "--force", "--", p.address, p.password]);
          }
        } catch { p.dead = true; } finally { p.busy = false; }
      });
    }
  }

  // ---- keys ----

  key(e, cx) {
    const k = e.key;
    const m = e.modifiers ?? {};
    const cmd = m.control || m.platform;
    const stop = (fn) => { cx.stop_propagation(); fn(); cx.notify(); };

    if (this.focusedField === "name") {
      if (k === "escape") return stop(() => { this.renaming = null; this.handle.focus(); });
      return;
    }
    if (this.focusedField === "password") return;
    if (this.focusedField === "filter") {
      if (k === "escape") return stop(() => { if (this.filter.value()) this.filter.set_value(""); else this.handle.focus(); this.cache = null; });
      if (k === "down") return stop(() => { this.handle.focus(); this.move(1, false, cx); });
      return;
    }
    if (this.state !== "ready") {
      if (k === "enter" && this.state === "error") return stop(() => cx.spawn(async (cx) => this.connect(cx)));
      return;
    }
    if (this.confirm) {
      if (k === "escape") return stop(() => { this.confirm = null; });
      if (k === "enter") return stop(() => (this.confirm.kind === "delete" ? this.doDelete(cx) : this.put(this.confirm.paths, cx)));
      return;
    }

    if (k === "down") return stop(() => this.move(1, m.shift, cx));
    if (k === "up" && m.alt) return stop(() => this.up(cx));
    if (k === "up") return stop(() => this.move(-1, m.shift, cx));
    if (k === "pagedown") return stop(() => this.move(12, m.shift, cx));
    if (k === "pageup") return stop(() => this.move(-12, m.shift, cx));
    if (k === "home") return stop(() => this.move(-1e9, m.shift, cx));
    if (k === "end") return stop(() => this.move(1e9, m.shift, cx));
    if (k === "left" && m.alt) return stop(() => this.goBack(cx));
    if (k === "right" && m.alt) return stop(() => this.goForward(cx));
    if (k === "backspace") return stop(() => this.up(cx));
    if (k === "f5" || (cmd && k === "r")) return stop(() => this.refresh(cx));
    if (k === "f2" && this.cursor) return stop(() => this.startRename(this.cursor, cx));
    if (k === "delete" && this.selected.size) return stop(() => this.askDelete(cx));
    if (cmd && k === "a") return stop(() => { this.selected = new Set(this.model().rows.map((r) => r.name)); });
    if (cmd && k === "c") return stop(() => this.copyPaths(cx));
    if (cmd && k === "f") return stop(() => this.filter.focus());
    if (cmd && m.shift && k === "n") return stop(() => this.newFolder(cx));
    if (cmd) return;
    if (k === "enter" && this.cursor) return stop(() => this.open(this.cursor, cx));
    if (k === "escape") {
      if (this.selected.size) return stop(() => { this.selected = new Set(); this.cursor = null; });
      return;
    }
    if (k === "/") return stop(() => this.filter.focus());
    if (k === "n") return stop(() => this.newFolder(cx));
    if (k === "u") return stop(() => this.upload(cx));
    if (k === "d" && this.selected.size) return stop(() => this.download(this.selection(), cx));
    if (k === "." || k === "h") return stop(() => this.toggleHidden(cx));
    if (k === "t") return stop(() => this.terminalHere(cx));
  }

  // ---- pieces ----

  bar(t, text, size, max = 190) {
    const w = Math.min(max, Math.max(36, String(text ?? "").length * size * 0.58));
    return div().h(size + 4).flex().items_center().child(div().w(w).h(size * 0.7).rounded(size * 0.35).bg(t.muted + "38"));
  }

  button(t, id, text, kind, action, icon, hint) {
    const primary = kind === "primary";
    const danger = kind === "danger";
    const fg = primary ? t.accent_foreground : danger ? t.blocked : t.foreground;
    return h_flex().id(id).h(30).px(11).gap(7).items_center().justify_center().flex_none().rounded(8).cursor_pointer()
      .border_1().border_color(primary ? t.accent : danger ? t.blocked + "66" : t.border).bg(primary ? t.accent : t.raised)
      .text_color(fg).text_size(12.5).font_medium()
      .hover((s) => (primary ? s.opacity(0.92) : s.bg(danger ? t.blocked + "1f" : t.hover).border_color(danger ? t.blocked + "99" : t.input)))
      .active((s) => s.opacity(0.78))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); action(e, cx); cx.notify(); })
      .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(14).flex_none()))
      .child(text)
      .when(Boolean(hint), (el) => el.child(div().text_size(10.5).font_normal().opacity(0.6).child(hint)));
  }

  iconButton(t, id, icon, action, label, opts = {}) {
    const { active = false, danger = false, size = 30, disabled = false, spin = false } = opts;
    let el = div().id(id).size(size).rounded(7).flex().items_center().justify_center().flex_none()
      .bg(active ? t.accent + "22" : CLEAR)
      .text_color(disabled ? t.dim + "88" : danger ? t.blocked : active ? t.accent : t.muted)
      .tooltip(label).accessibility_label(label);
    if (!disabled) {
      el = el.cursor_pointer()
        .hover((s) => s.bg(danger ? t.blocked + "1f" : t.hover).text_color(danger ? t.blocked : active ? t.accent : t.foreground))
        .active((s) => s.opacity(0.72))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); });
    }
    const glyph = svg(ICON(spin ? "spinner" : icon)).size(Math.round(size * 0.5));
    return el.child(spin ? glyph.spin(800) : glyph);
  }

  avatar(t, size) {
    const h = this.host;
    const palette = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi1, t.ansi12, t.ansi13, t.ansi14, t.ansi10].filter(Boolean);
    const color = palette.length ? palette[hash(h.group || "Ungrouped") % palette.length] : t.accent;
    const mark = this.viewMode() === "normal" ? initials(h.label || h.host || h.alias) : null;
    const box = h_flex().size(size).flex_none().rounded(Math.round(size * 0.3)).justify_center().bg(color + "26").text_color(color);
    return mark ? box.text_size(Math.round(size * 0.4)).font_semibold().child(mark) : box.child(svg(ICON("server")).size(Math.round(size * 0.5)));
  }

  header(t) {
    const h = this.host;
    const mode = this.viewMode();
    const hidden = mode !== "normal";
    const label = h.label || sshTarget(h) || "Remote files";
    const target = sshTarget(h) + (h.port && h.port !== "22" ? `:${h.port}` : "");
    const status = this.state === "ready" ? ["Connected", t.working] : this.state === "auth" || this.state === "error" ? ["Not connected", t.blocked] : ["Connecting…", t.muted];
    return h_flex().h(48).px(14).gap(10).items_center().flex_none().border_b(1).border_color(t.border).bg(t.chrome)
      .child(this.avatar(t, 26))
      .child(v_flex().min_w(0).gap(1)
        .child(hidden ? this.bar(t, label, 12.5, 140) : div().text_size(13).font_semibold().truncate().child(label))
        .child(hidden ? this.bar(t, target, 10.5, 160) : div().text_size(11).text_color(t.dim).font_family(this.mono).truncate().child(target)))
      .child(div().flex_1())
      .child(h_flex().gap(6).items_center().flex_none()
        .child(this.state === "connecting" || this.state === "starting"
          ? svg(ICON("spinner")).size(12).text_color(t.muted).spin(800)
          : div().size(7).rounded(4).bg(status[1]))
        .child(div().text_size(11.5).text_color(t.muted).child(status[0])))
      .when(this.state === "ready", (el) => el.child(div().w(4)).child(this.iconButton(t, "sftp-term", "terminal", (cx) => this.terminalHere(cx), "Open a terminal in this folder (T)")));
  }

  crumbs(t) {
    const path = this.path || "/";
    const homeDir = this.home && this.home !== "/" ? this.home : null;
    let segs = [];
    let rest, acc;
    if (homeDir && (path === homeDir || path.startsWith(`${homeDir}/`))) {
      segs.push({ label: "~", path: homeDir, icon: "home" });
      rest = path.slice(homeDir.length).split("/").filter(Boolean);
      acc = homeDir;
    } else {
      segs.push({ label: "/", path: "/" });
      rest = path.split("/").filter(Boolean);
      acc = "/";
    }
    for (const part of rest) { acc = join(acc, part); segs.push({ label: part, path: acc }); }
    if (segs.length > 5) segs = [segs[0], { label: "…", path: segs[segs.length - 4].path }, ...segs.slice(-3)];
    const els = [];
    segs.forEach((s, i) => {
      const last = i === segs.length - 1;
      if (i > 0) els.push(svg(ICON("chevron-right")).size(11).flex_none().text_color(t.dim));
      els.push(h_flex().id(`crumb-${i}`).h(26).px(6).gap(5).items_center().rounded(6).min_w(0).flex_shrink_0()
        .text_size(12.5).text_color(last ? t.foreground : t.muted).when(last, (e) => e.font_medium())
        .when(!last, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover).text_color(t.foreground)).active((st) => st.opacity(0.75))
          .on_click((_e, cx) => cx.spawn(async (cx) => this.go(s.path, cx))))
        .when(Boolean(s.icon), (e) => e.child(svg(ICON(s.icon)).size(13).flex_none()))
        .when(!s.icon, (e) => e.child(div().max_w(220).truncate().child(s.label))));
    });
    return h_flex().id("crumbs").flex_1().min_w(0).gap(1).items_center().overflow_x_hidden().children(els);
  }

  navBar(t, width) {
    const focus = this.focusedField === "filter";
    const pathish = /^[~/]/.test(this.filter.value().trim());
    const filterW = width < 640 ? 150 : 220;
    return h_flex().h(46).pl(8).pr(10).gap(4).items_center().flex_none()
      .child(this.iconButton(t, "nav-back", "arrow-left", (cx) => this.goBack(cx), "Back (Alt+←)", { disabled: !this.back.length }))
      .child(this.iconButton(t, "nav-fwd", "arrow-right", (cx) => this.goForward(cx), "Forward (Alt+→)", { disabled: !this.forward.length }))
      .child(this.iconButton(t, "nav-up", "arrow-up", (cx) => this.up(cx), "Up a folder (Backspace)", { disabled: !this.path || this.path === "/" }))
      .child(this.iconButton(t, "nav-refresh", "refresh", (cx) => this.refresh(cx), "Refresh (F5)", { spin: this.loading }))
      .child(div().w(4))
      .child(this.crumbs(t))
      .child(h_flex().w(filterW).flex_none().h(30).pl(9).pr(4).gap(7).items_center().rounded(8).border_1()
        .border_color(focus ? t.accent : t.border).bg(focus ? t.background : t.surface)
        .child(svg(ICON(pathish ? "arrow-right" : "search")).size(13).flex_none().text_color(focus ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.filter).h(28).text_size(12.5).text_color(t.foreground)))
        .when(Boolean(this.filter.value()), (el) => el.child(this.iconButton(t, "filter-clear", "x", () => { this.filter.set_value(""); this.cache = null; }, "Clear (Esc)", { size: 22 }))))
      .child(this.iconButton(t, "nav-hidden", this.showHidden ? "eye" : "eye-off", (cx) => this.toggleHidden(cx), this.showHidden ? "Hide dotfiles (.)" : "Show dotfiles (.)", { active: this.showHidden }))
      .child(this.iconButton(t, "nav-mkdir", "folder-plus", (cx) => this.newFolder(cx), "New folder (N)"))
      .child(div().w(2))
      .child(this.button(t, "nav-upload", "Upload", "primary", (_e, cx) => this.upload(cx), "upload"));
  }

  columns(t, cols) {
    const head = (id, text, by, w, right) => {
      const on = this.sortBy === by;
      return h_flex().id(id).when(w > 0, (e) => e.w(w).flex_none()).when(!w, (e) => e.flex_1().min_w(0)).h(26).gap(4).items_center()
        .when(Boolean(right), (e) => e.justify_end()).cursor_pointer().text_color(on ? t.foreground : t.dim)
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.setSort(by, cx))
        .child(text)
        .when(on, (e) => e.child(svg(ICON(this.sortDir > 0 ? "chevron-up" : "chevron-down")).size(11)));
    };
    return h_flex().h(28).px(18).gap(12).items_center().flex_none().text_size(11.5).font_medium().border_b(1).border_color(t.border)
      .child(div().w(16).flex_none())
      .child(head("col-name", "Name", "name", 0))
      .child(head("col-size", "Size", "size", 76, true))
      .when(cols.time, (e) => e.child(head("col-time", "Modified", "mtime", 120)))
      .when(cols.perm, (e) => e.child(div().w(88).flex_none().text_color(t.dim).child("Permissions")));
  }

  // Built inside layout for each row on screen, so it stays small and holds no handlers.
  row(t, r, cols, hover) {
    const sel = this.selected.has(r.name);
    const editing = this.renaming === r.name;
    let el = h_flex().h(ROW_H).px(10).gap(12).items_center().rounded(7).cursor_pointer().text_size(12).text_color(t.dim);
    el = sel ? el.bg(t.selected) : el.hover(hover);
    if (this.cursor === r.name && !sel) el = el.border_1().border_color(t.border); // the keyboard's place after Ctrl+click unselects it
    el = el.child(svg(ICON(r.icon)).size(16).flex_none().text_color(r.type === "d" || r.type === "l" ? t.accent : t.muted));
    el = editing
      ? el.child(div().flex_1().min_w(0).child(Input.new(this.nameInput).h(26).px(6).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground)))
      : el.child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(r.name));
    el = el.child(div().w(76).flex_none().text_right().child(r.sizeText));
    if (cols.time) el = el.child(div().w(120).flex_none().child(r.timeText));
    if (cols.perm) el = el.child(div().w(88).flex_none().font_family(this.mono).text_size(11.5).child(r.perm));
    return el;
  }

  newRow(t) {
    return h_flex().h(ROW_H).px(10).gap(12).items_center().flex_none().rounded(7).bg(t.selected)
      .child(svg(ICON("folder-plus")).size(16).flex_none().text_color(t.accent))
      .child(div().flex_1().min_w(0).child(Input.new(this.nameInput).h(26).px(6).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("Enter to create, Esc to cancel"));
  }

  list(t, m, cols) {
    if (this.listError) {
      return this.message(t, "plug-off", "Couldn't open this folder", this.listError,
        h_flex().gap(8).pt(8)
          .child(this.button(t, "err-up", "Up a folder", "plain", (_e, cx) => this.up(cx), "arrow-up"))
          .child(this.button(t, "err-home", "Home", "plain", (_e, cx) => cx.spawn(async (cx) => this.go(this.home, cx)), "home")));
    }
    if (!this.path) return this.message(t, null, "Opening…", "", null, true);
    if (!m.rows.length && this.renaming !== "") {
      if (m.filtered) return this.message(t, "search", "Nothing here matches", "Clear the filter to see every file.", null);
      const hiddenNote = m.hiddenCount ? ` ${plural(m.hiddenCount, "dotfile")} hidden.` : "";
      return this.message(t, "folder-open", "This folder is empty", `Upload files, or drop them here.${hiddenNote}`,
        h_flex().gap(8).pt(8).child(this.button(t, "empty-upload", "Upload", "primary", (_e, cx) => this.upload(cx), "upload"))
          .when(m.hiddenCount > 0, (e) => e.child(this.button(t, "empty-hidden", "Show dotfiles", "plain", (_e, cx) => this.toggleHidden(cx), "eye"))));
    }
    const hover = (s) => s.bg(t.hover);
    const items = this.renaming === "" ? [null, ...m.rows] : m.rows;
    const rows = v_virtual_list("sftp-list", items.length, ROW_H, (i) => items[i]?.name ?? NEW_ROW,
      (range) => items.slice(range.start, range.end).map((r) => (r ? this.row(t, r, cols, hover) : this.newRow(t))))
      .track_scroll(this.scroll).on_item_click((key, cx) => this.clickRow(key, cx)).size_full();
    return div().id("sftp-list-box").flex_1().min_h(0).relative().px(8).pt(2)
      .on_mouse_down("left", (e) => { this.down = { click_count: e.click_count, modifiers: e.modifiers ?? {}, at: Date.now() }; })
      .child(rows)
      .child(Scrollbar.vertical("sftp-list").viewport_from_layout().absolute().inset_0());
  }

  message(t, icon, title, body, action, spinning) {
    return v_flex().flex_1().min_h(0).pt(64).px(24).items_center().gap(6)
      .child(div().size(48).mb(6).rounded(14).flex().items_center().justify_center().bg(t.raised).text_color(t.dim)
        .child(spinning ? svg(ICON("spinner")).size(20).spin(800) : svg(ICON(icon ?? "folder")).size(22)))
      .child(div().text_size(14).font_semibold().child(title))
      .when(Boolean(body), (e) => e.child(div().max_w(420).text_size(12.5).line_height("18px").text_color(t.dim).text_center().child(body)))
      .when(Boolean(action), (e) => e.child(action));
  }

  jobLine(t, j) {
    const active = j.state === "queued" || j.state === "running";
    const icon = j.kind === "get" ? "download" : j.kind === "put" ? "upload" : "trash";
    let status;
    if (j.state === "queued") status = "Waiting";
    else if (j.state === "running") {
      if (j.kind === "delete") status = j.count ? `${j.count} removed` : "Deleting…";
      else status = j.total > 0 ? `${fmtSize(j.done)} of ${fmtSize(j.total)}` : j.done > 0 ? fmtSize(j.done) : "Starting…";
    } else if (j.state === "done") {
      status = j.kind === "get" ? `Saved to ${localBase(j.local.replace(/[\\/][^\\/]*$/, "")) || "Downloads"}` : j.kind === "put" ? "Uploaded" : "Deleted";
    } else if (j.state === "cancelled") status = "Cancelled";
    else status = (j.error || "Failed").split("\n")[0];
    const frac = j.state === "running" && j.total > 0 ? Math.max(0, Math.min(1, j.done / j.total)) : null;
    return h_flex().h(30).gap(10).items_center()
      .child(svg(ICON(icon)).size(14).flex_none().text_color(j.state === "failed" ? t.blocked : j.state === "done" ? t.working : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(j.name))
      .child(div().max_w(260).truncate().text_size(11.5).text_color(j.state === "failed" ? t.blocked : t.dim).child(status))
      .when(frac !== null, (e) => e.child(div().w(110).h(4).flex_none().rounded(2).bg(t.border)
        .child(div().h_full().w(Math.max(2, Math.round(110 * frac))).rounded(2).bg(t.accent))))
      .when(j.state === "running" && frac === null, (e) => e.child(svg(ICON("spinner")).size(12).flex_none().text_color(t.muted).spin(800)))
      .when(j.state === "done" && j.kind === "get", (e) => e.child(this.iconButton(t, `job-show-${j.id}`, "folder-open", () => this.showLocal(j.local), "Show in folder", { size: 24 })))
      .child(active
        ? this.iconButton(t, `job-cancel-${j.id}`, "x", (cx) => this.cancelJob(j.id, cx), "Cancel", { size: 24 })
        : this.iconButton(t, `job-dismiss-${j.id}`, "x", (cx) => this.dismissJob(j.id, cx), "Dismiss", { size: 24 }));
  }

  transfers(t) {
    if (!this.jobs.length) return null;
    const active = this.jobs.filter((j) => j.state === "queued" || j.state === "running");
    const done = this.jobs.filter((j) => !(j.state === "queued" || j.state === "running"));
    const shown = [...active, ...done.slice().reverse()].slice(0, 4);
    const more = this.jobs.length - shown.length;
    return v_flex().px(14).pt(6).pb(6).flex_none().border_t(1).border_color(t.border).bg(t.chrome)
      .child(h_flex().h(24).gap(8).items_center()
        .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Transfers"))
        .child(div().text_size(11.5).text_color(t.dim).child(active.length ? `${active.length} going` : "all finished"))
        .child(div().flex_1())
        .when(done.length > 1, (e) => e.child(div().id("jobs-clear").h(22).px(7).rounded(6).flex().items_center().cursor_pointer()
          .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.dismissJob(null, cx)).child("Clear finished"))))
      .children(shown.map((j) => this.jobLine(t, j)))
      .when(more > 0, (e) => e.child(div().h(20).text_size(11.5).text_color(t.dim).child(`${more} more`)));
  }

  footer(t, m) {
    const base = h_flex().h(46).px(14).gap(8).items_center().flex_none().border_t(1).border_color(t.border);
    if (this.confirm?.kind === "delete") {
      const items = this.confirm.items;
      const dirs = items.filter((e) => e.type === "d").length;
      const what = items.length === 1 ? items[0].name : plural(items.length, "item");
      return base.bg(t.blocked + "14")
        .child(svg(ICON("trash")).size(15).flex_none().text_color(t.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5)
          .child(`Delete ${what}${dirs ? (dirs === items.length ? " and everything in it" : ", folders with everything in them") : ""}? This can't be undone.`))
        .child(this.button(t, "del-cancel", "Cancel", "plain", (_e, cx) => { this.confirm = null; }, null, "Esc"))
        .child(this.button(t, "del-ok", "Delete", "danger", (_e, cx) => this.doDelete(cx), "trash", "Enter"));
    }
    if (this.confirm?.kind === "replace") {
      const { paths, clash } = this.confirm;
      const fresh = paths.filter((p) => !clash.includes(p));
      return base.bg(t.accent + "12")
        .child(svg(ICON("upload")).size(15).flex_none().text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5)
          .child(clash.length === 1 ? `${localBase(clash[0])} is already here. Replace it?` : `${clash.length} of these are already here. Replace them?`))
        .child(this.button(t, "rep-cancel", "Cancel", "plain", (_e, cx) => { this.confirm = null; }))
        .when(fresh.length > 0, (e) => e.child(this.button(t, "rep-skip", clash.length === 1 ? "Skip it" : "Skip those", "plain", (_e, cx) => this.put(fresh, cx))))
        .child(this.button(t, "rep-ok", "Replace", "primary", (_e, cx) => this.put(paths, cx), "check"));
    }
    if (this.note) {
      return base.child(svg(ICON(this.note.error ? "x" : "check")).size(14).flex_none().text_color(this.note.error ? t.blocked : t.working))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(this.note.error ? t.blocked : t.foreground).child(this.note.text.split("\n").join(" · ")));
    }
    const sel = this.selection();
    if (!sel.length) {
      const hiddenNote = m.hiddenCount && !this.showHidden ? ` · ${m.hiddenCount} hidden` : "";
      return base
        .child(div().flex_none().text_size(12).text_color(t.muted).child(`${plural(m.rows.length, "item")}${hiddenNote}`))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11.5).text_color(t.dim).child("Double-click a file to download it · drop files here to upload"));
    }
    const bytes = sel.reduce((n, e) => n + (e.type === "d" ? 0 : e.size), 0);
    const one = sel.length === 1 ? sel[0] : null;
    return base
      .child(div().text_size(12).text_color(t.muted).truncate().min_w(0)
        .child(one ? `${one.name}${one.type === "d" ? "" : ` · ${fmtSize(one.size)}`}` : `${sel.length} selected${bytes ? ` · ${fmtSize(bytes)}` : ""}`))
      .child(div().flex_1())
      .child(this.iconButton(t, "act-copy", "copy", (cx) => this.copyPaths(cx), "Copy path (Ctrl+C)"))
      .when(Boolean(one), (e) => e.child(this.iconButton(t, "act-rename", "pencil", (cx) => this.startRename(one.name, cx), "Rename (F2)")))
      .child(this.iconButton(t, "act-delete", "trash", (cx) => this.askDelete(cx), "Delete (Del)", { danger: true }))
      .child(div().w(4))
      .child(this.iconButton(t, "act-download-to", "folder-open", (cx) => this.downloadTo(cx), "Download to a folder you choose"))
      .child(this.button(t, "act-download", "Download", "primary", (_e, cx) => this.download(sel, cx), "download", "D"));
  }

  // Not connected: connecting, a password to type, or what went wrong.
  status(t) {
    const p = this.problem;
    if (this.state === "starting" || this.state === "connecting") {
      return this.message(t, null, "Connecting…", "The first connection on this computer also builds a small helper, once.", null, true);
    }
    if (this.state === "auth") {
      const h = this.conn ?? this.host;
      const who = this.viewMode() === "normal" ? sshTarget(h) : "this server";
      const focus = this.focusedField === "password";
      return v_flex().flex_1().min_h(0).pt(56).px(24).items_center().gap(6)
        .child(div().size(48).mb(6).rounded(14).flex().items_center().justify_center().bg(t.raised).text_color(t.dim).child(svg(ICON("lock")).size(22)))
        .child(div().text_size(14).font_semibold().child(this.authHadPassword ? "The password didn't work" : "This server wants a password"))
        .child(div().max_w(380).text_size(12.5).line_height("18px").text_color(t.dim).text_center()
          .child(`Type the password for ${who}. It is used for this tab only; to keep it, edit the host in SSH Hosts.`))
        .child(h_flex().pt(10).gap(8).items_center()
          .child(div().w(240).child(Input.new(this.password).h(34).px(10).rounded(8).border_1().border_color(focus ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground)))
          .child(this.button(t, "auth-go", "Connect", "primary", (_e, cx) => this.loginWith(cx), "check").h(34)))
        .when(Boolean(p?.detail), (e) => e.child(div().pt(10).max_w(460).text_size(11.5).text_color(t.dim).font_family(this.mono).text_center().child(p.detail)));
    }
    const actions = h_flex().gap(8).pt(10)
      .when(p?.kind !== "platform" && p?.kind !== "git", (e) => e.child(this.button(t, "err-retry", "Try again", "primary", (_e, cx) => cx.spawn(async (cx) => this.connect(cx)), "refresh", "Enter")))
      .child(this.button(t, "err-cli", "Open sftp in a terminal", "plain", (_e, cx) => this.sftpTerminal(cx), "terminal"));
    return v_flex().flex_1().min_h(0).pt(56).px(24).items_center().gap(6)
      .child(div().size(48).mb(6).rounded(14).flex().items_center().justify_center().bg(t.blocked + "1a").text_color(t.blocked).child(svg(ICON("plug-off")).size(22)))
      .child(div().text_size(14).font_semibold().child(p?.title ?? "Couldn't connect"))
      .when(Boolean(p?.body), (e) => e.child(div().max_w(440).text_size(12.5).line_height("18px").text_color(t.dim).text_center().child(p.body)))
      .when(Boolean(p?.detail), (e) => e.child(div().mt(6).max_w(520).px(10).py(6).rounded(8).bg(t.surface).text_size(11.5).line_height("16px").text_color(t.muted).font_family(this.mono).child(p.detail)))
      .child(actions);
  }

  render() {
    const t = theme();
    const look = settings();
    this.mono = look?.font || "JetBrains Mono";
    const zoom = look?.zoom || 1;
    const width = (this.size?.width ?? 1000) / zoom;
    const cols = { time: width >= 560, perm: width >= 780 };
    let body;
    if (this.state !== "ready") body = this.status(t);
    else {
      const m = this.model();
      const jobs = this.transfers(t);
      body = v_flex().flex_1().min_h(0)
        .child(this.navBar(t, width))
        .when(m.rows.length > 0 && !this.listError, (e) => e.child(this.columns(t, cols)))
        .child(this.list(t, m, cols))
        .when(Boolean(jobs), (e) => e.child(jobs))
        .child(this.footer(t, m));
    }
    return v_flex().id("sftp").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_drop((e, cx) => { if (e.paths?.length) this.upload(cx, e.paths); })
      .size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .child(this.header(t))
      .child(body);
  }
}
