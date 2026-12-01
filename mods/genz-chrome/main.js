// Sidebar chrome: the brand row (over the layout's gradient) and the footer.
import { View, div, svg, Background, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, shared, setShared, updates, layout, agents, setWindowTitle, openOverlay } from "herdr";

const ICON = (n) => `mods/workspace-chrome/${n}.svg`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// genz: `alpha` gives a #rrggbb color an opacity; anything else (a theme color by name) is used as it is.
const hex = (c) => typeof c === "string" && /^#[0-9a-f]{6}/i.test(c);
const alpha = (c, a) => (hex(c) ? `${c.slice(0, 7)}${Math.round(a * 255).toString(16).padStart(2, "0")}` : c);
const BRAND_FONT = "Geist"; // ships with Herdr
// Kreat's own blue (a brand keeps its color under any theme): the tile runs from sky to deep sea.
const BRAND = { light: "#5ab8ff", deep: "#1f4fd1", glow: "#3d8bff" };
// A gradient is painted as a path (an element's bg takes only a color). Coordinates are fractions
// of the element, so they follow zoom: a rectangle, and a rounded one (corner r, in % of the side).
const RECT = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
function ROUND(r) {
  const a = `${r}%`, b = `${100 - r}%`;
  return PathBuilder.fill().move_to(a, "0%").line_to(b, "0%").curve_to("100%", a, "100%", "0%").line_to("100%", b)
    .curve_to(b, "100%", "100%", "100%").line_to(a, "100%").curve_to("0%", b, "0%", "100%").line_to("0%", a)
    .curve_to(a, "0%", "0%", "0%").close().build();
}
// globalThis: this file's `window` is Herdr's (the app window's state), not GPUI's.
const paint = (path, from, to, angle) => globalThis.window.paint_path(path, Background.linear_gradient(angle, from, to))
  .absolute().top(0).left(0).size_full();

const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// genz: the footer is one row (Notes | Settings) in the full sidebar and two stacked icons in the rail,
// so its block follows the sidebar's width. Asked once per change; it settles once the layout matches.
const FOOTER_PX = { row: 42, rail: 68 };
let footerAsked = null;
function fitFooter(collapsed) {
  const want = collapsed ? FOOTER_PX.rail : FOOTER_PX.row;
  const have = find(layout(), "sidebar-footer")?.size?.px;
  if (have === undefined || have === want) { footerAsked = null; return; }
  if (footerAsked === want) return;
  footerAsked = want;
  run("layout.resize", { id: "sidebar-footer", px: want });
}

// genz: the OS window's title counts the agents waiting on you, so Alt-Tab and the taskbar's
// preview show it while another app is in front: "Herdr · 2 need you · 1 done". Plain "Herdr"
// (null) when none. Set from the brand row's render, only when it changes.
let titleSet;
function syncTitle() {
  const list = agents();
  const need = list.filter((a) => a.status === "blocked").length;
  const done = list.filter((a) => a.status === "done").length;
  const parts = [need && `${need} need${need === 1 ? "s" : ""} you`, done && `${done} done`].filter(Boolean);
  const title = parts.length ? `Herdr · ${parts.join(" · ")}` : null;
  if (title === titleSet) return;
  titleSet = title;
  setWindowTitle(title);
}

// genz: back in Herdr after 2 minutes or more in another app, with agents that finished or need you
// meanwhile: a window lists them (genz-toast's recap; genz-toast keeps those alerts in shared
// "genz-toast.away"). A shorter absence just forgets them: their toasts were enough.
const AWAY = "genz-toast.away";
const AWAY_MS = 2 * 60 * 1000;

function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

export default class WorkspaceChrome extends View {
  init(_p, cx) {
    if (props()?.footer) return;
    cx.timer.every(1000, () => this.watchAway());
  }

  watchAway() {
    const w = window();
    if (!w) return;
    const now = Date.now();
    if (!w.active) { if (this.awaySince == null) this.awaySince = now; return; }
    if (this.awaySince == null) return;
    const since = this.awaySince;
    this.awaySince = null;
    const all = Array.isArray(shared(AWAY)) ? shared(AWAY) : [];
    if (!all.length) return;
    setShared(AWAY, []);
    const items = all.filter((x) => x.at >= since);
    if (now - since < AWAY_MS || !items.length) return;
    const mins = Math.round((now - since) / 60000);
    const n = Math.min(items.length, 6);
    openOverlay({
      mod: "genz-toast", kind: "window", key: "genz-recap", width: 440, height: 52 + 60 * n,
      props: { recap: items, away: mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m` },
    });
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    if (props()?.footer) {
      fitFooter(collapsed);
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).flex_none().items_center().rounded(8)
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(icon.startsWith("mods/") ? icon : ICON(icon)).size(14))
        .when(!collapsed, el => el.child(label))
        .when(collapsed, el => el.tooltip(label));
      const notes = row("notes", "mods/genz-chrome/notes.svg", "Notes", false, () => run("mod.open", { name: "apple-notes" }));
      const settings = row("settings", "settings", "Settings", false, () => run("app.settings"))
        .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent)));
      // genz: one row in the full sidebar, Notes left and Settings right; stacked icons in the rail.
      const box = collapsed ? v_flex().justify_center() : h_flex().items_center().gap(4);
      return box.size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).text_size(13)
        .child(notes)
        .when(!collapsed, el => el.child(div().flex_1()))
        .child(settings);
    }
    syncTitle();
    // genz: the brand row paints itself (the layout block has no background): the sidebar's own
    // color with a soft glow of Kreat's blue from the left, and a hairline under it that fades from
    // that blue into the border. On it, the Kreat mark in an app-icon tile (sky to deep blue, with a
    // light edge) and the name in Geist; the sidebar toggle at the right.
    const toggle = div().id("sidebar-toggle").size(26).flex_none().flex().items_center().justify_center().rounded(7)
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(toggleSidebar).tooltip("Toggle sidebar")
      .child(svg(ICON("sidebar")).size(15));
    return div().relative().size_full().bg(t.chrome)
      .child(paint(RECT(), Background.stop(alpha(BRAND.glow, 0.12), 0), Background.stop(alpha(BRAND.glow, 0), 0.6), 90))
      .child(div().absolute().left(0).right(0).bottom(0).h(1)
        .child(paint(RECT(), Background.stop(alpha(BRAND.glow, 0.55), 0), Background.stop(t.border, 0.55), 90)))
      .child(h_flex().absolute().inset_0().pl(collapsed ? 9 : 14).pr(10).gap(10).items_center()
        .when(window()?.platform === "macos" && !collapsed, el => el.pl(76))
        .when(!collapsed, el => el
          .child(div().relative().size(24).flex_none().rounded(7).flex().items_center().justify_center().shadow_sm()
            .child(paint(ROUND(29), BRAND.light, BRAND.deep, 145))
            .child(div().absolute().top(0).left(0).size_full().rounded(7).border_1().border_color(alpha("#ffffff", 0.18)))
            .child(svg("mods/genz-chrome/kreat-tile.svg").size(15).text_color("#ffffff")))
          .child(div().flex_1().min_w(0).truncate().font_family(BRAND_FONT).font_semibold().text_size(14.5)
            .text_color(t.foreground).child("Kreat")))
        .when(!(collapsed && window()?.platform === "macos"), el => el.child(toggle)));
  }
}
