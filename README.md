# genz

**A Herdr layout for people who run a lot of agents.** One calm sidebar with your spaces, a card-style agents list, and a **Settled** shelf (the "put it away" idea from T3 Code) that tidies finished agents for you.

![genz: a background agent finishes, Windows shows its answer, and the reply goes back from its card](preview.gif)

> Bahasa Indonesia ada di bagian bawah.

## Highlights

- **Settled shelf.** Hover a finished agent and press the archive icon to put it away. It leaves the list and waits on a slim shelf at the bottom of the sidebar. An agent the layout can start again (Claude, Kiro, OpenCode, CodeBuddy, Codex on this machine) is **parked** at once: settling alone would keep it running, and a Claude Code holds about 500 MB. Others (another machine, no known resume command) show the circle-check instead and are only settled.
- **Auto-settle after 3 idle days.** Agents that have been idle for 3 days (the default) settle themselves. Click the `auto 3d` pill on the shelf header to step through 1d, 3d, 7d, 14d or off.
- **Comes back by itself.** A settled agent returns to the list when it starts working or needs you again, or when it finishes a new turn. Looking at it doesn't bring it back.
- **Park: free the memory, keep the place.** A settled agent keeps running and keeps its memory. Press the archive icon on its shelf row (or let the `park` pill do it: 1d, 7d, 14d, 30d after an agent auto-settled, or off) and the agent is closed but stays on the shelf, dimmed. Click it to start it again with the agent's own resume command, in its old space and folder. Works for Claude, Kiro, OpenCode, CodeBuddy and Codex. Idle ages come from the core's own `status_ms`, so an agent that has been idle for a week shows `7d` even if the layout was installed today.
- **Spaces or Agents, one at a time.** A `Spaces | Agents` switch at the top of the sidebar flips between the two lists; the Agents side keeps its needs-you and working counts on the switch, so you see them from Spaces too.
- **No scrollbars in the sidebar.** Spaces and Agents still scroll with the wheel, they just don't draw a bar.
- **Agents as cards.** Program icon with a state badge (spinner, dot), title, project and branch, time since the last change. Sections: Needs you, Done, Working (docked tray), Idle. Pin, settle and close sit on the card's hover.
- **Terminals in the same list.** Plain terminals (shells, ssh, dev servers) get a `Terminals` group under the agents, so you don't hunt for them through spaces and the `+N` tab list. Each card is titled by what tells it apart: the command running in it (`npm run dev`, `ssh vps`), else the tab's name, else its folder; the line under it says where it is and its branch. Running ones come first, with a dot on the icon and how long they have run; idle ones follow by when you last used them, and all but the first five fold into `N more`. Click a card to go there; an idle one closes from its hover. The switcher (`ctrl-shift-a`) lists and searches them too.
- **A brand-new agent reads where it runs.** A Claude you just opened (before its first message) is listed as `Claude Code · oot`, with `oot` as its place, taken from its terminal's live folder. It no longer reads as the tab's number under the space the tab was made in.
- **Tabs follow their folder into its space.** Herdr only makes a space on request, so a `cd` in a terminal never added one. Now a single-pane tab whose terminal holds still (5 s) in a folder outside its space moves to the space of that folder, and a space is made for the folder's project root (a saved project, else the git top, else the folder) when there is none. It never moves a tab while its agent is working or waiting on you, never splits a tab with panes, and leaves a space's only tab alone (that space already names itself after it). The terminal keeps running; the view stays where you were. The folder button in the Spaces header turns it off (shared key `spaces.follow`).
- **Spaces with worktrees.** Colored avatars, repo and branch tails (`↑2 ↓1`), worktrees nested under their repo, machine groups when you use ssh machines.
- **A calm tab bar.** It shows the tab you're on and the tabs that need you; the rest fold into a `+N` list. You go between agents from the sidebar, where every one already has a card.
- **Windows notifications while you're elsewhere.** Herdr plays a sound and shows a toast inside its window when an agent finishes or needs you. While another app is in front (or Herdr is minimized), `genz-toast` also hands that alert to Windows, so it pops up over your browser and waits in the Action Center. Clicking it brings Herdr forward on that agent. Inside the window nothing changes.
- **Its Pokémon cries when an agent finishes.** In place of Herdr's chime you hear that agent's Pokémon, so you know which one is done without looking. Needs Herdr's done sound set to the silent file (see Install).
- **While you were away.** Back in Herdr after two minutes or more in another app, a small window lists the agents that finished or need you meanwhile, each with what it said; click one to go there.
- **Reply from the card.** Hover an agent in the sidebar and press the reply arrow: a box opens under its card, and what you type goes to that agent (Enter) without leaving the tab you're on.
- **Pokédex.** A tab with every Pokémon your agents have had, by generation, the rest as shadows, and the shiny ones marked (the `Pokédex` button on the strip).
- **Alerts that say what happened.** The toast (in the window and in Windows) shows the start of the agent's last answer, or the question it waits on, instead of the space and terminal. While Herdr is behind another app its taskbar button also flashes until you come back, and the window title counts what waits for you (`Herdr · 2 need you · 1 done`), so Alt-Tab shows it too.
- **One name per agent.** Tabs name themselves after the agent's session title and keep following it (never touching tabs you named), and the agent's card and Pokémon use that same name.
- **Pane headers on hover.** The `Claude Code · folder` header with split, zoom and close shows only while the pointer is on the pane.
- **Tool buttons.** Files, Changes, Quota, SSH, Insights and Poké Ball folded behind one chevron (only the ones that are on show until you unfold them).
- **SFTP from SSH Hosts.** Press `F` on a saved host (or its folder button) and its files open in a tab of their own: folders and breadcrumbs, a filter that also takes a path, upload by button or by dropping files, download, new folder, rename, delete, and a transfers list with progress and cancel. `Shift+F` opens it in a split. Windows, with Git for Windows installed.
- A black Kreat header (a matte black app-icon tile with the wave mark, the name in Geist, a hairline under it) and switches in black tracks, bordered pane cards, and no status bar: the machine and branch sit in the corner of the Pokémon strip. The chrome (sidebar, tab bar, Pokémon strip) is near-black (`#0a0a0b`, the layout's `colors.chrome`) and the interface text is Geist (the layout's `ui_font`; terminals keep your font); everything else uses theme colors, so any Herdr theme works.

## What's in this repo

```
genz/
├─ layouts/genz.json            the layout
├─ layouts/genz-preview.svg     the picture Herdr's settings screen shows
├─ backgrounds/ocean-header.png the old photo header (unused; the brand block's `background` can bring it back)
├─ keys.json                    keys the mods expect (merge it, don't replace yours)
├─ mods/
│  ├─ genz-chrome/   brand row + footer
│  ├─ genz-spaces/   spaces list
│  ├─ genz-agents/   agents list, Terminals group, Settled shelf, reply from a card
│  ├─ genz-tabs/     tab bar
│  ├─ genz-toast/    notifications: Herdr's toast, plus a Windows notification while Herdr isn't in front
│  ├─ projects/      helper: projects, worktrees, new-agent flow, menus, peek
│  ├─ projects-ui/   helper: the projects mod's dialogs and pickers
│  ├─ quota/         helper: 9Router quota panel
│  ├─ apple-notes/   helper: notes window
│  ├─ insights/      helper: usage analytics tab
│  ├─ ssh-hosts/     helper: SSH host manager tab
│  ├─ sftp/          helper: SFTP file browser for a saved host, opened from SSH Hosts
│  └─ pokemon-agents/ a strip where each agent roams as a pixel Pokémon (any of the 974 from Gen 1 to 9 that SpriteCollab animates; right-click one to choose, by generation or by name; it cries when its agent finishes; a Pokédex tab keeps every one your agents have had; it gains two levels for every turn its agent finishes and evolves at the right level, one in a hundred is shiny, and it falls over when its agent hits an error): it walks and shows off moves while its agent works, hops when it needs you, celebrates when it's done, and sits about, then naps, when idle (Hide/Show on the strip folds it; Poké Ball button or ctrl-shift-y hides it)
├─ RECIPE.md                    a brief another agent can build the layout from
├─ preview.gif                  the animation at the top of this page (made-up agents and projects)
└─ preview.png                  its still
```

It also uses shipped Herdr mods (`pane`, `files`, `changes`, `workspace-chrome`, `menu`, `new-menu`, `worktree`, `machine-add`), which every Herdr install already has.

## Install

**Easiest:** open Herdr and ask your agent:

> Add the layout from https://github.com/adittanu/genz

Herdr's `AGENTS.md` tells it to read `RECIPE.md` and every file, say what the mods touch, copy without overwriting, check each mod and switch to the layout.

**By hand** (Herdr home is `~/.config/herdr-app`; on Windows `C:\Users\<you>\.config\herdr-app`):

```sh
git clone https://github.com/adittanu/genz.git && cd genz
H=~/.config/herdr-app
mkdir -p "$H/backgrounds"
cp layouts/* "$H/layouts/"
cp backgrounds/* "$H/backgrounds/"
mkdir -p "$H/sounds" && cp sounds/* "$H/sounds/"
# for the Pokémon cries: in settings.json, "sounds": { "enabled": true, "done": "sounds/genz-silence.mp3" }
cp -rn mods/* "$H/mods/"          # -n: never overwrite a mod you already have
# merge keys.json into your own keys.json by hand
herdr-app check "$H/mods/genz-agents"   # repeat for each mod
herdr-app do layout.switch --name genz
```

PowerShell:

```powershell
git clone https://github.com/adittanu/genz.git; cd genz
$H = "$HOME\.config\herdr-app"
New-Item -ItemType Directory -Force "$H\backgrounds" | Out-Null
Copy-Item layouts\* "$H\layouts\" -Force
Copy-Item backgrounds\* "$H\backgrounds\" -Force
New-Item -ItemType Directory -Force "$H\sounds" | Out-Null; Copy-Item sounds\* "$H\sounds\" -Force
Get-ChildItem mods -Directory | Where-Object { -not (Test-Path "$H\mods\$($_.Name)") } | Copy-Item -Destination "$H\mods" -Recurse
herdr-app do layout.switch --name genz
```

If a mod name is already taken on your machine (`projects`, `quota`, `insights`...), rename the new folder and the `mod` names that point at it in `layouts/genz.json`, plus the `mods/<name>/` icon paths inside it.

Switch back any time with `ctrl-shift-l`. Remove it by deleting `layouts/genz.json` and the `mods/` folders you copied.

## Using Settled

| You do | What happens |
|---|---|
| Hover a finished agent, press the archive icon | It is parked: closed (memory freed) and kept on the shelf to resume. An agent that can't be resumed shows the circle-check and is only settled. |
| Click the shelf header | Fold or open the shelf (folded at first). |
| Hover a settled row, press the undo arrow | Back in the list, idle clock restarted. |
| Hover the shelf header, click `auto 3d` | Cycle the auto-settle time: 1d, 3d, 7d, 14d, off. (The `park` and `auto` pills show only while the header is hovered.) |
| Hover a settled row, press the archive icon | **Park** it: the agent is closed (memory freed) and stays on the shelf, dimmed. |
| Hover the shelf header, click `park off` | Cycle how long an auto-settled agent keeps running before it is parked: 1d, 7d, 14d, 30d, off. |

Parked agents are stored in the mod's localStorage (`parked`): title, agent, folder, space, time. Resume runs `claude --continue`, `kiro-cli chat --resume`, `opencode --continue`, `codebuddy --continue` or `codex resume --last`. When other agents (running or parked) share the same folder, "the latest session" could be someone else's, so it opens the agent's own picker instead (`claude --resume`, `kiro-cli chat --resume-picker`, `codebuddy --resume`, `codex resume`). Herdr does not expose session ids, so that is the best a layout can do. Agents on other machines and agents without a known resume command can't be parked. (`settled=<ms>:<turn>`), so it survives restarts of the window, ends with the terminal, and every Herdr client sees the same shelf. The auto-settle time is the shared key `agents.settleDays` (`0` = off). The code is in `mods/genz-agents/main.js` (look for `// genz:`).

## Good to know before you install

- **Network:** the Quota panel talks to the 9Router URL you type in; its password is saved as plain text in `data/9router-quota.json`. The Pokémon strip downloads each Pokémon's sprite sheets from GitHub (PMDCollab SpriteCollab) the first time it shows, and its picker downloads one icon sheet from play.pokemonshowdown.com, where each Pokémon's cry comes from too.
- **Programs it runs:** `git`, `hc`, `curl` (Quota), `claude` (only if you use the branch-naming feature). On Windows the layout and its helper mods need no POSIX tools: folders, files and waits go through Herdr's `fs` and PowerShell. `sh` is only used to reach other ssh machines.
- **Windows notifications:** `genz-toast` compiles `notify.cs` once with .NET Framework's `csc.exe` and registers a `herdr-genz:` link for your user (`HKCU\Software\Classes\herdr-genz`); a notification click opens that link. It only ever shows an agent, so a `herdr-genz:` link a web page opens can do nothing else. Delete that key if you remove the mod.
- **SFTP:** the `sftp` mod compiles its `helper.cs` once with .NET Framework's `csc.exe` (into `data/sftp/`) and runs it in the background. The helper keeps one sftp connection open per tab, so a folder opens in one round trip, and listens on 127.0.0.1 only, behind a random token. It runs Git for Windows' `sftp` (Windows' own `sftp` can't be driven this way) through Windows' `ssh`, so your `~/.ssh/config`, keys, agent and `known_hosts` apply: a server it has never seen is added to `known_hosts`, a server whose key changed is refused. A saved password is read from `data/ssh-hosts.json` when the tab connects and is never written into the layout. The helper closes a connection after 10 idle minutes and quits after 15.
- **Files outside its folder:** Insights reads your Claude and Codex session logs (`~/.claude/projects`, `~/.codex/sessions`) to build usage numbers. The `projects` mod can start Claude to name branches, and writes under `data/projects/`.
- Tested on Herdr 0.1.x on Windows.

## Credits

Built on Herdr's `main` layout and shipped mods. The Settled idea follows T3 Code's sidebar.

---

## Bahasa Indonesia

**genz** adalah layout Herdr untuk yang menjalankan banyak agent. Sidebar-nya tenang, tanpa scrollbar, dengan daftar agent berbentuk kartu dan rak **Settled** ala T3 Code.

- Arahkan kursor ke agent yang sudah selesai, klik ikon arsip: agent masuk ke rak **Settled** di bawah sidebar dan langsung di-**park** (terminalnya ditutup supaya RAM-nya lepas, sekitar 500 MB untuk Claude Code), lalu bisa dilanjutkan lagi dari rak. Agent yang tidak bisa dilanjutkan (di mesin lain, atau tanpa perintah resume) memakai ikon centang-lingkaran dan hanya di-settle.
- Pil `park` dan `auto` baru muncul saat kursor di atas header rak. Pil `park` mengatur kapan agent yang otomatis di-settle ditutup: 1d, 7d, 14d, 30d, atau mati.
- Agent yang **idle 3 hari** (default) otomatis masuk Settled. Klik pil `auto 3d` di header rak untuk ganti: 1d, 3d, 7d, 14d, atau mati.
- Agent baru yang belum mulai (Claude yang baru dibuka) tampil sebagai `Claude Code · oot`, dengan folder tempat terminalnya berjalan sebagai konteks, bukan nomor tab dan nama space lama.
- Tab ikut foldernya: kalau terminal sebuah tab diam 5 detik di folder di luar space-nya (misalnya setelah `cd`), tab pindah ke space folder itu, dan space baru dibuat bila belum ada. Tab tidak dipindah saat agent-nya bekerja atau menunggu kamu. Tombol folder di header Spaces mematikannya.
- Notifikasi Windows: saat kamu sedang di browser atau app lain (atau Herdr diminimize), agent yang selesai atau butuh kamu juga muncul sebagai notifikasi Windows, bukan cuma bunyi. Klik notifikasinya untuk kembali ke Herdr, langsung ke agent itu. Selama Herdr ada di depan, cukup toast Herdr seperti biasa.
- Strip Pokémon sekarang memakai semua generasi (Gen 1 sampai 9, 974 Pokémon yang punya animasi jalan di SpriteCollab). Klik kanan sebuah Pokémon untuk memilih: pilih generasinya, atau cari nama atau nomornya.
- Saat agent selesai, yang terdengar suara khas Pokémon-nya, bukan bunyi standar Herdr (perlu `sounds.done` di settings.json diarahkan ke `sounds/genz-silence.mp3`).
- Kembali ke Herdr setelah 2 menit atau lebih di app lain: jendela kecil "While you were away" mendaftar agent yang selesai atau butuh kamu, lengkap dengan ringkasannya. Klik untuk ke agent itu.
- Balas dari kartu: arahkan kursor ke agent di sidebar, klik panah balas, ketik, Enter. Pesannya terkirim ke agent itu tanpa pindah tab.
- Pokédex: tombol `Pokédex` di strip membuka tab berisi semua Pokémon yang pernah dimiliki agent kamu, per generasi; yang belum pernah muncul tampil sebagai bayangan.
- Notifikasi sekarang berisi awal jawaban terakhir agent (atau pertanyaan yang ditunggunya), bukan cuma nama space. Selama Herdr di belakang app lain, tombol Herdr di taskbar berkedip sampai kamu kembali, dan judul window-nya menghitung agent yang menunggu (`Herdr · 2 need you · 1 done`).
- Pokémon ikut tumbuh: tiap giliran agent selesai menambah 2 level, dan di level yang pas ia berevolusi (Charmander di Lv 16, Charmeleon di Lv 36). Satu dari seratus muncul shiny. Kalau agent-nya error, Pokémon-nya jatuh dan rebahan sampai agent jalan lagi.
- Agent keluar dari Settled sendiri kalau bekerja lagi, butuh kamu, atau menyelesaikan giliran baru.
- Lama idle dihitung dari stempel waktu core (`status_ms`), jadi agent yang sudah idle seminggu sebelum layout dipasang tetap terhitung seminggu.
- SFTP: di tab SSH, tekan `F` pada sebuah host (atau tombol folder di barisnya) untuk membuka file-nya di tab sendiri: telusuri folder, upload (tombol Upload atau seret file ke sana), download, folder baru, ganti nama, hapus, dengan daftar transfer yang ada progres dan tombol batal. `Shift+F` membukanya di split. Butuh Windows dan Git for Windows.
- Pasang: minta agent kamu, "Add the layout from https://github.com/adittanu/genz", atau salin `layouts/`, `backgrounds/` dan `mods/` ke `~/.config/herdr-app` (lihat bagian Install di atas), lalu `herdr-app do layout.switch --name genz`.
- Catatan privasi: panel Quota memakai server 9Router milikmu (password disimpan plain text), dan Insights membaca log sesi Claude/Codex lokal.
