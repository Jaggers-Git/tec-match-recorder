# Recording station: operator cheat sheet

**Before the first set**
1. Start OBS or vMix, whichever this station uses (check the capture card picture and game audio are live in the preview).
2. Double-click **Start Recorder.bat** on the desktop. Leave the black window open.
3. In the dashboard, the header should show **OBS connected** or **vMix connected** (green) and **start.gg LIVE** (green),
   or "manual mode" if there is no bracket loaded. Yellow or red? See the bottom of this page.

**Every set**
1. **Pick the set.** Tap it in the bracket list on the left (they carry the same letters as the
   bracket: A, B, C…). No bracket? Type both player names on the right; recent names auto-suggest.
   In pools, tap the pool chip first (A1, A2, ...): every pool has its own set A. The file name carries the pool too, like "A3-A".
2. **Characters…** (optional). Tap the fighters in the order they were played. Type to search, Enter picks the top match.
   With the detector on, characters fill in by themselves when the VS screen shows (chips marked "auto"). Glance at them before End & Save.
3. Stages fill in during each game (chips **G1**, **G2** under the round). Wrong? Pick the right one on the chip.
4. Keep score with **+1** / **-1** under each name as games finish, or tap the bubbles; both move together. Optional; it resets with the next set.
   The **On stream** line picks what viewers see: numbers, bubbles, both or no score. The tick beside it shows or hides "Best of 3".
5. **START RECORDING** the moment the players sit down. You can still fix names and characters while it records.
6. Set over? **END & SAVE**, then tap it again to confirm. Done. The form clears for the next set.
7. Filling in the stream worksheet? Tap **Copy row** on the log line and paste it in.

**Crew battles** (Settings, Crew battles, ticked; the boxes read **Crew 1** and **Crew 2**)
1. **Manual** tab: tap the first crew, then the second. Type the round (Winners Round 1, Losers Finals, ...).
2. Both crews start at **12** stocks (4 players x 3). Tap **-1** under a crew every time it loses a stock; the scoreboard follows.
3. Record the whole crew battle as one set: **START RECORDING** before the first game, **END & SAVE** after the last stock.
4. Grand finals best of 3: pick **Best of 3** and tap the first **Games** pip for the crew coming from winners (it starts up 1-0).

**Broadcast mode** (header switch: Record | Broadcast; every device on the station follows)
1. **Live output** shows what is cued on the left (green, Preview) and what is on air on the right (red, Program). It runs a moment behind, with no sound.
2. Scene buttons load Preview; the big **Transition** between the pictures (or **T** on the keyboard) takes it live. The live scene's button is outlined red, the cued one green.
3. Big moment? **REPLAY**. The last 15 seconds are saved and added to the list.
4. Pick a speed (**50%** is a good slow motion), then **Play last on air**, or **On air** on any clip. It lands in Preview: **Transition** to air it.
   The list runs oldest at the top, newest at the bottom, under a heading per set. With **Keep going** ticked, the clips below it follow in order, marked Next, Then and Played. Replays play silent, so the casters talk over them.
5. When the last clip ends, the scene that was live before goes back to air by itself. **Back to ...** does it sooner.
6. A yellow **Audio** strip over the pictures means a source (the casters' Discord capture, a mic) is missing from some scenes or muted: press its button before going live.
6. Want to find the moment first? **▶** plays the clip in the panel, off air. Tap **☆** to star the good ones.

**Rules of thumb**
- One recording per *set* (the whole Bo3/Bo5), not per game.
- The file is named from whatever is in the form at the moment you press End & Save.
- Players sat on the wrong sides? Tap the **⇄ swap** button between the names. Nobody has to move.
- Don't press Stop in OBS or vMix itself. (If someone does, the app still labels the file.)
- Players play off the passthrough monitor, never the OBS or vMix preview. The preview lags.

**If something looks wrong**
| Header shows | Do this |
| --- | --- |
| **OBS not connected** (red) | Is OBS open? In OBS: Tools, WebSocket Server Settings, *Enable* must be ticked. It reconnects on its own. |
| **OBS: wrong password** | Settings (gear icon), OBS, paste the password from OBS's *Show Connect Info*. |
| **vMix not connected** (red) | Is vMix open? In vMix: Settings, Web Controller, *Enable* must be ticked. It reconnects on its own. |
| **start.gg OFFLINE** (yellow) | Wi-Fi dropped. Keep going: the bracket you see is the last one downloaded. Tap **Sync now** when it's back. |
| **start.gg error** | Token or URL problem. Recording still works; enter names by hand and tell the TO. |
| Disk chip red | Under 25 GB left. Tell the TO before the next set. |
| **REPLAY** greyed out | OBS's replay buffer is off. In OBS: Settings, Output, tick *Enable Replay Buffer*, OK. Then **Start buffer** in the replay panel. |
| Live picture black on a phone or laptop | *Hide picture* is ticked on that device, or OBS is not connected. |
| Log row says **error** | Tap **Retry**. The video is safe in the OBS or vMix recording folder either way. |
| Black window closed by accident | Double-click **Start Recorder.bat** again. A recording in progress keeps running in OBS or vMix. |
