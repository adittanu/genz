// genz: Herdr's toast, plus a Windows notification while Herdr isn't the window in front.
// Herdr posts a toast when an agent needs you or finished while you weren't looking, and plays
// its sound. Inside the window that's enough; over a browser only the sound got through. So
// while the window isn't active (another app in front, or minimized), an agent's alert is also
// handed to Windows by notify.cs (compiled once into data/genz-toast/). Clicking it brings Herdr
// forward on that agent. Other notifications (a mod's error, a login hint) stay in the window.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, window, exec, appHome } from "herdr";
import * as fs from "fs/promises";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

const HELPER_VER = 1; // in the helper's file name: raise it when notify.cs changes, and it is compiled again.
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

// Herdr's own alerts ("<agent> finished", "<agent> needs you") carry agent.focus {terminal}.
function alertTerminal(p) {
  const a = p.action;
  return a?.name === "agent.focus" && typeof a.args?.terminal === "string" ? a.args.terminal : null;
}

export default class Toast extends View {
  init(_given, cx) {
    const p = props() ?? {};
    const w = window();
    const terminal = alertTerminal(p);
    if (w?.platform !== "windows" || w.active || !terminal) return;
    cx.spawn(async () => {
      const exe = await helper();
      if (exe) await exec(exe, ["show", p.title || "Herdr", p.body ?? "", terminal], { timeout: 15000 }).catch(() => null);
    });
  }

  render(cx) {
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
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
