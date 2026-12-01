// genz: Herdr's toast, plus a Windows notification while Herdr isn't the window in front.
// Herdr posts a toast when an agent needs you or finished while you weren't looking, and plays
// its sound. Inside the window that's enough; over a browser only the sound got through. So
// while the window isn't active (another app in front, or minimized), an agent's alert is also
// handed to Windows by notify.cs (compiled once into data/genz-toast/), and Herdr's taskbar
// button flashes until Herdr is in front again. Clicking the notification brings Herdr forward
// on that agent. Other notifications (a mod's error, a login hint) stay in the window.
// Both say what the agent said: the start of its last answer, or the question it waits on,
// read from its screen (`hc read`), instead of "<space> / <terminal>".
// A finished agent's Pokémon cries in place of Herdr's chime. Alerts that come while Herdr is
// behind are kept, and genz-chrome shows them in a recap window when you come back after a while
// (this mod with props { recap }).

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, window, exec, appHome, hc, agents, playSound, settings, shared, setShared } from "herdr";
import * as fs from "fs/promises";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

const HELPER_VER = 2; // in the helper's file name: raise it when notify.cs changes, and it is compiled again.
const CSC = ["C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe", "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"];
const WINMD = "C:\\Windows\\System32\\WinMetadata";
const win = (p) => p.replace(/\//g, "\\");

// The helper's path, compiled on first use; null when it can't be built.
async function helper() {
  const dir = `${appHome()}/data/genz-toast`, name = `notify-${HELPER_VER}.exe`;
  await fs.mkdir(dir, { recursive: true }).catch(() => {});
  if ((await fs.readdir(dir).catch(() => [])).includes(name)) return win(`${dir}/${name}`);
  for (const csc of CSC) {
    const fw = csc.replace(/\\csc\.exe$/i, "");
    const r = await exec(csc, [
      "/nologo", "/optimize+", "/target:winexe", `/out:${win(`${dir}/${name}`)}`,
      `/r:${WINMD}\\Windows.UI.winmd`, `/r:${WINMD}\\Windows.Data.winmd`, `/r:${WINMD}\\Windows.Foundation.winmd`,
      `/r:${fw}\\System.Runtime.WindowsRuntime.dll`, `/r:${fw}\\System.Runtime.dll`,
      win(`${appHome()}/mods/genz-toast/notify.cs`),
    ], { timeout: 60000 }).catch(() => null);
    if (r?.code === 0) return win(`${dir}/${name}`);
  }
  return null;
}

// ---- what the agent said ------------------------------------------------------------
// Written for Claude Code's screen: an answer is a "● " line (its paragraph goes on in lines
// indented by two), a tool call is a "● " line followed by "⎿" output, a finished turn ends with
// "✻ <verb> for 1m 2s", and the input box sits between two "───" rules at the bottom. A screen
// that doesn't read that way gives null, and the toast keeps Herdr's own text.
const SAID_MAX = 180;

function tidy(text) {
  const s = text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  if (s.length <= SAID_MAX) return s;
  const cut = s.slice(0, SAID_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), SAID_MAX - 30)).replace(/[\s,.;:–—-]+$/, "")}…`;
}

const unbox = (line) => line.replace(/^[\s│|╭╰╮╯]+|[\s│|╭╰╮╯]+$/g, "");
const isRule = (line) => /^\s*[─━]{8,}/.test(line);

// Where the last turn's text ends: the "✻ … for 12s" line, else the input box's top rule.
function turnEnd(lines) {
  for (let i = lines.length - 1; i >= 0; i--) if (/^[✻✽✶✳✢*·] \S.* for \d+(?:\.\d+)?[hms]\b/.test(lines[i])) return i;
  const rules = [];
  for (let i = 0; i < lines.length; i++) if (isRule(lines[i])) rules.push(i);
  return rules.length >= 2 ? rules[rules.length - 2] : lines.length;
}

// The first paragraph of the agent's last answer in this turn.
function answerOf(text) {
  const lines = text.split(/\r?\n/).filter((l) => !l.startsWith("[hc]"));
  const end = turnEnd(lines);
  for (let i = end - 1; i >= 0; i--) {
    if (/^❯ \S/.test(lines[i])) return null; // reached the person's own message: no answer after it
    if (!/^● \S/.test(lines[i])) continue;
    const next = lines.slice(i + 1, end).find((l) => l.trim());
    if (next && /^\s*⎿/.test(next)) continue; // a tool call, not an answer
    const para = [lines[i].slice(2)];
    for (let j = i + 1; j < end && lines[j].trim() && /^\s/.test(lines[j]); j++) para.push(lines[j]);
    return tidy(para.join(" ")) || null;
  }
  return null;
}

// The question an agent waits on: the line above its numbered choices ("❯ 1. Yes"), with the
// line above that when it says what it is about ("Build the frontend — Do you want to proceed?").
function questionOf(text) {
  const lines = text.split(/\r?\n/).filter((l) => !l.startsWith("[hc]")).map(unbox);
  let o = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^(?:[❯›>]\s*)?1\.\s+\S/.test(lines[i])) { o = i; break; }
  if (o < 0) return null;
  const above = (from) => { for (let i = from - 1; i >= 0 && i >= o - 12; i--) if (lines[i] && !isRule(lines[i])) return i; return -1; };
  const q = above(o);
  if (q < 0) return null;
  const c = /\?$/.test(lines[q]) ? above(q) : -1;
  const about = c >= 0 && lines[c].length <= 100 && !/^●/.test(lines[c]) ? lines[c] : null;
  return tidy(about ? `${about} — ${lines[q]}` : lines[q]);
}

async function saidBy(terminal) {
  const r = await hc(["read", terminal, "--lines", "160"]).catch(() => null);
  if (!r || r.code !== 0 || !r.stdout) return null;
  const status = agents().find((a) => a.address === terminal)?.status;
  return status === "blocked" ? questionOf(r.stdout) ?? answerOf(r.stdout) : answerOf(r.stdout);
}

// ---- the agent's Pokémon cries when it finishes ------------------------------------
// Herdr's "done" sound is a silent file (settings.json sounds.done: "sounds/genz-silence.mp3"), so
// the cry is the only sound; pokemon-agents keeps the cries of the Pokémon on its strip. An agent
// whose Pokémon has no cry on disk gets Pikachu's. Any other done sound, or sounds off: no cry.
const SILENT_DONE = /genz-silence\.mp3$/;
async function cry(terminal) {
  const s = settings()?.sounds ?? {};
  if (s.enabled === false || !SILENT_DONE.test(String(s.done ?? ""))) return;
  const a = agents().find((x) => x.address === terminal);
  const dex = a?.pane ? shared("pokemon-agents")?.panes?.[a.pane] : null;
  const dir = `${appHome()}/data/pokemon-agents/cries`;
  for (const file of [dex ? `${dir}/${dex}.mp3` : null, `${dir}/25.mp3`]) {
    if (file && (await fs.exists(file).catch(() => false))) { playSound(file); return; }
  }
}

// ---- while you were away ----------------------------------------------------------
// Alerts that came while Herdr wasn't in front, newest last, one per agent (shared, for genz-chrome).
const AWAY = "genz-toast.away";
function keepAway(item) {
  const list = (Array.isArray(shared(AWAY)) ? shared(AWAY) : []).filter((x) => x.terminal !== item.terminal);
  setShared(AWAY, [...list, item].slice(-12));
}
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`;
};

// Herdr's own alerts ("<agent> finished", "<agent> needs you") carry agent.focus {terminal}.
function alertTerminal(p) {
  const a = p.action;
  return a?.name === "agent.focus" && typeof a.args?.terminal === "string" ? a.args.terminal : null;
}

export default class Toast extends View {
  init(_given, cx) {
    const p = props() ?? {};
    if (p.recap) { this.recap = [...p.recap].reverse().slice(0, 6); return; } // newest first
    const terminal = alertTerminal(p);
    if (!terminal) return;
    const w = window();
    const away = w?.platform === "windows" && !w.active;
    const finished = / finished$/.test(p.title ?? "");
    if (finished) cx.spawn(async () => { await cry(terminal).catch(() => {}); });
    cx.spawn(async (cx) => {
      // The alert can land a moment before the agent's last lines are drawn.
      await cx.sleep(700);
      const said = await saidBy(terminal).catch(() => null);
      if (said) { this.said = said; cx.notify(); }
      if (w && !w.active) keepAway({ terminal, title: (p.title || "Herdr").replace(/ (finished|needs you)$/, ""), said, where: p.body ?? "", kind: finished ? "done" : "blocked", at: Date.now() });
      if (!away) return;
      const exe = await helper();
      const args = said ? ["show", p.title || "Herdr", said, terminal, p.body ?? ""] : ["show", p.title || "Herdr", p.body ?? "", terminal];
      if (exe) await exec(exe, args, { timeout: 15000 }).catch(() => null);
    });
  }

  // The recap: alerts that came while you were away, newest first; a row goes to its agent.
  renderRecap(cx) {
    const t = theme();
    const p = props() ?? {};
    const close = () => closeOverlay(p.overlay);
    return v_flex().id("recap").size_full().bg(t.popover).px(10).pt(10).pb(8).gap(2)
      .child(h_flex().items_center().gap(8).px(6).pb(4)
        .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child(`While you were away · ${p.away ?? ""}`))
        .child(div().id("recap-close").size(22).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Close")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); close(); })
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
      .children(this.recap.map((x, i) => {
        const live = agents().some((a) => a.address === x.terminal);
        return h_flex().id(`recap-${i}`).items_start().gap(10).px(6).py(6).rounded(8)
          .when(live, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            if (live) run("agent.focus", { terminal: x.terminal });
            this.recap = this.recap.filter((y) => y !== x);
            if (!this.recap.length) close(); else cx.notify();
          })
          .child(div().mt(5).size(8).flex_none().rounded(4).bg(x.kind === "blocked" ? t.blocked : t.done))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(h_flex().gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(live ? t.foreground : t.dim).child(x.title))
              .child(div().flex_none().text_size(11).text_color(t.dim).child(x.kind === "blocked" ? `needs you · ${ago(x.at)}` : ago(x.at))))
            .child(div().max_h(34).overflow_hidden().text_size(12).text_color(t.muted).child(x.said || x.where || "")));
      }));
  }

  render(cx) {
    if (this.recap) return this.renderRecap(cx);
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(this.said ?? p.body), (el) => el.child(text(this.said ?? p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
