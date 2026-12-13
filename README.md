# TEC Match Recorder

A one-button recording station for fighting game tournaments (Super Smash Bros. Ultimate, Tekken 8, Street Fighter 6),
built by Texas Esports Collective for its own events and released under the MIT license for any TO to use. It sits next to OBS or vMix on the capture PC: the operator picks the set being played (live from the
start.gg bracket) or types the players, hits **Start**, and when the set ends hits **End & Save**. The app stops the
recording, renames the file to a proper VOD title, logs it, and is ready for the next set.

```
2026-10-06 C - San Japan 2026 Winners Quarters - Liva (Pikachu) Vs. Leffen (Fox) Smash Ultimate - SSBU.mp4
```

Internet is used when available (live bracket updates from start.gg) and never required: with no connection, the
last-synced bracket and manual entry keep working, and sync resumes on its own.

## Screenshots

The recorder's own pages in the Metroplex Major theme, layered over Smash Ultimate gameplay the way OBS layers
them, with made-up player and caster names (the in-game name tags are blurred). The grey CAMERA boxes are where OBS
shows the cameras.

**Stream overlay** over the gameplay: names, score, round, games won, the player cam between the two players' HUD,
and the rotating promo line and crown in the corners.

![Stream overlay](docs/screenshots/overlay.png)

**Instant replay** on air: the REPLAY badge with a bar under it that counts down the replay, and the clip itself a
little faded so viewers can tell it already happened.

![Instant replay](docs/screenshots/replay.png)

**Casters** scene: gameplay and camera windows, the set and score above, one or two name cards, and the player cam.

![Casters scene](docs/screenshots/casters.png)

**Starting Soon** and **BRB**: the up-next set, a message typed in the dashboard, the countdown and register link.

![Starting Soon scene](docs/screenshots/starting_soon.png)

![BRB scene](docs/screenshots/brb.png)

The dashboard's **Stream screens** panel, where the message and the caster cards are typed:

![Stream screens panel](docs/screenshots/dashboard_screens.png)

The dashboard in **Broadcast mode**: the live Program and Preview pictures with the scene buttons, and instant
replay beside them (captured against a test pattern in OBS).

![Broadcast mode](docs/screenshots/dashboard_broadcast.png)

## Requirements

- Windows PC with the capture card (any Windows 10/11 machine works).
- **OBS Studio 28 or newer** (the WebSocket server is built in; tested with OBS 32 and 33), **or vMix** with its Web
  Controller turned on (see [Using vMix instead of OBS](#using-vmix-instead-of-obs)).
- **Node.js 22 or newer** (LTS download from https://nodejs.org). No other installs, no `npm install`.

Get the code by downloading the repository as a zip or with `git clone`, then run `Start Recorder.bat` (or `node server.js`).
Settings in the dashboard writes `data/config.json` on first save; `data/config.example.json` shows the shape if you
prefer to create it by hand. Nothing else needs to exist before the first start.

On the first start a **setup checklist** opens: OBS (or vMix) connection, recording folder, start.gg bracket, character art and a
test recording, each with a green, yellow or grey mark. None of it is mandatory; tick *Don't open this at startup*
and it lives on under Settings, About and maintenance.

## First-time setup (5 minutes)

1. **OBS: Tools, then WebSocket Server Settings.** Tick *Enable WebSocket server*, keep port 4455, OK. When OBS runs
   on the same PC as the recorder, the recorder reads the port and password OBS saved and connects by itself, so
   there is nothing to copy. (It looks in OBS's settings folder, or beside a portable OBS that is running. If the
   server is off and OBS is closed, the setup checklist offers **Turn it on**.) For OBS on another PC, click *Show
   Connect Info* and copy the password into Settings.
2. **OBS recording settings** (Settings, Output, Recording):
   - Recording format **MKV** or **Hybrid MP4**. Both survive a crash or power blip; avoid plain MP4.
     OBS's "Automatically remux to mp4" option is fine either way, the app waits for the remux to finish.
   - 1080p60 output, hardware encoder (NVENC, AMD AMF or QuickSync) if the PC has one.
     15 Mbps is about 7 GB per hour, so a full day of locals fits comfortably under 100 GB.
   - Recording path: any folder on a drive with space (the app reads this from OBS automatically).
   - If the same OBS also streams (VGBootCamp caps streams at 6000 kbps), keep the recording on its own
     higher-quality encoder. The recorder never touches the stream output.
3. Double-click **`Start Recorder.bat`**. A console window stays open (leave it) and the dashboard opens at
   http://localhost:8420. Windows Firewall may ask about Node.js: allow it if you want to control the recorder
   from a phone or tablet on the same Wi-Fi; otherwise it doesn't matter.
4. In the dashboard click **Settings**:
   - **OBS WebSocket**: nothing to do for OBS on this PC (see step 1). The OBS chip in the header turns green.
   - **start.gg live sync** (optional): paste the event URL (the page that shows the bracket, e.g.
     `https://www.start.gg/tournament/san-japan-2026/event/ultimate-singles`) and an API token.
     **Get a token at start.gg** opens start.gg's Developer Settings (sign in first): *Create new token*, any
     description, copy it, paste it. The recorder checks it with start.gg as soon as it is pasted and shows whose
     account it belongs to. start.gg only gives tokens to a signed-in person, so this one step stays by hand.
     The bracket appears within seconds and refreshes itself every 45 s while online.
   - **Event**: titles use the start.gg tournament name unless you type one here.

Settings live in `data/config.json` on this PC only. The start.gg token is saved once per PC, in
`%APPDATA%\TEC Match Recorder\startgg.json`, so every copy of the recorder on that PC uses it: a new release
unzipped beside the old one, a second station folder, or a fresh install all find it without anyone pasting it
again. A copy that saved its own token in an older version moves it there on first start. **Forget token** in
Settings removes it from the PC (for a borrowed PC, or before handing a station on). The token never leaves the
machine.

## Using vMix instead of OBS

1. **vMix: Settings, Web Controller.** Tick *Enable* and keep port 8088. A user name and password are optional.
2. **vMix: Settings, Recording.** Pick the folder and format there. The recorder starts and stops vMix's own
   recording, so whatever vMix records is what gets renamed.
3. **Recorder: Settings, Production software: vMix**, then Save. Leave the host at `127.0.0.1` when vMix runs on the
   same PC. The header chip reads **vMix connected**.
4. Run **Test recording** (setup checklist or Settings, About and maintenance) once. vMix reports the file it writes,
   and that tells the recorder which folder to watch for disk space.

Everything else works the same: pick the set, Start, End & Save. Stopping the recording from inside vMix is
noticed and the file is still labelled. Differences from OBS:

- **Overlay**: **Add overlay to vMix** adds a Browser input called "TEC Overlay" and puts it on the first free overlay
  channel (or the one picked in Settings), so the names sit over whatever is in Program. If your project is not
  1920x1080, set the Browser input to 1920x1080 in its own settings.
- **Character detection** reads vMix snapshots, which vMix saves as files, so it needs vMix on the same PC as the
  recorder. Pick the gameplay input under Settings, Character detection, or leave it on Program output.
- **Training scans** play old recordings through OBS, so they stay OBS-only. Reviewing frames works with vMix.
- vMix versions that do not report the recording's file name still work: the recorder takes the newest video in the
  recording folder (learnt from the first recording, or typed into Settings, vMix).
- **Live output picture** (Broadcast mode) comes from vMix snapshots, so it needs vMix on the same PC and shows 1 to 2
  frames a second.
- **Instant replay** uses vMix's own Instant Replay (4K, Pro and MAX editions); see
  [Instant replay](#instant-replay). It has not been tested on a live vMix yet.

## Event day

The big **How to run the station** button under Start Recording opens the same guide on screen. See
[OPERATOR-CHEATSHEET.md](OPERATOR-CHEATSHEET.md) for the printable one-page version. In short:

1. Tap the set in the bracket list (or type both names). Add characters with **Characters…** if you know them.
2. **START RECORDING** as soon as the players sit down. Names and characters can still be edited while recording.
   Players sat on the wrong sides? Hit the **⇄ swap** button between the two names instead of making them move.
3. When the set is over: **END & SAVE**, then tap it again to confirm. The file is renamed a few seconds later,
   the log at the bottom shows it, and **Copy row** puts a Stream-Bible-ready line on the clipboard.
4. The form clears itself. Next set.

If someone stops the recording from inside OBS, the app notices and labels that file too. If the dashboard tab is
closed or refreshed mid-set, nothing is lost: the recording state lives in the app, not the browser.

## Record mode and Broadcast mode

The **Record | Broadcast** switch in the header changes the dashboard on every device of the station (it is saved in
`data/config.json`). A station that updates opens in Record mode, laid out as before.

- **Record mode** is the VOD station: the bracket, the current set with the big Start / End & Save button, and the
  session log. With *Also in Record mode* ticked in Settings, *Instant replay*, the replay buffer keeps running here
  too and a small **Save clip (last 15 s)** button under the record button saves a highlight clip into the Replays
  folder (see [Instant replay](#instant-replay)).
- **Broadcast mode** is for a station that also runs the stream. Along the top sit **Live output**, with a big
  **Transition** button between Preview and Program and the scene buttons under them, and **Instant replay** beside it. Below them: a narrow bracket list, the
  current set as a compact scoreboard control with a slim record bar, the Stream screens panel, and the session log
  folded (**Show** opens it, and each device remembers). Stream screens and the scene buttons appear in this mode
  only.

**Live output** shows what is cued on the left (Preview, green tag, while OBS Studio Mode is on) and what is on air
on the right (Program, red tag), side by side at the same size as in OBS Studio Mode and vMix, so a one-monitor
station can run the show from the dashboard. The scene button for what is on air is outlined red and the one in
Preview green. A phone stacks the two with Program on top.

The dashboard fits half a screen, for a station that keeps OBS on the other half: below about 1400 pixels wide the
header takes two rows (the controls on top, the status chips under them), and Broadcast mode sets the live pictures
across the top with the current set and the replay panel side by side under them.

- The recorder asks OBS for a small 640-wide JPEG of each scene, about 5 a second for Program and 2 for Preview, one
  request at a time, and only while a dashboard in Broadcast mode is open and on screen. The picture runs about a
  quarter second behind, with no sound.
- **Hide picture** stops it on that device, for a busy PC or a phone on thin Wi-Fi. Each picture uses roughly
  60 KB a second.
- **Smooth picture** (OBS, this device only) plays Program from OBS's **Virtual Camera** instead: full frame rate and
  resolution, about one frame behind, and no snapshots asked of OBS for Program. Ticking it starts the Virtual Camera
  in OBS if it is off (it then runs until it is stopped in OBS, since another app, such as a Discord call carrying the
  feed to remote casters, may be using it too). The browser asks once for camera permission. The camera is a device
  of the OBS PC, and browsers only open cameras on a secure page (http://localhost counts), so it works in a browser
  on the OBS PC; a phone or second laptop keeps the snapshots, and so does a page where the camera does not open.
  Preview stays on snapshots, since OBS has one Virtual Camera, and comes at Program's pace (about 5 a second)
  while no page asks for Program snapshots: the same work for OBS as before. It shows whatever OBS sends it: Program, unless its
  output type was changed in OBS (the gear beside Start Virtual Camera). The cost is OBS copying each output frame
  off the graphics card for the camera, as it does for any webcam feed; the page's memory stays small.
- vMix has no image feed in its API, so with vMix the picture comes from snapshots: 1 to 2 frames a second, and only
  when vMix runs on the recording PC.
- With OBS Studio Mode's *Duplicate scene* option on, an edit made in Preview to the scene that is live can show in the
  Program picture before it reaches air, because OBS draws the edited copy when asked for that scene.

## Instant replay

Press **REPLAY** after a big moment and the last 15 seconds are saved as a clip, ready to play on stream in slow
motion. The recording side is OBS's Replay Buffer; the playback side borrows vMix Instant Replay's event list, speed
presets and "play last event to output".

**One-time OBS setup:** Settings, Output, tick **Enable Replay Buffer** (in Advanced output mode it is the **Replay
Buffer** tab), then OK. OBS only builds the buffer when it applies its output settings, so this is the one step the
recorder cannot take for you. From then on:

- The recorder sets the buffer to the clip length in Settings, *Instant replay* (15 seconds by default) and keeps it
  running in Broadcast mode while OBS is connected. Switching to Record mode stops a buffer the recorder started
  (never one you started in OBS); tick *Also in Record mode* for the Save clip button there. Untick *Keep the replay
  buffer running* to leave the buffer to OBS.
- The buffer reuses the recording encoder, so it adds no second encode and runs alongside a recording. It holds the
  last seconds in memory (about 30 MB for 15 seconds at 15 Mbps) and keeps the encoder working between sets. With
  OBS's x264 (CPU) encoder that costs real CPU: about a fifth of a core at 720p30 in testing, several times that at
  1080p60. A hardware encoder (NVENC, AMF, QuickSync) makes it nearly free, and the setup checklist says which
  one OBS records with.
- It is not available with Advanced output's *Custom Output (FFmpeg)* or Simple output's *Lossless* quality.
- A clip starts on a keyframe, so its length lands within one keyframe interval of the setting. A 2 second keyframe
  interval on the recording encoder (Advanced output, Recording, Keyframe Interval) keeps clips within about 2 seconds
  of it; Simple output's *Same as stream* quality uses the stream's 2 second keyframes already. With x264's default of
  250 frames (about 8 seconds at 30 fps) clips vary by several seconds.

**Saving.** REPLAY saves the buffer, and so do OBS's own *Save Replay* hotkey and a Stream Deck button: every save
lands in the replay list with the time, set and players, and is moved into a **Replays** folder inside the event
folder.

```
San Japan 2026\Replays\2026-10-06 C Replay 2 - Liva vs Leffen.mp4
```

The button rests about a second between saves, since OBS names replays to the second and two saves in one second
would overwrite each other. Star a clip to find it later; **✕** takes it off the list and leaves the file. The list
survives a restart. **Folder** opens the Replays folder.

Hybrid MP4 (or MP4) recording gives clips that play everywhere, the dashboard's own player included. With MKV and
*Automatically remux to mp4*, OBS remuxes every replay too and opens its remux window each time; the recorder files the
.mp4 once it is written.

**The clip list runs in the order things happened**: oldest at the top, newest at the bottom (it scrolls to a new
clip), under a heading for each set (its letter, the two names and the round). Each clip carries its number in that
set, as its file name does ("C Replay 2"), the time it was saved and how long ago, and its own name once it has one.

**Slow motion on stream.** Pick a speed (100, 75, 50 or 25 percent, or the slider down to 10), then **Play last on
air**, or **On air** on any clip in the list. With *Keep going: the clips below it play next* ticked under the
buttons (the default), the replay keeps going down the list: **On air** on a clip plays it and then every clip below
it, oldest first, at the same speed, and a clip saved while they play joins the end. While a run plays, each clip in
it shows where it stands (**On air**, **Next**, **Then**, **Played**, and **Cued** while it waits in Preview), and the
panel shows "Clip 2 of 5". Untick it to play one clip at a time.

- The first time, the recorder adds the scene **TEC Replay** to OBS (or press *Add replay scene to OBS* in Settings,
  *Instant replay*): a Media Source "TEC Replay Clip" fitted to the canvas and, on top, a Browser Source "TEC Replay
  Badge" showing http://localhost:8420/replay, a REPLAY tag in the station's theme. The speed and the clip's name
  stay in the dashboard; the broadcast only shows that it is a replay. The clip already carries the stream overlay,
  since the buffer records Program.
- A bar under the REPLAY tag counts down the replay: it drains as the clip plays and is empty as it ends, following
  OBS's own position in the clip, so it keeps pace at any speed and fills again when a clip waiting in Preview is
  taken live.
- The clip plays with a little less colour, so viewers can tell the moment already happened. It is OBS's own Color
  Correction filter, "TEC Replay Fade", on the TEC Replay Clip source (saturation -0.4, contrast -0.05); untick
  *Fade the colours of replays* in Settings, *Instant replay*, to play clips at full colour. Amounts changed by hand
  on the filter in OBS are kept.
- The replay goes where the scene buttons send scenes (Settings, *Scene changes from the recorder go to*). By default
  that is **Preview**, where the clip plays so you can watch it, and it starts again from its first frame when
  **Transition** takes it live. Set to Program, it cuts to air at once.
- When the last clip ends, the scene that was live before goes back to air and whatever you had cued in Preview is
  cued again. Untick *When a replay ends, take the scene that was live before it back to air* to hold the last frame
  instead; **Back to Gameplay** (named after the previous scene) in the panel takes it back by hand, and stops a run
  of clips part way.
- Replays play silent, so the live casters talk over them. The buffer records everything in the OBS mix, the
  casters' own earlier words included, and hearing those under the live call was confusing at the Fall Split. Tick
  *Play replays with their own sound* in Settings, *Instant replay*, for a station without casters on its OBS: OBS
  slows a clip's sound along with the picture, so a 50% replay sounds lower and slower, like tape. With that on,
  *also play it on this PC* sends it to OBS's monitoring device too (an operator in headphones).
- A new speed means playing the clip again, since OBS reopens the file on any speed change.
- A replay put on air during a recording ends up in that VOD, as it would in any broadcast.

**Checking a clip first.** **▶** on a clip plays it inside the panel at the chosen speed, off air, so a one-monitor
station can find the moment before putting it on stream. With *Keep going* ticked, the panel's player goes on to the
clips below it as well.

**Naming clips.** Tap a clip's name (✎) to give it a title, like "Liva's ledge read". The title shows in the list
and the starred-clips export, and the file is renamed to match
(`2026-11-08 C Liva's ledge read.mp4`) unless OBS has it open in the replay scene at that moment.

**On-air queue.** **+** adds a clip to the queue (**✓** takes it out); **↑ ↓** reorder it. **Play queue on air**
plays the queued clips back to back at the chosen speed in the TEC Replay scene: the first goes where single
replays go (Preview or Program), each next one starts as the last ends, and after the last the scene that was live
before goes back to air. Starred clips have their own row: **Add to queue** queues them all in the order they
happened, and **Export list** writes `<date> starred clips.m3u8` (a playlist VLC, OBS's VLC source or an editor can
open) and `<date> starred clips.csv` (time, set, round, players, title, file) next to the clips, for whoever cuts
the highlights. The queue plays files as they are; joining them into one video file would need ffmpeg, which the
recorder does not ship.

**vMix (not yet tested on a live vMix).** The recorder drives vMix's own Instant Replay, which comes with vMix 4K (one
camera), Pro and MAX (eight cameras) and not with Basic HD or HD. Add a Replay input in vMix and set its camera to
Output, so it records what OBS's buffer would. Then:

- The recorder starts the replay recording once when it connects (untick *Keep the replay recording running* to leave
  it alone).
- REPLAY marks the last 15 seconds as a vMix event (`ReplayMarkInOutLive`) and, when vMix runs on the recording PC,
  exports it into the Replays folder. vMix sends no signal when an export is done, so the recorder watches the folder.
- **On air** sets the speed and plays the newest event to the output (`ReplayPlayLastEventToOutput`). Older events
  play from the Replay input in vMix. Take the next input live in vMix when the replay ends.

## What gets written

Inside OBS's recording folder, in a subfolder named after the event (toggle in Settings, Naming):

- The renamed recordings.
- `recordings.csv`, one row per set: Player 1, Character(s), Player 2, Character(s), Round, Set, Date, Time,
  Duration, Title, Filename, Event, costumes, Game, Score, Games and Stages. The first five columns match VGBootCamp's Stream Worksheet, so a whole day
  can be pasted in at once (**Copy all worksheet rows** in the dashboard does the same via the clipboard).

## Naming

Default title template (Settings, Naming), which mirrors the VGBootCamp VOD title formula:

```
{event} {round} - {p1} ({chars1}) Vs. {p2} ({chars2}) {suffix}
```

Fields: `{event} {round} {set} {p1} {p2} {chars1} {chars2} {stages} {suffix} {date} {time}` (`{stages}` is the stage of each game, comma-separated). Empty parentheses and dangling
dashes are removed automatically, so a set without characters still produces a clean title. Filenames are the
title with Windows-illegal characters stripped, prefixed by `{date} {set}` so they sort in bracket order (toggle).
Sponsor prefixes (`TSM | Leffen`) are stripped from start.gg names by default; multiple characters per player are
comma-separated (`Joker, Peach`); start.gg round names are normalized (`Winners Quarter-Final` becomes
`Winners Quarters`, pool sets become `Pools`) and can always be edited before saving.

## Several games and several brackets

The recorder knows seven games: Super Smash Bros. Ultimate, Street Fighter 6, Tekken 8, Marvel Tokon, Rivals of Aether
II, Overwatch and Marvel Rivals (plus a generic "other"). That covers every title at the Metroplex Major (Ultimate, plus
Tekken 8, SF6, Marvel Tokon and Rivals of Aether II on the side). Each start.gg event carries its game, so picking a set from a Tekken bracket switches the title suffix
to "Tekken 8 - T8", hides the character chips and pauses the detector; picking an Ultimate set switches them back.
For manual entry, the game dropdown above the player names does the same. The CSV gains a Game column.

Settings takes several event URLs (one per line), or paste a tournament URL into **Add a whole tournament** and
the recorder adds every Ultimate singles, Street Fighter 6, Tekken 8, Marvel Tokon and Rivals of Aether II bracket it
finds, skipping doubles, crews, squad strike and games it does not know. A game is recognised by its start.gg game id,
or by its name if start.gg lists it under another id. With more than one bracket loaded, the bracket list gets event tabs; in
pools it also gets pool chips, groups sets by pool, and names files with the pool ("A3-A").

Two brackets of the same game on one night (Tuesday Takedown's Ultimate Singles plus its Redemption bracket) would
give identical titles, so sets from the smaller bracket carry its event name in the round: "Redemption Winners
Round 1". The bracket cards show which event each set belongs to.

A station that only ever records Ultimate can tick **Smash Ultimate only** (Settings, Look and games). The game
picker, the SF6/Tekken title suffixes and their brackets disappear; tournament import skips them too.

### Team games: Overwatch and Marvel Rivals

Pick **Overwatch** or **Marvel Rivals** in the game dropdown and the names become **Team 1** and **Team 2**, the
number under each counts **maps** won, and a **Maps** section opens under the round:

- The live map: its **mode** (a list per game), the **map** (suggestions follow the mode; any name can be typed) and
  each team's **hero ban**. Picking an Overwatch map fills in its mode.
- **<Team> won** (or **Draw**, which counts for neither) records the map, moves the score and opens the next map.
  **Undo last map** takes the last result back. Best of 3 or 5 sets "first to 2" or "first to 3".
- Maps played show as chips; BRB and the End screen list them with mode and winner, and the next map.

The overlay draws a plate over each top corner (tag tile, name, map pips, the team's ban, maps won) and a header
flush with the top edge: the map number and name, then the event, round and "first to". Overwatch's spectator HUD
puts each mode's objective at a different height (measured at 1080p on the 11/20/26 Fall Split stream): the
payload, robot and capture panels of Escort, Hybrid and Push start about y 40, and the objective of Control and
Flashpoint about y 62. So the header is one line (to y 34) for Escort, Hybrid, Push and Clash, and two lines (to
y 54) for Control and Flashpoint. Marvel Rivals uses the one-line header until its HUD is measured. If a HUD sits
differently, the **↑ ↓** buttons in the Maps section move that mode's header a few pixels (saved per game and mode
in `data/config.json`, `overlay.team.nudge`; `<game>:plates` there moves the plates).

### Team logos

Settings, **Team logos**: **Add logos…** takes one or more images (PNG with a transparent background looks best),
and each file's name becomes the team name ("united-high-web.png" becomes *United High*); change it in the list, with
aliases after commas ("KIPP Texas, KIPP Pleasant Grove"). A set's team or crew name picks the logo whose name or
alias matches it, ignoring case, accents and punctuation; failing that, the one logo whose name starts with the
team's name or the other way round ("United" finds *United High*, "Lubbock High School" finds *Lubbock High*).

- The logo sits on a light tile, so dark marks read on every theme: in the team's plate on the Overwatch and Marvel
  Rivals overlay (in place of its initials), at the outer ends of the Collegiate and Conference scoreboard and of the
  Casters scoreboard, beside the names on the screens' up-next card, and beside the name boxes in the dashboard.
- On the scoreboards, both ends get a tile when either team has a logo (the other shows its initials), so the mark
  stays in the middle.
- Logos stay on that PC only (`data/branding/teams/`, with `teams.json` holding the names), never in the app's
  files, since each belongs to its school. **Remove** takes one off.

## Stream overlay (player names over the gameplay)

Settings has a **Stream overlay** section. **Add overlay to OBS** puts a Browser Source called "TEC Overlay"
(1920x1080, transparent) at the top of the chosen scene, normally *Gameplay*. It draws two name plates and a
centre plate in the style of the TEC FGC overlay, filled from the current set: Player 1 on the left, Player 2 on
the right, and the round (or set id, game or tournament name, your choice) in the middle. Names update the moment
you pick another set or swap sides, and long tags shrink to fit instead of being cut off. Each player has a **Wins**
counter under their name (+1 / -1), which can also show as "2 - 1" in the centre plate. Wins reset with the next set, swap with the players, and go into the CSV
(Score column) and the `{score}` title field. For Ultimate (HUD at the bottom) it is one bar across the top. For Tekken 8 and Street Fighter 6, whose health
bars, timer and round-win markers live at the top, it becomes a notched shape: two deep name plates above the
health bars joined by a thin bridge over the top-centre, so the timer and round markers stay uncovered. Preview it at
http://localhost:8420/overlay. **Remove from OBS** takes the layer out again.

The operator picks what the scoreboard shows, on the **On stream** line under Current set (the same two settings are
in Settings, Stream overlay). It works in every theme and changes on stream as soon as it is picked:

- **Numbers and bubbles**, **Numbers only**, **Bubbles only** or **No score**. A best of 3 has two bubbles per
  player and a best of 5 has three. +1 / -1 and tapping a bubble are the same count, so either one updates both. In a
  crew battle the number counts stocks and the bubbles count games, so there they stay separate.
- The tick beside it shows or hides the match length ("Best of 3", or "First to 2" at host events and in team games).
  The TEC bar and the plates for Street Fighter 6 and Tekken 8 have no line for it. A best of 1 shows no bubbles or
  length.

The Casters and BRB screens follow along: they use numbers, and **No score** takes those off too.

After you press the button, the header chip reads **Overlay: live in <scene>**, the layer shows sample names for
30 seconds, and if OBS is showing a different scene the message says so: switch OBS to that scene to see it. The item
is scaled to your canvas, so a 1280x720 canvas gets the same layout at 2/3 size.

In the Metroplex Major theme the ticker sits in the bottom-left corner. In Ultimate it wraps inside the free corner
left of player 1's HUD panel, breaking lines at the gems, and Ultimate doubles (four HUD panels across the bottom)
leaves both corners off.

### Player cam

One camera on the players. Settings, **Player cam**:

1. Pick the camera under **Camera** (cameras are listed first) and press **Add player cam to OBS**. The camera goes
   into the gameplay scene just under the overlay and into MM Casters just under the Casters page, sized to the frames.
2. Tick **Show the player cam** and save.

On the gameplay screen the overlay draws a frame around a 352x198 window at the bottom: centred between the two
players' HUD panels in Ultimate (x 754 to 1106, since the 1v1 HUD panels end at x 720 and start at x 1140), bottom
centre in Tekken 8 and SF6, whose HUD is at the top. The recorder moves the camera when the game changes, hides it
for Ultimate doubles, and hides it in both scenes when the box is unticked. In the Casters scene it is a **Players**
window under the caster cards, in place of the crown lockup. A different window for a game can be set in
`data/config.json` under `playerCam.boxes` (for example `"ssbu": { "x": 754, "y": 852, "w": 352, "h": 198 }`, in
1920x1080 coordinates). With vMix, add the camera as a layer of the gameplay input under the overlay at those
coordinates; the frame is drawn either way.

## Character detection (optional)

The recorder can recognize the fighters during a game and fill them in for you. While OBS is connected it looks
at the program output about once a second and matches each player's HUD portrait (the character picture next to
the damage number) against a reference pack of every fighter and costume. A read only counts when the panel's
damage "%" is visible and three consecutive frames agree, so cinematics, menus and the results screen don't
fool it. Detected characters appear as chips marked "auto" and can be removed like any other; the costume number
is written to `recordings.csv`. It also reads the names off the VS splash screen shown before each game, using
name templates it learns from you.

One-time setup: in Settings, under **Character art**, press **Download portrait pack** (693 files, about 23 MB, from the
public TournamentStreamHelper assets repository, into `data/portraits/`); `node tools/fetch-icons.js portrait` does the same
from a console. The portraits are Nintendo's artwork, so they are not part of the download and stay on your PC only.
Without them, only learned portraits and VS
names are used.

It learns from you. Open **Train detector** (top right), pick an old recording and click **Scan**. OBS plays the
file in a temporary scene (never while recording or streaming), split into parallel lanes at 2x speed (4 lanes
scan an hour of footage in about 8 minutes; lower the lane count on a weak PC), and every game or VS screen it finds
lands in the review queue with its best guess. Confirm or fix the names; each confirmation adds a template. A live detection it isn't
sure about goes to the same queue, so a quick review after each event keeps it sharp. Settings has the on/off
switch, the OBS source to watch, and the recordings folder for scans.

Testing without hardware: add a **Browser Source** in OBS pointing at
`http://localhost:8420/standin.html?v=<YouTube video id>&t=<start seconds>` (1920x1080) and put that scene on the
program output; the detector treats it like a capture feed. Raw game-feed uploads work best; broadcast VODs with
overlays or player cameras can cover the HUD panels the detector reads.

### Stages

Each game's stage is recognized too, for the eight competitive Ultimate stages: Battlefield, Small Battlefield,
Final Destination, Pokémon Stadium 2, Smashville, Town and City, Kalos Pokémon League and Hollow Bastion. The
current set shows one chip per game (**G1 Small Battlefield**, dashed while it is the reader's guess); the list goes
into the log, the Stages column of `recordings.csv` and the `{stages}` title field.

- **How:** while a game is on screen, each frame's backdrop (the middle band of the picture, clear of stream
  overlays at the top and the damage display at the bottom) is fingerprinted by its colours and coarse layout and
  compared with reference fingerprints of each stage; the game's stage is the vote of its frames, decided after
  three that agree. It costs about a millisecond a frame. A frame that is not close to any reference does not
  vote, so a look the recorder does not know leaves the game's chip blank ("not recognized: pick") instead of taking a
  lookalike's name; picking the stage there teaches it.
- **References** ship in `lib/stages-ref.json` (384 fingerprints, no pictures), built from ten public tournament and
  gameplay videos. Tested by holding each game out in turn: Pokémon Stadium 2 (18 games), Hollow Bastion (5), Town and
  City (3) and Final Destination (2) all came out right, and no game was ever given the wrong stage outside the
  Battlefield pair. Smashville follows the console clock (day, sunset, night), so a time of day the references have
  not seen comes out blank until it is taught once; Kalos had one video to learn from.
- **Battlefield and Small Battlefield** share a backdrop and differ only by Battlefield's top platform, which the
  fingerprint cannot see reliably, so a read of either shows as **G1?** in amber: glance for the top platform and pick
  the right one on the chip.
- **Fixing a stage** on the chip (or **(remove)**, or **+ Add a game** for one it missed) corrects the set, and a
  correction teaches the reader how this station's capture shows that stage (`data/stages-own.json`). Stages the
  shipped references do not cover yet are learned this way after one correction each.
- Settings, Character detection, has the on/off switch.

### Lighter on the PC

While both characters are known and a game is on screen, the detector checks only those two portraits (about 5 ms
each) and runs the full search of every portrait once every five frames, so a counterpick is still caught; with
the "%" anchors learned it also looks every 2.5 seconds instead of every second until the game ends. Before a
character is locked it tries the characters already on the set first. Review frames are saved at half size once the
anchors are learned.

Storage: `data/templates/` holds the learned name masks (plus a crop of each so you can see what was learned) and
`data/samples/` holds frames waiting for review, which are deleted once reviewed.

## After the event: title cards and the YouTube package

- `node tools/thumbnails.js "<event name>"` renders one 1280x720 title card per recording into
  `<recordings>\<event>\_upload\thumbnails\` (needs Chrome installed). Cards use the fighter portraits from
  `data/portraits` (the costume that was recorded, when known) and an optional event logo at
  `data/event-logos/<event-slug>.png` or `.jpg`; games without character art get the player names large.
- `GET /api/upload-package?event=<event name>` returns the package as JSON (title, description text and a card URL
  per video) for scripts or a helper page. It reads `upload-manifest.csv`, `descriptions\` and `thumbnails\`
  from that event's `_upload` folder.
- YouTube strips punctuation from file names, so set each title in Studio from the manifest rather than trusting
  the upload name. Upload as Unlisted first, then flip to Public once the playlist is in order.

## Audio check (casters on every scene)

OBS plays a source only on the scenes that contain it. The recorder's scenes (Starting Soon, BRB, End, Casters and
the Replay scene) hold its pages, so a casters' Discord call capture (Application Audio Capture) or a mic added to the
gameplay scene alone goes silent each time one of them goes live, replays included. That is what happened at the
Fall Finals on Dec 5, 2026: the casters were on some scenes and not others.

- **Check.** While OBS is connected, the recorder reads the scenes the stream uses (the gameplay scene, Starting Soon,
  BRB, End, Casters and Replay, looking inside nested scenes and groups and leaving hidden items out) and finds every
  audio-only source (Application Audio Capture, Audio Input and Output Capture) that some of them don't hear, or that
  is muted. It checks again whenever a source is added, removed, shown, hidden, muted or renamed in OBS.
- **Warn.** A strip at the top of Live output names the source and the scenes it's missing from ("Discord Casters"
  is not heard on Starting Soon, BRB, Casters), with **Add it to those scenes** (one more item of the same source in
  each, so its volume, filters and mute stay shared) or **Unmute**. The session log records each finding and fix.
- **Prevent.** **Add the stream scenes** and the Replay scene now take the gameplay scene's audio-only sources with
  them, so a new station starts with the casters on every scene.
- OBS's global audio devices (Settings, Audio: Desktop Audio, Mic/Aux) play on every scene, so the check leaves them
  out. A Desktop Audio that also hears the Discord call plays the casters twice (it sounds like an echo): when Discord
  is captured on its own, set Desktop Audio to a device Discord doesn't play to, or mute it.

## Stream Deck

Every recorder action is a plain link that a Stream Deck key can press, with no plugin: Settings, **Stream Deck**
lists them with a **Copy** button each. In the Stream Deck app, drag a **Website** action onto a key, paste the link,
and tick **GET request in background**. Bitfocus Companion's Generic HTTP module takes the same links, and OBS's own
Stream Deck actions (Save Replay, scenes, recording) keep working alongside; a Save Replay from OBS lands in the
replay list like the REPLAY button.

| Link (after `http://localhost:8420/deck/<key>/`) | What it does |
|---|---|
| `transition` | Takes Preview live |
| `scene/gameplay`, `scene/starting`, `scene/brb`, `scene/end`, `scene/casters` | Sends that scene to Preview (or Program, as Settings says); any scene's own name works too |
| `replay` | REPLAY: saves the last seconds |
| `replay/play`, `replay/back` | Plays the last replay on air; back from the replay |
| `record/toggle` (or `record/start`, `record/stop`) | Start recording, or End & Save |
| `score/1/up`, `score/1/down`, `score/2/up`, `score/2/down` | A win, map or stock up or down (as the scoreboard counts) |
| `map/1/won`, `map/2/won`, `map/undo` | Overwatch and Marvel Rivals: the map's result, or undo it |

Each link answers with a line of text (`OK: ...` or `Error: ...`), and the session log records it. The key in the
links keeps web pages open on the station from pressing them; **New key** changes it, and the old links stop working.

## Running it on another PC, or from a phone

- Copy the whole folder to the rig, install Node.js there, run `Start Recorder.bat`. Done.
- Out of the box the dashboard answers only on the recording PC (`localhost`). To run the station from a phone,
  tablet or second laptop, open Settings, **Network access**, and tick *Let other devices on this network open the
  dashboard*. A PIN is required for those devices; leave the field blank and one is made for you and shown right
  there. The console then also prints an address like `http://192.168.1.23:8420` to open on the other device, which
  asks for the PIN once and remembers it. No internet is needed, just the local network.
- OBS on a different PC than the recorder? Add `?pin=YOURPIN` to the overlay Browser Source URL.
- Broadcast mode works from a phone too: the live picture, scene buttons and REPLAY all run over the same PIN. Tick
  *Hide picture* on the phone if the Wi-Fi is thin.

## Stream screens and scene switching

Four full-screen 1920x1080 scenes, in the look of the theme picked in Settings (Metroplex Major here; the
Texas Esports Collegiate versions are under [Branding and themes](#branding-and-themes)):

- **Starting Soon** (`/slate?scene=starting`) and **BRB** (`/slate?scene=brb`): the set picked on the station ("Up
  next", or "On now" while recording), a message typed in the dashboard, and in promo mode the countdown and the
  register QR. The Nintendo notice and license number sit at the bottom.
- **End** (`/slate?scene=end`): Thanks for Watching, with the message, for the close of the stream.
- **Casters** (`/casters`): the gameplay capture in a large window, one camera in a smaller one with "On the mic"
  above it, one or two caster name cards (name plus an optional handle) under the camera, and the set and score
  above the gameplay.

**Motion.** The screens move while they wait: a light sweeps across the crown or the Collegiate lockup every few
seconds, a glow swells and settles behind it, the watermark drifts, the bottom bar's ticker crawls right to left
(on the Major slate and Casters), a light runs along the gold bar and the Collegiate top rule, the Casters window
frames glow in turn, and "On now" carries a pulsing live dot while the station records. It all moves with
transform and opacity, which OBS's browser source draws on the graphics card. Untick *Motion on Starting Soon, BRB,
End, Casters and the between-sets screen* (Settings, *Stream screens and scene switching*) to keep them still, with
the ticker fading through its lines as before; screens already in OBS follow the setting straight away.

**A photo behind Be Right Back.** Settings, *Stream screens and scene switching*, **Choose photo…** puts a real
event photo behind the BRB screen in every theme: greyscale, dim, and slowly pushing in. Starting Soon, End and
Casters keep their plain backgrounds, so BRB is the one photo scene. The photo is kept on that PC only
(`data/branding/`), never in the app's files, since event photos can show students: use one the event has media
releases for. **Remove photo** takes it off.

The **Stream screens** panel (Broadcast mode) holds the message and the two caster cards; what is typed there shows
on the screens straight away. A card with no name is not drawn. When the production software is connected, a button
per scene sits under the live output picture: Gameplay (the scene picked in Settings, else the overlay's scene,
else one named like "Gameplay"), Starting Soon, BRB, Casters, and Replay, each shown only once that scene exists in
OBS (or that input in vMix). Before the stream screens are added, a link there opens the button that adds them.

**Preview or Program** (Settings, *Scene changes from the recorder go to*): by default every scene change from the
recorder lands in **Preview** (OBS Studio Mode, vMix Preview) and nothing goes live until you take it with the
transition, from OBS or vMix as usual, with the **Transition** button between the two pictures, or with **T** on the
keyboard (not while typing in a box, and one transition per press: it rests for the length of a stinger). Pick
*Program* to have the
buttons and the automatic switching cut straight away instead. With Studio Mode off, OBS has no Preview, so Preview
mode reports that rather than cutting live.

**Setup:** Settings, *Stream screens and scene switching*, **Add the stream scenes**.

- **OBS**: creates the scenes "MM Starting Soon", "MM BRB", "MM End" and "MM Casters" (the names stay "MM" whatever
  the theme, so stations set up before the End scene keep their buttons; pressing the button again adds MM End).
  Casters gets the gameplay capture (the
  detector's source if it is a video input, else the bottom-most video source of the gameplay scene) placed in the
  big window, and, if OBS has a second camera-type input (one named like "cam", "caster" or "face" first), that
  camera in the small one. Otherwise drag the camera into MM Casters and fit it to the small window: 480x270 at
  1380, 168 on a 1920x1080 canvas. Pressing the button again refreshes everything without duplicating it.
- **vMix**: adds "MM Starting Soon", "MM BRB", "MM End" and "MM Casters" as Browser inputs. For Casters, open the input's
  settings, **Layers**, and add the gameplay input (position 60, 168, size 1280x720) and the camera (1380, 168,
  480x270) as layers underneath the frame. This part is not automated for vMix.

**Stinger transition.** Each theme has its own 1.2 second stinger: the three track colours sweeping across with
the TEC mark (TEC), maroon shutters closing on a gold belt plate (Tuesday Takedown), the gold diamond and crown
(Metroplex Major), blue panels with the TEC mark (Texas Esports Collegiate), and a Unity-gradient panel and black
with the rainbow TEC mark (Texas Esports Conference). The files are in
`public/stingers/` as transparent WebM. Every one covers the whole screen from about 0.3 to 0.95 seconds, and the
cut comes at 0.6.

- **One-time step in OBS**, since OBS's remote control can change a transition but cannot create one: in the
  Scene Transitions dock (bottom right), press **+**, pick **Stinger**, name it *TEC Stinger*, OK, then OK again
  with the video file left empty.
- Then Settings, *Stinger transition*, **Set up stinger in OBS**. The recorder fills in the theme's video, a
  transition point of 600 ms (type Time), *Preload video to RAM* and software decoding, and makes it OBS's current
  transition. From then on it plays for every transition: the Transition button, T and the scene buttons, OBS's own Transition
  button and hotkeys, and replays going to air and back.
- Changing the theme swaps the stinger's video straight away. Each time the recorder connects it points the
  stinger at its own copy of the file again (so a moved app folder keeps working) without changing which
  transition OBS has picked.
- **Why those settings:** OBS cuts to the next scene on its own clock, so a cut that lands before the stinger
  covers the screen shows the next scene for a frame or two first. A Frame-type transition point of 18 does this
  with the 60 fps Metroplex Major stinger (it cuts at 300 ms, before the diamond reaches the corners); a 600 ms Time
  point with the video preloaded does not. Both were checked frame by frame in OBS 32.
- **vMix** sets stingers in its own settings: load the theme's file from `public/stingers/` into a Stinger
  transition there, with the transition point at 600 ms.

**Switch scenes for me** (off by default): Start Recording sends the gameplay scene, End & Save stops the recording
first and then sends the between-sets scene (MM BRB unless another is picked). In Preview mode they wait in Preview
for your transition; a recording starts on whatever is live, so take Gameplay live before Start Recording to keep
the between-sets screen out of the VOD. In Program mode Start Recording cuts to gameplay, waits for the transition,
then records. A set stopped from inside OBS or vMix is left alone, and a failed switch is logged without stopping
the recording.

## Branding and themes

TEC colors (Ignite Red `#FF3D2E`, Scholastic Green `#1FC97B`) and the Urban Constructed display font, on the
dashboard and the stream overlay in every theme. The fonts are bundled in `public/fonts/` so the dashboard looks right
offline and on any machine. Urban Constructed is free for noncommercial use only (Creative Commons BY-NC, see
`THIRD_PARTY.md`); Tomorrow, Oswald and Silkscreen (SIL Open Font License) are the fallbacks.

Settings, **Look and games**, switches the whole station to another event series' look. Three are built in besides
TEC. The first is **Tuesday Takedown** (TAMUSA Esports' Smash monthly):

- Dashboard in TAMUSA maroon and championship-belt gold, with Urban Constructed display type.
- Stream overlay rebuilt from the TT stream's scoreboard: maroon name plates in a black frame with the win count at
  each end, the belt logo over the middle, the round and "Best of 3" in black bands underneath, game-win pips
  beside them, and "Tuesday Takedown" in yellow on the left (the label is editable, blank hides it). Tags use
  Urban Constructed in mixed case, whose small-capital lowercase keeps the stream's small-caps look. Tekken 8 and
  SF6 keep their notched shape in TT colors.
- The TT logo is event artwork, so it is not in this repository. **Use the start.gg tournament logo** saves the
  tournament's profile picture from start.gg (it happens on its own the first time the theme is picked with a
  bracket loaded), or **Choose image…** takes any PNG, JPG or WebP. It is kept in `data/branding/` on that PC.
  Without one, a plain TT badge stands in.
- Picking the theme also ticks Smash Ultimate only, which can be unticked.

The second is **Metroplex Major**, TEC's flagship weekend (Feb 5-7, 2027, UNT Dallas), used to promote it at every
event TEC runs beforehand and then on the weekend itself. It is the default theme for new installs until the weekend
is over (TEC after Feb 7, 2027); a station that has saved a theme keeps it.

- Dashboard in Major Gold on Midnight with Tomorrow display type, the crown in the header and, in promo mode, a
  countdown under it ("108 days out").
- Stream overlay from the MM stream kit: midnight name plates, gold score cells, the crown in the middle, the round
  and set length on a gold band underneath, and a gold gem per game won under each name. Tekken 8, SF6, Marvel Tokon
  and Rivals of Aether II keep
  their notched shape in MM colors.
- Bottom corners: a ticker that fades through one line every 7 seconds (bottom-left) and the crown lockup
  (bottom-right). Off for Street Fighter 6, whose meters sit there, and switchable for the rest.
- **Mode**: *Promo* for the weeks before (countdown, register link, bonuses, dates) or *Event* for the weekend
  (site, venue). Each mode has default ticker lines; type your own in Settings to replace them. `◆` (or `<>`)
  draws the gold gem, `{days}` is the countdown and drops off once the weekend starts, `{event}` is the tournament
  loaded from start.gg.
- **Slate**: http://localhost:8420/slate is a full-screen 1920x1080 MM screen for between sets, breaks and venue
  TVs. Promo mode shows the countdown and the register QR; both modes show the set on the station ("Up next",
  or "On now" while recording) and print the Nintendo notice and the license number. `?title=Starting%20Soon`
  changes the headline.
- The crown is TEC's own mark and ships with the app, so this theme needs no logo upload.

The third is **Texas Esports Collegiate**, TEC's college track, built for the Fall Split (Super Smash Bros. Ultimate
crews, run on Challonge rather than start.gg) and any collegiate event after it:

- Collegiate Blue `#2B6FD4` on near-black with Tomorrow, as in the Fall Split graphics, and the Collegiate lockup
  (TEC's own mark, so no logo upload). Settings sets the event title (default *Fall Split*) and the line above it on
  the screens (default *Super Smash Bros. Ultimate crews*).
- Stream overlay: crew or player names on near-black plates with a blue rule along the top, blue score cells, the
  TEC mark in the middle, and the event, round, *Crew battle* and set length in light blue on a band underneath.
  Tekken 8 and SF6 keep their notched shape in Collegiate colours. The Collegiate lockup sits bottom-right.
- Starting Soon, BRB and End (`/slate?scene=...`, the same scenes as above) in the Collegiate look: lockup, the event
  line, a large headline, the typed message and the up-next card.
- **Metroplex Major promo** (on by default): the Major's ticker in the overlay's bottom-left corner, a strip on Starting
  Soon, and on BRB and the End screen a card with the crown, dates, countdown and register QR. Each piece keeps the
  Major's gold-on-midnight look and carries the Nintendo notice and license number, which the Major's license asks
  for on its promotional material; the Collegiate parts carry no notice. The Casters scene takes the same colours and
  keeps the Major's band along the bottom while the promo is on.
- With no start.gg event and no event name typed, titles start "Texas Esports Collegiate Fall Split".

The fourth is **Texas Esports Conference**, TEC's scholastic league, built for the Fall Finals at St. Edward's
(Sat Dec 5, 2026: Smash Ultimate crews, an Overwatch showmatch and a Marvel Rivals showmatch):

- The look comes from TEC's published Conference graphics (the Fall Playoffs and Finals key art and schedule
  card): #0E0E0E with a faint dot grid, the Unity gradient in its seven brand stops (#FF3D2E, #F18C32, #F4D928,
  #A8D62A, #1FC97B, #2BA8D4, #2B6FD4) along the bottom and on every rule, gold (#F0B40D) kickers, score cells and
  pips, gray #9AA0A6 for secondary text, Scholastic Green for map numbers and the next map, and Tomorrow, with team
  and caster names in italic like the lockup's wordmark.
- **Starting Soon and Thanks for Watching** (`/slate?scene=starting`, `end`) are centred like the key art: the dated
  Conference lockup (the mark with the season's two year digits, the wordmark, the season line in gold), a gold
  kicker with the event title and the day's date, a huge headline, the venue line in gold, the typed message, the
  set up next (or, on the end screen, the maps played), and **Hosted by** with the host logo.
- **Be Right Back** (`/slate?scene=brb`) is the schedule card: the lockup with the host logo at the top right, the
  kicker, headline and venue line, the message, the set up next, and the maps so far as rows (the next map lit
  green). The Metroplex Major card sits on the right while its promo is on; the crawl carries the Major's lines on
  the other two screens.
- All three keep moving: the dot grid drifts, the glows breathe, a light sweeps the mark, the headline and the Unity
  bar, and a crawl runs above the bar.
- Settings sets the event title (default *Fall Finals*), the season line under the lockup (default *Fall
  Mini-Season*, blank for none), the venue line under the headline (blank shows the games line there instead), the
  games line (default *Smash Ultimate, Overwatch, Marvel Rivals*), and the same Metroplex Major promo switch as
  Collegiate.
- Overwatch and Marvel Rivals get the team plates in gold and near-black; Smash crews use the Collegiate scoreboard
  in the same colours with the Conference mark in the middle. Casters frames its windows in the Unity gradient, with
  gold kickers and score cells and the Unity bar along the bottom. The REPLAY badge is gold, and the stinger sweeps
  the Unity gradient and near-black with the rainbow mark.
- **Host logo** (Conference and Collegiate): Settings, Look and games, **Choose image…** under *Host logo*. On the
  Conference screens it sits in the **Hosted by** block on Starting Soon and Thanks for Watching (116 px tall, up to
  560 wide) and at the top right of Be Right Back; on Casters, and on every Collegiate screen, it sits beside the
  lockup after a thin rule at the lockup's height. The gameplay overlay stays as it is, so the game keeps its
  corners. Use the logo's version for dark backgrounds as a PNG with a transparent background. It is kept on that PC
  only (`data/branding/conf-logo.png` or `col-logo.png`), never in the app's files; **Remove logo** takes it off.

The fifth is **Host event**, for another organization's event that TEC broadcasts, in that host's look rather than
a TEC brand. It was built for Northside ISD's Fall 2026 Championships (Smash Ultimate, a middle school and a high
school division of 16, double elimination), and NISD Esports is its first preset:

- Settings, Look and games: the host's name, the line under it, the event title, a venue line, a games or divisions
  line, the host colour and the footer (ink) colour. **NISD Esports** under *Fill in a preset* fills them all in
  (navy `#003C57` and `#292929`, sampled from NISD's printed brackets). The host logo goes in with **Choose image…**:
  use its white version, as a PNG with a transparent background. It stays on the PC like every event logo.
- The screens (`/slate?scene=starting`, `brb`, `end`) follow the host's printed material: the host colour with
  condensed Oswald capitals, the logo large on the left, the event title in a white box with a dark rule, the set up
  next as a white player card (name, then school, as the sheet prints them), and a footer crawl in the ink colour.
  The end screen names each division's champion once the bracket has one. Starting Soon and the end screen carry
  Nintendo's line for a community tournament, and every screen a small "Broadcast by Texas Esports Collective".
- The crawl's lines default to the event, the TEC credit and the Nintendo notice; type your own in Settings to
  replace them. *A small Metroplex Major beat* adds one Major line and its license line.
- The overlay uses the Collegiate scoreboard's shape in the host's colours, with the host logo in the middle, each
  player's school beside the name, and the format as "first to N". Casters, the REPLAY badge and the dashboard follow.
  The stinger is the host's own when one is saved: Settings, *Host stinger*, **Choose video…** takes a 1.2 second
  transparent .webm (the same contract as the theme stingers, cut at 600 ms), kept in `data/branding` like the logo.
  Without one, the TEC stinger plays.

**Event bracket** (Host event only): a 16-player double-elimination bracket kept on the station
(`data/local-bracket.json`), for events whose bracket lives on paper rather than on start.gg. The dashboard's Event
bracket tab holds it:

- Players, once per division: one per line in the sheet's order (top of match 1 down to the bottom of match 8),
  as `Sam R. [Lincoln]`. A blank line is a bye. Changing the players clears that division's results.
- Tap the winner's name as each result comes in; **Undo** takes one back, and the results that depended on it drop
  away by themselves. **Scoreboard** puts a match on the overlay and the screens, and its round
  ("Middle School Redemption Final") and players ("Sam R. (Lincoln)") into the recording's title.
- The match numbers follow NISD's sheet: 1-8, 13-16, 23-24 and 28 on the main bracket; 9-12, 17-22, 25-27 and 29 on
  the Redemption bracket; then the grand final, and a reset when *Grand final reset* is ticked and the Redemption
  winner takes the first set.
- `/slate?scene=bracket` draws the whole bracket for one division in the host's look: the main bracket on top, the
  Redemption bracket under its band, the grand final and champion on the right, winners filled in the host colour,
  the match on the station ringed and tagged. It shows the division picked with *Show on the Bracket screen*, or
  `&div=hs` for a fixed one. **Add the stream scenes** adds an "MM Bracket" scene in this theme.

### Crew battles

Settings, **Crew battles**, for events where every set is a crew battle (the Fall Split: 4 v 4, 3 stocks each,
carrying over):

- The name boxes become **Crew 1** and **Crew 2**, and the number under each counts that crew's **stocks left**. A new
  set, Clear and every End & Save start both crews at the full count (12 by default); tap **-1** each time a stock goes.
  The overlay, Casters and the screens show the crews and the count.
- Type the crews in Settings, one per line: they become buttons under **Manual** (which opens by itself when there is
  no start.gg bracket) and suggestions in the name boxes. The list is saved in `data/config.json` on the station only.
- Titles leave the characters out (a crew can use eight); the CSV keeps them.
- A best-of-3 grand final where the winners-side crew starts a win up: pick **Best of 3** and tap that crew's first
  **Games** pip.

Overlay geometry can be fine-tuned in `data/config.json` under `overlay.tt`, `overlay.mm` or `overlay.col` (for example
`"logo": 190` or `"nameW": 420`; the defaults are at the top of `public/overlay.js`).

## License

MIT, see `LICENSE`. Third-party material (the fonts, the character art source, OBS and start.gg) is listed in
`THIRD_PARTY.md`. "Smash", "Tekken" and "Street Fighter" are their owners' trademarks; this project is not affiliated
with Nintendo, Bandai Namco, Capcom, OBS or start.gg.

## Maintenance (Settings, About and maintenance)

- **Test recording**: records five seconds in OBS, checks that a file appeared in the recording folder, then deletes
  it. Run it once the capture chain is plugged in, before the first bracket.
- **Check for updates**: compares this version with the latest GitHub release. When a newer one exists, **Update
  now** downloads it, checks it against the SHA-256 GitHub publishes for the file, and copies it over the app
  folder. The recorder then restarts by itself in the same black window and the dashboard reloads on the new
  version (about 10 seconds). It never touches `data/` (settings, session log, learned templates, logos) or
  `node.exe`, keeps a copy of every file it replaced in `data/update/backup-v<old version>`, and puts the old
  files back if anything fails while copying. It waits while a set is recording or saving. Nothing installs
  without the button being pressed. A git clone updates with `git pull` instead. Versions before 1.2.0 do not
  have the button: replace their folder with the new release zip once (keep the old `data` folder).
- **Download diagnostics** saves a JSON file (versions, OBS or vMix state, recent log lines, config without
  secrets) to attach to a bug report.
- **Detector sample frames**: the character detector keeps small review frames in `data/samples`. They are capped at
  500 MB by default (oldest go first, frames still waiting for review are kept); set the cap to 0 for no limit, or
  press *Clear samples now*.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Header says **OBS not connected** | OBS isn't running, or Tools, WebSocket Server Settings isn't enabled. The app reconnects by itself every 3 s. |
| **OBS: wrong password** | Re-copy the password from OBS (Show Connect Info) into Settings. |
| Header says **vMix not connected** | vMix isn't running, or Settings, Web Controller isn't enabled in vMix. Check the host and port under Settings, vMix. |
| **vMix did not start recording** | vMix refused: check its Settings, Recording (the folder must exist). |
| **vMix did not report where it saved** | Older vMix. Type its recording folder into Settings, vMix, then press **Retry** on the log row. |
| Log row shows **error** | Click **Retry**. Common cause: OBS was still finalizing the file. The original is untouched in the OBS folder. |
| **start.gg error: rejected the API token** | Tokens last a year. Create a fresh one in start.gg Developer Settings and paste it into Settings; every copy of the recorder on this PC picks it up. |
| **start.gg OFFLINE** | No internet. The cached bracket and manual entry keep working; sync resumes automatically. |
| **REPLAY** greyed out, "Replay buffer is off in OBS" | In OBS: Settings, Output, tick *Enable Replay Buffer*, OK. Then **Start buffer** in the replay panel. |
| "OBS did not save the replay" | A paused recording blocks replay saves in OBS. Resume it and press REPLAY again. |
| Clips run shorter or longer than the setting | They start on a keyframe. Set a 2 second keyframe interval on the recording encoder. |
| **▶** in the replay list shows an error | The browser cannot play that file, usually an MKV. Record in Hybrid MP4; the clip still plays on stream. |
| Replay waits in Preview | Scene changes go to Preview: press **Transition** (or T). Or set them to Program in Settings. |
| Casters (or a mic) drop out on some scenes | The source is only in some scenes: the Audio strip in Live output names them; **Add it to those scenes**. |
| Live output picture is black | OBS is not connected, or *Hide picture* is ticked on that device. With vMix, the picture needs vMix on the same PC. |
| "Port 8420 is already in use" | The recorder is already running (check the taskbar), or change `port` in `data/config.json`. |
| A stage chip is wrong | Pick the right stage on the chip. The recorder fixes the set and learns how this station shows that stage. |
| OBS not connected, OBS is running | The recorder reads OBS's WebSocket settings on this PC within 30 s. If OBS's WebSocket server is off, tick it in OBS (Tools, WebSocket Server Settings). OBS on another PC: copy the password into Settings. |
| Wrong names saved | Fix the file name in Explorer (Open recordings folder) and the row in `recordings.csv`. |
| Start over | Close the app and delete `data/state.json` (log and recent players) or `data/config.json` (settings). |

Run `node server.js --no-browser` to start without opening a browser tab.
