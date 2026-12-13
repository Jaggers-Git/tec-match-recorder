/* TEC Match Recorder: dashboard */
(() => {
  'use strict';
  const $ = (sel) => document.querySelector(sel);
  const pad = (n) => String(n).padStart(2, '0');
  const ROUND_SUGGESTIONS = [
    'Pools', 'Winners Round 1', 'Winners Round 2', 'Winners Round 3', 'Winners Quarters', 'Winners Semis', 'Winners Finals',
    'Losers Round 1', 'Losers Round 2', 'Losers Round 3', 'Losers Round 4', 'Losers Quarters', 'Losers Semis', 'Losers Finals',
    'Grand Finals', 'Grand Finals Reset', 'Friendlies', 'Money Match',
  ];

  let S = null;              // latest state snapshot from the server
  let B = { sets: [] };      // latest bracket payload
  let fighters = [];
  let appOnline = false;
  let busy = false;
  let confirmArmed = false;
  let confirmTimer = null;
  let picker = { slot: 0, selected: [] };
  let lastBracketKey = '';
  let bracketEvent = '';       // start.gg event slug the bracket list is filtered to ('' = all)
  let bracketPool = '';        // pool identifier the bracket list is filtered to ('' = all)
  let pendingPatch = {};
  let patchTimer = null;
  let toastTimer = null;
  const seenStatus = new Map();

  // ---------- helpers ----------
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* no body */ }
    if (res.status === 401 && data.pinRequired) showPin(data.error);
    if (!res.ok) throw new Error(data.error || `${method} ${path} failed (${res.status})`);
    return data;
  }
  // ---------- PIN (dashboard opened from another device) ----------
  function showPin(message) {
    const box = $('#pin');
    if (!box || !box.hidden) return;
    box.hidden = false;
    $('#pin-error').textContent = message && /wrong/i.test(message) ? message : '';
    setTimeout(() => $('#pin-input').focus(), 50);
  }
  $('#pin-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pin = $('#pin-input').value.trim();
    const res = await fetch('/api/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
    if (res.ok) { location.reload(); return; }
    $('#pin-error').textContent = 'Wrong PIN, try again.';
    $('#pin-input').select();
  });
  function toast(message, { error = false, action = null, sticky = false } = {}) {
    const el = $('#toast');
    el.className = `toast${error ? ' error' : ''}`;
    el.innerHTML = `<span>${esc(message)}</span>`;
    if (action) {
      const b = document.createElement('button');
      b.className = 'small';
      b.textContent = action.label;
      b.addEventListener('click', action.onClick);
      el.appendChild(b);
    }
    const x = document.createElement('button');
    x.className = 'small';
    x.textContent = '✕';
    x.addEventListener('click', () => { el.hidden = true; });
    el.appendChild(x);
    el.hidden = false;
    clearTimeout(toastTimer);
    if (!sticky) toastTimer = setTimeout(() => { el.hidden = true; }, action ? 15000 : 6000);
  }
  function fmtClock(iso) {
    const d = new Date(iso);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function ago(iso) {
    const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    return `${Math.floor(s / 3600)}h ago`;
  }
  const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }
  function bibleRow(e) {
    return [e.p1, (e.chars1 || []).join(', '), e.p2, (e.chars2 || []).join(', '), e.round].join('\t');
  }
  async function copyRow(e) {
    const ok = await copyText(bibleRow(e));
    toast(ok ? 'Worksheet row copied. Paste it into the stream worksheet (columns B to F).' : 'Could not copy to the clipboard', { error: !ok });
  }

  // ---------- live updates ----------
  // The session log (with recent players and recorded marks) and the replay list arrive as their own
  // events, only when they change; every state event gets them folded back in, so the rest of the page
  // reads S.log and S.replay.events as before.
  let LOG = { log: [], recentPlayers: [], recordedSetIds: [] };
  let REPLAYS = [];
  let loadedVersion = '';
  function mergeSlices() {
    if (!S) return;
    Object.assign(S, LOG);
    if (S.replay) S.replay.events = REPLAYS;
  }
  function connect() {
    const es = new EventSource('/api/events?full=1');
    es.addEventListener('state', (ev) => {
      const wasOffline = !appOnline;
      S = JSON.parse(ev.data);
      mergeSlices();
      appOnline = true;
      // A newer version answered (updated from another device): load its page instead of mixing the two.
      if (S.version && loadedVersion && S.version !== loadedVersion && !updateTarget) { location.reload(); return; }
      loadedVersion = loadedVersion || S.version || '';
      // Back after a restart: frame numbers start again, so the live picture forgets the last one.
      if (wasOffline) restartLive();
      render();
      // On (re)connect the log came in before the first state, so draw it now.
      if (wasOffline) { renderLog(); renderRecent(); }
    });
    es.addEventListener('log', (ev) => {
      LOG = JSON.parse(ev.data);
      if (!S) return;
      mergeSlices();
      renderLog();
      renderRecent();
      renderLogPanel();
      renderCurrent();
      renderBracket(false);
    });
    es.addEventListener('replays', (ev) => {
      REPLAYS = JSON.parse(ev.data).events || [];
      if (!S) return;
      mergeSlices();
      renderReplay();
    });
    es.addEventListener('bracket', (ev) => { B = JSON.parse(ev.data); renderBracket(true); });
    es.onerror = () => {
      appOnline = false;
      renderBanner();
      // From another device the stream fails with 401 before the first event; ask for the PIN then.
      fetch('/api/state').then((r) => { if (r.status === 401) showPin(); }).catch(() => {});
    };
  }

  // ---------- rendering ----------
  function render() {
    if (!S) return;
    applyBranding();
    applySwitcher();
    applyMode();
    renderUpdate();
    if (!$('#settings').hidden) { renderNetworkStatus(); renderArtStatus(); renderMaintenance(); renderLogoStatus(); }
    if (!$('#setup').hidden) renderSetup();
    maybeAutoOpenSetup();
    renderChips();
    renderBanner();
    renderCurrent();
    // Cheap when nothing changed; picks up the crews list as soon as Settings saves it.
    if (S.branding && S.branding.crews && S.branding.crews.enabled) {
      renderRecent();
      // Crews run off another bracket site (Challonge): with no start.gg event, open on the crew buttons.
      if (!render.crewTab && !(S.startgg && S.startgg.configured)) {
        render.crewTab = true;
        const manual = document.querySelector('.tab[data-tab="manual"]');
        if (manual) manual.click();
      }
    }
    renderRecord();
    // Host event: the station's own bracket (localbracket.js), on the Event bracket tab.
    if (window.LOCALBRACKET) window.LOCALBRACKET.render(S, { api, toast });
    // The log table and recent players redraw on their own event, only when the log changes.
    renderBracket(false);
    renderSettingsStatus();
    renderScreens();
    renderLive();
    renderReplay();
    renderLogPanel();
  }
  // Per-device conveniences (picture hidden, log folded); a private window simply forgets them.
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
  };

  // ---------- dashboard mode: Record or Broadcast (one choice for the whole station, saved in config) ----------
  const modeNow = () => (S && S.mode === 'broadcast' ? 'broadcast' : 'record');
  function applyMode() {
    const mode = modeNow();
    if (document.documentElement.dataset.mode !== mode) document.documentElement.dataset.mode = mode;
    for (const b of document.querySelectorAll('.mode-switch [data-mode]')) b.classList.toggle('active', b.dataset.mode === mode);
  }
  document.querySelector('.mode-switch').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-mode]');
    if (!b || !S || b.dataset.mode === modeNow()) return;
    document.documentElement.dataset.mode = b.dataset.mode;
    try { await api('PUT', '/api/config', { mode: b.dataset.mode }); } catch (e) { toast(e.message, { error: true }); applyMode(); }
  });

  // ---------- live output picture (Broadcast mode) ----------
  // Each picture fetches the newest frame, waits the server's frame interval, and fetches again. Short
  // requests, never a stream held open: a browser allows six connections to the recorder, and two
  // dashboard tabs with open picture streams would leave none for the buttons. The loop only runs while
  // Broadcast mode is showing on a visible tab, so OBS does no work for pages that are not looking.
  const LIVE_HIDE_KEY = 'tec.liveHidden';
  const liveLoop = { program: { on: false, busy: false, timer: null, seq: '', url: '' }, preview: { on: false, busy: false, timer: null, seq: '', url: '' } };
  $('#live-hide').checked = store.get(LIVE_HIDE_KEY) === '1';
  $('#live-hide').addEventListener('change', () => { store.set(LIVE_HIDE_KEY, $('#live-hide').checked ? '1' : '0'); renderLive(); });
  document.addEventListener('visibilitychange', () => renderLive());
  // Smooth picture (this device only): Program from OBS's Virtual Camera, played like a webcam at full frame
  // rate and resolution, about a frame behind, with no snapshots asked of OBS. The camera is a device of the OBS
  // PC and browsers only open cameras on secure pages (http://localhost counts), so it works in a browser on that
  // PC; anywhere else, or until the camera runs, the snapshots carry on. The camera shows whatever OBS sends it
  // (Program unless its output type was changed in OBS).
  const LIVE_SMOOTH_KEY = 'tec.liveSmooth';
  const smooth = { stream: null, starting: false, note: '' };
  $('#live-smooth').checked = store.get(LIVE_SMOOTH_KEY) === '1';
  const camPossible = () => !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  $('#live-smooth').addEventListener('change', async () => {
    store.set(LIVE_SMOOTH_KEY, $('#live-smooth').checked ? '1' : '0');
    smooth.note = '';
    if ($('#live-smooth').checked && camPossible() && S && S.sw.connected && !S.sw.virtualCam) {
      try { await api('POST', '/api/virtualcam/start'); } catch (e) { toast(e.message, { error: true }); }
    }
    renderLive();
  });
  async function findVirtualCam() {
    const pick = (list) => list.find((d) => d.kind === 'videoinput' && /obs virtual cam/i.test(d.label));
    let devs = await navigator.mediaDevices.enumerateDevices();
    if (!pick(devs) && !devs.some((d) => d.kind === 'videoinput' && d.label)) {
      // Camera names only show once the browser has camera permission: ask once, then look again.
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      devs = await navigator.mediaDevices.enumerateDevices();
    }
    return pick(devs) || null;
  }
  async function startSmooth() {
    if (smooth.stream || smooth.starting) return;
    smooth.starting = true;
    try {
      const cam = await findVirtualCam();
      if (!cam) { smooth.note = 'OBS Virtual Camera is not on this PC'; return; }
      const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } } });
      if (!wantSmooth) { stream.getTracks().forEach((t) => t.stop()); return; }
      smooth.stream = stream;
      smooth.note = '';
      const v = $('#live-program-video');
      v.srcObject = stream;
      v.hidden = false;
      v.play().catch(() => {});
      stream.getVideoTracks()[0].addEventListener('ended', () => { stopSmooth(); renderLive(); });
    } catch (e) {
      smooth.note = e && e.name === 'NotAllowedError' ? 'camera permission was refused in this browser' : (e && e.message) || 'the camera did not open';
    } finally {
      smooth.starting = false;
      renderLive();
    }
  }
  function stopSmooth() {
    if (smooth.stream) smooth.stream.getTracks().forEach((t) => t.stop());
    smooth.stream = null;
    const v = $('#live-program-video');
    v.srcObject = null;
    v.hidden = true;
  }
  let wantSmooth = false;
  function setLive(which, on) {
    const L = liveLoop[which];
    if (on === L.on) return;
    L.on = on;
    clearTimeout(L.timer);
    if (on) pullFrame(which);
    else if (L.url) { $(`#live-${which}`).removeAttribute('src'); URL.revokeObjectURL(L.url); L.url = ''; L.seq = ''; }
  }
  async function pullFrame(which) {
    const L = liveLoop[which];
    if (!L.on || L.busy) return;
    L.busy = true;
    const started = Date.now();
    let wait = 1000;
    try {
      const res = await fetch(`/api/live.jpg?which=${which}&after=${encodeURIComponent(L.seq)}`, { cache: 'no-store' });
      wait = Number(res.headers.get('X-Interval')) || 500;
      if (res.status === 200 && L.on) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const old = L.url;
        L.url = url;
        L.seq = res.headers.get('X-Frame') || '';
        $(`#live-${which}`).src = url;
        if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
      } else if (res.status === 204 && res.headers.get('X-Frame') === '0') wait = 1000;
    } catch { wait = 2000; }
    L.busy = false;
    if (L.on) L.timer = setTimeout(() => pullFrame(which), Math.max(40, wait - (Date.now() - started)));
  }
  // Back after a restart: frame numbers start again from 1, so forget the last one.
  function restartLive() { for (const L of Object.values(liveLoop)) L.seq = ''; }
  function renderLive() {
    if (!S) return;
    const o = S.sw;
    const vm = isVmix();
    const hidden = $('#live-hide').checked;
    const canShow = o.connected && o.snapshots;
    const hasPreview = vm ? !!o.preview : !!o.studioMode;
    const want = modeNow() === 'broadcast' && !hidden && !document.hidden && canShow;
    // Smooth picture: the Virtual Camera replaces the Program snapshots once it plays.
    $('#live-smooth').closest('label').hidden = vm;
    const smoothPicked = !vm && $('#live-smooth').checked;
    wantSmooth = want && smoothPicked && camPossible() && !!o.virtualCam && !smooth.note;
    if (wantSmooth) startSmooth(); else stopSmooth();
    const smoothOn = wantSmooth && !!smooth.stream;
    setLive('program', want && !smoothOn);
    setLive('preview', want && hasPreview);
    // Audio check: an audio-only source (the casters' Discord capture, a mic) that some stream scenes don't hear,
    // or that is muted, with a button that fixes it in OBS.
    const issues = (S.audio && S.audio.issues) || [];
    const aw = $('#audio-warn');
    const akey = JSON.stringify(issues);
    if (aw.dataset.key !== akey) {
      aw.dataset.key = akey;
      aw.hidden = !issues.length;
      const nice = (n) => n.replace(/^MM /, '').replace(/^TEC Replay$/, 'Replay');
      aw.innerHTML = issues.map((s) => {
        const miss = s.missing.length ? `is not heard on ${s.missing.map(nice).join(', ')}${s.inScenes.length ? ` (only on ${s.inScenes.map(nice).join(', ')})` : ''}` : '';
        const text = `<b>Audio:</b> "${esc(s.name)}" ${esc([miss, s.muted ? 'is muted in OBS' : ''].filter(Boolean).join(' and '))}`;
        const label = s.missing.length && s.muted ? 'Add it and unmute' : s.missing.length ? `Add it to ${s.missing.length === 1 ? 'that scene' : 'those scenes'}` : 'Unmute';
        return `<div class="aw-row"><span>${text}</span><button type="button" class="small" data-audio-fix="${esc(s.name)}" data-unmute="${s.muted ? '1' : ''}">${label}</button></div>`;
      }).join('');
    }
    $('#live-preview-wrap').hidden = !hasPreview;
    $('#live-views').classList.toggle('single', !hasPreview);
    // The Transition sits between the pictures while scene changes go to a Preview there is.
    const take = o.connected && hasPreview && (S.config.scenes || {}).to !== 'program';
    $('#live-take').hidden = !take;
    $('#live-views').classList.toggle('with-take', take);
    $('#live-program-name').textContent = o.program || '';
    $('#live-preview-name').textContent = o.preview || '';
    const off = !o.connected ? `${o.name} is not connected` : !o.snapshots ? 'vMix runs on another PC, so its picture cannot be shown here' : hidden ? 'Picture hidden on this device' : '';
    for (const w of ['program', 'preview']) { const el = $(`#live-${w}-off`); el.hidden = !off; el.textContent = off; }
    const err = S.live && S.live.error;
    const toPreview = (S.config.scenes || {}).to !== 'program';
    $('#live-status').textContent = err ? `Picture: ${err}`
      : !canShow ? ''
        : !vm && !o.studioMode && toPreview ? 'Studio Mode is off in OBS, so the scene buttons have no Preview to load'
          : vm ? 'About one frame a second, no sound'
            : smoothPicked && !camPossible() ? 'Smooth picture works in a browser on the OBS PC; snapshots here'
              : smoothPicked && smooth.note ? `Smooth picture: ${smooth.note}; snapshots instead`
                : smoothPicked && !o.virtualCam ? 'Smooth picture: OBS\'s Virtual Camera is off (untick and tick to start it)'
                  : smoothOn ? 'Program at full frame rate (OBS Virtual Camera), no sound'
                    : 'About a quarter second behind, no sound';
  }

  // ---------- instant replay ----------
  let replaySpeed = null;   // this device's pick until the server has it
  let replayKey = '';
  let checkId = '';         // the clip playing in the panel's own player
  const speedNow = () => replaySpeed ?? ((S && S.replay && S.replay.speed) || 50);
  function replayWho(e) { return e.p1 || e.p2 ? `${e.p1 || '?'} vs ${e.p2 || '?'}` : 'No set picked'; }
  // How long ago a clip was saved, for the list: "just now", "4 min ago", "1 h 12 min ago".
  function ago(iso) {
    const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''} ago`;
  }
  // The set a clip belongs to, for the headings: its start.gg set, else its two names.
  const clipGroup = (e) => e.setId || `${e.p1 || ''}|${e.p2 || ''}`;
  function setHeading(e) {
    const who = e.p1 || e.p2 ? replayWho(e) : 'No set picked';
    return `<li class="set-head">${e.set ? `<b>Set ${esc(e.set)}</b>` : ''}${esc(who)}${e.round ? `<span>, ${esc(e.round)}</span>` : ''}</li>`;
  }
  // Where a clip stands in the run playing now: on air (or cued), next, later in the run, or already played.
  function runBadge(e, r) {
    const pl = r.playlist;
    if (!pl || !Array.isArray(pl.ids)) return { cls: '', badge: '' };
    const i = pl.ids.indexOf(e.id);
    if (i < 0) return { cls: '', badge: '' };
    if (r.playing && r.playing.id === e.id) return { cls: '', badge: `<span class="run-badge on-air">${r.playing.onAir ? 'On air' : 'Cued'}</span>` };
    if (i < pl.index) return { cls: 'played', badge: '<span class="run-badge done">Played</span>' };
    if (i === pl.index + 1) return { cls: '', badge: '<span class="run-badge next">Next</span>' };
    if (i > pl.index) return { cls: '', badge: `<span class="run-badge later">${pl.kind === 'queue' ? `Queue ${i + 1}` : 'Then'}</span>` };
    return { cls: '', badge: '' };
  }
  function replayItem(e, r) {
    const d = new Date(e.ts);
    const when = `${fmtClock(e.ts)}:${pad(d.getSeconds())}`;
    // No length here: a clip starts on a keyframe, so it can run a few seconds off the setting.
    const note = e.status === 'saving' ? 'saving…' : e.status === 'error' ? e.error : e.exporting ? 'exporting from vMix…' : e.error || '';
    const canCheck = e.status === 'saved' && !e.vmixOnly && !!e.filename;
    const canAir = r.sw === 'obs' ? e.status === 'saved' : !!e.vmixLast;
    const airTitle = canAir ? `Play on stream at the chosen speed (${r.sw === 'obs' ? 'to Preview or Program, as the scene buttons do' : 'vMix plays its newest event to the output'})` : r.sw === 'obs' ? 'Not ready yet' : 'Play older events from the Replay input in vMix';
    const queued = (r.queue || []).includes(e.id);
    const canQueue = r.sw === 'obs' && e.status === 'saved';
    const run = runBadge(e, r);
    const cls = [r.playing && r.playing.id === e.id ? 'playing' : '', checkId === e.id ? 'checking' : '', run.cls].filter(Boolean).join(' ');
    // The set's heading carries the players and round, so a row shows the clip's number (as in its file name,
    // "C Replay 2"), its name if it has one, and when it was saved; tap the name to rename it.
    const detail = [when, ago(e.ts)].join(', ');
    return `<li class="${cls}">
      <div class="clip-lead"><span class="clip-no" title="Replay ${esc(String(e.n || ''))} of this set, as in the file name">#${esc(String(e.n || '?'))}</span><button type="button" class="star${e.star ? ' on' : ''}" data-replay-star="${esc(e.id)}" title="${e.star ? 'Unstar' : 'Star this clip'}">${e.star ? '★' : '☆'}</button></div>
      <div class="info"><span><button type="button" class="clip-name" data-replay-title="${esc(e.id)}" title="Name this clip (renames the file; it is not shown on air)">${esc(e.title || `Replay ${e.n || ''}`.trim())} <span class="pen">✎</span></button>${run.badge}</span><span class="muted">${esc(detail)}</span>${note || e.renameNote ? `<span class="${e.status === 'error' ? 'err' : 'muted'}">${esc(note || e.renameNote)}</span>` : ''}</div>
      <div class="acts">
        ${canCheck ? `<button type="button" class="small" data-replay-check="${esc(e.id)}" title="Play it here at the chosen speed, off air">▶</button>` : ''}
        ${canQueue ? `<button type="button" class="small${queued ? ' on' : ''}" data-replay-queue="${esc(e.id)}" title="${queued ? 'In the on-air queue: tap to take it out' : 'Add to the on-air queue'}">${queued ? '✓' : '+'}</button>` : ''}
        <button type="button" class="small" data-replay-air="${esc(e.id)}"${canAir ? '' : ' disabled'} title="${esc(airTitle)}">On air</button>
        <button type="button" class="small" data-replay-remove="${esc(e.id)}" title="Remove from the list (the file stays in the Replays folder)">✕</button>
      </div>
    </li>`;
  }
  function renderQueue(r) {
    const byId = new Map(r.events.map((e) => [e.id, e]));
    const items = (r.queue || []).map((id) => byId.get(id)).filter(Boolean);
    $('#replay-queue').hidden = !items.length;
    $('#replay-queue-count').textContent = items.length ? `${items.length} clip${items.length === 1 ? '' : 's'}` : '';
    const pl = r.playlist && r.playlist.kind === 'queue' ? r.playlist : null;
    $('#replay-queue-list').innerHTML = items.map((e, i) => `<li class="${pl && pl.index === i ? 'playing' : ''}">
      <span class="q-name">#${esc(String(e.n || '?'))} ${esc(e.title || replayWho(e))}</span>
      <button type="button" class="small" data-queue-up="${esc(e.id)}"${i === 0 ? ' disabled' : ''} title="Earlier">↑</button>
      <button type="button" class="small" data-queue-down="${esc(e.id)}"${i === items.length - 1 ? ' disabled' : ''} title="Later">↓</button>
      <button type="button" class="small" data-queue-remove="${esc(e.id)}" title="Take it out of the queue">✕</button>
    </li>`).join('');
    $('#replay-starred').hidden = !r.events.some((e) => e.star);
  }
  function renderReplay() {
    const r = S && S.replay;
    if (!r) return;
    const vm = r.sw === 'vmix';
    if (replaySpeed != null && r.speed === replaySpeed) replaySpeed = null;
    const ready = r.connected && r.available && r.active;
    const btn = $('#btn-replay');
    btn.disabled = !ready || r.saving;
    btn.classList.toggle('saving', !!r.saving);
    $('#replay-btn-sub').textContent = r.saving ? 'saving…' : `save the last ${r.seconds} seconds`;
    let status;
    if (!r.connected) status = `Waiting for ${S.sw.name}`;
    else if (r.available === false) status = vm ? 'Not available in this vMix' : 'Replay buffer is off in OBS';
    else if (r.available == null) status = 'Checking…';
    else if (!r.active) status = vm ? 'vMix replay is not recording' : 'Replay buffer stopped';
    else status = vm ? `vMix replay recording, ${r.seconds} s clips` : `Buffer running, last ${r.seconds} s`;
    const pl = r.playlist;
    const runOf = pl && pl.total > 1 ? `${pl.kind === 'queue' ? 'Queue' : 'Clip'} ${pl.index + 1} of ${pl.total}, ` : '';
    if (r.playing) status = `${runOf}${r.playing.onAir ? 'on air' : 'cued in Preview'} at ${r.playing.speed}%`.replace(/^./, (c) => c.toUpperCase());
    const po = $('#replay-playon');
    po.checked = r.playOn !== false;
    po.parentElement.hidden = vm;
    $('#replay-status').textContent = status;
    const help = !r.connected ? '' : r.available === false ? r.reason : r.lastError || '';
    $('#replay-help').hidden = !help;
    $('#replay-help').textContent = help;
    const bb = $('#btn-replay-buffer');
    bb.hidden = !(r.connected && r.available);
    bb.textContent = r.active ? (vm ? 'Stop replay recording' : 'Stop buffer') : (vm ? 'Start replay recording' : 'Start buffer');
    const sp = speedNow();
    const slider = $('#replay-speed');
    if (document.activeElement !== slider) slider.value = String(sp);
    $('#replay-speed-num').textContent = `${sp}%`;
    for (const b of document.querySelectorAll('#replay-speeds [data-speed]')) b.classList.toggle('active', Number(b.dataset.speed) === sp);
    const newest = r.events.find((e) => (vm ? e.vmixLast : e.status === 'saved'));
    $('#btn-replay-air').disabled = !r.connected || !newest;
    const back = $('#btn-replay-back');
    back.hidden = !(r.sw === 'obs' && r.returnTo && S.sw.program === r.scene.name);
    back.textContent = `Back to ${r.returnTo || 'live'}`;
    // Redrawn when a clip or the run changes, and twice a minute so "4 min ago" stays true.
    const key = JSON.stringify([r.events.map((e) => [e.id, e.status, e.star, e.filename, e.error, e.exporting, e.vmixLast, e.p1, e.p2, e.title, e.renameNote]), r.playing && r.playing.id, r.playing && r.playing.onAir, checkId, r.sw, r.queue, r.playlist, Math.floor(Date.now() / 30000)]);
    if (key !== replayKey) {
      renderQueue(r);
      replayKey = key;
      const list = $('#replay-list');
      const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      const newest = (r.events[0] && r.events[0].id) || '';
      // Oldest at the top, newest at the bottom, with a heading where the set changes.
      const rows = [];
      let group = null;
      for (const e of [...r.events].reverse()) {
        if (clipGroup(e) !== group) { group = clipGroup(e); rows.push(setHeading(e)); }
        rows.push(replayItem(e, r));
      }
      list.innerHTML = r.events.length ? rows.join('')
        : `<li class="empty muted">No replays yet. ${ready ? 'Press REPLAY after a big moment.' : ''}</li>`;
      // A new clip, or a list already at its end, scrolls to the newest.
      if (atBottom || newest !== list.dataset.newest) list.scrollTop = list.scrollHeight;
      list.dataset.newest = newest;
    }
  }
  setInterval(() => { if (S && modeNow() === 'broadcast') renderReplay(); }, 30000);
  async function saveReplay() {
    try {
      const r = await api('POST', '/api/replay/save');
      if (modeNow() === 'record') toast(`Clip saved: ${r.event.base}. It goes in the Replays folder next to the recordings.`);
    } catch (e) { toast(e.message, { error: true }); }
  }
  $('#btn-replay').addEventListener('click', saveReplay);
  $('#btn-clip').addEventListener('click', saveReplay);
  async function setSpeed(n) {
    replaySpeed = n;
    renderReplay();
    const v = $('#replay-video');
    v.playbackRate = n / 100;
    try { await api('POST', '/api/replay/speed', { speed: n }); } catch (e) { replaySpeed = null; toast(e.message, { error: true }); }
  }
  $('#replay-speeds').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-speed]');
    if (b) setSpeed(Number(b.dataset.speed));
  });
  $('#replay-speed').addEventListener('input', () => {
    const n = Number($('#replay-speed').value);
    $('#replay-speed-num').textContent = `${n}%`;
    $('#replay-video').playbackRate = n / 100;
  });
  $('#replay-speed').addEventListener('change', () => setSpeed(Number($('#replay-speed').value)));
  async function playOnAir(id) {
    try {
      const r = await api('POST', '/api/replay/play', { id, speed: speedNow() });
      if (r.to === 'preview') toast('The replay is in Preview. Press Transition to take it live; it starts from the top.');
    } catch (e) { toast(e.message, { error: true }); }
  }
  $('#btn-replay-air').addEventListener('click', () => playOnAir(''));
  $('#btn-replay-back').addEventListener('click', async () => {
    try { await api('POST', '/api/replay/back'); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-replay-buffer').addEventListener('click', async () => {
    try { await api('POST', '/api/replay/buffer', { on: !(S.replay && S.replay.active) }); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-replay-folder').addEventListener('click', async () => {
    try { const r = await api('POST', '/api/replay/open-folder'); toast(`Opened ${r.dir}`); } catch (e) { toast(e.message, { error: true }); }
  });
  // The panel's own player: check a clip at the chosen speed without putting it on stream.
  function checkClip(id) {
    const e = ((S && S.replay && S.replay.events) || []).find((x) => x.id === id);
    if (!e) return;
    const v = $('#replay-video');
    checkId = id;
    $('#replay-player').hidden = false;
    $('#replay-player-name').textContent = `${replayWho(e)}, ${speedNow()}%`;
    v.src = `/api/replay/clip?id=${encodeURIComponent(id)}`;
    v.defaultPlaybackRate = speedNow() / 100;
    v.playbackRate = speedNow() / 100;
    v.play().catch(() => {});
    replayKey = '';
    renderReplay();
  }
  $('#replay-video').addEventListener('loadedmetadata', () => { $('#replay-video').playbackRate = speedNow() / 100; });
  // With "Play the clips after it" on, the panel's player goes on to the next clip saved after this one.
  $('#replay-video').addEventListener('ended', () => {
    const r = S && S.replay;
    if (!checkId || !r || r.playOn === false) return;
    const list = r.events || [];
    const i = list.findIndex((e) => e.id === checkId);
    const next = list.slice(0, Math.max(0, i)).reverse().find((e) => e.status === 'saved' && !e.vmixOnly && !!e.filename);
    if (next) checkClip(next.id);
  });
  $('#replay-playon').addEventListener('change', async (ev) => {
    try { await api('POST', '/api/replay/play-on', { on: ev.target.checked }); } catch (e) { ev.target.checked = !ev.target.checked; toast(e.message, { error: true }); }
  });
  $('#replay-video').addEventListener('error', () => {
    if (!checkId) return;
    toast('This browser cannot play that clip. MKV files often will not play in a browser; record in Hybrid MP4 in OBS (Settings, Output, Recording Format).', { error: true });
  });
  $('#btn-player-close').addEventListener('click', () => {
    const v = $('#replay-video');
    v.pause();
    v.removeAttribute('src');
    v.load();
    checkId = '';
    $('#replay-player').hidden = true;
    replayKey = '';
    renderReplay();
  });
  const replayPost = async (path, body) => { try { return await api('POST', path, body); } catch (e) { toast(e.message, { error: true }); return null; } };
  $('#replay-queue').addEventListener('click', async (ev) => {
    for (const [attr, action] of [['queueUp', 'up'], ['queueDown', 'down'], ['queueRemove', 'remove']]) {
      const b = ev.target.closest(`[data-${attr.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}]`);
      if (b) { await replayPost('/api/replay/queue', { action, id: b.dataset[attr] }); return; }
    }
  });
  $('#btn-queue-play').addEventListener('click', async () => {
    const r = await replayPost('/api/replay/queue/play', { speed: speedNow() });
    if (r && r.to === 'preview') toast('The first clip is in Preview. Press Transition to start the queue; the rest follow on their own.');
  });
  $('#btn-queue-clear').addEventListener('click', () => replayPost('/api/replay/queue', { action: 'clear' }));
  $('#btn-queue-starred').addEventListener('click', () => replayPost('/api/replay/queue', { action: 'starred' }));
  $('#btn-export-starred').addEventListener('click', async () => {
    const r = await replayPost('/api/replay/export');
    if (r) toast(`Exported ${r.count} starred clip${r.count === 1 ? '' : 's'}: a playlist and a spreadsheet in ${r.dir}`);
  });
  $('#replay-list').addEventListener('click', async (ev) => {
    const named = ev.target.closest('[data-replay-title]');
    if (named) {
      const e = ((S && S.replay && S.replay.events) || []).find((x) => x.id === named.dataset.replayTitle);
      if (!e) return;
      const title = prompt('Name this clip (blank to go back to the players\' names)', e.title || '');
      if (title === null) return;
      const r = await replayPost('/api/replay/title', { id: e.id, title });
      if (r && r.note) toast(`${r.note}. The new name shows in the list.`);
      return;
    }
    const q = ev.target.closest('[data-replay-queue]');
    if (q) {
      const queued = ((S && S.replay && S.replay.queue) || []).includes(q.dataset.replayQueue);
      await replayPost('/api/replay/queue', { action: queued ? 'remove' : 'add', id: q.dataset.replayQueue });
      return;
    }
    const star = ev.target.closest('[data-replay-star]');
    if (star) { try { await api('POST', '/api/replay/star', { id: star.dataset.replayStar }); } catch (e) { toast(e.message, { error: true }); } return; }
    const check = ev.target.closest('[data-replay-check]');
    if (check) { checkClip(check.dataset.replayCheck); return; }
    const air = ev.target.closest('[data-replay-air]');
    if (air) { playOnAir(air.dataset.replayAir); return; }
    const rm = ev.target.closest('[data-replay-remove]');
    if (rm) { try { await api('POST', '/api/replay/remove', { id: rm.dataset.replayRemove }); } catch (e) { toast(e.message, { error: true }); } }
  });

  // ---------- session log: folded by default in Broadcast mode, remembered per device and mode ----------
  const logKey = () => `tec.logHidden.${modeNow()}`;
  function logHidden() { const v = store.get(logKey()); return v === null ? modeNow() === 'broadcast' : v === '1'; }
  function renderLogPanel() {
    const hidden = logHidden();
    $('#log-panel').classList.toggle('collapsed', hidden);
    $('#btn-log-toggle').textContent = hidden ? 'Show' : 'Hide';
    const n = (S && S.log ? S.log.length : 0);
    $('#log-count').textContent = hidden ? `${n} set${n === 1 ? '' : 's'} recorded` : '';
  }
  $('#btn-log-toggle').addEventListener('click', () => { store.set(logKey(), logHidden() ? '0' : '1'); renderLogPanel(); });
  // ---------- stream screens (message, caster cards, scene buttons) ----------
  const SCR_FIELDS = [['#scr-message', (s) => s.message], ['#scr-c1-name', (s) => s.casters[0].name], ['#scr-c1-handle', (s) => s.casters[0].handle], ['#scr-c2-name', (s) => s.casters[1].name], ['#scr-c2-handle', (s) => s.casters[1].handle]];
  let sceneKey = '';
  function renderScreens() {
    const s = S.screens;
    if (!s) return;
    // Leave the box being typed in alone; the others follow the server (another device may be editing).
    for (const [sel, get] of SCR_FIELDS) if (document.activeElement !== $(sel) && $(sel).value !== get(s)) $(sel).value = get(s);
    const c = S.config.scenes || {};
    // Buttons only for scenes (vMix: inputs) that exist. Gameplay is found the way automatic switching finds it:
    // the scene picked in Settings, else the overlay's scene, else (OBS) one named like "Gameplay".
    const have = S.sw.scenes || [];
    const exists = (n) => have.includes(n);
    const gameplay = [c.gameplay, S.config.overlay && S.config.overlay.scene].find((n) => n && exists(n))
      || (isVmix() ? '' : have.find((n) => /gameplay|game/i.test(n))) || '';
    const screens = (S.screenScenes || []).filter(exists);
    const rs = S.replay && S.replay.scene;
    const list = [gameplay ? ['Gameplay', gameplay] : null, ...screens.map((n) => [n.replace(/^MM /, ''), n]), rs && rs.installed && exists(rs.name) ? ['Replay', rs.name] : null].filter(Boolean);
    // None of the stream screens in OBS or vMix yet: point at the button that adds them.
    const addScreens = !screens.length && (S.screenScenes || []).length;
    const preview = c.to !== 'program';
    const live = S.sw.program || '';
    const cued = S.sw.studioMode ? S.sw.preview || '' : '';
    const key = [S.sw.connected, preview, live, cued, addScreens, ...list.flat()].join('|');
    if (key === sceneKey) return;
    sceneKey = key;
    // Preview mode: the scene buttons load Preview and Transition takes it live; Program mode cuts at once.
    // The scene on Program is outlined red and the one in Preview green, as in OBS.
    const state = (name) => (name === live ? ' on-program' : name === cued ? ' on-preview' : '');
    const where = (name) => (name === live ? ' (on air now)' : name === cued ? ' (in Preview now)' : '');
    $('#scene-buttons').innerHTML = S.sw.connected
      ? (preview ? '<span class="muted" style="align-self:center">To Preview:</span>' : '')
        + list.map(([label, name]) => `<button class="small${state(name)}" type="button" data-scene="${esc(name)}" title="${preview ? 'Load' : 'Cut'} &quot;${esc(name)}&quot; ${preview ? `into ${esc(S.sw.name)}'s Preview` : `to ${esc(S.sw.name)}'s Program`}${where(name)}">${esc(label)}</button>`).join('')
        + (addScreens ? `<button class="linkish" type="button" data-add-screens style="align-self:center">Add Starting Soon, BRB, End and Casters to ${esc(S.sw.name)}…</button>` : '')
      : '';
  }
  let scrTimer = null;
  function sendScreens() {
    clearTimeout(scrTimer);
    scrTimer = setTimeout(async () => {
      const v = (sel) => $(sel).value;
      try {
        await api('PATCH', '/api/screens', {
          message: v('#scr-message'),
          casters: [{ name: v('#scr-c1-name'), handle: v('#scr-c1-handle') }, { name: v('#scr-c2-name'), handle: v('#scr-c2-handle') }],
        });
      } catch (e) { toast(e.message, { error: true }); }
    }, 350);
  }
  for (const [sel] of SCR_FIELDS) $(sel).addEventListener('input', sendScreens);
  $('#scene-buttons').addEventListener('click', async (ev) => {
    if (ev.target.closest('[data-add-screens]')) {
      openSettings();
      setTimeout(() => $('#btn-scenes-add').scrollIntoView({ block: 'center' }), 60);
      return;
    }
    const b = ev.target.closest('[data-scene]');
    if (!b) return;
    const program = (S.config.scenes || {}).to === 'program';
    if (program && S.rec && S.rec.active && !/gameplay/i.test(b.textContent) && !confirm(`A set is recording. Cutting to "${b.dataset.scene}" puts it in the VOD. Cut anyway?`)) return;
    try { await api('POST', '/api/scenes/switch', { scene: b.dataset.scene }); } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- Transition: the big button between the pictures, and T on the keyboard ----------
  // Rests for the length of a stinger after each press, so a double press or a held key sends one transition.
  let takeBusy = false;
  async function takeLive(fromKey) {
    const btn = $('#btn-take');
    if (takeBusy || $('#live-take').hidden) return;
    if (S.rec && S.rec.active && !confirm('A set is recording. Taking Preview live puts it in the VOD. Transition anyway?')) return;
    takeBusy = true;
    btn.disabled = true;
    if (fromKey) btn.classList.add('flash');
    try { await api('POST', '/api/scenes/transition'); } catch (e) { toast(e.message, { error: true }); }
    setTimeout(() => { takeBusy = false; btn.disabled = false; btn.classList.remove('flash'); }, 1300);
  }
  $('#btn-take').addEventListener('click', () => takeLive(false));
  $('#audio-warn').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-audio-fix]');
    if (!b) return;
    b.disabled = true;
    try {
      const r = await api('POST', '/api/audio/fix', { source: b.dataset.audioFix, unmute: !!b.dataset.unmute });
      toast(r.added && r.added.length ? `"${b.dataset.audioFix}" is now in ${r.added.join(', ')}.` : `"${b.dataset.audioFix}" fixed.`);
    } catch (e) { toast(e.message, { error: true }); b.disabled = false; }
  });
  document.addEventListener('keydown', (ev) => {
    if ((ev.key !== 't' && ev.key !== 'T') || ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat) return;
    // Never while typing, or with a window (Settings, the character picker, How to) open over the dashboard.
    const t = ev.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if ([...document.querySelectorAll('.modal')].some((m) => !m.hidden)) return;
    if (modeNow() !== 'broadcast' || $('#live-take').hidden) return;
    ev.preventDefault();
    takeLive(true);
  });
  // ---------- branding (picked in Settings; /theme.js applies it before the first paint) ----------
  const TEC_MARK = $('#brand-mark').innerHTML;
  const TEC_ICON = document.querySelector('link[rel="icon"]').href;
  // Stand-in for a theme whose logo has not been saved yet.
  const TT_EMBLEM = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#1a0d10" stroke="#F2B53A" stroke-width="6"/><circle cx="50" cy="50" r="36" fill="#6D2E3F"/><text x="50" y="62" text-anchor="middle" font-family="Urban Constructed, Oswald, Arial Narrow, sans-serif" font-weight="700" font-size="32" fill="#FCE319">TT</text></svg>';
  // Metroplex Major's crown ships with the app, so that theme never needs a saved logo.
  const MM_CROWN = '<svg viewBox="-6 -38 190 128" aria-hidden="true"><g fill="#F0B40D"><polygon points="0,9 9,0 22,0 50,28 78,0 89,-13 100,0 128,28 156,0 169,0 178,9 178,69 169,78 156,78 156,31 128,59 100,31 100,78 78,78 78,31 50,59 22,31 22,78 9,78 0,69"/><polygon points="15.5,-15 21.5,-9 15.5,-3 9.5,-9"/><polygon points="89,-32.5 96.5,-25 89,-17.5 81.5,-25"/><polygon points="162.5,-15 168.5,-9 162.5,-3 156.5,-9"/></g></svg>';
  const MM_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -38 190 128"><polygon fill="#F0B40D" points="0,9 9,0 22,0 50,28 78,0 89,-13 100,0 128,28 156,0 169,0 178,9 178,69 169,78 156,78 156,31 128,59 100,31 100,78 78,78 78,31 50,59 22,31 22,78 9,78 0,69"/></svg>')}`;
  let brandKey = '';
  function applyBranding() {
    const b = S.branding || { theme: 'tec' };
    const mm = b.theme === 'mm';
    // In promo mode the header counts down to the Major.
    const org = mm && b.mm && b.mm.mode !== 'event' && window.MM.daysTo(b.mm.start) > 0
      ? `Metroplex Major ◆ ${window.MM.daysTo(b.mm.start)} days out` : b.org || 'Texas Esports Collective';
    const key = [b.theme, b.logo, b.smashOnly, org].join('|');
    if (key === brandKey) return;
    brandKey = key;
    const tec = b.theme === 'tec';
    // Texas Esports Collegiate: TEC's own mark in Collegiate Blue, so it needs no logo either; the Conference
    // shows its mark in the Unity gradient.
    const col = b.theme === 'col';
    const conf = b.theme === 'conf';
    document.documentElement.dataset.theme = b.theme;
    document.documentElement.classList.toggle('smash-only', !!b.smashOnly);
    $('#brand-mark').innerHTML = tec ? TEC_MARK : conf ? window.CONF.mark() : b.theme === 'host' && !b.logo ? TEC_MARK : col ? TEC_MARK.replace(/#FF3D2E/gi, '#2B6FD4') : mm ? MM_CROWN : b.logo ? `<img src="${esc(b.logo)}" alt="">` : TT_EMBLEM;
    $('#brand-org').innerHTML = window.MM.gems(org);
    document.title = tec ? 'TEC Match Recorder' : `${b.name} · Match Recorder`;
    document.querySelector('link[rel="icon"]').href = mm ? MM_ICON : col ? TEC_ICON.replace(/%23FF3D2E/gi, '%232B6FD4') : b.theme === 'tt' && b.logo ? b.logo : TEC_ICON;
  }
  // OBS or vMix: .obs-only / .vmix-only blocks (the how-to guide) follow the saved choice, and every
  // .sw-name span outside Settings says which app it is.
  let swKey = '';
  function applySwitcher() {
    if (!S.sw || S.sw.id === swKey) return;
    swKey = S.sw.id;
    document.documentElement.dataset.sw = S.sw.id;
    for (const el of document.querySelectorAll('.sw-name')) if (!el.closest('#settings-form')) el.textContent = S.sw.name;
  }
  // S.sw is the production software in use: OBS or vMix.
  function swText() {
    const o = S.sw;
    if (o.status === 'connected') return `${o.name} ${o.version ? o.version + ' ' : ''}connected`;
    if (o.status === 'connecting') return `${o.name} connecting…`;
    if (o.status === 'auth-failed') return `${o.name}: wrong password`;
    return `${o.name} not connected`;
  }
  const isVmix = () => !!(S && S.sw && S.sw.id === 'vmix');
  function sgText() {
    const g = S.startgg;
    if (!g.configured) return 'start.gg: not set up (manual mode)';
    if (g.syncing) return 'start.gg: syncing…';
    if (g.status === 'live') return `start.gg LIVE · synced ${g.lastSync ? ago(g.lastSync) : 'now'}`;
    if (g.status === 'offline') return `start.gg OFFLINE · using bracket from ${g.updatedAt ? fmtClock(g.updatedAt) : 'cache'}`;
    if (g.status === 'error') return `start.gg error: ${g.lastError}`;
    return 'start.gg: waiting for first sync';
  }
  function renderChips() {
    const swChip = $('#chip-obs');
    swChip.textContent = swText();
    swChip.className = `chip ${S.sw.status === 'connected' ? 'ok' : S.sw.status === 'connecting' ? 'warn' : 'bad'}`;

    const sgChip = $('#chip-sg');
    sgChip.textContent = sgText();
    const g = S.startgg;
    sgChip.className = `chip ${!g.configured ? '' : g.status === 'live' ? 'ok' : g.status === 'offline' ? 'warn' : g.status === 'error' ? 'bad' : ''}`;

    const diskChip = $('#chip-disk');
    if (S.disk.freeBytes == null) { diskChip.textContent = 'Disk: unknown'; diskChip.className = 'chip'; }
    else { diskChip.textContent = `${gb(S.disk.freeBytes)} free`; diskChip.className = `chip ${S.disk.low ? 'bad' : 'ok'}`; }

    const ov = $('#chip-overlay');
    if (ov) {
      const o = S.overlay || {};
      if (!S.sw.connected) { ov.textContent = `Overlay: waiting for ${S.sw.name}`; ov.className = 'chip'; }
      else if (isVmix()) {
        if (o.installed && o.channel) { ov.textContent = `Overlay: live on vMix overlay ${o.channel}`; ov.className = 'chip ok'; }
        else if (o.installed) { ov.textContent = 'Overlay: in vMix, not on an overlay channel'; ov.className = 'chip warn'; }
        else { ov.textContent = 'Overlay: not in vMix yet'; ov.className = 'chip'; }
      } else if (o.installed) {
        const onScreen = o.currentScene && o.inScenes.includes(o.currentScene);
        ov.textContent = onScreen ? `Overlay: live in ${o.currentScene}` : `Overlay: in ${o.inScenes.join(', ')} (OBS is showing ${o.currentScene || 'another scene'})`;
        ov.className = `chip ${onScreen ? 'ok' : 'warn'}`;
      } else { ov.textContent = 'Overlay: not in OBS yet'; ov.className = 'chip'; }
    }
    const det = $('#chip-detect');
    if (det) {
      const d = S.detect || {};
      const gameNow = (S.config.gameList || []).find((g) => g.id === (S.current.game || 'ssbu'));
      if (!S.config.detect || !S.config.detect.enabled) { det.textContent = 'Detect: off'; det.className = 'chip'; }
      else if (gameNow && !gameNow.characters) { det.textContent = `Detect: not used for ${gameNow.name}`; det.className = 'chip'; }
      else if (S.train && S.train.running) { det.textContent = 'Detect: paused (training scan running)'; det.className = 'chip warn'; }
      else if (S.sw.connected && !S.sw.snapshots) { det.textContent = 'Detect: needs vMix on this PC'; det.className = 'chip'; }
      else if (!d.running) { det.textContent = `Detect: waiting for ${S.sw.name}`; det.className = 'chip'; }
      else if (d.error) { det.textContent = `Detect: ${d.error}`; det.className = 'chip bad'; }
      else if (d.lastResult) { det.textContent = `Detect: ${d.lastResult.p1} vs ${d.lastResult.p2} · ${ago(d.lastResult.at)}`; det.className = 'chip ok'; }
      else { det.textContent = `Detect: watching${d.hasAnchor ? '' : ' (untrained)'}`; det.className = `chip ${d.hasAnchor ? 'ok' : 'warn'}`; }
    }
  }
  function renderBanner() {
    const el = $('#banner');
    if (!appOnline) {
      el.textContent = updateTarget
        ? `Installing v${updateTarget}: the recorder is restarting. This page reloads by itself in a few seconds.`
        : `Lost contact with the recorder app (server.js). Restart it with "Start Recorder.bat". ${S && S.sw ? S.sw.name : 'OBS'} keeps recording in the meantime.`;
      el.className = 'banner';
      el.hidden = false;
      return;
    }
    if (!S) return;
    if (S.sw.status !== 'connected') {
      const hint = isVmix() ? 'start vMix and tick Settings → Web Controller → Enable.' : 'start OBS and enable Tools → WebSocket Server Settings.';
      el.textContent = `${S.sw.name} not connected: ${S.sw.lastError || hint}`;
      el.className = 'banner';
      el.hidden = false;
    } else if (S.disk.low) {
      el.textContent = `Low disk space: only ${gb(S.disk.freeBytes)} left on the recording drive.`;
      el.className = 'banner warn';
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  }
  function setInput(id, value) {
    const el = $(`#${id}`);
    if (document.activeElement === el) return;
    if (el.value !== (value || '')) el.value = value || '';
  }
  function charChips(list, slot) {
    const auto = new Set(S.current[`auto${slot}`] || []);
    return (list || []).map((c) => `<span class="tag${auto.has(c) ? ' auto' : ''}"${auto.has(c) ? ' title="Detected automatically from the VS screen"' : ''}>${esc(c)}${auto.has(c) ? '<em>auto</em>' : ''}<button data-remove-char="${slot}" data-name="${esc(c)}" title="Remove">✕</button></span>`).join('');
  }
  function renderCurrent() {
    const c = S.current;
    setInput('p1', c.p1);
    setInput('p2', c.p2);
    setInput('round', c.round);
    setInput('setLetter', c.setLetter);
    $('#chars1').innerHTML = charChips(c.chars1, 1);
    $('#chars2').innerHTML = charChips(c.chars2, 2);
    $('#score1').textContent = c.score1 || 0;
    $('#score2').textContent = c.score2 || 0;
    // Crew battles: the names are crews and the number is each crew's stocks left.
    const crews = !!(S.branding && S.branding.crews && S.branding.crews.enabled);
    if (document.body.dataset.crews !== String(crews)) {
      document.body.dataset.crews = String(crews);
      for (const side of [1, 2]) {
        document.querySelector(`label[for="p${side}"]`).textContent = crews ? `Crew ${side}` : `Player ${side}`;
        $(`#p${side}`).placeholder = crews ? `Crew ${side}` : `Player ${side}`;
        const box = $(`#score${side}`).closest('.score');
        box.querySelector('.label').textContent = crews ? 'Stocks' : 'Wins';
        box.querySelector('[data-delta="-1"]').title = crews ? 'A stock was lost' : 'Remove a win';
        box.querySelector('[data-delta="1"]').title = crews ? 'Add a stock back (a correction)' : 'Add a win';
      }
      $('#btn-swap').title = crews ? 'Swap Crew 1 and Crew 2 (names, stocks and characters)' : 'Swap Player 1 and Player 2 (names and characters)';
    }
    // The matched team logos beside the names (Settings, Team logos).
    for (const side of [1, 2]) {
      const im = $(`#tl${side}`);
      const url = (S.teamLogos || {})[`p${side}`] || '';
      im.hidden = !url;
      if (url && im.getAttribute('src') !== url) im.src = url;
    }
    // Game-win pips for Bo3/Bo5 (tap a pip to set the count; tap the last lit pip to undo).
    const bestOf = Number(c.bestOf) || 1;
    const need = bestOf === 5 ? 3 : bestOf === 3 ? 2 : 0;
    const bo = $('#best-of');
    if (document.activeElement !== bo && bo.value !== String(bestOf)) bo.value = String(bestOf);
    // What the scoreboard shows: the same two settings as Settings, Stream overlay, at hand during a match.
    const onStream = S.config.overlay || {};
    const sbWins = $('#sb-wins');
    if (document.activeElement !== sbWins && sbWins.value !== (onStream.wins || 'both')) sbWins.value = onStream.wins || 'both';
    $('#sb-format').checked = onStream.format !== false;
    for (const side of [1, 2]) {
      $(`#games${side}`).hidden = !need;
      const wins = Number(c[`wins${side}`]) || 0;
      $(`#wins${side}`).innerHTML = Array.from({ length: need }, (_, i) =>
        `<button type="button" class="pip${i < wins ? ' on' : ''}" data-win-side="${side}" data-win-n="${i + 1}" title="Game ${i + 1}"></button>`).join('');
    }
    // Game selector: options come from the server's game registry; the profile decides whether
    // character chips make sense for this game at all.
    const games = S.config.gameList || [];
    const sel = $('#current-game');
    const want = games.map((g) => `${g.id}|${g.name}`).join(',');
    if (sel.dataset.options !== want) { sel.dataset.options = want; sel.innerHTML = games.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join(''); }
    if (document.activeElement !== sel && sel.value !== (c.game || 'ssbu')) sel.value = c.game || 'ssbu';
    sel.hidden = games.length < 2;
    const profile = games.find((g) => g.id === (c.game || 'ssbu')) || { characters: true };
    for (const el of document.querySelectorAll('.chars')) el.hidden = !profile.characters;
    // The match length as the scoreboard words it: host events and team games say "First to 2".
    $('#sb-format-text').textContent = bestOf === 1 ? 'Match length' : (S.branding || {}).theme === 'host' || profile.team ? `First to ${Math.ceil(bestOf / 2)}` : `Best of ${bestOf}`;
    // Where a choice has nothing to draw, say so: best of 1 has no bubbles or length, and neither the TEC bar
    // nor the plates over a fighting game's health bars have a line for the length.
    const lengthFits = profile.team || (profile.id === 'ssbu' && (S.branding || {}).theme !== 'tec');
    const sbNote = bestOf === 1 ? 'Best of 1 shows no bubbles or length' : lengthFits || onStream.format === false ? '' : 'This scoreboard has no line for the length';
    $('#sb-note').textContent = sbNote;
    $('#sb-note').hidden = !sbNote;
    $('#current-source').textContent = c.source === 'startgg' && c.setId ? `from start.gg set ${c.setLetter || ''}${c.eventName ? ` · ${c.eventName}` : ''}` : 'manual entry';
    $('#btn-unmark').hidden = !(c.setId && (S.recordedSetIds || []).includes(c.setId));
    renderStages(c);
    renderMaps(c, profile);
    $('#preview-title').textContent = S.preview.title;
    // The real extension is whatever the app records to: show the last saved file's, else each app's default.
    const lastFile = ((S.log || []).find((e) => e.filename) || {}).filename || '';
    const ext = (/\.[a-z0-9]+$/i.exec(lastFile) || [isVmix() ? '.mp4' : '.mkv'])[0];
    $('#preview-file').textContent = `${S.preview.filenameBase}${ext}`;
  }
  // ---------- team games: the series map by map ----------
  // Hero names offered for the bans (any name can be typed). Overwatch's roster; Marvel Rivals is typed.
  const OW_HEROES = ['Ana', 'Ashe', 'Baptiste', 'Bastion', 'Brigitte', 'Cassidy', 'D.Va', 'Doomfist', 'Echo', 'Freja', 'Genji', 'Hanzo', 'Hazard', 'Illari', 'Junker Queen', 'Junkrat', 'Juno', 'Kiriko', 'Lifeweaver', 'Lúcio', 'Mauga', 'Mei', 'Mercy', 'Moira', 'Orisa', 'Pharah', 'Ramattra', 'Reaper', 'Reinhardt', 'Roadhog', 'Sigma', 'Sojourn', 'Soldier: 76', 'Sombra', 'Symmetra', 'Torbjörn', 'Tracer', 'Venture', 'Widowmaker', 'Winston', 'Wrecking Ball', 'Wuyang', 'Zarya', 'Zenyatta'];
  let mapsKey = '';
  const typingIn = (id) => document.activeElement === $(`#${id}`);
  function renderMaps(c, profile) {
    const team = !!profile.team;
    $('#maps-panel').hidden = !team;
    // Team games: the names are teams and the number is maps won (the map results drive it).
    for (const side of [1, 2]) {
      $(`#games${side}`).hidden = team || $(`#games${side}`).hidden;
      if (team) {
        document.querySelector(`label[for="p${side}"]`).textContent = `Team ${side}`;
        $(`#score${side}`).closest('.score').querySelector('.label').textContent = 'Maps';
      }
    }
    if (!team) {
      // Back from a team game: the crew or player labels come back now, not on the next update.
      if (document.body.dataset.team === '1') {
        document.body.dataset.team = '';
        const crews = !!(S.branding && S.branding.crews && S.branding.crews.enabled);
        for (const side of [1, 2]) {
          document.querySelector(`label[for="p${side}"]`).textContent = crews ? `Crew ${side}` : `Player ${side}`;
          $(`#score${side}`).closest('.score').querySelector('.label').textContent = crews ? 'Stocks' : 'Wins';
        }
      }
      return;
    }
    document.body.dataset.team = '1';
    const info = (S.teamGames || {})[c.game] || { modes: [] };
    const sr = S.series || { maps: [], live: 0, done: false };
    const live = sr.live >= 0 ? (sr.maps[sr.live] || {}) : {};
    const names = [c.p1 || 'Team 1', c.p2 || 'Team 2'];
    const key = JSON.stringify([c.game, sr, names, (S.config.overlay || {}).team]);
    if (key === mapsKey) return;
    mapsKey = key;
    // Maps played so far.
    $('#maps-played').innerHTML = sr.maps.filter((m) => m.winner).map((m, i) => {
      const who = m.winner === 'draw' ? 'Draw' : esc(names[m.winner - 1]);
      return `<span class="map-chip"><b>M${i + 1}</b>${esc(m.map || m.mode || 'Map')}${m.mode && m.map ? ` <span class="muted">${esc(m.mode)}</span>` : ''} <span class="won">${who}</span></span>`;
    }).join('');
    $('#map-live-label').textContent = sr.done ? 'Series over' : `Map ${sr.live + 1}`;
    const modeSel = $('#map-mode');
    const modeOpts = `<option value="">Mode</option>${info.modes.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}`;
    if (modeSel.dataset.game !== c.game) { modeSel.dataset.game = c.game; modeSel.innerHTML = modeOpts; }
    if (document.activeElement !== modeSel) modeSel.value = live.mode || '';
    const mode = info.modes.find((m) => m.name === (live.mode || ''));
    const pool = mode ? mode.maps : info.modes.flatMap((m) => m.maps);
    $('#map-list').innerHTML = pool.map((m) => `<option value="${esc(m)}"></option>`).join('');
    $('#hero-list').innerHTML = c.game === 'ow' ? OW_HEROES.map((h) => `<option value="${esc(h)}"></option>`).join('') : '';
    if (!typingIn('map-name')) $('#map-name').value = live.map || '';
    for (const n of [1, 2]) {
      if (!typingIn(`ban${n}`)) $(`#ban${n}`).value = live[`ban${n}`] || '';
      $(`#ban${n}-label`).textContent = `${names[n - 1]} ban`;
      $(`#btn-map-win${n}`).textContent = `${names[n - 1]} won`;
      $(`#btn-map-win${n}`).disabled = sr.done;
    }
    for (const id of ['#map-mode', '#map-name', '#ban1', '#ban2', '#btn-map-draw']) $(id).disabled = sr.done;
    $('#btn-map-undo').disabled = !sr.maps.some((m) => m.winner);
    // The header nudge for the mode on screen.
    const shown = live.mode || ([...sr.maps].reverse().find((m) => m.mode) || {}).mode || '';
    const nudge = (((S.config.overlay || {}).team || {}).nudge || {})[`${c.game}:${shown}`] || 0;
    $('#nudge-mode').textContent = shown || 'this mode';
    $('#nudge-val').textContent = nudge ? `${nudge > 0 ? '+' : ''}${nudge} px` : '';
    for (const b of document.querySelectorAll('[data-nudge]')) b.disabled = !shown;
  }
  const mapPost = async (body) => { try { await api('POST', '/api/current/map', body); } catch (e) { toast(e.message, { error: true }); } };
  const mapTimers = {};
  for (const [id, field] of [['map-name', 'map'], ['ban1', 'ban1'], ['ban2', 'ban2']]) {
    $(`#${id}`).addEventListener('input', () => {
      clearTimeout(mapTimers[id]);
      mapTimers[id] = setTimeout(() => mapPost({ action: 'edit', [field]: $(`#${id}`).value }), 400);
    });
    $(`#${id}`).addEventListener('change', () => { clearTimeout(mapTimers[id]); mapPost({ action: 'edit', [field]: $(`#${id}`).value }); });
  }
  $('#map-mode').addEventListener('change', () => mapPost({ action: 'edit', mode: $('#map-mode').value }));
  $('#btn-map-win1').addEventListener('click', () => mapPost({ action: 'win', side: 1 }));
  $('#btn-map-win2').addEventListener('click', () => mapPost({ action: 'win', side: 2 }));
  $('#btn-map-draw').addEventListener('click', () => mapPost({ action: 'win', side: 'draw' }));
  $('#btn-map-undo').addEventListener('click', () => mapPost({ action: 'undo' }));
  document.querySelector('.map-nudge').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-nudge]');
    if (!b) return;
    const sr = S.series || { maps: [], live: 0 };
    const live = sr.live >= 0 ? (sr.maps[sr.live] || {}) : {};
    const mode = live.mode || ([...sr.maps].reverse().find((m) => m.mode) || {}).mode || '';
    try { await api('POST', '/api/overlay/nudge', { game: S.current.game, mode, ...(b.dataset.nudge === 'reset' ? { reset: true } : { delta: Number(b.dataset.nudge) }) }); } catch (e) { toast(e.message, { error: true }); }
  });
  // One chip per game: the stage the reader found (dashed) or the operator set. Changing one corrects it
  // and teaches the reader; "(remove)" drops a game that was not one.
  let stageKey = '';
  function renderStages(c) {
    const list = S.stageList || [];
    const games = c.stages || [];
    const key = JSON.stringify([games, list.length]);
    if (key === stageKey) return;
    stageKey = key;
    const opts = (sel) => list.map((s) => `<option value="${esc(s)}"${s === sel ? ' selected' : ''}>${esc(s)}</option>`).join('');
    // A game the reader could not place shows a blank choice until the operator picks its stage.
    const unknown = (g) => (g.stage ? '' : '<option value="" selected disabled>(not recognized: pick)</option>');
    $('#stage-list').innerHTML = games.length
      ? games.map((g, i) => `<label class="stage-chip${g.auto ? ' auto' : ''}${g.auto && g.unsure ? ' unsure' : ''}" title="${g.auto && g.unsure ? 'Battlefield and Small Battlefield share a backdrop: check for the top platform and pick the right one' : g.auto ? 'Recognized from the picture: change it if it is wrong' : 'Set by hand'}">G${i + 1}${g.auto && g.unsure ? '?' : ''}<select data-stage-game="${esc(g.gameId)}">${unknown(g)}${opts(g.stage)}<option value="-">(remove)</option></select></label>`).join('')
      : '<span class="muted">Filled in during each game</span>';
    $('#stage-add').innerHTML = `<option value="">+ Add a game</option>${opts('')}`;
  }
  $('#stage-list').addEventListener('change', async (ev) => {
    const sel = ev.target.closest('[data-stage-game]');
    if (!sel) return;
    try {
      const r = await api('POST', '/api/current/stage', { gameId: sel.dataset.stageGame, stage: sel.value === '-' ? '' : sel.value });
      if (r.learned) toast('Stage fixed. The reader learned how this station shows it from that game.');
    } catch (e) { toast(e.message, { error: true }); }
  });
  $('#stage-add').addEventListener('change', async () => {
    const stage = $('#stage-add').value;
    $('#stage-add').value = '';
    if (stage) { try { await api('POST', '/api/current/stage', { stage }); } catch (e) { toast(e.message, { error: true }); } }
  });
  function renderRecord() {
    if (!S) return;
    const btn = $('#btn-record');
    const st = $('#record-status');
    const connected = S.sw.connected;
    const name = S.sw.name;
    if (S.rec.active) {
      btn.className = `record-btn recording${confirmArmed ? ' armed' : ''}`;
      btn.textContent = confirmArmed ? 'TAP AGAIN TO END & SAVE' : 'END & SAVE';
      btn.disabled = busy || !connected;
      const secs = (Date.now() - S.rec.startedAt) / 1000;
      const who = S.current.p1 || S.current.p2 ? ` · ${S.current.p1 || '?'} vs ${S.current.p2 || '?'}` : '';
      st.innerHTML = `<span class="rec-dot"></span>RECORDING ${fmtDur(secs)}${who}${S.rec.startedByApp ? '' : ` (started from ${name})`}`;
      if (!connected) st.innerHTML += `<br>${name} connection lost. Stop the recording in ${name} if needed.`;
    } else {
      btn.className = 'record-btn';
      btn.textContent = connected ? 'START RECORDING' : `${name.toUpperCase()} NOT CONNECTED`;
      btn.disabled = busy || !connected;
      st.textContent = connected ? (modeNow() === 'broadcast' ? 'Ready to record the set.' : 'Pick a set or enter the players, then start. Names can still be fixed while recording.') : '';
    }
    // Record mode's highlight clip: the same save as REPLAY, without the on-air controls.
    const r = S.replay;
    const clip = $('#btn-clip');
    clip.hidden = !(r && r.connected && r.available && r.active);
    clip.disabled = !!(r && r.saving);
    clip.textContent = r && r.saving ? 'Saving clip…' : `Save clip (last ${r ? r.seconds : 15} s)`;
  }
  function gameShort(id) {
    const g = ((S && S.config.gameList) || []).find((x) => x.id === id);
    return g ? g.short : '';
  }
  function stateLabel(s) {
    return { completed: 'Done', in_progress: 'In progress', called: 'Called', pending: '' }[s.state] || '';
  }
  function renderBracket(force) {
    const sets = B.sets || [];
    const q = $('#bracket-search').value.trim().toLowerCase();
    const hideDone = $('#opt-hide-done').checked;
    const showTbd = $('#opt-show-tbd').checked;
    const recorded = new Set((S && S.recordedSetIds) || []);
    const selected = S && S.current.setId;
    const events = B.events || [];
    if (bracketEvent && !events.some((e) => e.slug === bracketEvent)) bracketEvent = '';
    const key = [B.updatedAt, sets.length, q, hideDone, showTbd, selected, recorded.size, bracketEvent, events.length, bracketPool].join('|');
    if (!force && key === lastBracketKey) return;
    lastBracketKey = key;

    $('#bracket-title').textContent = B.tournamentName ? `${B.tournamentName} · ${B.eventName}` : '';
    const tabsEl = $('#bracket-events');
    tabsEl.hidden = events.length < 2;
    tabsEl.innerHTML = events.length < 2 ? '' : [`<button class="evtab${bracketEvent ? '' : ' active'}" data-event="">All (${sets.length})</button>`]
      .concat(events.map((e) => `<button class="evtab${bracketEvent === e.slug ? ' active' : ''}" data-event="${esc(e.slug)}">${esc(e.eventName)}${gameShort(e.game) ? ` <em>${esc(gameShort(e.game))}</em>` : ''} (${e.setCount})</button>`)).join('');
    // Pool filter: only for phases that run several pools, where set letters repeat per pool.
    const poolEl = $('#bracket-pools');
    const poolSets = bracketEvent ? sets.filter((s) => s.eventSlug === bracketEvent) : sets;
    const pools = [...new Set(poolSets.filter((s) => s.multiPool && s.pool).map((s) => s.pool))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (bracketPool && !pools.includes(bracketPool)) bracketPool = '';
    // With several brackets loaded, pool chips only make sense inside one event tab.
    poolEl.hidden = pools.length < 2 || (events.length > 1 && !bracketEvent);
    poolEl.innerHTML = pools.length < 2 ? '' : [`<button class="evtab${bracketPool ? '' : ' active'}" data-pool="">All pools</button>`]
      .concat(pools.map((p) => `<button class="evtab${bracketPool === p ? ' active' : ''}" data-pool="${esc(p)}">Pool ${esc(p)}</button>`)).join('');
    const status = $('#bracket-status');
    if (S && !S.startgg.configured) {
      status.innerHTML = 'No start.gg event yet. Open <b>Settings</b>, paste the event URL and an API token. Manual entry works without it.';
    } else if (!sets.length) {
      status.textContent = S && S.startgg.status === 'error' ? S.startgg.lastError : 'No sets yet. The bracket may not be generated yet; waiting for the next sync…';
    } else {
      status.textContent = '';
    }

    const visible = sets.filter((s) => {
      if (bracketEvent && s.eventSlug !== bracketEvent) return false;
      if (bracketPool && s.pool !== bracketPool) return false;
      if (!showTbd && !s.p1 && !s.p2) return false;
      if (hideDone && s.state === 'completed' && !recorded.has(s.id)) return false;
      if (q) {
        const hay = `${s.p1} ${s.p2} ${s.round} ${s.roundLabel} ${s.letter} ${s.phase} ${s.pool}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    visible.sort((a, b) => (a.phaseIdx - b.phaseIdx)
      || String(a.multiPool ? a.pool || '' : '').localeCompare(String(b.multiPool ? b.pool || '' : ''), undefined, { numeric: true })
      || ((a.roundNum > 0 ? 0 : 1) - (b.roundNum > 0 ? 0 : 1))
      || (Math.abs(a.roundNum) - Math.abs(b.roundNum))
      || String(a.letter).localeCompare(String(b.letter), undefined, { numeric: true }));

    let html = '';
    let lastGroup = null;
    for (const s of visible) {
      const group = `${s.phase ? `${s.phase} · ` : ''}${s.multiPool && s.pool ? `Pool ${s.pool} · ` : ''}${s.roundLabel}`;
      if (group !== lastGroup) { html += `<div class="round-head">${esc(group)}</div>`; lastGroup = group; }
      const isRec = recorded.has(s.id);
      const sharedGame = events.filter((e) => e.game === s.game).length > 1;
      const meta = [events.length > 1 && !bracketEvent ? ((sharedGame ? s.eventName : gameShort(s.game)) || s.eventName || '') : '', (s.isPools || s.multiPool) && s.pool ? `Pool ${s.pool}` : '', stateLabel(s), isRec ? '🎥 recorded' : ''].filter(Boolean).join(' · ');
      html += `<button class="set-card state-${s.state}${selected === s.id ? ' selected' : ''}${isRec ? ' recorded' : ''}" data-id="${esc(s.id)}">
        <span class="letter">${esc(s.letter) || '·'}</span>
        <span class="names"><b>${esc(s.p1) || 'TBD'}</b><i>vs</i><b>${esc(s.p2) || 'TBD'}</b></span>
        <span class="meta">${esc(meta) || '&nbsp;'}</span>
      </button>`;
    }
    if (!html && sets.length) {
      const hiddenDone = hideDone ? sets.filter((s) => s.state === 'completed' && !recorded.has(s.id)).length : 0;
      html = hiddenDone === sets.length
        ? `<div class="muted">All ${sets.length} sets in this bracket are completed. Untick "Hide completed" to browse them.</div>`
        : `<div class="muted">No sets match the current filter${hiddenDone ? ` (${hiddenDone} completed sets hidden)` : ''}.</div>`;
    }
    $('#bracket-list').innerHTML = html;
  }
  function renderLog() {
    const tbody = $('#log-table tbody');
    const entries = S.log || [];
    $('#log-empty').hidden = entries.length > 0;
    for (const e of entries) {
      const prev = seenStatus.get(e.id);
      if (prev && prev !== e.status) {
        if (e.status === 'saved') toast(`Saved: ${e.filename}`, { action: { label: 'Copy worksheet row', onClick: () => copyRow(e) } });
        else if (e.status === 'error') toast(`Could not save "${e.title}": ${e.error}`, { error: true, sticky: true });
      }
      seenStatus.set(e.id, e.status);
    }
    tbody.innerHTML = entries.map((e) => {
      const p1 = `${esc(e.p1)}${e.chars1 && e.chars1.length ? ` <span class="muted">(${esc(e.chars1.join(', '))})</span>` : ''}`;
      const p2 = `${esc(e.p2)}${e.chars2 && e.chars2.length ? ` <span class="muted">(${esc(e.chars2.join(', '))})</span>` : ''}`;
      const file = e.status === 'saved' ? esc(e.filename) : esc(`${e.filenameBase}…`);
      const badge = e.status === 'saved' ? '<span class="badge saved">saved</span>'
        : e.status === 'saving' ? '<span class="badge saving">saving…</span>'
          : `<span class="badge error" title="${esc(e.error)}">error</span>`;
      const actions = `<button class="small" data-copy="${esc(e.id)}">Copy row</button>${e.status === 'error' ? ` <button class="small" data-retry="${esc(e.id)}">Retry</button>` : ''}`;
      return `<tr><td>${fmtClock(e.ts)}</td><td>${esc(e.set)}</td><td>${esc(e.round)}</td><td>${p1}</td><td>${p2}</td><td>${fmtDur(e.durationSec)}</td><td class="mono">${file}${e.status === 'error' ? `<div class="err">${esc(e.error)}</div>` : ''}</td><td>${badge}</td><td class="nowrap">${actions}</td></tr>`;
    }).join('');
  }
  function renderRecent() {
    // Crew battles offer the crews typed in Settings (tap one to fill Crew 1, then Crew 2).
    const cr = (S.branding && S.branding.crews) || {};
    const crewNames = cr.enabled ? cr.list || [] : [];
    const names = crewNames.length ? crewNames : S.recentPlayers || [];
    const key = names.join('\n');
    if (key === renderRecent.key) return;
    renderRecent.key = key;
    $('#recent-list').innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
    $('#recent-players').innerHTML = names.length
      ? names.map((n) => `<button class="small" data-recent="${esc(n)}">${esc(n)}</button>`).join('')
      : cr.enabled ? '<span class="muted">Type the crews in Settings, Crew battles, to get a button for each.</span>'
        : '<span class="muted">No players yet. They appear here after the first saved set.</span>';
  }
  function renderSettingsStatus() {
    if ($('#settings').hidden || !S) return;
    const swStatus = `${swText()}${S.sw.lastError && S.sw.status !== 'connected' ? `: ${S.sw.lastError}` : ''}`;
    $('#settings-obs-status').textContent = isVmix() ? 'Not in use: the production software is vMix.' : swStatus;
    $('#settings-vmix-status').textContent = isVmix() ? swStatus : 'Not in use: the production software is OBS.';
    $('#settings-sg-status').textContent = S.startgg.configured ? `${sgText()}${S.startgg.tournamentName ? ` · ${S.startgg.tournamentName} / ${S.startgg.eventName} (${S.startgg.setCount} sets)` : ''}` : 'Not configured. Get a token at start.gg → your profile → Developer Settings → Create new token.';
    $('#settings-info').innerHTML = `Recordings folder (from ${esc(S.sw.name)}): <span class="mono">${esc(S.sw.recordDirectory || (isVmix() ? '(read from vMix on the first recording)' : '(connect OBS to read it)'))}</span><br>`
      + `Dashboard on this network: ${(S.lan || []).map((u) => `<span class="mono">${esc(u)}</span>`).join(' · ') || 'none'}`;
    renderStingerStatus();
    renderHostStinger();
  }

  // ---------- stinger transition (Settings) ----------
  // The preview follows the theme picked in the form, so a theme's stinger can be seen before saving.
  function renderStingerPreview() {
    const v = $('#stinger-preview');
    const url = `/stingers/${formTheme()}.webm`;
    if (v.getAttribute('src') !== url) { v.src = url; v.play().catch(() => {}); }
  }
  function stingerText(st) {
    if (!st) return '';
    if (st.state === 'vmix') return '';
    if (!S.sw.connected) return 'Connect OBS first.';
    if (st.state === 'ready') return `"${st.active}" plays the ${st.theme === 'tt' ? 'Tuesday Takedown' : st.theme === 'mm' ? 'Metroplex Major' : st.theme === 'col' ? 'Texas Esports Collegiate' : st.theme === 'conf' ? 'Texas Esports Conference' : st.theme === 'host' ? 'Host event' : 'TEC'} stinger.`;
    if (st.state === 'missing') return 'OBS has no Stinger transition yet: add one first (the step below).';
    if (st.state === 'error') return st.error;
    return st.enabled ? 'Checking…' : 'Not set up.';
  }
  function renderStingerStatus() {
    const st = S && S.stinger;
    if (!st) return;
    $('#stinger-status').textContent = stingerText(st);
    $('#stinger-vmix-path').textContent = st.path || '';
  }
  $('#btn-stinger-setup').addEventListener('click', async () => {
    $('#stinger-status').textContent = 'Setting up…';
    try {
      const r = await api('POST', '/api/stinger/setup');
      $('#settings-form').elements['stinger.enabled'].checked = true;
      toast(`Stinger ready: "${r.stinger.active}" is OBS's transition, with the cut at ${r.stinger.pointMs} ms.`);
    } catch (e) { $('#stinger-status').textContent = e.message; }
  });

  // ---------- current-set editing ----------
  function queuePatch(patch) {
    Object.assign(pendingPatch, patch);
    clearTimeout(patchTimer);
    patchTimer = setTimeout(flushPatch, 250);
  }
  async function flushPatch() {
    clearTimeout(patchTimer);
    const p = pendingPatch;
    pendingPatch = {};
    if (!Object.keys(p).length) return;
    try { await api('PATCH', '/api/current', p); } catch (e) { toast(e.message, { error: true }); }
  }
  for (const f of ['p1', 'p2', 'round', 'setLetter']) {
    const el = $(`#${f}`);
    el.addEventListener('input', () => queuePatch({ [f]: el.value }));
    el.addEventListener('change', () => { queuePatch({ [f]: el.value }); flushPatch(); });
  }
  $('#btn-clear').addEventListener('click', async () => {
    pendingPatch = {};
    try { await api('POST', '/api/current/clear'); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-swap').addEventListener('click', async () => {
    await flushPatch();
    try { await api('POST', '/api/current/swap'); } catch (e) { toast(e.message, { error: true }); }
  });
  document.addEventListener('click', async (ev) => {
    const rm = ev.target.closest('[data-remove-char]');
    if (rm) {
      const slot = rm.dataset.removeChar;
      const list = (S.current[`chars${slot}`] || []).filter((c) => c !== rm.dataset.name);
      try { await api('PATCH', '/api/current', { [`chars${slot}`]: list }); } catch (e) { toast(e.message, { error: true }); }
      return;
    }
    const pick = ev.target.closest('[data-pick]');
    if (pick) { openPicker(Number(pick.dataset.pick)); return; }
    const recent = ev.target.closest('[data-recent]');
    if (recent) {
      const name = recent.dataset.recent;
      const field = !S.current.p1 ? 'p1' : 'p2';
      try { await api('PATCH', '/api/current', { [field]: name, source: 'manual' }); } catch (e) { toast(e.message, { error: true }); }
      return;
    }
    const card = ev.target.closest('.set-card');
    if (card) {
      try { await api('POST', '/api/select-set', { id: card.dataset.id }); } catch (e) { toast(e.message, { error: true }); }
      return;
    }
    const copy = ev.target.closest('[data-copy]');
    if (copy) { const e = S.log.find((x) => x.id === copy.dataset.copy); if (e) copyRow(e); return; }
    const retry = ev.target.closest('[data-retry]');
    if (retry) { try { await api('POST', '/api/log/retry', { id: retry.dataset.retry }); } catch (e) { toast(e.message, { error: true }); } }
  });

  // ---------- record button ----------
  $('#btn-record').addEventListener('click', async () => {
    if (!S || busy) return;
    await flushPatch();
    if (!S.rec.active) {
      busy = true; renderRecord();
      try { await api('POST', '/api/record/start'); } catch (e) { toast(e.message, { error: true }); }
      busy = false; renderRecord();
      return;
    }
    if (!confirmArmed) {
      confirmArmed = true; renderRecord();
      confirmTimer = setTimeout(() => { confirmArmed = false; renderRecord(); }, 4000);
      return;
    }
    clearTimeout(confirmTimer);
    confirmArmed = false;
    busy = true; renderRecord();
    try {
      const r = await api('POST', '/api/record/stop');
      toast(`Stopped. Saving "${r.entry.title}"…`);
    } catch (e) { toast(e.message, { error: true }); }
    busy = false; renderRecord();
  });

  // ---------- character picker ----------
  function openPicker(slot) {
    picker = { slot, selected: [...(S.current[`chars${slot}`] || [])] };
    $('#picker-title').textContent = `Characters for ${S.current[`p${slot}`] || `Player ${slot}`}`;
    $('#picker-search').value = '';
    renderPicker();
    $('#picker').hidden = false;
    $('#picker-search').focus();
  }
  function filteredFighters() {
    const q = $('#picker-search').value.trim().toLowerCase();
    if (!q) return fighters;
    return fighters.filter((f) => f.name.toLowerCase().includes(q) || (f.aliases || []).some((a) => a.toLowerCase().includes(q)));
  }
  function renderPicker() {
    $('#picker-selected').innerHTML = picker.selected.length
      ? picker.selected.map((c) => `<span class="tag">${esc(c)}<button data-unpick="${esc(c)}">✕</button></span>`).join('')
      : '<span class="muted">Tap fighters in the order they were played. Leave empty if unknown.</span>';
    $('#picker-grid').innerHTML = filteredFighters().map((f) => `<button type="button" class="fighter${picker.selected.includes(f.name) ? ' on' : ''}" data-fighter="${esc(f.name)}">${esc(f.name)}</button>`).join('');
  }
  function togglePick(name) {
    if (picker.selected.includes(name)) picker.selected = picker.selected.filter((c) => c !== name);
    else picker.selected.push(name);
    renderPicker();
  }
  $('#picker-search').addEventListener('input', renderPicker);
  $('#picker-search').addEventListener('keydown', (ev) => {
    const isEnter = ev.key === 'Enter' || ev.key === 'Return' || ev.keyCode === 13;
    const isEscape = ev.key === 'Escape' || ev.key === 'Esc' || ev.keyCode === 27;
    if (isEnter) {
      ev.preventDefault();
      const first = filteredFighters()[0];
      if (first) { togglePick(first.name); $('#picker-search').value = ''; renderPicker(); }
    } else if (isEscape) {
      closePicker();
    }
  });
  $('#picker').addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-fighter]');
    if (f) { togglePick(f.dataset.fighter); return; }
    const u = ev.target.closest('[data-unpick]');
    if (u) { togglePick(u.dataset.unpick); return; }
    if (ev.target === $('#picker')) closePicker();
  });
  async function closePicker() {
    $('#picker').hidden = true;
    try { await api('PATCH', '/api/current', { [`chars${picker.slot}`]: picker.selected }); } catch (e) { toast(e.message, { error: true }); }
  }
  $('#picker-done').addEventListener('click', closePicker);

  // ---------- settings ----------
  function openSettings() {
    const c = S.config;
    const f = $('#settings-form');
    const set = (name, v) => {
      const el = f.elements[name];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? '';
    };
    set('branding.theme', (c.branding && c.branding.theme) || 'tec');
    set('branding.label', c.branding ? c.branding.label : '');
    const mmCfg = (c.branding && c.branding.mm) || {};
    set('branding.mm.mode', mmCfg.mode === 'event' ? 'event' : 'promo');
    set('branding.mm.corners', mmCfg.corners !== false);
    set('branding.mm.ticker', mmCfg.ticker || '');
    setTickerPlaceholder();
    const colCfg = (S.branding && S.branding.col) || {};
    set('branding.col.title', colCfg.title || 'Fall Split');
    set('branding.col.game', colCfg.game ?? '');
    set('branding.col.promo', colCfg.promo !== false);
    const confCfg = (S.branding && S.branding.conf) || {};
    set('branding.conf.title', confCfg.title || 'Fall Finals');
    set('branding.conf.game', confCfg.game ?? '');
    set('branding.conf.season', confCfg.season ?? 'Fall Mini-Season');
    set('branding.conf.venue', confCfg.venue || '');
    set('branding.conf.promo', confCfg.promo !== false);
    const hostCfg = (c.branding && c.branding.host) || {};
    const hostNow = (S.branding && S.branding.host) || {};
    for (const k of ['name', 'sub', 'title', 'venue', 'game']) set(`branding.host.${k}`, hostCfg[k] ?? '');
    set('branding.host.color', (hostNow.color || '#003C57').toLowerCase());
    set('branding.host.ink', (hostNow.ink || '#292929').toLowerCase());
    set('branding.host.promo', hostNow.promo !== false);
    set('branding.host.ticker', hostCfg.ticker || '');
    $('#host-ticker').placeholder = (hostNow.defaults || []).join('\n');
    set('branding.motion', !(c.branding && c.branding.motion === false));
    renderPhotoStatus();
    renderTeamLogos();
    renderDeck();
    const crewCfg = c.crews || {};
    set('crews.enabled', !!crewCfg.enabled);
    set('crews.stocks', crewCfg.stocks || 12);
    set('crews.list', crewCfg.list || '');
    set('smashOnly', c.smashOnly);
    f.dataset.theme = f.elements['branding.theme'].value;
    set('event.name', c.event.name);
    setEventNameHint();
    for (const g of c.gameListAll || c.gameList || []) set(`games.${g.id}.suffix`, g.suffix);
    set('startgg.eventUrls', (c.startgg.eventUrls || []).join('\n'));
    set('startgg.token', '');
    f.elements['startgg.token'].placeholder = c.startgg.hasToken ? `(saved${c.startgg.tokenOnPc ? ' on this PC' : ''}, leave blank to keep)` : 'paste your start.gg API token';
    renderTokenSaved();
    $('#token-status').textContent = '';
    set('startgg.pollSeconds', c.startgg.pollSeconds);
    set('switcher', c.switcher || 'obs');
    set('obs.host', c.obs.host);
    set('obs.port', c.obs.port);
    set('obs.password', '');
    f.elements['obs.password'].placeholder = S.obsAuto && S.obsAuto.applied ? '(read from OBS on this PC)' : c.obs.hasPassword ? '(saved, leave blank to keep)' : '(read from OBS when it runs on this PC)';
    const vm = c.vmix || {};
    set('vmix.host', vm.host || '127.0.0.1');
    set('vmix.port', vm.port || 8088);
    set('vmix.user', vm.user || '');
    set('vmix.password', '');
    f.elements['vmix.password'].placeholder = vm.hasPassword ? '(saved, leave blank to keep)' : '(only if the Web Controller has one)';
    set('vmix.overlayChannel', String(vm.overlayChannel || 0));
    set('vmix.recordDirectory', vm.recordDirectory || '');
    setFormSwitcher();
    set('naming.titleTemplate', c.naming.titleTemplate);
    set('naming.filenamePrefix', c.naming.filenamePrefix);
    set('naming.filenamePrefixTemplate', c.naming.filenamePrefixTemplate);
    set('naming.stripPrefixes', c.naming.stripPrefixes);
    set('naming.eventSubfolder', c.naming.eventSubfolder);
    set('detect.enabled', c.detect && c.detect.enabled);
    set('detect.stages', !c.detect || c.detect.stages !== false);
    set('detect.intervalMs', c.detect ? c.detect.intervalMs : 1000);
    set('detect.videosFolder', c.detect ? c.detect.videosFolder : '');
    loadSources(c.detect ? c.detect.source : '');
    set('scenes.autoSwitch', c.scenes && c.scenes.autoSwitch);
    set('scenes.to', c.scenes && c.scenes.to === 'program' ? 'program' : 'preview');
    loadSceneChoices(c.scenes || {});
    const rp = c.replay || {};
    set('replay.enabled', rp.enabled !== false);
    set('replay.inRecord', !!rp.inRecord);
    set('replay.seconds', rp.seconds || 15);
    set('replay.autoReturn', rp.autoReturn !== false);
    set('replay.withSound', !!rp.withSound);
    set('replay.hear', !!rp.hear);
    set('replay.fade', rp.fade !== false);
    set('stinger.enabled', !!(c.stinger && c.stinger.enabled));
    renderStingerPreview();
    set('playerCam.enabled', !!(c.playerCam && c.playerCam.enabled));
    loadCamChoices((c.playerCam && c.playerCam.source) || '');
    $('#playercam-status').textContent = '';
    renderReplaySceneStatus();
    set('overlay.center', c.overlay ? c.overlay.center : 'round');
    set('overlay.wins', (c.overlay && c.overlay.wins) || 'both');
    set('overlay.format', !c.overlay || c.overlay.format !== false);
    set('network.lan', c.network && c.network.lan);
    set('network.pin', c.network ? c.network.pin : '');
    set('detect.samplesMaxMb', c.detect && c.detect.samplesMaxMb !== undefined ? c.detect.samplesMaxMb : 500);
    $('#about-version').textContent = `TEC Match Recorder v${S.version || '?'}`;
    renderNetworkStatus();
    renderArtStatus();
    renderMaintenance();
    renderLogoStatus();
    refreshOverlayStatus();
    $('#settings').hidden = false;
    renderSettingsStatus();
  }
  // The OBS and vMix rows in Settings follow the form's choice, so they switch before saving.
  const formSwitcher = () => $('#settings-form').elements.switcher.value;
  function setFormSwitcher() {
    const f = $('#settings-form');
    f.dataset.sw = formSwitcher();
    const name = formSwitcher() === 'vmix' ? 'vMix' : 'OBS';
    for (const el of f.querySelectorAll('.sw-name')) el.textContent = name;
    const pending = S && S.sw && S.sw.id !== formSwitcher();
    $('#switcher-pending').hidden = !pending;
  }
  $('#settings-form').elements.switcher.addEventListener('change', setFormSwitcher);
  // A start.gg link pasted as the event name would end up in every title; point it at the start.gg box instead.
  function setEventNameHint() {
    $('#event-name-hint').hidden = !/^https?:\/\/|start\.gg\//i.test($('#settings-form').elements['event.name'].value.trim());
  }
  $('#settings-form').elements['event.name'].addEventListener('input', setEventNameHint);
  function renderNetworkStatus() {
    const el = $('#network-status');
    if (!el || !S) return;
    const n = S.network || {};
    const name = S.sw ? S.sw.name : 'OBS';
    if (!n.lan) { el.textContent = `Only this PC can open the dashboard right now. The overlay in ${name} on this PC keeps working either way.`; return; }
    const urls = (S.lan || []).join('   ');
    el.textContent = `Other devices open: ${urls || '(no network address found)'}   PIN: ${n.pin || '(set on save)'}. ${name} on another PC: add ?pin=${n.pin || 'PIN'} to the overlay URL.`;
  }
  function renderArtStatus() {
    const el = $('#art-status');
    if (!el || !S || !S.art) return;
    const a = S.art;
    const job = a.job;
    const btn = $('#btn-art-download');
    if (job && job.running) {
      el.textContent = job.total ? `Downloading: ${job.done} of ${job.total} files${job.failed ? `, ${job.failed} failed` : ''}` : 'Downloading: listing files';
      btn.disabled = true;
      return;
    }
    btn.disabled = false;
    el.textContent = a.portrait.files ? `Portraits on this PC: ${a.portrait.files} files.${job && job.error ? ` Last download failed: ${job.error}` : ''}` : `Not downloaded yet.${job && job.error ? ` Last download failed: ${job.error}` : ''}`;
  }
  $('#btn-art-download').addEventListener('click', async () => {
    try {
      await api('POST', '/api/art/download', { pack: 'portrait' });
      toast('Downloading the portrait pack. The detector picks it up when the download finishes.');
      renderArtStatus();
    } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- theme logo (Settings, Look and games) ----------
  // The buttons act on the theme picked in the form, so a logo can be set before the theme is saved.
  const formTheme = () => $('#theme-select').value;
  function renderLogoStatus() {
    if (!S || !S.branding) return;
    const url = (S.branding.logos || {})[formTheme()] || '';
    const img = $('#logo-preview');
    img.hidden = !url;
    if (url && img.getAttribute('src') !== url) img.src = url;
    const sg = S.startgg || {};
    // Collegiate and Conference: the host school's or venue's logo, beside the lockup on the screens.
    const host = formTheme() === 'col' || formTheme() === 'conf' || formTheme() === 'host';
    $('#logo-status').textContent = url ? 'Logo saved on this PC.'
      : formTheme() === 'host' ? 'No host logo yet: the screens show the host name in its place. Choose the white version of the logo.'
      : host ? `No host logo: the screens show the ${formTheme() === 'conf' ? 'Conference' : 'Collegiate'} lockup alone.`
      : `No logo yet, so a plain TT badge stands in. ${sg.configured ? 'Use the start.gg tournament logo, or choose an image.' : 'Choose an image, or add the start.gg event and token above, save, and use the start.gg logo.'}`;
  }
  // A blank ticker box uses the defaults for the picked mode; show them as the placeholder.
  function setTickerPlaceholder() {
    const d = (S && S.branding && S.branding.mm && S.branding.mm.defaults) || {};
    $('#mm-ticker').placeholder = (d[$('#mm-mode').value] || []).join('\n');
  }
  $('#mm-mode').addEventListener('change', setTickerPlaceholder);
  // Host event presets: fill the host's fields in the form (Save keeps them).
  $('#btn-host-nisd').addEventListener('click', () => {
    const p = ((S && S.branding && S.branding.host && S.branding.host.presets) || {}).nisd;
    if (!p) return;
    const f = $('#settings-form');
    for (const k of ['name', 'sub', 'title', 'venue', 'game']) f.elements[`branding.host.${k}`].value = p[k] || '';
    f.elements['branding.host.color'].value = p.color.toLowerCase();
    f.elements['branding.host.ink'].value = p.ink.toLowerCase();
  });
  $('#theme-select').addEventListener('change', () => {
    const f = $('#settings-form');
    f.dataset.theme = formTheme();
    // Tuesday Takedown is an Ultimate-only monthly; preselect Smash-only (it can still be unticked).
    if (formTheme() === 'tt') f.elements.smashOnly.checked = true;
    if (formTheme() === 'tt' && !f.elements['branding.label'].value) f.elements['branding.label'].value = 'Tuesday Takedown';
    renderLogoStatus();
    renderStingerPreview();
  });
  $('#btn-logo-startgg').addEventListener('click', async () => {
    const out = $('#logo-status');
    out.textContent = 'Fetching the logo from start.gg…';
    try {
      const r = await api('POST', `/api/branding/logo/startgg?theme=${encodeURIComponent(formTheme())}`);
      S.branding = r.branding;
      renderLogoStatus();
      toast(`Logo saved from ${r.tournament} on start.gg.`);
    } catch (e) { out.textContent = e.message; }
  });
  // Host event stinger: the host's own 1.2 s transparent .webm, kept on this PC (data/branding).
  function renderHostStinger() {
    const st = S && S.stinger;
    $('#host-stinger-status').textContent = st && st.hostFile ? 'Saved: the Stinger transition plays it while Host event is the theme.' : 'None: the TEC stinger plays.';
    $('#btn-host-stinger-remove').hidden = !(st && st.hostFile);
  }
  $('#host-stinger-file').addEventListener('change', async () => {
    const file = $('#host-stinger-file').files[0];
    $('#host-stinger-file').value = '';
    if (!file) return;
    try {
      const res = await fetch('/api/branding/stinger', { method: 'POST', headers: { 'Content-Type': 'video/webm' }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      S.stinger = data.stinger;
      renderHostStinger();
      const v = $('#stinger-preview'); v.removeAttribute('src'); renderStingerPreview();
      toast('Host stinger saved.');
    } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-host-stinger-remove').addEventListener('click', async () => {
    try { const r = await api('DELETE', '/api/branding/stinger'); S.stinger = r.stinger; renderHostStinger(); toast('Host stinger removed.'); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#logo-file').addEventListener('change', async () => {
    const file = $('#logo-file').files[0];
    $('#logo-file').value = '';
    if (!file) return;
    try {
      const res = await fetch(`/api/branding/logo?theme=${encodeURIComponent(formTheme())}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      S.branding = data.branding;
      renderLogoStatus();
      toast('Logo saved.');
    } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- Stream Deck (Settings, Stream Deck) ----------
  function showDeck(info) {
    $('#deck-links').innerHTML = (info.actions || []).map((a) => `<div class="deck-row"><span>${esc(a.label)}</span><input type="text" readonly value="${esc(a.url)}" aria-label="${esc(a.label)} link"><button type="button" class="small" data-copy="${esc(a.url)}">Copy</button></div>`).join('');
  }
  async function renderDeck() {
    try { showDeck(await api('GET', '/api/deck')); } catch (e) { $('#deck-status').textContent = e.message; }
  }
  $('#deck-links').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-copy]');
    if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); } catch {
      const input = b.previousElementSibling;
      input.select();
      $('#deck-status').textContent = 'Press Ctrl+C to copy the selected link.';
    }
  });
  $('#btn-deck-key').addEventListener('click', async () => {
    if (!confirm('Make a new key? Stream Deck keys set up with the old links stop working until they get the new links.')) return;
    try { showDeck(await api('POST', '/api/deck/new-key')); $('#deck-status').textContent = 'New key made: copy the links again.'; } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- team logos (Settings, Team logos) ----------
  // One row per logo: the picture, its name (aliases after commas, saved when the box loses focus) and Remove.
  function renderTeamLogos() {
    const list = (S && S.branding && S.branding.teams) || [];
    const box = $('#team-logos');
    const key = list.map((t) => `${t.file}|${t.url}|${t.name}`).join('\n');
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = list.length ? list.map((t) => `<div class="tl-row"><img src="${esc(t.url)}" alt=""><input type="text" maxlength="120" value="${esc(t.name)}" data-file="${esc(t.file)}" aria-label="Team name and aliases"><button type="button" class="small" data-remove="${esc(t.file)}">Remove</button></div>`).join('')
      : '<div class="muted">No team logos on this PC yet.</div>';
  }
  // A file name as a team name: "united-high-web.png" becomes "United High".
  const nameFromFile = (f) => f.replace(/\.[a-z0-9]+$/i, '').replace(/[-_ ](web|logo)$/i, '').replace(/[-_]+/g, ' ').trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  $('#team-logo-files').addEventListener('change', async () => {
    const files = [...$('#team-logo-files').files];
    $('#team-logo-files').value = '';
    let saved = 0;
    for (const file of files) {
      try {
        const res = await fetch(`/api/team-logos?name=${encodeURIComponent(nameFromFile(file.name))}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
        S.branding = data.branding;
        saved += 1;
      } catch (e) { toast(`${file.name}: ${e.message}`, { error: true }); }
    }
    renderTeamLogos();
    if (saved) toast(`${saved} team logo${saved === 1 ? '' : 's'} saved.`);
  });
  $('#team-logos').addEventListener('change', async (ev) => {
    const input = ev.target.closest('input[data-file]');
    if (!input) return;
    try {
      const r = await api('PATCH', '/api/team-logos', { file: input.dataset.file, name: input.value });
      S.branding = r.branding;
      renderTeamLogos();
    } catch (e) { toast(e.message, { error: true }); }
  });
  $('#team-logos').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-remove]');
    if (!btn) return;
    try {
      const r = await api('DELETE', `/api/team-logos?file=${encodeURIComponent(btn.dataset.remove)}`);
      S.branding = r.branding;
      renderTeamLogos();
    } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- Be Right Back photo (Settings, Stream screens) ----------
  function renderPhotoStatus() {
    const url = (S && S.branding && S.branding.photo) || '';
    const img = $('#photo-preview');
    img.hidden = !url;
    if (url && img.getAttribute('src') !== url) img.src = url;
    $('#btn-photo-remove').hidden = !url;
    $('#photo-status').textContent = url ? 'Shown behind Be Right Back.' : 'No photo: Be Right Back keeps its plain background.';
  }
  $('#photo-file').addEventListener('change', async () => {
    const file = $('#photo-file').files[0];
    $('#photo-file').value = '';
    if (!file) return;
    $('#photo-status').textContent = 'Saving…';
    try {
      const res = await fetch('/api/branding/photo', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      S.branding = data.branding;
      renderPhotoStatus();
      toast('Photo saved: it shows behind Be Right Back.');
    } catch (e) { $('#photo-status').textContent = e.message; }
  });
  $('#btn-photo-remove').addEventListener('click', async () => {
    try { const r = await api('DELETE', '/api/branding/photo'); S.branding = r.branding; renderPhotoStatus(); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-logo-remove').addEventListener('click', async () => {
    try {
      const r = await api('DELETE', `/api/branding/logo?theme=${encodeURIComponent(formTheme())}`);
      S.branding = r.branding;
      renderLogoStatus();
    } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- maintenance (Settings) ----------
  const fmtMb = (b) => `${(Number(b || 0) / 1048576).toFixed(Number(b || 0) > 100 * 1048576 ? 0 : 1)} MB`;
  function testRecText(t) {
    if (!t) return 'Not run yet.';
    if (t.running) return `Recording a ${t.seconds}-second test in ${S && S.sw ? S.sw.name : 'OBS'}...`;
    if (t.ok) return `OK: ${fmtMb(t.bytes)} written to ${t.dir}, test file removed (${new Date(t.at).toLocaleTimeString()}).`;
    return `Failed: ${t.error}`;
  }
  function renderMaintenance() {
    if (!S) return;
    const tr = $('#test-rec-status'); if (tr) tr.textContent = testRecText(S.testRec);
    const tb = $('#btn-test-rec'); if (tb) tb.disabled = !!(S.testRec && S.testRec.running);
    const ss = $('#samples-status');
    if (ss && S.samples) ss.textContent = `${fmtMb(S.samples.bytes)} in ${S.samples.files} frames${S.samples.maxMb ? ` (cap ${S.samples.maxMb} MB)` : ' (no cap)'}`;
  }
  async function runTestRecording() {
    try {
      const r = await api('POST', '/api/record/test', { seconds: 5 });
      toast(`Test recording OK: ${fmtMb(r.bytes)} in ${r.dir}. Test file removed.`);
    } catch (e) { toast(e.message, { error: true }); }
  }
  $('#btn-test-rec').addEventListener('click', runTestRecording);
  $('#btn-samples-clear').addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/detect/samples/clear');
      toast(`Removed ${r.removed} sample frames, ${fmtMb(r.bytes)} left (frames waiting for review are kept).`);
      if (S) { S.samples = r; renderMaintenance(); }
    } catch (e) { toast(e.message, { error: true }); }
  });
  // ---------- start.gg token: open the page that makes one, and check it the moment it is pasted ----------
  async function checkToken() {
    const out = $('#token-status');
    const typed = $('#settings-form').elements['startgg.token'].value.trim();
    if (!typed && !(S && S.config.startgg.hasToken)) { out.textContent = 'Paste the token from start.gg first.'; return; }
    out.textContent = 'Checking with start.gg…';
    try {
      const r = await api('POST', '/api/startgg/check-token', { token: typed });
      out.textContent = `Token works: start.gg account ${r.gamerTag}.${typed ? ' Press Save settings to keep it on this PC.' : ''}`;
    } catch (e) { out.textContent = e.message; }
  }
  // Where the saved token lives: on this PC for every copy (lib/pctoken.js), or in this copy only when
  // the PC's settings folder could not be written.
  function renderTokenSaved() {
    const sg = S.config.startgg;
    const out = $('#token-saved');
    out.hidden = !sg.hasToken;
    $('#btn-token-forget').hidden = !sg.hasToken;
    if (!sg.hasToken) return;
    const when = sg.tokenSavedAt ? ` on ${new Date(sg.tokenSavedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : '';
    out.textContent = sg.tokenOnPc
      ? `Token saved on this PC${when}. Every copy of the recorder here uses it.`
      : 'Token saved in this copy only: the recorder could not write to this PC\'s settings folder.';
  }
  $('#btn-token-check').addEventListener('click', checkToken);
  $('#btn-token-forget').addEventListener('click', async () => {
    if (!confirm('Remove the start.gg token from this PC? Every copy of the recorder here loses it, and the bracket stops updating until a token is pasted again. Recording still works.')) return;
    try {
      const r = await api('POST', '/api/startgg/forget-token');
      if (r && r.ok) {
        S.config.startgg.hasToken = false;
        S.config.startgg.tokenOnPc = false;
        $('#settings-form').elements['startgg.token'].placeholder = 'paste your start.gg API token';
        renderTokenSaved();
        $('#token-status').textContent = 'Token removed from this PC.';
      }
    } catch (e) { toast(e.message, { error: true }); }
  });
  let tokenTimer = null;
  $('#settings-form').elements['startgg.token'].addEventListener('input', () => {
    clearTimeout(tokenTimer);
    if ($('#settings-form').elements['startgg.token'].value.trim().length >= 20) tokenTimer = setTimeout(checkToken, 400);
  });
  $('#btn-update-check').addEventListener('click', async () => {
    const out = $('#update-status');
    out.textContent = 'Checking...';
    try {
      const r = await api('POST', '/api/update/check');
      if (r.error) out.textContent = `v${r.version}. ${r.error}.`;
      else if (r.upToDate) out.textContent = `v${r.version} is the latest release.`;
      else {
        const notes = `<a href="${esc(r.url)}" target="_blank" rel="noopener">release notes</a>`;
        out.innerHTML = r.canInstall
          ? `v${esc(r.version)} installed, v${esc(r.latest)} is available (${notes}). <button type="button" id="btn-update-install" class="small primary">Update now</button>`
          : `v${esc(r.version)} installed, v${esc(r.latest)} is available (${notes}). ${esc(r.why || '')}`;
      }
    } catch (e) { out.textContent = e.message; }
  });
  // ---------- in-app update: download, install, restart, then this page reloads on the new version ----------
  let updateTarget = '';
  document.addEventListener('click', async (ev) => {
    if (!ev.target.closest('#btn-update-install')) return;
    if (!confirm('Download and install the update now? The recorder restarts by itself in this window (about 10 seconds). Settings, the session log and recordings are kept.')) return;
    try {
      await api('POST', '/api/update/install');
      ev.target.disabled = true;
      toast('Updating. The recorder restarts by itself when the new version is installed.');
    } catch (e) { toast(e.message, { error: true }); }
  });
  function updateText(u) {
    if (!u) return '';
    const mb = (b) => (Number(b || 0) / 1048576).toFixed(1);
    switch (u.stage) {
      case 'checking': return 'Update: asking GitHub for the latest release...';
      case 'downloading': return `Update: downloading v${u.target}, ${mb(u.received)}${u.total ? ` of ${mb(u.total)}` : ''} MB...`;
      case 'verifying': return `Update: checking the v${u.target} download...`;
      case 'unpacking': case 'installing': return `Update: installing v${u.target}...`;
      case 'restarting': return `Update: v${u.target} installed. Restarting the recorder...`;
      case 'installed-manual': return `Update: v${u.target} installed. Close the black window and start the recorder again to finish.`;
      case 'failed': return `Update failed: ${u.error}. The recorder keeps running this version.`;
      default: return '';
    }
  }
  function renderUpdate() {
    const u = S && S.update;
    if (!u) return;
    const text = updateText(u);
    const out = $('#update-status');
    if (out && text && out.dataset.stage !== `${u.stage}|${u.received || 0}`) { out.dataset.stage = `${u.stage}|${u.received || 0}`; out.textContent = text; }
    if (u.stage === 'restarting' && !updateTarget) { updateTarget = u.target; waitForNewVersion(); }
  }
  // While the app restarts the page loses its connection; poll until the new version answers, then reload.
  async function waitForNewVersion() {
    const until = Date.now() + 120000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const v = await fetch('/api/version', { cache: 'no-store' }).then((r) => r.json());
        if (v.version === updateTarget) { location.reload(); return; }
      } catch { /* still restarting */ }
    }
    toast('The recorder has not come back after the update. Check its black window, or run Start Recorder.bat again.', { error: true, sticky: true });
  }

  // ---------- setup checklist (optional; opens at startup until dismissed) ----------
  let setupAutoOpened = false;
  function maybeAutoOpenSetup() {
    if (setupAutoOpened || !S || !S.config) return;
    setupAutoOpened = true;
    if (!(S.config.setup && S.config.setup.dismissed)) openSetup();
  }
  function openSetup() {
    $('#setup-dismiss').checked = !!(S && S.config.setup && S.config.setup.dismissed);
    $('#setup').hidden = false;
    renderSetup();
  }
  function setupItems() {
    const gb = S.disk && S.disk.freeBytes != null ? `${(S.disk.freeBytes / 1024 ** 3).toFixed(0)} GB free` : '';
    const sg = S.startgg || {};
    const art = S.art && S.art.portrait ? S.art.portrait.files : 0;
    const t = S.testRec;
    const o = S.sw;
    const vm = isVmix();
    return [
      o.connected
        ? { state: 'ok', title: `${o.name} connected${o.version ? ` (${o.version})` : ''}`, text: 'The recorder can start and stop recordings.' }
        : vm
          ? { state: 'warn', title: 'vMix not connected', text: 'In vMix open Settings, Web Controller, tick Enable (port 8088). Running vMix on another PC? Put its address in Settings, vMix. Using OBS instead? Switch Production software in Settings.', action: 'settings', label: 'Open Settings' }
          : obsSetupItem(),
      o.recordDirectory
        ? { state: S.disk && S.disk.low ? 'warn' : 'ok', title: 'Recording folder', text: `${o.recordDirectory}${gb ? `, ${gb}` : ''}${S.disk && S.disk.low ? '. Under 25 GB: make room before the event.' : ''}` }
        : { state: 'opt', title: 'Recording folder', text: vm ? 'Read from vMix on the first recording: run the test recording below. vMix picks the folder and format under Settings, Recording.' : 'Read from OBS once it connects (Settings, Output, Recording path in OBS).' },
      sg.configured
        ? { state: 'ok', title: 'start.gg bracket', text: `${sg.tournamentName || 'Event'}: ${sg.setCount} sets loaded.` }
        : { state: 'opt', title: 'start.gg bracket (optional)', text: 'Paste an API token and the event URL in Settings to pick sets from the live bracket. Typing names by hand works without it.', action: 'settings', label: 'Open Settings' },
      art > 0
        ? { state: 'ok', title: 'Character art', text: `${art} portraits on this PC for automatic character tags and title cards.` }
        : { state: 'opt', title: 'Character art (optional)', text: 'Needed only for automatic character tags and title cards. About 23 MB, downloaded from the TournamentStreamHelper repository.', action: 'art', label: 'Download' },
      vm ? vmixOverlayItem()
        : S.overlay && S.overlay.installed
          ? { state: 'ok', title: 'Stream overlay', text: `In OBS scene ${S.overlay.inScenes.join(', ')} as the source "TEC Overlay".${S.overlay.currentScene && !S.overlay.inScenes.includes(S.overlay.currentScene) ? ` OBS is showing "${S.overlay.currentScene}" right now.` : ''}` }
          : { state: 'opt', title: 'Stream overlay (optional)', text: o.connected ? 'Player names, round and wins drawn over the gameplay scene. Adds a Browser Source called "TEC Overlay" to OBS.' : 'Player names, round and wins over the gameplay scene. Available once OBS is connected.', action: o.connected ? 'overlay' : undefined, label: 'Add to OBS' },
      replaySetupItem(),
      stingerSetupItem(),
      t && t.ok
        ? { state: 'ok', title: 'Test recording', text: testRecText(t) }
        : t && !t.running && t.error
          ? { state: 'warn', title: 'Test recording', text: testRecText(t), action: 'test', label: 'Run again' }
          : { state: 'opt', title: 'Test recording', text: t && t.running ? testRecText(t) : `Records five seconds, checks the file, removes it. Needs ${o.name} connected.`, action: 'test', label: t && t.running ? 'Running...' : 'Run test' },
    ];
  }
  function stingerSetupItem() {
    const st = S.stinger || {};
    const title = 'Stinger transition';
    if (st.state === 'vmix') return { state: 'opt', title: `${title} (optional)`, text: `vMix sets stingers in its own settings: load ${st.path} into a Stinger transition there, transition point 600 ms.` };
    if (st.state === 'ready') return { state: 'ok', title, text: stingerText(st) };
    if (st.state === 'missing') return { state: st.enabled ? 'warn' : 'opt', title: `${title}${st.enabled ? '' : ' (optional)'}`, text: 'In OBS, Scene Transitions dock: press +, pick Stinger, name it TEC Stinger, OK, then OK again. Then press Set up.', action: S.sw.connected ? 'stinger' : undefined, label: 'Set up' };
    if (st.state === 'error') return { state: 'warn', title, text: st.error, action: S.sw.connected ? 'stinger' : undefined, label: 'Try again' };
    return { state: 'opt', title: `${title} (optional)`, text: 'A 1.2 second stinger in the theme\'s look for every transition. Needs one Stinger transition added in OBS first.', action: S.sw.connected ? 'stinger' : undefined, label: 'Set up' };
  }
  // OBS not connected: what the recorder found in OBS's own settings on this PC decides the advice.
  function obsSetupItem() {
    const a = S.obsAuto || {};
    const title = 'OBS not connected';
    if (a.found && a.enabled === false) {
      return a.obsRunning
        ? { state: 'warn', title, text: 'OBS\'s WebSocket server is off. In OBS: Tools, WebSocket Server Settings, tick Enable WebSocket server, OK. The recorder reads the password from OBS by itself.' }
        : { state: 'warn', title, text: 'OBS\'s WebSocket server is off. OBS is closed, so the recorder can turn it on in OBS\'s settings; then start OBS and it connects by itself.', action: 'obs-enable', label: 'Turn it on' };
    }
    if (a.found && a.enabled && a.obsRunning === false) return { state: 'warn', title, text: 'Start OBS. The recorder already has OBS\'s connection details from this PC and connects by itself.' };
    if (a.found && a.enabled) return { state: 'warn', title, text: 'OBS is running with its WebSocket server on, and the recorder is using the details OBS saved on this PC. If it stays red, check Settings, OBS, and the Windows firewall.', action: 'settings', label: 'Open Settings' };
    return { state: 'warn', title, text: 'In OBS open Tools, WebSocket Server Settings and tick Enable WebSocket server. The recorder finds the password itself when OBS runs on this PC; for OBS on another PC, paste it from Show Connect Info into Settings. Using vMix instead? Switch Production software in Settings.', action: 'settings', label: 'Open Settings' };
  }
  function replaySetupItem() {
    const r = S.replay || {};
    const vm = isVmix();
    const title = 'Instant replay';
    if (!S.sw.connected) return { state: 'opt', title: `${title} (optional)`, text: `Saves the last ${r.seconds || 15} seconds on a button press, for slow motion on stream or highlight clips. Available once ${S.sw.name} is connected.` };
    if (r.available === false) return { state: 'opt', title: `${title} (optional)`, text: r.reason };
    if (r.available == null) return { state: 'opt', title: `${title} (optional)`, text: `Asking ${S.sw.name}…` };
    // A CPU (x264) recording encoder keeps working whenever the buffer runs, between sets included.
    const cpu = !vm && r.cpuEncoder ? ` OBS records with x264, so the buffer keeps the CPU encoding between sets too (roughly a fifth of a core at 720p30, more at 1080p60); a hardware encoder (NVENC, AMF, QuickSync) in Settings, Output makes it nearly free.` : '';
    if (!r.active && !r.wanted) return { state: 'opt', title: `${title} (optional)`, text: r.enabled ? `Ready: the ${vm ? 'replay recording' : 'replay buffer'} starts when you switch to Broadcast mode. For the Save clip button in Record mode, tick "Also in Record mode" in Settings, Instant replay.${cpu}` : 'Off in Settings, Instant replay.' };
    if (!r.active) return { state: 'warn', title, text: vm ? 'The vMix Replay input is not recording, so REPLAY has nothing to mark.' : 'The OBS replay buffer is stopped, so REPLAY has nothing to save.', action: 'replay-start', label: vm ? 'Start recording' : 'Start buffer' };
    if (vm) return { state: 'ok', title, text: `vMix replay recording; REPLAY marks the last ${r.seconds} seconds.` };
    if (cpu) return { state: 'warn', title, text: `OBS replay buffer running, last ${r.seconds} seconds.${cpu}` };
    if (!r.scene.installed) return { state: 'ok', title, text: `OBS replay buffer running, last ${r.seconds} seconds. The "TEC Replay" scene for slow motion on stream is added on the first Play, or now.`, action: 'replay-scene', label: 'Add replay scene' };
    return { state: 'ok', title, text: `OBS replay buffer running, last ${r.seconds} seconds; scene "${r.scene.name}" ready.` };
  }
  function vmixOverlayItem() {
    const ov = S.overlay || {};
    if (ov.installed && ov.channel) return { state: 'ok', title: 'Stream overlay', text: `Live on vMix overlay channel ${ov.channel} as the Browser input "TEC Overlay".` };
    if (ov.installed) return { state: 'warn', title: 'Stream overlay', text: 'The Browser input "TEC Overlay" is in vMix but not on an overlay channel, so it is off air.', action: 'overlay', label: 'Put it on air' };
    return S.sw.connected
      ? { state: 'opt', title: 'Stream overlay (optional)', text: 'Player names, round and wins over the program output. Adds a Browser input called "TEC Overlay" to vMix on the first free overlay channel.', action: 'overlay', label: 'Add to vMix' }
      : { state: 'opt', title: 'Stream overlay (optional)', text: 'Player names, round and wins over the program output. Available once vMix is connected.' };
  }
  function renderSetup() {
    if (!S) return;
    $('#setup-list').innerHTML = setupItems().map((it) => `<li><span class="dot ${it.state === 'opt' ? '' : it.state}"></span><div class="body"><b>${esc(it.title)}</b><span>${esc(it.text)}</span></div>${it.action ? `<button type="button" class="small" data-setup="${it.action}"${it.label === 'Running...' ? ' disabled' : ''}>${esc(it.label)}</button>` : ''}</li>`).join('');
  }
  $('#setup-list').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-setup]');
    if (!b) return;
    if (b.dataset.setup === 'settings') { $('#setup').hidden = true; openSettings(); }
    else if (b.dataset.setup === 'art') { try { await api('POST', '/api/art/download', { pack: 'portrait' }); toast('Downloading the portrait pack.'); } catch (e) { toast(e.message, { error: true }); } }
    else if (b.dataset.setup === 'test') runTestRecording();
    else if (b.dataset.setup === 'overlay') { try { const r = await api('POST', '/api/overlay/install', { scene: '' }); toast(overlayInstalledMessage(r), { sticky: true }); renderSetup(); } catch (e) { toast(e.message, { error: true }); } }
    else if (b.dataset.setup === 'obs-enable') { try { await api('POST', '/api/obs/enable-websocket'); toast('OBS\'s WebSocket server is on. Start OBS: the recorder connects by itself.'); } catch (e) { toast(e.message, { error: true }); } }
    else if (b.dataset.setup === 'replay-start') { try { await api('POST', '/api/replay/buffer', { on: true }); } catch (e) { toast(e.message, { error: true }); } }
    else if (b.dataset.setup === 'replay-scene') { try { await installReplayScene(); renderSetup(); } catch (e) { toast(e.message, { error: true }); } }
    else if (b.dataset.setup === 'stinger') { try { const r = await api('POST', '/api/stinger/setup'); toast(`Stinger ready: "${r.stinger.active}" is OBS's transition.`); renderSetup(); } catch (e) { toast(e.message, { error: true }); } }
  });
  $('#setup-refresh').addEventListener('click', renderSetup);
  $('#setup-settings').addEventListener('click', () => { $('#setup').hidden = true; openSettings(); });
  $('#setup-close').addEventListener('click', async () => {
    $('#setup').hidden = true;
    const dismissed = $('#setup-dismiss').checked;
    if (S && !!(S.config.setup && S.config.setup.dismissed) !== dismissed) {
      try { await api('PUT', '/api/config', { setup: { dismissed } }); } catch (e) { toast(e.message, { error: true }); }
    }
  });
  $('#btn-setup').addEventListener('click', () => { $('#settings').hidden = true; openSetup(); });
  async function loadSources(selected) {
    const sel = $('#settings-form').elements['detect.source'];
    if (!sel) return;
    let data = { inputs: [], scenes: [] };
    try { data = await api('GET', '/api/detect/sources'); } catch { /* app offline */ }
    const program = isVmix() ? 'Program output (vMix output snapshot)' : 'Program output (whatever OBS is showing)';
    const opts = [['', program], ...data.inputs.map((i) => [i.name, `${i.name} (${i.kind})`]), ...data.scenes.map((s) => [s, `Scene: ${s}`])];
    if (selected && !opts.some((o) => o[0] === selected)) opts.push([selected, selected]);
    sel.innerHTML = opts.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }
  // Player cam picker: the video inputs in OBS (cameras first).
  async function loadCamChoices(selected) {
    const sel = $('#settings-form').elements['playerCam.source'];
    if (!sel) return;
    let data = { inputs: [], scenes: [] };
    try { data = await api('GET', '/api/detect/sources'); } catch { /* app offline */ }
    const video = data.inputs.filter((i) => !/^(browser_source|text_|image_source|color_source|wasapi_|coreaudio_|pulse_|alsa_|jack_)/.test(i.kind || ''));
    video.sort((a, b) => Number(/dshow_input|av_capture|v4l2/.test(b.kind)) - Number(/dshow_input|av_capture|v4l2/.test(a.kind)));
    const opts = [['', '(pick the player camera)'], ...video.map((i) => [i.name, `${i.name} (${i.kind})`])];
    if (selected && !opts.some((o) => o[0] === selected)) opts.push([selected, `${selected} (not found)`]);
    sel.innerHTML = opts.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }
  $('#btn-playercam').addEventListener('click', async () => {
    const out = $('#playercam-status');
    const source = $('#settings-form').elements['playerCam.source'].value;
    if (!source) { out.textContent = 'Pick the camera first.'; return; }
    out.textContent = 'Placing the camera in OBS...';
    try {
      const r = await api('POST', '/api/playercam/install', { source });
      out.textContent = `"${r.source}" is in ${r.scenes.join(' and ')}. Tick Show the player cam and Save settings to turn the frames on.`;
    } catch (e) { out.textContent = e.message; }
  });
  // Scene pickers for auto-switch: OBS scenes, or vMix inputs.
  async function loadSceneChoices(sc) {
    const f = $('#settings-form');
    let data = { inputs: [], scenes: [] };
    try { data = await api('GET', '/api/detect/sources'); } catch { /* app offline */ }
    const names = isVmix() ? data.inputs.map((i) => i.name) : data.scenes;
    for (const [field, blank] of [['gameplay', '(the overlay\'s scene)'], ['after', 'MM BRB']]) {
      const sel = f.elements[`scenes.${field}`];
      const cur = sc[field] || '';
      const opts = [['', blank], ...names.map((n) => [n, n])];
      if (cur && !names.includes(cur)) opts.push([cur, `${cur} (not found)`]);
      sel.innerHTML = opts.map(([v, label]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`).join('');
    }
  }
  function renderReplaySceneStatus() {
    const r = S && S.replay;
    if (!r) return;
    $('#replay-scene-status').textContent = !S.sw.connected ? 'Connect OBS first.' : r.scene.installed ? `"${r.scene.name}" is in OBS.` : `Not in OBS yet.`;
  }
  async function installReplayScene() {
    const r = await api('POST', '/api/replay/scene');
    toast(`Scene "${r.scene}" ready in OBS. Play a replay to fill it.`);
    renderReplaySceneStatus();
  }
  $('#btn-replay-scene').addEventListener('click', async () => {
    $('#replay-scene-status').textContent = 'Adding…';
    try { await installReplayScene(); } catch (e) { $('#replay-scene-status').textContent = e.message; }
  });
  $('#btn-scenes-add').addEventListener('click', async () => {
    const out = $('#scenes-status');
    out.textContent = 'Adding…';
    try {
      const r = await api('POST', '/api/scenes/install');
      out.textContent = r.vmix
        ? `Added to vMix: ${r.scenes.join(', ')}. Put your gameplay and camera into MM Casters as layers.`
        : `Ready in OBS: ${r.scenes.join(', ')}. ${r.game ? `Casters shows "${r.game}"` : 'No gameplay capture found for Casters: drag it into the big window'}${r.cam ? ` and the camera "${r.cam}".` : '; drag your camera into the small window.'}`;
      loadSceneChoices(S.config.scenes || {});
    } catch (e) { out.textContent = e.message; }
  });
  $('#btn-settings').addEventListener('click', () => { if (S) openSettings(); });
  async function refreshOverlayStatus() {
    const out = $('#overlay-status');
    const sel = $('#overlay-scene');
    try {
      const st = await api('GET', '/api/overlay/status');
      if (isVmix()) {
        out.textContent = st.installed
          ? (st.channel ? `In vMix as input ${st.number} "TEC Overlay", live on overlay channel ${st.channel}.` : `In vMix as input ${st.number} "TEC Overlay", but not on an overlay channel. Press "Add overlay to vMix" to put it back on air.`)
          : (S.sw.connected ? 'Not in vMix yet. "Add overlay to vMix" adds a Browser input and puts it on the overlay channel picked here.' : 'Connect vMix first.');
        return;
      }
      const preferred = (S && S.config.overlay && S.config.overlay.scene) || st.inScenes[0] || st.scenes.find((s) => /gameplay|game/i.test(s)) || st.scenes[0] || '';
      sel.innerHTML = st.scenes.map((s) => `<option value="${esc(s)}"${s === preferred ? ' selected' : ''}>${esc(s)}</option>`).join('') || '<option value="">(connect OBS to list scenes)</option>';
      const o = (S && S.overlay) || {};
      const showing = st.installed && o.currentScene && !st.inScenes.includes(o.currentScene) ? ` OBS is showing "${o.currentScene}" right now; switch to ${st.inScenes.join(' or ')} to see it.` : '';
      out.textContent = st.installed ? `Installed in: ${st.inScenes.join(', ')} (source "TEC Overlay", top of the scene).${showing}` : 'Not in OBS yet. Press "Add overlay to OBS" while OBS is connected; it lands at the top of the chosen scene.';
    } catch (e) { out.textContent = e.message; }
  }
  $('#btn-overlay-add').addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/overlay/install', isVmix() ? { channel: Number($('#settings-form').elements['vmix.overlayChannel'].value) || 0 } : { scene: $('#overlay-scene').value });
      toast(overlayInstalledMessage(r), { sticky: true });
      refreshOverlayStatus();
    } catch (e) { toast(e.message, { error: true }); }
  });
  function overlayInstalledMessage(r) {
    if (r.vmix) return `Overlay added to vMix as input ${r.number} "TEC Overlay" and put on overlay channel ${r.channel}, over the program output. Sample names show for 30 seconds, then the plates follow the selected set.`;
    const where = r.visibleNow
      ? 'It is on screen in OBS now'
      : `OBS is showing "${r.currentScene}" right now, so switch OBS to "${r.scene}" to see it`;
    return `Overlay added to OBS scene "${r.scene}" as the top source "TEC Overlay". ${where}. Sample names show for 30 seconds, then the plates follow the selected set.`;
  }
  $('#chip-overlay').addEventListener('click', () => {
    if (!S) return;
    openSettings();
    setTimeout(() => $('#btn-overlay-add').scrollIntoView({ block: 'center' }), 60);
  });
  $('#btn-overlay-remove').addEventListener('click', async () => {
    try { await api('POST', '/api/overlay/remove'); toast(`Overlay removed from ${S.sw.name}.`); refreshOverlayStatus(); } catch (e) { toast(e.message, { error: true }); }
  });
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.score-btn');
    if (!b) return;
    try { await api('POST', '/api/current/score', { side: Number(b.dataset.score), delta: Number(b.dataset.delta) }); } catch (e) { toast(e.message, { error: true }); }
  });
  document.addEventListener('click', async (ev) => {
    const p = ev.target.closest('.pip');
    if (!p) return;
    const side = Number(p.dataset.winSide);
    const n = Number(p.dataset.winN);
    const cur = Number(S && S.current[`wins${side}`]) || 0;
    try { await api('PATCH', '/api/current', { [`wins${side}`]: cur === n ? n - 1 : n }); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#best-of').addEventListener('change', async () => {
    try { await api('PATCH', '/api/current', { bestOf: Number($('#best-of').value) }); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#sb-wins').addEventListener('change', async () => {
    const wins = $('#sb-wins').value;
    $('#sb-wins').blur();
    try { await api('PUT', '/api/config', { overlay: { wins } }); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#sb-format').addEventListener('change', async () => {
    try { await api('PUT', '/api/config', { overlay: { format: $('#sb-format').checked } }); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-unmark').addEventListener('click', async () => {
    const setId = S && S.current.setId;
    if (!setId) return;
    try {
      const r = await api('POST', '/api/recorded/toggle', { setId });
      toast(r.recorded ? 'Set marked as recorded.' : 'Recorded mark cleared. The earlier file is still in the recordings folder.');
    } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-import').addEventListener('click', async () => {
    const url = $('#import-url').value.trim();
    const out = $('#import-status');
    if (!url) { out.textContent = 'Paste the tournament URL first.'; return; }
    out.textContent = 'Looking up the tournament…';
    try {
      const r = await api('POST', '/api/startgg/import', { url });
      $('#settings-form').elements['startgg.eventUrls'].value = (r.eventUrls || []).join('\n');
      out.innerHTML = `<b>${esc(r.tournament)}</b>: added ${r.added.length} event${r.added.length === 1 ? '' : 's'}${r.added.length ? ` (${esc(r.added.join('; '))})` : ''}.`
        + (r.skipped.length ? `<br>Skipped: ${esc(r.skipped.join('; '))}` : '');
    } catch (e) { out.textContent = e.message; }
  });
  function showHowto(which) {
    $('#howto').hidden = false;
    $('#howto-quick').hidden = which !== 'quick';
    $('#howto-full').hidden = which !== 'full';
    for (const t of document.querySelectorAll('#howto .tab[data-howto]')) t.classList.toggle('active', t.dataset.howto === which);
  }
  $('#btn-howto').addEventListener('click', () => showHowto('quick'));
  $('#howto-close').addEventListener('click', () => { $('#howto').hidden = true; });
  $('#howto').addEventListener('click', (ev) => {
    const pick = ev.target.closest('[data-howto]');
    if (pick) { showHowto(pick.dataset.howto); return; }
    if (ev.target === $('#howto')) $('#howto').hidden = true;
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' || ev.key === 'Esc') { $('#howto').hidden = true; $('#settings').hidden = true; }
  });
  $('#settings-close').addEventListener('click', () => { $('#settings').hidden = true; });
  $('#settings').addEventListener('click', (ev) => { if (ev.target === $('#settings')) $('#settings').hidden = true; });
  $('#settings-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {};
    for (const el of $('#settings-form').elements) {
      if (!el.name) continue;
      const parts = el.name.split('.');
      let o = body;
      for (let i = 0; i < parts.length - 1; i += 1) o = o[parts[i]] = o[parts[i]] || {};
      o[parts[parts.length - 1]] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
    }
    try {
      await api('PUT', '/api/config', body);
      toast('Settings saved');
      $('#settings').hidden = true;
    } catch (e) { toast(e.message, { error: true }); }
  });

  // ---------- misc controls ----------
  document.addEventListener('click', (ev) => {
    const t = ev.target.closest('.evtab');
    if (!t) return;
    if (t.dataset.pool !== undefined) bracketPool = t.dataset.pool || '';
    else bracketEvent = t.dataset.event || '';
    renderBracket(true);
  });
  $('#current-game').addEventListener('change', async () => {
    await flushPatch();
    try { await api('PATCH', '/api/current', { game: $('#current-game').value }); } catch (e) { toast(e.message, { error: true }); }
  });
  for (const tab of document.querySelectorAll('.tab[data-tab]')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('.tab[data-tab]')) t.classList.toggle('active', t === tab);
      $('#tab-bracket').hidden = tab.dataset.tab !== 'bracket';
      $('#tab-manual').hidden = tab.dataset.tab !== 'manual';
      $('#tab-local').hidden = tab.dataset.tab !== 'local';
    });
  }
  for (const id of ['bracket-search', 'opt-hide-done', 'opt-show-tbd']) $(`#${id}`).addEventListener('input', () => renderBracket(false));
  $('#btn-sync').addEventListener('click', async () => {
    try { await api('POST', '/api/startgg/sync'); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#btn-copy-all').addEventListener('click', async () => {
    const rows = (S.log || []).filter((e) => e.status === 'saved').slice().reverse().map(bibleRow);
    if (!rows.length) return toast('Nothing saved yet');
    const ok = await copyText(rows.join('\n'));
    toast(ok ? `Copied ${rows.length} worksheet row${rows.length === 1 ? '' : 's'}. Paste into the worksheet.` : 'Could not copy to the clipboard', { error: !ok });
  });
  $('#btn-open-folder').addEventListener('click', async () => {
    try { const r = await api('POST', '/api/open-folder'); toast(`Opened ${r.dir}`); } catch (e) { toast(e.message, { error: true }); }
  });
  $('#round-list').innerHTML = ROUND_SUGGESTIONS.map((r) => `<option value="${esc(r)}">`).join('');

  // ---------- boot ----------
  fetch('/api/fighters').then((r) => r.json()).then((list) => { fighters = list; }).catch(() => {});
  connect();
  setInterval(() => { if (S) { renderChips(); renderRecord(); } }, 1000);
})();
