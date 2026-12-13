'use strict';
/*
 * TEC Match Recorder: local companion app for OBS Studio or vMix.
 *
 * Node.js 22+ only, no npm packages: the built-in WebSocket client talks
 * obs-websocket v5, fetch talks to vMix's HTTP API and start.gg, node:http
 * serves the dashboard.
 *
 *   node server.js               start and open the dashboard in a browser
 *   node server.js --no-browser  start without opening a browser
 */
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { Detector } = require('./lib/detector');
const { Trainer } = require('./lib/trainer');
const { VmixClient } = require('./lib/vmix');
const { Updater } = require('./lib/updater');
const { Replay, SCENE: REPLAY_SCENE, clampSpeed } = require('./lib/replay');
const audioCheck = require('./lib/audiocheck');
const { STAGES } = require('./lib/stages');
const { isTeamGame, teamGameInfo, seriesState, applyMapAction } = require('./lib/teamgames');
const { LiveFeed } = require('./lib/live');
const obsfind = require('./lib/obsfind');
const pctoken = require('./lib/pctoken');
const { supervise, underSupervisor, RESTART_CODE } = require('./lib/supervisor');
const art = require('./lib/art');
const localbracket = require('./lib/localbracket');

if (typeof WebSocket === 'undefined' || typeof fetch === 'undefined') {
  console.error(`Node.js 22 or newer is required (this is ${process.version}). Download it from https://nodejs.org`);
  process.exit(1);
}
// The launcher's process becomes the supervisor that restarts the app after an update; the app runs below.
if (!supervise(__filename)) return;

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PKG = readJson(path.join(ROOT, 'package.json'), {});
const APP_VERSION = PKG.version || '0.0.0';
const REPO_URL = String((PKG.repository && PKG.repository.url) || PKG.repository || '').replace(/^git\+/, '').replace(/\.git$/, '');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const BRACKET_PATH = path.join(DATA_DIR, 'bracket.json');
const LOCAL_BRACKET_PATH = path.join(DATA_DIR, 'local-bracket.json');
const FIGHTERS_PATH = path.join(ROOT, 'fighters.json');
const STARTGG_API = 'https://api.start.gg/gql/alpha';
const LOW_DISK_BYTES = 25 * 1024 ** 3;
const OPEN_BROWSER = !process.argv.includes('--no-browser');

const DEFAULT_CONFIG = {
  port: 8420,
  // The production software that records: 'obs' or 'vmix'. Only the chosen one is connected.
  switcher: 'obs',
  obs: { host: '127.0.0.1', port: 4455, password: '' },
  // vMix Web Controller. overlayChannel 0 = the first free overlay channel. recordDirectory is learnt from
  // the first recording (or typed in) and is only needed by vMix versions that do not report the file name.
  vmix: { host: '127.0.0.1', port: 8088, user: '', password: '', overlayChannel: 0, recordDirectory: '' },
  startgg: { token: '', eventUrl: '', eventUrls: [], pollSeconds: 45 },
  event: { name: '', suffix: '' },
  game: 'ssbu',
  games: {},
  naming: {
    titleTemplate: '{event} {round} - {p1} ({chars1}) Vs. {p2} ({chars2}) {suffix}',
    filenamePrefix: true,
    filenamePrefixTemplate: '{date} {set}',
    stripPrefixes: true,
    eventSubfolder: true,
  },
  detect: { enabled: true, stages: true, source: '', intervalMs: 1000, minScore: 0.6, videosFolder: path.join(os.homedir(), 'Videos'), samplesMaxMb: 500 },
  // Stream overlay (Browser Source layer): what the small centre plate shows and where the text boxes sit.
  // `wins` is how the scoreboard shows the score (see WINS_SHOWN) and `format` whether it says "Best of 3".
  overlay: { center: 'round', scene: '', boxes: {}, wins: 'both', format: true },
  // Who may open the dashboard: this PC only (localhost) unless lan is on, in which case a PIN is required.
  network: { lan: false, pin: '' },
  // The setup checklist opens at startup until it is dismissed from the checklist itself.
  setup: { dismissed: false },
  // Look of the dashboard and the stream overlay (see THEMES). The label is the text drawn next to the
  // Tuesday Takedown scoreboard; the TEC overlay has no label. `mm` drives the Metroplex Major theme:
  // promo mode (the weeks before, at any event TEC hosts) or event mode (the weekend itself), the
  // ticker lines in the overlay's corner (blank = the defaults for the mode, see MM_TICKER) and
  // whether the corner pieces show at all.
  // Metroplex Major is the default look until the weekend is over (Feb 7, 2027), TEC after that. A
  // station that has saved a theme keeps it.
  branding: { theme: Date.now() < new Date(2027, 1, 8).getTime() ? 'mm' : 'tec', label: 'Tuesday Takedown', mm: { mode: 'promo', ticker: '', corners: true }, col: { title: 'Fall Split', game: 'Super Smash Bros. Ultimate crews', promo: true } },
  // Crew battles: the score on each side counts that crew's stocks left instead of games won, and a new
  // set starts both at `stocks` (4 players x 3 stocks = 12). `list` is the crews, one per line, offered
  // as names in the current set. It lives in data/config.json on the station, never in git.
  crews: { enabled: false, stocks: 12, list: '' },
  // Stream screens (Starting Soon, BRB, Casters) and scene switching. With autoSwitch on, Start Recording
  // cuts to `gameplay` before recording and End & Save cuts to `after` once the recording has stopped,
  // so a between-sets screen never ends up in a VOD. Names are OBS scenes or vMix inputs.
  // `to`: 'preview' loads the scene into Preview (Studio Mode) and the operator takes it live with the
  // transition; 'program' cuts Program straight away.
  scenes: { autoSwitch: false, gameplay: '', after: '', to: 'preview' },
  // Stations that only ever record Ultimate hide the other games everywhere (picker, suffixes, import).
  smashOnly: false,
  // Dashboard layout for every device on the station: 'record' (the VOD station) or 'broadcast' (the live
  // output picture, scene buttons and instant replay up top).
  mode: 'record',
  // Instant replay (lib/replay.js). enabled keeps OBS's replay buffer (or vMix's replay recording) running
  // in Broadcast mode, and in Record mode too when inRecord is on (for Save clip; with x264 the buffer keeps
  // a CPU encoder busy all day); seconds is the clip length; speed the slow-motion speed in percent;
  // autoReturn takes the scene that was live before back to air when a replay ends; withSound plays replays
  // with their own sound (off by default: the clip holds the casters' earlier words, which talked over the
  // live casters at the Fall Split, 11/20/26); hear also plays that sound on this PC's OBS monitoring device;
  // playOn keeps going through the clips saved after the one started. fade takes a little colour out of the
  // clip on air, so viewers can tell the moment already happened. 1.11.0 called the sound switch `sound` and
  // had it on; the new name leaves every station silent until someone ticks it.
  replay: { enabled: true, seconds: 15, speed: 50, autoReturn: true, withSound: false, hear: false, playOn: true, inRecord: false, fade: true },
  // Player cam: one camera on the players. enabled draws its frame on the gameplay overlay (bottom centre,
  // between Ultimate's HUD panels) and a Players box in the Casters scene; source is the OBS input that
  // "Add player cam to OBS" places under those frames. boxes (optional) overrides the window per game.
  playerCam: { enabled: false, source: '' },
  // Stinger transition: enabled keeps the theme's stinger (public/stingers/<theme>.webm) in OBS's Stinger
  // transition `name`, which "Set up stinger in OBS" picks and makes the current transition.
  stinger: { enabled: false, name: '' },
  // Stream Deck links (/deck/<key>/...): the key is made on first use and kept in this file.
  deck: { key: '' },
};

// ---------- utilities ----------
// Console log plus a short in-memory tail for the diagnostics download.
const logLines = [];
const log = (...args) => {
  const stamp = new Date().toLocaleTimeString();
  console.log(stamp, ...args);
  logLines.push(`${stamp} ${args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`);
  if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d = new Date()) => `${pad(d.getHours())}${pad(d.getMinutes())}`;

function readJson(file, fallback) {
  // Strip a UTF-8 BOM: Notepad and PowerShell add one, and JSON.parse rejects it.
  try {
    const text = fs.readFileSync(file, 'utf8');
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
function mergeConfig(base, extra) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [key, value] of Object.entries(extra || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object') {
      out[key] = { ...out[key], ...value };
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}
async function waitUntil(test, maxMs, stepMs = 200) {
  const end = Date.now() + maxMs;
  while (!test() && Date.now() < end) await sleep(stepMs);
  return test();
}

// ---------- persistent state ----------
const savedConfig = readJson(CONFIG_PATH, {});
let cfg = mergeConfig(DEFAULT_CONFIG, savedConfig);
// What the scoreboard shows of the score: the number, a bubble per game won, both or neither. Before this
// there was one switch for the number (overlay.scores), and off left the bubbles up.
const WINS_SHOWN = ['both', 'numbers', 'bubbles', 'none'];
function cleanOverlay(o, fallback) {
  const { scores, ...rest } = o || {};
  rest.wins = WINS_SHOWN.includes(rest.wins) ? rest.wins : fallback || 'both';
  rest.format = rest.format !== false;
  return rest;
}
if (savedConfig.overlay && savedConfig.overlay.scores === false && !savedConfig.overlay.wins) cfg.overlay.wins = 'bubbles';
cfg.overlay = cleanOverlay(cfg.overlay);
// The start.gg token is saved once per PC (lib/pctoken.js), so every copy of the recorder here uses it:
// a new release unzipped beside the old one, a second station folder, a reinstall. While the PC file
// holds the token in use (tokenOnPc), config.json is written without it. A copy that saved its own
// token before this version hands it to the PC file; when the PC already has a different one, the PC's
// wins and this copy's is kept for the run as a spare (recoverToken) in case start.gg turns the PC's down.
let tokenOnPc = false;
let tokenSavedAt = null;
let spareToken = '';
{
  const own = String(cfg.startgg.token || '').trim();
  const pc = pctoken.read();
  if (pc) {
    tokenOnPc = true;
    tokenSavedAt = pc.savedAt;
    cfg.startgg.token = pc.token;
    if (own && own !== pc.token) spareToken = own;
    log(own && own !== pc.token ? 'start.gg: using the token saved on this PC (this copy had a different one, kept as a spare)' : 'start.gg: using the token saved on this PC');
  } else if (own) {
    rememberToken(own, null);
  }
  if (own && tokenOnPc) saveConfig();
}
// Keeps the token in the PC file. When the folder cannot be written it stays in config.json as before.
function rememberToken(token, savedAt = nowIso()) {
  try {
    pctoken.write(token, savedAt);
    tokenOnPc = true;
    tokenSavedAt = savedAt;
    log(`start.gg: token saved on this PC for every copy of the recorder (${pctoken.file()})`);
  } catch (e) {
    tokenOnPc = false;
    log(`start.gg: could not save the token on this PC (${e.message}), so it stays in this copy's settings`);
  }
}
function saveConfig() {
  writeJson(CONFIG_PATH, tokenOnPc ? { ...cfg, startgg: { ...cfg.startgg, token: '' } } : cfg);
}

// ---------- games ----------
// One profile per game the station records. `videogameIds` are start.gg's ids, used to work out which
// game a bracket is for. `characters` switches the character chips and the detector on or off.
// `suffix` ends every title, e.g. "Winners Finals - A Vs. B Smash Ultimate - SSBU".
const GAMES = {
  ssbu: { name: 'Super Smash Bros. Ultimate', short: 'SSBU', suffix: 'Smash Ultimate - SSBU', characters: true, videogameIds: [1386] },
  sf6: { name: 'Street Fighter 6', short: 'SF6', suffix: 'Street Fighter 6 - SF6', characters: false, videogameIds: [43868] },
  tekken8: { name: 'Tekken 8', short: 'T8', suffix: 'Tekken 8 - T8', characters: false, videogameIds: [49783] },
  // The Metroplex Major's other side titles (start.gg games 107706 and 53945, read off the Major's events
  // 11/24/26). videogameName also catches the game by name, should start.gg ever list it under another id.
  tokon: { name: 'Marvel Tokon', short: 'Tokon', suffix: 'Marvel Tokon - Tokon', characters: false, videogameIds: [107706], videogameName: /tokon/i },
  roa2: { name: 'Rivals of Aether II', short: 'RoA2', suffix: 'Rivals of Aether II - RoA2', characters: false, videogameIds: [53945], videogameName: /rivals of aether ii|\brivals 2\b/i },
  // Team games (lib/teamgames.js): a set is a series of maps with modes and hero bans, and the overlay
  // draws team plates. The game is Overwatch, never "Overwatch 2".
  ow: { name: 'Overwatch', short: 'OW', suffix: 'Overwatch', characters: false, team: true, videogameIds: [] },
  mrivals: { name: 'Marvel Rivals', short: 'MR', suffix: 'Marvel Rivals', characters: false, team: true, videogameIds: [] },
  other: { name: 'Other game', short: '', suffix: '', characters: false, videogameIds: [] },
};
function gameProfile(id) {
  const key = GAMES[id] ? id : 'other';
  const over = (cfg.games && cfg.games[key]) || {};
  return { id: key, ...GAMES[key], ...Object.fromEntries(Object.entries(over).filter(([, v]) => v !== '' && v != null)) };
}
function gameForVideogame(videogameId, videogameName = '') {
  const vid = Number(videogameId);
  // Names are matched without accents: start.gg lists Tokon as "MARVEL Tōkon: Fighting Souls".
  const name = String(videogameName || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  return Object.keys(GAMES).find((id) => GAMES[id].videogameIds.includes(vid))
    || Object.keys(GAMES).find((id) => GAMES[id].videogameName && GAMES[id].videogameName.test(name))
    || 'other';
}
// The games this station offers: all of them, or Ultimate alone in Smash-only mode.
const stationGames = () => (cfg.smashOnly ? ['ssbu'] : Object.keys(GAMES));

// ---------- branding ----------
// A theme re-skins the dashboard and the stream overlay for an event series. TEC is the default; Tuesday
// Takedown (TAMUSA Esports' Smash monthly) brings its own scoreboard. Event logos are the series' artwork,
// so they live in data/branding/ on the station PC (fetched from start.gg or picked in Settings), never in git.
const THEMES = {
  tec: { name: 'Texas Esports Collective', org: 'Texas Esports Collective' },
  tt: { name: 'Tuesday Takedown', org: 'Tuesday Takedown · TAMUSA Esports' },
  mm: { name: 'Metroplex Major', org: 'Metroplex Major ◆ Feb 5-7, 2027' },
  col: { name: 'Texas Esports Collegiate', org: 'Texas Esports Collegiate' },
  conf: { name: 'Texas Esports Conference', org: 'Texas Esports Conference' },
  host: { name: 'Host event', org: '' },
};
// Host event: another organization's event that TEC broadcasts, in that host's look (its name, colours and logo,
// all set in Settings) rather than a TEC brand. Built for Northside ISD's Fall 2026 Championships, the first
// preset. The screens (host.html) follow the host's own printed material: a solid colour band with condensed
// capitals, white boxes with dark rules, a near-black footer. The crawl carries the event, a small TEC credit,
// the Nintendo notice for a community tournament, and (with `promo` on) one Metroplex Major line with its
// license. `ink` is the footer and text colour on light boxes.
const HOST_PRESETS = {
  nisd: { name: 'NISD Esports', sub: 'Scholastic League', title: 'Fall 2026 Championships', venue: 'Northside Activity Center', game: 'Middle and High School Divisions', color: '#003C57', ink: '#292929' },
};
const hexColor = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(String(v || '').trim()) ? String(v).trim().toUpperCase() : fallback);
function hostSettings() {
  const h = (cfg.branding && cfg.branding.host) || {};
  const name = String(h.name ?? '').trim();
  const title = String(h.title ?? '').trim();
  const defaults = [
    `${[name, title].filter(Boolean).join(' ◆ ')}`,
    'Broadcast by Texas Esports Collective ◆ texasesports.org',
    'Nintendo is not a sponsor of or affiliated with this tournament',
  ].filter(Boolean);
  const own = splitLines(h.ticker);
  return {
    name, title,
    sub: String(h.sub ?? '').trim(),
    venue: String(h.venue ?? '').trim(),
    game: String(h.game ?? '').trim(),
    color: hexColor(h.color, '#003C57'),
    ink: hexColor(h.ink, '#292929'),
    promo: h.promo !== false,
    ticker: own.length ? own : defaults,
    custom: own.length > 0,
    defaults,
    // The Metroplex Major's beat in the crawl: one line, and the license line its license asks for.
    promoLines: [
      'Next for Texas players: the Metroplex Major ◆ Feb 5-7, 2027 ◆ UNT Dallas ◆ metroplexmajor.com',
      `Metroplex Major tournament license ${MM.license}`,
    ],
    presets: HOST_PRESETS,
  };
}
// Texas Esports Conference (TEC's scholastic league): the Conference lockup and the Unity gradient on near-black,
// for a high school event such as the Fall Finals at St. Edward's (Dec 5, 2026). The screens and the Casters
// scene share the Collegiate layout (collegiate.html) in the Conference art and colours. `title` is the event
// on the screens, `game` the line above it, and `promo` carries the Metroplex Major along as in Collegiate.
function confSettings() {
  const c = (cfg.branding && cfg.branding.conf) || {};
  return {
    title: String(c.title || '').trim() || 'Fall Finals',
    game: String(c.game ?? 'Smash Ultimate, Overwatch, Marvel Rivals').trim(),
    promo: c.promo !== false,
    // The line under the lockup (the season, in gold) and the venue line under the headline.
    season: String(c.season ?? 'Fall Mini-Season').trim(),
    venue: String(c.venue || '').trim(),
  };
}
// Collegiate and Conference share their screen layouts; each brings its own art and colours.
const collegiateStyle = () => ['col', 'conf'].includes(themeId());
// Texas Esports Collegiate (TEC's college track, Collegiate Blue): the overlay, screens and dashboard for
// a collegiate event such as the Fall Split. `title` is the event name on the screens, `game` the line
// above it, and `promo` carries the Metroplex Major along: the gameplay corner ticker, a strip on
// Starting Soon and a card on BRB and the end screen, each with the Nintendo notice the Major's license asks for.
function colSettings() {
  const c = (cfg.branding && cfg.branding.col) || {};
  return {
    title: String(c.title || '').trim() || 'Fall Split',
    game: String(c.game ?? 'Super Smash Bros. Ultimate crews').trim(),
    promo: c.promo !== false,
  };
}
const crewsOn = () => !!(cfg.crews && cfg.crews.enabled);
const crewStocks = () => Math.max(1, Math.min(99, Math.round(Number(cfg.crews && cfg.crews.stocks) || 12)));
const crewList = () => splitLines(cfg.crews && cfg.crews.list).map((l) => l.slice(0, 60)).slice(0, 32);
// Metroplex Major (TEC's flagship, Feb 5-7, 2027, UNT Dallas). Its crown mark ships with the app, so the
// theme needs no logo. Ticker lines rotate in the overlay's bottom-left corner and on the /slate screen:
// ◆ draws as a gold gem, {days} is the countdown to Feb 5 (the line drops once the weekend starts),
// {event} is the tournament loaded from start.gg. Nintendo's guidelines want the disclaimer and the
// license number on promotional material and on-site, so both modes carry them.
const MM = { start: '2027-02-05', license: 'NA26-AAABA-F00977', register: 'start.gg/metroplex', site: 'metroplexmajor.com' };
const MM_TICKER = {
  promo: [
    'Metroplex Major ◆ Feb 5-7, 2027 ◆ UNT Dallas',
    '$3,500 in guaranteed bonuses ◆ Metroplex Major',
    '{days} days to the Metroplex Major',
    `Register now ◆ ${MM.register}`,
    `${MM.site} ◆ #MetroplexMajor`,
    'Metroplex Major: Nintendo is not a sponsor of or affiliated with this tournament',
    `Metroplex Major tournament license ${MM.license}`,
  ],
  event: [
    `${MM.site} ◆ #MetroplexMajor`,
    'Metroplex Major ◆ UNT Dallas ◆ Feb 5-7, 2027',
    'Nintendo is not a sponsor of or affiliated with this tournament',
    `Tournament license ${MM.license}`,
  ],
};
const splitLines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
function mmSettings() {
  const m = (cfg.branding && cfg.branding.mm) || {};
  const mode = m.mode === 'event' ? 'event' : 'promo';
  const own = splitLines(m.ticker);
  return { ...MM, mode, ticker: own.length ? own : MM_TICKER[mode], custom: own.length > 0, corners: m.corners !== false, defaults: MM_TICKER };
}
const BRANDING_DIR = path.join(DATA_DIR, 'branding');
const LOGO_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const themeId = () => (THEMES[cfg.branding && cfg.branding.theme] ? cfg.branding.theme : 'tec');
function logoFile(id = themeId()) {
  for (const ext of Object.keys(LOGO_TYPES)) {
    const file = path.join(BRANDING_DIR, `${id}-logo.${ext}`);
    if (fs.existsSync(file)) return file;
  }
  return '';
}
// URL of a theme's saved logo (versioned so browsers and OBS pick up a replacement), or '' when there is none.
function logoUrl(id) {
  const file = logoFile(id);
  let version = 0;
  try { version = file ? Math.round(fs.statSync(file).mtimeMs) : 0; } catch { version = 0; }
  return version ? `/branding/logo?theme=${id}&v=${version}` : '';
}
function brandingInfo() {
  const id = themeId();
  return {
    theme: id, name: THEMES[id].name,
    org: id === 'mm' && mmSettings().mode === 'event' ? 'Metroplex Major ◆ UNT Dallas' : id === 'col' ? `Texas Esports Collegiate ◆ ${colSettings().title}` : id === 'conf' ? `Texas Esports Conference ◆ ${confSettings().title}` : id === 'host' ? [hostSettings().name || 'Host event', hostSettings().title].filter(Boolean).join(' ◆ ') : THEMES[id].org,
    label: String((cfg.branding && cfg.branding.label) || ''),
    logo: logoUrl(id),
    logos: Object.fromEntries(Object.keys(THEMES).map((t) => [t, logoUrl(t)])),
    photo: photoUrl(),
    // Settings, Team logos: every logo on this PC with its name and aliases.
    teams: teamLogoList(),
    smashOnly: !!cfg.smashOnly,
    mm: mmSettings(),
    col: colSettings(),
    conf: confSettings(),
    host: hostSettings(),
    crews: { enabled: crewsOn(), stocks: crewStocks(), list: crewList() },
    // Motion on the full-screen stream screens (shimmer, glow, crawling ticker); off keeps them still.
    motion: !(cfg.branding && cfg.branding.motion === false),
  };
}
const themeParam = (url) => (THEMES[url.searchParams.get('theme')] ? url.searchParams.get('theme') : themeId());
// Runs in the <head> of every page, before the stylesheet paints, so a themed station never flashes TEC red.
function themeScript() {
  const b = brandingInfo();
  return `document.documentElement.dataset.theme=${JSON.stringify(b.theme)};document.documentElement.dataset.mode=${JSON.stringify(cfg.mode === 'broadcast' ? 'broadcast' : 'record')};document.documentElement.classList.toggle('smash-only',${b.smashOnly});\n`;
}
function saveLogo(buffer, contentType, id = themeId()) {
  const ext = Object.keys(LOGO_TYPES).find((k) => LOGO_TYPES[k] === String(contentType || '').split(';')[0].trim().toLowerCase());
  if (!ext) throw new Error('Use a PNG, JPG or WebP image');
  if (!buffer || buffer.length < 100) throw new Error('That image is empty');
  fs.mkdirSync(BRANDING_DIR, { recursive: true });
  for (const old of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(BRANDING_DIR, `${id}-logo.${old}`), { force: true });
  fs.writeFileSync(path.join(BRANDING_DIR, `${id}-logo.${ext}`), buffer);
  log(`Branding: ${THEMES[id].name} logo saved (${Math.round(buffer.length / 1024)} KB)`);
  broadcast();
}
// A photo behind the Be Right Back screen (any theme): a real event photo, greyscale and dim, drifting slowly.
// Event photos can show minors, so they never ship with the app: each station picks its own in Settings and it
// stays in data/branding/ on that PC.
function photoFile() {
  for (const ext of Object.keys(LOGO_TYPES)) {
    const file = path.join(BRANDING_DIR, `screen-photo.${ext}`);
    if (fs.existsSync(file)) return file;
  }
  return '';
}
function photoUrl() {
  const file = photoFile();
  let version = 0;
  try { version = file ? Math.round(fs.statSync(file).mtimeMs) : 0; } catch { version = 0; }
  return version ? `/branding/photo?v=${version}` : '';
}
function savePhoto(buffer, contentType) {
  const ext = Object.keys(LOGO_TYPES).find((k) => LOGO_TYPES[k] === String(contentType || '').split(';')[0].trim().toLowerCase());
  if (!ext) throw new Error('Use a JPG, PNG or WebP photo');
  if (!buffer || buffer.length < 1000) throw new Error('That photo is empty');
  fs.mkdirSync(BRANDING_DIR, { recursive: true });
  for (const old of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(BRANDING_DIR, `screen-photo.${old}`), { force: true });
  fs.writeFileSync(path.join(BRANDING_DIR, `screen-photo.${ext}`), buffer);
  log(`Branding: Be Right Back photo saved (${Math.round(buffer.length / 1024)} KB)`);
  broadcast();
}
function removePhoto() {
  for (const ext of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(BRANDING_DIR, `screen-photo.${ext}`), { force: true });
  broadcast();
}
function removeLogo(id = themeId()) {
  for (const ext of Object.keys(LOGO_TYPES)) fs.rmSync(path.join(BRANDING_DIR, `${id}-logo.${ext}`), { force: true });
  broadcast();
}
// ---------- team logos ----------
// Logos for teams and crews (school marks for Overwatch, Marvel Rivals and Smash crews), kept on this PC only in
// data/branding/teams/, never in the app's files, since each belongs to its school. Each has the name the station
// gives it, with aliases after commas ("United, United High"). A set's team or crew name picks the logo whose name
// or alias matches it (case, accents and punctuation ignored); failing that, the one logo whose name starts with
// the team's name or the other way round ("United" and "United High", "Lubbock High School" and "Lubbock High").
const TEAMS_DIR = path.join(BRANDING_DIR, 'teams');
const TEAMS_INDEX = path.join(TEAMS_DIR, 'teams.json');
const normTeam = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
let teamLogos = (() => {
  const list = readJson(TEAMS_INDEX, []);
  return (Array.isArray(list) ? list : []).filter((e) => e && e.file && !/[\\/]/.test(e.file) && fs.existsSync(path.join(TEAMS_DIR, e.file)))
    .map((e) => ({ name: String(e.name || '').trim().slice(0, 120), file: e.file }));
})();
function saveTeamIndex() {
  fs.mkdirSync(TEAMS_DIR, { recursive: true });
  fs.writeFileSync(TEAMS_INDEX, JSON.stringify(teamLogos, null, 2));
}
function teamLogoUrl(e) {
  let v = 0;
  try { v = Math.round(fs.statSync(path.join(TEAMS_DIR, e.file)).mtimeMs); } catch { v = 0; }
  return `/branding/teams/${encodeURIComponent(e.file)}?v=${v}`;
}
const teamAliases = (e) => String(e.name || '').split(',').map(normTeam).filter(Boolean);
function teamLogoFor(name) {
  const n = normTeam(name);
  if (!n) return '';
  let hit = teamLogos.find((e) => teamAliases(e).includes(n));
  if (!hit) {
    const loose = teamLogos.filter((e) => teamAliases(e).some((a) => a.startsWith(`${n} `) || n.startsWith(`${a} `)));
    if (loose.length === 1) [hit] = loose;
  }
  return hit ? teamLogoUrl(hit) : '';
}
function teamLogoList() {
  return teamLogos.map((e) => ({ name: e.name, file: e.file, url: teamLogoUrl(e) }));
}
// Adds a logo under a name, or replaces the picture of the logo already called that.
function saveTeamLogo(buffer, contentType, rawName) {
  const ext = Object.keys(LOGO_TYPES).find((k) => LOGO_TYPES[k] === String(contentType || '').split(';')[0].trim().toLowerCase());
  if (!ext) throw new Error('Use a PNG, JPG or WebP image');
  if (!buffer || buffer.length < 100) throw new Error('That image is empty');
  const name = String(rawName || '').trim().slice(0, 120);
  const first = normTeam(name.split(',')[0]);
  if (!first) throw new Error('Give the logo the team or crew name it belongs to');
  fs.mkdirSync(TEAMS_DIR, { recursive: true });
  let entry = teamLogos.find((e) => normTeam(String(e.name).split(',')[0]) === first);
  if (entry) fs.rmSync(path.join(TEAMS_DIR, entry.file), { force: true });
  const base = first.replace(/ /g, '-').slice(0, 60);
  let file = `${base}.${ext}`;
  for (let i = 2; teamLogos.some((e) => e !== entry && e.file === file); i += 1) file = `${base}-${i}.${ext}`;
  fs.writeFileSync(path.join(TEAMS_DIR, file), buffer);
  if (entry) Object.assign(entry, { name, file });
  else teamLogos.push((entry = { name, file }));
  teamLogos.sort((a, b) => normTeam(a.name).localeCompare(normTeam(b.name)));
  saveTeamIndex();
  log(`Team logo saved for ${name} (${Math.round(buffer.length / 1024)} KB)`);
  broadcast();
}
function renameTeamLogo(file, rawName) {
  const entry = teamLogos.find((e) => e.file === file);
  if (!entry) throw new Error('That logo is not on this PC any more');
  const name = String(rawName || '').trim().slice(0, 120);
  if (!normTeam(name.split(',')[0])) throw new Error('Give the logo the team or crew name it belongs to');
  entry.name = name;
  saveTeamIndex();
  broadcast();
}
function removeTeamLogo(file) {
  const entry = teamLogos.find((e) => e.file === file);
  if (!entry) return;
  fs.rmSync(path.join(TEAMS_DIR, entry.file), { force: true });
  teamLogos = teamLogos.filter((e) => e !== entry);
  saveTeamIndex();
  broadcast();
}
// Older configs had a single event URL and one global title suffix; fold them into the new shape.
if (cfg.startgg.eventUrl && !(cfg.startgg.eventUrls || []).includes(cfg.startgg.eventUrl)) {
  cfg.startgg.eventUrls = [cfg.startgg.eventUrl, ...(cfg.startgg.eventUrls || [])];
}
if (cfg.event.suffix) {
  if (!(cfg.games.ssbu && cfg.games.ssbu.suffix)) cfg.games.ssbu = { ...(cfg.games.ssbu || {}), suffix: cfg.event.suffix };
  cfg.event.suffix = '';
}
// With crew battles on, a new set starts each crew at its full stock count (the score counts down).
const startScore = () => (crewsOn() ? crewStocks() : 0);
const emptyCurrent = () => ({ setId: '', setLetter: '', round: '', p1: '', p2: '', chars1: [], chars2: [], auto1: [], auto2: [], costume1: -1, costume2: -1, score1: startScore(), score2: startScore(), wins1: 0, wins2: 0, bestOf: 1, source: 'manual', game: cfg.game || 'ssbu', eventName: '', stages: [], maps: [] });
const clampScore = (n) => Math.max(0, Math.min(99, Math.round(Number(n) || 0)));
// Game wins inside a set (the Bo3/Bo5 pips). In a crew battle the number counts stocks, and in a team game
// maps, so there the two are kept apart. Everywhere else both are the games won, so changing one changes
// the other: the number and the bubbles on the scoreboard always agree.
const clampWins = (n) => Math.max(0, Math.min(3, Math.round(Number(n) || 0)));
const winsFollowScore = () => !crewsOn() && !isTeamGame(state.current.game);
function setScore(side, n) {
  state.current[`score${side}`] = clampScore(n);
  if (winsFollowScore()) state.current[`wins${side}`] = clampWins(n);
}
function setWins(side, n) {
  state.current[`wins${side}`] = clampWins(n);
  if (winsFollowScore()) state.current[`score${side}`] = clampWins(n);
}
const BEST_OF = [1, 3, 5];
const savedState = readJson(STATE_PATH, {});
// What the Starting Soon, BRB and Casters screens show besides the set: a line the operator types, and
// one or two caster name cards (a card with no name is not drawn).
function cleanScreens(s) {
  const src = s && typeof s === 'object' ? s : {};
  const casters = Array.isArray(src.casters) ? src.casters : [];
  return {
    message: String(src.message || '').trim().slice(0, 120),
    casters: [0, 1].map((i) => ({
      name: String((casters[i] && casters[i].name) || '').trim().slice(0, 40),
      handle: String((casters[i] && casters[i].handle) || '').trim().slice(0, 40),
    })),
  };
}
const state = {
  current: { ...emptyCurrent(), ...(savedState.current || {}) },
  rec: savedState.rec || { active: false, startedAt: null, startedByApp: false },
  log: Array.isArray(savedState.log) ? savedState.log : [],
  recentPlayers: Array.isArray(savedState.recentPlayers) ? savedState.recentPlayers : [],
  recordedSetIds: Array.isArray(savedState.recordedSetIds) ? savedState.recordedSetIds : [],
  screens: cleanScreens(savedState.screens),
};
// The Host event theme's own bracket (lib/localbracket.js), kept in data/local-bracket.json.
const localBracket = localbracket.create({ file: LOCAL_BRACKET_PATH, onChange: () => broadcast() });
let bracket = readJson(BRACKET_PATH, { slug: '', eventName: '', tournamentName: '', events: [], sets: [], updatedAt: null });
if (!Array.isArray(bracket.events)) bracket.events = [];
if (!Array.isArray(bracket.sets)) bracket.sets = [];
const currentGame = () => gameProfile(state.current.game || cfg.game || 'ssbu');
const sg = { status: 'off', lastSync: null, lastError: '', syncing: false };
const disk = { freeBytes: null, path: '', low: false, checkedAt: null };

let persistTimer = null;
function persistState() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      writeJson(STATE_PATH, {
        current: state.current, rec: state.rec, log: state.log,
        recentPlayers: state.recentPlayers, recordedSetIds: state.recordedSetIds, screens: state.screens,
        replays: replay.events, replayQueue: replay.queue,
      });
    } catch (e) { log('Could not save state:', e.message); }
  }, 150);
}
function addRecentPlayer(name) {
  const n = String(name || '').trim();
  if (!n) return;
  state.recentPlayers = [n, ...state.recentPlayers.filter((x) => x.toLowerCase() !== n.toLowerCase())].slice(0, 40);
}

// ---------- naming ----------
function fillTemplate(template, fields) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) => (fields[key] ?? ''));
}
function tidyText(s) {
  return String(s)
    .replace(/\s*\(\s*\)/g, '')            // "Name ()" -> "Name" when no characters were entered
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*-\s*){2,}/g, ' - ')   // " -  - " left by an empty field
    .replace(/^(?:\s*-\s*)+/, '')
    .replace(/(?:\s*-\s*)+$/, '')
    .trim();
}
// Names are capped at 180 characters, cut between words so "Smash Ultimate - SSBU" never ends as "Smash Ultima".
const FILENAME_MAX = 180;
function sanitizeFilename(s) {
  let out = String(s)
    .replace(/[/\\]/g, '-')
    .replace(/[<>:"|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > FILENAME_MAX) {
    const space = out.lastIndexOf(' ', FILENAME_MAX);
    out = out.slice(0, space > FILENAME_MAX / 2 ? space : FILENAME_MAX).replace(/[\s,-]+$/, '');
  }
  return out.replace(/[. ]+$/, '');
}
// A link is never an event name: a start.gg URL typed into the name field once ended up in every title and file name.
const looksLikeUrl = (s) => /^https?:\/\/|start\.gg\//i.test(String(s || '').trim());
function eventDisplayName() {
  const name = String(cfg.event.name || '').trim();
  if (name && !looksLikeUrl(name)) return name;
  const tournament = String(bracket.tournamentName || '').trim();
  if (tournament && !looksLikeUrl(tournament)) return tournament;
  // A collegiate event run off Challonge has no start.gg name to fall back on.
  if (themeId() === 'conf') return `Texas Esports Conference ${confSettings().title}`;
  if (themeId() === 'host') return [hostSettings().name, hostSettings().title].filter(Boolean).join(' ');
  return themeId() === 'col' ? `Texas Esports Collegiate ${colSettings().title}` : '';
}
function buildLabel(current) {
  const game = gameProfile(current.game || cfg.game || 'ssbu');
  const fields = {
    game: game.short || '',
    event: eventDisplayName(),
    round: current.round || '',
    set: current.setLetter || '',
    p1: current.p1 || (crewsOn() ? 'Crew 1' : 'Player 1'),
    p2: current.p2 || (crewsOn() ? 'Crew 2' : 'Player 2'),
    // A crew battle runs through up to eight characters a side, too many for a title; the CSV keeps them.
    chars1: crewsOn() ? '' : (current.chars1 || []).join(', '),
    chars2: crewsOn() ? '' : (current.chars2 || []).join(', '),
    score: `${current.score1 || 0}-${current.score2 || 0}`,
    stages: isTeamGame(current.game) ? (current.maps || []).map((m) => m.map).filter(Boolean).join(', ') : (current.stages || []).map((g) => g.stage).filter(Boolean).join(', '),
    suffix: game.suffix || '',
    date: localDate(),
    time: localTime(),
  };
  const title = tidyText(fillTemplate(cfg.naming.titleTemplate, fields));
  const prefix = cfg.naming.filenamePrefix ? tidyText(fillTemplate(cfg.naming.filenamePrefixTemplate, fields)) : '';
  const filenameBase = sanitizeFilename(prefix ? `${prefix} - ${title}` : title) || `Recording ${localDate()} ${localTime()}`;
  return { title, filenameBase };
}

// ---------- OBS WebSocket (protocol v5) ----------
const EVENT_SUB_GENERAL = 1;
const EVENT_SUB_CONFIG = 2;           // scene collection switched (a new scene list)
const EVENT_SUB_SCENES = 4;           // program and preview scene changes, scenes added or removed (scene buttons)
const EVENT_SUB_OUTPUTS = 64;         // recording and replay buffer
const EVENT_SUB_MEDIA_INPUTS = 256;   // the replay clip ending
const EVENT_SUB_UI = 1024;            // Studio Mode on or off
const EVENT_SUB_INPUTS = 8;           // a source muted, renamed or removed (the audio check)
const EVENT_SUB_SCENE_ITEMS = 128;    // sources added to, removed from, shown or hidden in scenes (the audio check)
const EVENT_SUBS = EVENT_SUB_GENERAL | EVENT_SUB_CONFIG | EVENT_SUB_SCENES | EVENT_SUB_OUTPUTS | EVENT_SUB_MEDIA_INPUTS | EVENT_SUB_UI | EVENT_SUB_INPUTS | EVENT_SUB_SCENE_ITEMS;
const outputState = (s) => (s === 'OBS_WEBSOCKET_OUTPUT_STARTED' ? 'started' : s === 'OBS_WEBSOCKET_OUTPUT_STOPPED' ? 'stopped' : s);

class ObsClient {
  constructor() {
    this.ws = null;
    this.gen = 0;
    this.status = 'disconnected';
    this.lastError = '';
    this.version = '';
    this.recording = false;
    this.recordDirectory = '';
    // What OBS is showing, kept current by its scene events: the live picture and the scene buttons use it.
    this.program = '';
    this.preview = '';
    this.studioMode = false;
    this.virtualCam = false;   // OBS's Virtual Camera output, which the dashboard's Smooth picture plays
    this.canvas = { w: 1920, h: 1080 };
    this.scenes = [];   // every scene in the current collection, so the dashboard only offers buttons for real ones
    this.pending = new Map();
    this.reconnectTimer = null;
    this.handlers = { event: [], status: [] };
  }
  on(kind, fn) { this.handlers[kind].push(fn); }
  emit(kind, payload) {
    for (const fn of this.handlers[kind]) {
      try { fn(payload); } catch (e) { log('handler error:', e); }
    }
  }
  setStatus(status, error = '') {
    this.status = status;
    this.lastError = error;
    this.emit('status', status);
  }
  connect() {
    clearTimeout(this.reconnectTimer);
    this.gen += 1;
    const gen = this.gen;
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.failPending(new Error('Reconnecting to OBS'));
    const url = `ws://${cfg.obs.host || '127.0.0.1'}:${cfg.obs.port || 4455}`;
    this.setStatus('connecting');
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this.onClose(gen, 1006, String(e.message || e)); return; }
    this.ws = ws;
    ws.addEventListener('message', (m) => {
      if (gen !== this.gen) return;
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      this.handleMessage(msg);
    });
    ws.addEventListener('error', () => {
      // A close event normally follows; if it doesn't, don't get stuck in "connecting".
      setTimeout(() => { if (gen === this.gen && this.status === 'connecting') this.onClose(gen, 1006, ''); }, 1500);
    });
    ws.addEventListener('close', (e) => { if (gen === this.gen) this.onClose(gen, e.code, e.reason); });
  }
  onClose(gen, code, reason) {
    if (gen !== this.gen || this.closedGen === gen) return;
    this.closedGen = gen;
    this.ws = null;
    this.recording = false;
    this.failPending(new Error('OBS connection closed'));
    let message;
    if (code === 4009) message = 'Authentication failed: check the OBS WebSocket password in Settings.';
    else if (code === 4008) message = 'OBS rejected our protocol version.';
    else if (code === 1006 && !reason) message = 'OBS is not running, or its WebSocket server is off (OBS → Tools → WebSocket Server Settings).';
    else message = reason || `Connection closed (${code}).`;
    this.setStatus(code === 4009 ? 'auth-failed' : 'disconnected', message);
    this.reconnectTimer = setTimeout(() => this.connect(), code === 4009 ? 15000 : 3000);
  }
  failPending(err) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }
  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }
  handleMessage(msg) {
    const { op, d } = msg;
    if (op === 0) { // Hello
      let authentication;
      if (d.authentication) {
        const { challenge, salt } = d.authentication;
        const secret = crypto.createHash('sha256').update(cfg.obs.password + salt).digest('base64');
        authentication = crypto.createHash('sha256').update(secret + challenge).digest('base64');
      }
      this.send({ op: 1, d: { rpcVersion: 1, authentication, eventSubscriptions: EVENT_SUBS } });
    } else if (op === 2) { // Identified
      this.setStatus('connected');
      this.afterConnect().catch((e) => log('OBS post-connect error:', e.message));
    } else if (op === 5) { // Event
      this.handleEvent(d.eventType, d.eventData || {});
    } else if (op === 7) { // RequestResponse
      const p = this.pending.get(d.requestId);
      if (!p) return;
      this.pending.delete(d.requestId);
      clearTimeout(p.timer);
      const st = d.requestStatus || {};
      if (st.result) p.resolve(d.responseData || {});
      else {
        const err = new Error(st.comment || `OBS refused ${d.requestType} (code ${st.code})`);
        err.code = st.code;
        p.reject(err);
      }
    }
  }
  handleEvent(type, data) {
    switch (type) {
      case 'RecordStateChanged':
        this.recording = !!data.outputActive;
        this.emit('event', { type: 'record', state: outputState(data.outputState), active: !!data.outputActive, path: data.outputPath || null });
        break;
      case 'CurrentProgramSceneChanged':
        this.program = data.sceneName || '';
        this.emit('event', { type: 'scene' });
        break;
      case 'CurrentPreviewSceneChanged':
        this.preview = data.sceneName || '';
        this.emit('event', { type: 'scene' });
        break;
      case 'StudioModeStateChanged':
        this.studioMode = !!data.studioModeEnabled;
        if (!this.studioMode) this.preview = '';
        else this.request('GetCurrentPreviewScene').then((p) => { this.preview = p.currentPreviewSceneName || ''; this.emit('event', { type: 'scene' }); }).catch(() => {});
        this.emit('event', { type: 'scene' });
        break;
      case 'VirtualcamStateChanged':
        this.virtualCam = !!data.outputActive;
        this.emit('event', { type: 'scene' });
        break;
      case 'SceneItemCreated':
      case 'SceneItemRemoved':
      case 'SceneItemEnableStateChanged':
      case 'InputMuteStateChanged':
      case 'InputNameChanged':
      case 'InputRemoved':
        this.emit('event', { type: 'audio-scenes' });
        break;
      case 'ReplayBufferStateChanged':
        this.emit('event', { type: 'replay-state', state: outputState(data.outputState), active: !!data.outputActive });
        break;
      case 'ReplayBufferSaved':
        this.emit('event', { type: 'replay-saved', path: data.savedReplayPath || '' });
        break;
      case 'MediaInputPlaybackEnded':
        this.emit('event', { type: 'media-ended', input: data.inputName || '' });
        break;
      case 'SceneCreated':
      case 'SceneRemoved':
      case 'SceneNameChanged':
      case 'SceneListChanged':
      case 'CurrentSceneCollectionChanged':
        // Several of these arrive together (a rename is also a list change): read the scenes once they settle.
        clearTimeout(this.scenesTimer);
        this.scenesTimer = setTimeout(() => this.refreshScenes().then(() => this.emit('event', { type: 'scene' })), 250);
        break;
      default:
        break;
    }
  }
  // Program, Preview, Studio Mode, the scene list and the canvas size, read on connect and when the scene
  // collection changes; the scene events keep Program and Preview current in between.
  async refreshScenes() {
    try { this.scenes = (await this.request('GetSceneList')).scenes.map((s) => s.sceneName).reverse(); } catch { /* leave it */ }
    try { this.program = (await this.request('GetCurrentProgramScene')).currentProgramSceneName || ''; } catch { /* leave it */ }
    try { this.studioMode = !!(await this.request('GetStudioModeEnabled')).studioModeEnabled; } catch { this.studioMode = false; }
    this.preview = '';
    if (this.studioMode) { try { this.preview = (await this.request('GetCurrentPreviewScene')).currentPreviewSceneName || ''; } catch { /* leave it */ } }
    try { const v = await this.request('GetVideoSettings'); this.canvas = { w: v.baseWidth || 1920, h: v.baseHeight || 1080 }; } catch { /* assume 1080p */ }
    try { this.virtualCam = !!(await this.request('GetVirtualCamStatus')).outputActive; } catch { this.virtualCam = false; }
  }
  request(requestType, requestData = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (this.status !== 'connected' || !this.ws) return reject(new Error('OBS is not connected'));
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`OBS did not answer ${requestType}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.send({ op: 6, d: { requestType, requestId, requestData } });
    });
  }
  async afterConnect() {
    // OBS accepts WebSocket clients before it has finished loading, so the first
    // requests can time out right after OBS starts. Keep trying while connected.
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      try {
        const v = await this.request('GetVersion');
        this.version = v.obsVersion || '';
        const d = await this.request('GetRecordDirectory');
        this.recordDirectory = d.recordDirectory || '';
        const s = await this.request('GetRecordStatus');
        this.recording = !!s.outputActive;
        await this.refreshScenes();
        log(`Connected to OBS ${this.version}, recordings go to ${this.recordDirectory}`);
        this.emit('event', { type: 'ready', recording: this.recording, durationMs: s.outputDuration || 0 });
        return;
      } catch (e) {
        if (this.status !== 'connected') return;
        log(`OBS is not answering yet (attempt ${attempt}): ${e.message}`);
        await sleep(3000);
      }
    }
  }
  disconnect() {
    clearTimeout(this.reconnectTimer);
    this.gen += 1;
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } this.ws = null; }
    this.failPending(new Error('Disconnected from OBS'));
    this.recording = false;
    this.setStatus('disconnected', '');
  }
  // The calls the recorder makes of either production app (lib/vmix.js has the same ones).
  async recordStatus() {
    const s = await this.request('GetRecordStatus');
    return { active: !!s.outputActive, durationMs: s.outputDuration || 0 };
  }
  async startRecord() { await this.request('StartRecord'); }
  async stopRecord() { return (await this.request('StopRecord', {}, 30000)).outputPath || ''; }
  canSnapshot() { return true; }
  async screenshot(sourceName, width, height) {
    const shot = await this.request('GetSourceScreenshot', { sourceName, imageFormat: 'png', imageWidth: width, imageHeight: height }, 8000);
    return Buffer.from(String(shot.imageData || '').replace(/^data:image\/png;base64,/, ''), 'base64');
  }
  // A small JPEG of a scene for the live picture. Height follows the canvas so 4:3 or 21:9 canvases keep their shape.
  async liveFrame(which) {
    const sceneName = which === 'preview' ? (this.studioMode ? this.preview : '') : this.program;
    if (!sceneName) return null;
    const width = 640;
    const height = Math.max(8, Math.round((width * this.canvas.h) / (this.canvas.w || 1920) / 2) * 2);
    const shot = await this.request('GetSourceScreenshot', { sourceName: sceneName, imageFormat: 'jpg', imageWidth: width, imageHeight: height, imageCompressionQuality: 70 }, 5000);
    return { buf: Buffer.from(String(shot.imageData || '').replace(/^data:[^,]*,/, ''), 'base64'), type: 'image/jpeg' };
  }
  async listSources() {
    let inputs = [];
    let scenes = [];
    try { inputs = (await this.request('GetInputList')).inputs.map((i) => ({ name: i.inputName, kind: i.inputKind })); } catch { inputs = []; }
    try { scenes = (await this.request('GetSceneList')).scenes.map((s) => s.sceneName); } catch { scenes = []; }
    return { inputs, scenes };
  }
  // Cut Program to a scene through OBS's own transition, and wait for the transition to finish so a
  // recording started right after begins on the new scene.
  async setProgramScene(name) {
    let ms = 0;
    try { ms = Number((await this.request('GetCurrentSceneTransition')).transitionDuration) || 0; } catch { ms = 0; }
    await this.request('SetCurrentProgramScene', { sceneName: name });
    await sleep(Math.min(3000, ms) + 150);
  }
  // Studio Mode: load a scene into Preview and leave Program alone; the operator takes it live.
  async setPreviewScene(name) {
    const { studioModeEnabled } = await this.request('GetStudioModeEnabled');
    if (!studioModeEnabled) throw new Error('Studio Mode is off in OBS, so there is no Preview. Turn it on (Studio Mode button under Controls), or set scene changes to cut straight to Program in Settings');
    await this.request('SetCurrentPreviewScene', { sceneName: name });
  }
  // Preview to Program with OBS's current transition (the Transition button in Studio Mode).
  async transition() {
    const { studioModeEnabled } = await this.request('GetStudioModeEnabled');
    if (!studioModeEnabled) throw new Error('Studio Mode is off in OBS, so there is nothing in Preview to take live');
    await this.request('TriggerStudioModeTransition');
  }
}

// ---------- production software: OBS or vMix, whichever Settings picks ----------
const SWITCHERS = { obs: 'OBS', vmix: 'vMix' };
const switcherId = () => (cfg.switcher === 'vmix' ? 'vmix' : 'obs');
const obs = new ObsClient();
const vmix = new VmixClient({ getCfg: () => cfg, log });
let sw = switcherId() === 'vmix' ? vmix : obs;
const swName = () => SWITCHERS[switcherId()];
function useSwitcher() {
  const next = switcherId() === 'vmix' ? vmix : obs;
  if (next === sw) return false;
  sw.disconnect();
  sw = next;
  overlayCache = { installed: false, inScenes: [], scene: '', currentScene: '', checkedAt: null };
  replay.reset();
  sw.connect();
  log(`Production software: ${swName()}`);
  return true;
}
for (const client of [obs, vmix]) {
  client.on('status', () => broadcast());
  client.on('event', (ev) => { if (client === sw) onSwitcherEvent(ev); });
}
// ---------- OBS's WebSocket settings, read from this PC (lib/obsfind.js) ----------
// When OBS on this PC cannot be reached or turns the password down, the recorder reads the port and
// password OBS saved and uses those, so nobody has to copy them out of OBS. Checked at most every 30 s.
let obsAuto = { found: false, enabled: null, obsRunning: null, portable: false, applied: false, checkedAt: 0 };
let obsAutoBusy = false;
async function tryObsAutoConfig({ force = false } = {}) {
  if (sw !== obs || obs.status === 'connected' || obsAutoBusy) return obsAuto;
  const host = String(cfg.obs.host || '').trim().toLowerCase();
  if (host && !['127.0.0.1', 'localhost', '::1'].includes(host)) return obsAuto;
  if (!force && Date.now() - obsAuto.checkedAt < 30000) return obsAuto;
  obsAutoBusy = true;
  try {
    const f = await obsfind.findWebsocket(cfg.obs.settingsFile || '');
    if (f.file && f.file !== cfg.obs.settingsFile) { cfg.obs = { ...cfg.obs, settingsFile: f.file }; saveConfig(); }
    obsAuto = { ...obsAuto, found: !!f.file, enabled: f.enabled, obsRunning: f.obsRunning, portable: f.portable, checkedAt: Date.now() };
    if (f.file && f.enabled && (f.port !== Number(cfg.obs.port) || f.password !== String(cfg.obs.password || ''))) {
      cfg.obs = { ...cfg.obs, host: cfg.obs.host || '127.0.0.1', port: f.port, password: f.password };
      saveConfig();
      obsAuto.applied = true;
      log(`OBS: using the WebSocket settings OBS saved on this PC (port ${f.port}, ${f.password ? 'with its password' : 'no password'})`);
      obs.connect();
    }
  } catch (e) {
    log('OBS settings lookup failed:', e.message);
  } finally {
    obsAutoBusy = false;
    broadcast();
  }
  return obsAuto;
}
obs.on('status', (s) => { if (s === 'auth-failed' || s === 'disconnected') tryObsAutoConfig(); });
function onSwitcherEvent(ev) {
  if (['ready', 'scene', 'audio-scenes'].includes(ev.type)) scheduleAudioCheck();
  if (ev.type === 'ready') {
    if (ev.recording && !state.rec.active && !(testRec && testRec.running)) adoptRecording(Date.now() - (ev.durationMs || 0));
    if (!ev.recording && state.rec.active) {
      state.rec = { active: false, startedAt: null, startedByApp: false };
      persistState();
    }
    checkDisk();
    refreshOverlayCache();
    if (sw === obs) trainer.cleanupLeftovers();
    rememberRecordDirectory();
    replay.onReady().catch((e) => log('Instant replay:', e.message));
    if (sw === obs) syncPlayerCam({ force: true });
    // Points the stinger at this copy's file again (the app folder may have moved) without changing
    // which transition the operator has picked.
    if (sw === obs && cfg.stinger.enabled) syncStinger().catch(() => {});
  } else if (['replay-state', 'replay-saved', 'media-ended'].includes(ev.type)) {
    replay.onSwitcherEvent(ev);
  } else if (ev.type === 'record') {
    if (ev.state === 'started') {
      lastStopped = null;
      if (!state.rec.active && !(testRec && testRec.running)) adoptRecording(Date.now());
    }
    if (ev.state === 'stopped') {
      resolveStopped(ev.path);
      rememberRecordDirectory();
      if (state.rec.active && !stopInProgress) {
        log(`Recording was stopped from inside ${swName()}, labeling it anyway`);
        stopRecording({ externalPath: ev.path }).catch((e) => log('external stop failed:', e.message));
      }
    }
  }
  broadcast();
}
// Keep the recordings folder each app last reported, so tools work while it is closed. vMix only
// reports it while recording, so its folder is learnt from the first recording.
function rememberRecordDirectory() {
  const dir = sw.recordDirectory;
  if (!dir) return;
  if (sw === obs && cfg.lastRecordDirectory !== dir) cfg.lastRecordDirectory = dir;
  else if (sw === vmix && cfg.vmix.recordDirectory !== dir) cfg.vmix.recordDirectory = dir;
  else return;
  saveConfig();
  checkDisk();
}
function adoptRecording(startedAt) {
  state.rec = { active: true, startedAt, startedByApp: false };
  persistState();
}

let lastStopped = null;
let stoppedWaiters = [];
function resolveStopped(p) {
  lastStopped = { path: p, at: Date.now() };
  const waiters = stoppedWaiters;
  stoppedWaiters = [];
  for (const w of waiters) w(p);
}
function waitForStoppedPath(ms) {
  if (lastStopped && Date.now() - lastStopped.at < 15000) return Promise.resolve(lastStopped.path);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    stoppedWaiters.push((p) => { clearTimeout(t); resolve(p); });
  });
}

// ---------- recording lifecycle ----------
let stopInProgress = false;

async function startRecording() {
  if (sw.status !== 'connected') throw new Error(`${swName()} is not connected`);
  if (state.rec.active) throw new Error('Already recording');
  const upd = updater.status();
  if (upd && (upd.running || upd.stage === 'restarting')) throw new Error('An update is installing. Start recording once the recorder has restarted (a few seconds).');
  const status = await sw.recordStatus();
  lastStopped = null;
  if (status.active) {
    adoptRecording(Date.now() - status.durationMs);
    broadcast();
    return;
  }
  // Gameplay on Program before the recording starts, so the VOD opens on the set.
  await autoCut('gameplay');
  await sw.startRecord();
  state.rec = { active: true, startedAt: Date.now(), startedByApp: true };
  persistState();
  broadcast();
  log('Recording started');
}

async function stopRecording({ externalPath = null } = {}) {
  if (!state.rec.active) throw new Error('Not recording');
  if (stopInProgress) throw new Error('Already stopping');
  stopInProgress = true;
  try {
    const label = buildLabel(state.current);
    const entry = {
      id: crypto.randomUUID(), ts: nowIso(), date: localDate(), time: localTime(),
      game: currentGame().short || '', gameId: currentGame().id,
      event: eventDisplayName(), round: state.current.round || '', set: state.current.setLetter || '', setId: state.current.setId || '',
      p1: state.current.p1 || '', p2: state.current.p2 || '',
      chars1: [...(state.current.chars1 || [])], chars2: [...(state.current.chars2 || [])],
      costume1: state.current.costume1 ?? -1, costume2: state.current.costume2 ?? -1,
      score1: state.current.score1 || 0, score2: state.current.score2 || 0,
      wins1: state.current.wins1 || 0, wins2: state.current.wins2 || 0, bestOf: state.current.bestOf || 1,
      stages: isTeamGame(state.current.game) ? (state.current.maps || []).map((m) => m.map).filter(Boolean) : (state.current.stages || []).map((g) => g.stage).filter(Boolean),
      title: label.title, filenameBase: label.filenameBase,
      sourcePath: externalPath || '', path: '', filename: '',
      durationSec: Math.max(0, Math.round((Date.now() - (state.rec.startedAt || Date.now())) / 1000)),
      status: 'saving', error: '',
    };
    if (!externalPath) {
      try {
        entry.sourcePath = await sw.stopRecord();
      } catch (e) {
        if (/not active|not recording/i.test(e.message)) {
          state.rec = { active: false, startedAt: null, startedByApp: false };
          persistState();
          broadcast();
          throw new Error(`${swName()} says it was not recording, nothing to save`);
        }
        throw e;
      }
    }
    state.rec = { active: false, startedAt: null, startedByApp: false };
    state.log.unshift(entry);
    if (state.log.length > 1000) state.log.length = 1000;
    addRecentPlayer(entry.p1);
    addRecentPlayer(entry.p2);
    if (entry.setId && !state.recordedSetIds.includes(entry.setId)) state.recordedSetIds.push(entry.setId);
    // The next set keeps the format (Bo1/Bo3/Bo5), as it does after a clear.
    state.current = { ...emptyCurrent(), bestOf: state.current.bestOf || 1 };
    detector.resetLocks();
    persistState();
    broadcast();
    log(`Recording stopped → "${entry.title}"`);
    // The recording has stopped, so the between-sets screen can go up. Not when the set was stopped from
    // inside OBS or vMix: the operator is driving it there.
    if (!externalPath) autoCut('after');
    finalizeEntry(entry);
    return entry;
  } finally {
    stopInProgress = false;
  }
}

function notReportedMessage(what) {
  // Older vMix versions do not name the file they are writing; the newest video in the recordings folder stands in.
  return sw === vmix
    ? `vMix did not report where it saved ${what}. Type its recording folder (vMix Settings, Recording) into Settings, vMix, and press Retry`
    : `OBS did not report where it saved ${what}`;
}

// ---------- test recording (setup check): record a few seconds, verify the file, remove it ----------
let testRec = null;
async function testRecording(seconds) {
  const name = swName();
  if (sw.status !== 'connected') throw new Error(`${name} is not connected`);
  if (state.rec.active || stopInProgress) throw new Error('A real recording is in progress');
  if (testRec && testRec.running) throw new Error('A test is already running');
  const status = await sw.recordStatus();
  if (status.active) throw new Error(`${name} is already recording`);
  const secs = Math.min(15, Math.max(3, Number(seconds) || 5));
  testRec = { running: true, startedAt: Date.now(), seconds: secs };
  broadcast();
  try {
    await sw.startRecord();
    await sleep(secs * 1000);
    const src = (await sw.stopRecord()) || (await waitForStoppedPath(10000)) || '';
    if (!src) throw new Error(notReportedMessage('the test file'));
    await waitUntil(() => !sw.recording, 8000);
    await waitForStableFile(src, 20000);
    // With "Automatically remux to mp4" on, OBS writes a sibling right after stopping; let it finish before cleaning up.
    let sibling = null;
    for (let i = 0; i < 3 && !sibling; i += 1) { sibling = remuxedSibling(src); if (!sibling) await sleep(1000); }
    const files = [src];
    if (sibling) { await waitForStableFile(sibling, 60000); files.push(sibling); }
    let bytes = 0;
    for (const f of files) { try { bytes = Math.max(bytes, fs.statSync(f).size); } catch { /* missing */ } }
    if (!bytes) throw new Error(`${name} reported ${src} but the file is empty or missing`);
    for (const f of files) { try { fs.unlinkSync(f); } catch { /* leave it */ } }
    const result = { ok: true, seconds: secs, bytes, dir: path.dirname(src), removed: files.map((f) => path.basename(f)), at: nowIso() };
    testRec = { running: false, ...result };
    log(`Test recording OK: ${(bytes / 1048576).toFixed(1)} MB written to ${result.dir}, test file removed`);
    return result;
  } catch (e) {
    testRec = { running: false, ok: false, error: e.message, at: nowIso() };
    log('Test recording failed:', e.message);
    throw e;
  } finally { broadcast(); }
}

async function finalizeEntry(entry) {
  entry.status = 'saving';
  entry.error = '';
  broadcast();
  try {
    if (!entry.sourcePath) entry.sourcePath = (await waitForStoppedPath(10000)) || '';
    if (!entry.sourcePath && sw === vmix) entry.sourcePath = await vmix.findRecording(Date.parse(entry.ts) - entry.durationSec * 1000);
    if (!entry.sourcePath) throw new Error(notReportedMessage('the recording'));
    await waitUntil(() => !sw.recording, 8000);
    const finalPath = await moveRecording(entry.sourcePath, entry);
    entry.path = finalPath;
    entry.filename = path.basename(finalPath);
    entry.status = 'saved';
    await appendCsv(path.dirname(finalPath), entry);
    log(`Saved ${entry.filename}`);
  } catch (e) {
    entry.status = 'error';
    entry.error = String(e.message || e);
    log(`Could not finalize "${entry.title}": ${entry.error}`);
  }
  persistState();
  broadcast();
}

function targetDirFor(sourcePath) {
  const base = path.dirname(sourcePath);
  if (!cfg.naming.eventSubfolder) return base;
  return path.join(base, sanitizeFilename(eventDisplayName()) || 'Recordings');
}
function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  let n = 2;
  while (fs.existsSync(candidate)) candidate = path.join(dir, `${base} -${n++}${ext}`);
  return candidate;
}
// OBS reports paths with forward slashes (D:/Videos/x.mp4) and path.join writes backslashes, so both sides
// are normalized before comparing; otherwise a Hybrid MP4 recording looks like its own remuxed copy.
function remuxedSibling(src) {
  const own = path.normalize(src);
  const base = path.basename(own, path.extname(own));
  const dir = path.dirname(own);
  for (const ext of ['.mp4', '.mov', '.mkv']) {
    const candidate = path.join(dir, base + ext);
    if (candidate.toLowerCase() !== own.toLowerCase() && fs.existsSync(candidate)) return candidate;
  }
  return null;
}
async function waitForStableFile(file, maxMs) {
  const end = Date.now() + maxMs;
  let last = -1;
  let stable = 0;
  while (Date.now() < end) {
    let size = -1;
    try { size = fs.statSync(file).size; } catch { /* not there yet */ }
    if (size >= 0 && size === last) { stable += 1; if (stable >= 3) return true; } else stable = 0;
    last = size;
    await sleep(1000);
  }
  return false;
}
async function moveRecording(sourcePath, entry) {
  const dir = targetDirFor(sourcePath);
  await fsp.mkdir(dir, { recursive: true });
  let src = sourcePath;
  // With "Automatically remux to mp4" on, OBS starts writing an .mp4 next to the .mkv right after stopping.
  await sleep(1500);
  const sibling = remuxedSibling(sourcePath);
  if (sibling) {
    log(`OBS is remuxing to ${path.basename(sibling)}, waiting for it to finish`);
    await waitForStableFile(sibling, 10 * 60 * 1000);
    src = sibling;
  }
  const deadline = Date.now() + 120000;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (!fs.existsSync(src)) {
      const alt = remuxedSibling(src);
      if (alt) { src = alt; continue; }
      lastErr = new Error(`file not found: ${src}`);
      await sleep(1000);
      continue;
    }
    const target = uniquePath(dir, entry.filenameBase, path.extname(src));
    try {
      await fsp.rename(src, target);
      return target;
    } catch (e) {
      lastErr = e;
      if (e.code === 'EXDEV') {
        await fsp.copyFile(src, target);
        await fsp.unlink(src);
        return target;
      }
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(e.code)) throw e;
    }
    await sleep(1000);
  }
  const why = (lastErr && (lastErr.code || lastErr.message)) || 'unknown';
  throw new Error(`Gave up renaming ${path.basename(src)} (${why}). The file is still in ${path.dirname(src)}.`);
}

const CSV_HEADER = ['Player 1', 'Character(s)', 'Player 2', 'Character(s)', 'Round', 'Set', 'Date', 'Time', 'Duration', 'Title', 'Filename', 'Event', 'P1 Costume', 'P2 Costume', 'Game', 'Score', 'Games', 'Stages'];
function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function fmtDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
async function appendCsv(dir, entry) {
  const file = path.join(dir, 'recordings.csv');
  const row = [
    entry.p1, entry.chars1.join(', '), entry.p2, entry.chars2.join(', '), entry.round, entry.set,
    entry.date, entry.time.replace(/^(\d\d)(\d\d)$/, '$1:$2'), fmtDuration(entry.durationSec),
    entry.title, entry.filename, entry.event,
    entry.costume1 >= 0 ? entry.costume1 + 1 : '', entry.costume2 >= 0 ? entry.costume2 + 1 : '',
    entry.game || '',
    `${entry.score1 || 0}-${entry.score2 || 0}`,
    (entry.bestOf || 1) > 1 ? `${entry.wins1 || 0}-${entry.wins2 || 0} (Bo${entry.bestOf})` : '',
    (entry.stages || []).join(', '),
  ].map(csvCell).join(',');
  const fresh = !fs.existsSync(file);
  if (!fresh) await upgradeCsvHeader(file);
  // BOM so Excel opens the file as UTF-8 (Pokémon, accented tags).
  const bom = String.fromCharCode(0xfeff);
  await fsp.appendFile(file, `${fresh ? `${bom}${CSV_HEADER.join(',')}\r\n` : ''}${row}\r\n`);
}

// A CSV started before a column was added keeps its old header; bring it up to date so every row lines up.
async function upgradeCsvHeader(file) {
  try {
    const text = await fsp.readFile(file, 'utf8');
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const header = CSV_HEADER.join(',');
    if (lines[0] === header) return;
    const oldCount = lines[0].split(',').length;
    const body = lines.slice(1).filter((l) => l.length).map((l) => {
      const cells = l.split(',').length;
      return cells === oldCount && cells < CSV_HEADER.length ? l + ','.repeat(CSV_HEADER.length - cells) : l;
    });
    await fsp.writeFile(file, `${String.fromCharCode(0xfeff)}${header}\r\n${body.join('\r\n')}\r\n`);
    log(`recordings.csv header updated to ${CSV_HEADER.length} columns`);
  } catch (e) { log('Could not update the CSV header:', e.message); }
}

// ---------- current match ----------
function patchCurrent(body) {
  const b = body || {};
  for (const k of ['setId', 'setLetter', 'round', 'p1', 'p2', 'source']) {
    if (typeof b[k] === 'string') state.current[k] = b[k].slice(0, 120);
  }
  for (const side of [1, 2]) {
    if (b[`wins${side}`] !== undefined) setWins(side, b[`wins${side}`]);
    if (b[`score${side}`] !== undefined) setScore(side, b[`score${side}`]);
  }
  if (b.bestOf !== undefined && BEST_OF.includes(Number(b.bestOf))) state.current.bestOf = Number(b.bestOf);
  if (typeof b.game === 'string' && GAMES[b.game] && stationGames().includes(b.game)) {
    state.current.game = b.game;
    if (cfg.game !== b.game) { cfg.game = b.game; saveConfig(); }
    if (!gameProfile(b.game).characters) { state.current.chars1 = []; state.current.chars2 = []; state.current.auto1 = []; state.current.auto2 = []; }
  }
  for (const k of ['chars1', 'chars2']) {
    if (Array.isArray(b[k])) state.current[k] = b[k].filter((x) => typeof x === 'string').map((x) => x.slice(0, 40)).slice(0, 8);
  }
  for (const n of [1, 2]) state.current[`auto${n}`] = (state.current[`auto${n}`] || []).filter((c) => state.current[`chars${n}`].includes(c));
  persistState();
  broadcast();
}
function pickName(set, n) {
  return (cfg.naming.stripPrefixes ? set[`p${n}Tag`] : set[`p${n}Full`]) || '';
}
// Two brackets of the same game in one night (Tuesday Takedown runs Ultimate Singles plus a Redemption
// bracket) would otherwise produce identical titles, so sets from the smaller one carry its event name.
function roundForSet(s) {
  const round = s.multiPool && s.pool ? `Pool ${s.pool} ${s.roundLabel || s.round || ''}`.trim() : (s.round || '');
  const sameGame = (bracket.events || []).filter((e) => e.game === s.game);
  if (sameGame.length < 2 || !s.eventName) return round;
  const main = sameGame.reduce((a, b) => ((b.setCount || 0) > (a.setCount || 0) ? b : a));
  return s.eventSlug === main.slug ? round : `${s.eventName} ${round}`.trim();
}
function selectSet(s) {
  const same = state.current.setId === s.id;
  state.current = {
    setId: s.id,
    setLetter: s.multiPool && s.pool ? `${s.pool}-${s.letter || ''}` : (s.letter || ''),
    round: roundForSet(s),
    p1: pickName(s, 1), p2: pickName(s, 2),
    chars1: same ? state.current.chars1 : [], chars2: same ? state.current.chars2 : [],
    stages: same ? state.current.stages || [] : [],
    maps: same ? state.current.maps || [] : [],
    auto1: same ? state.current.auto1 || [] : [], auto2: same ? state.current.auto2 || [] : [],
    score1: same ? state.current.score1 || 0 : 0, score2: same ? state.current.score2 || 0 : 0,
    wins1: same ? state.current.wins1 || 0 : 0, wins2: same ? state.current.wins2 || 0 : 0,
    bestOf: state.current.bestOf || 1,
    source: 'startgg', game: s.game || cfg.game || 'ssbu', eventName: s.eventName || '',
  };
  detector.resetLocks();
  persistState();
  broadcast();
}

// ---------- start.gg ----------
function parseEventSlug(input) {
  const m = String(input || '').match(/tournament\/([^/\s?#]+)\/event\/([^/\s?#]+)/i);
  return m ? `tournament/${m[1]}/event/${m[2]}` : '';
}
const SETS_QUERY = `query EventSets($slug: String!, $page: Int!, $perPage: Int!) {
  event(slug: $slug) {
    id
    name
    tournament { name }
    videogame { id name }
    sets(page: $page, perPage: $perPage, sortType: STANDARD) {
      pageInfo { total totalPages }
      nodes {
        id
        identifier
        round
        fullRoundText
        state
        winnerId
        startedAt
        completedAt
        phaseGroup { displayIdentifier phase { id name } }
        slots { entrant { id name participants { gamerTag prefix } } }
      }
    }
  }
}`;

const TOURNAMENT_QUERY = `query TournamentEvents($slug: String!) {
  tournament(slug: $slug) {
    id
    name
    events { id name slug numEntrants videogame { id name } teamRosterSize { minPlayers maxPlayers } }
  }
}`;
function parseTournamentSlug(input) {
  const m = String(input || '').match(/tournament\/([^/\s?#]+)/i);
  return m ? m[1] : '';
}
const TOURNAMENT_IMAGES_QUERY = `query TournamentImages($slug: String!) {
  tournament(slug: $slug) { name images { type url width height } }
}`;
// The tournament's profile picture on start.gg is the series logo (Tuesday Takedown's belt, 3000x3000
// with transparency). Save it as the current theme's logo. Tried once on its own after the first sync.
let autoLogoTried = false;
async function fetchStartggLogo(id = themeId()) {
  if (!cfg.startgg.token) throw new Error('Add the start.gg API token in Settings first');
  const slug = parseTournamentSlug(eventSlugs()[0] || '');
  if (!slug) throw new Error('Add a start.gg event URL in Settings first');
  const data = await gql(TOURNAMENT_IMAGES_QUERY, { slug });
  const t = data && data.tournament;
  const images = (t && t.images) || [];
  const pick = images.find((i) => i.type === 'profile') || images.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  if (!pick || !pick.url) throw new Error(`${(t && t.name) || slug} has no logo on start.gg`);
  let res;
  try { res = await fetch(pick.url, { signal: AbortSignal.timeout(30000) }); } catch { throw new Error('Could not download the logo from start.gg'); }
  if (!res.ok) throw new Error(`start.gg answered HTTP ${res.status} for the logo`);
  saveLogo(Buffer.from(await res.arrayBuffer()), res.headers.get('content-type'), id);
  return { tournament: t.name, url: pick.url, width: pick.width, height: pick.height };
}
// Add every event of a tournament the station knows how to record: Ultimate singles (no doubles,
// crews or squad strike), Street Fighter 6, Tekken 8, Marvel Tokon and Rivals of Aether II. Reports what was added and
// what was skipped.
async function importTournament(url) {
  const slug = parseTournamentSlug(url);
  if (!slug) throw new Error('That is not a start.gg tournament URL');
  if (!cfg.startgg.token) throw new Error('Add the start.gg API token first');
  const data = await gql(TOURNAMENT_QUERY, { slug });
  const t = data && data.tournament;
  if (!t) throw new Error(`Tournament not found: ${slug}`);
  const added = [];
  const skipped = [];
  // A bare link to this tournament (no /event/ part) has nothing to sync, so its events take its place.
  const urls = (cfg.startgg.eventUrls || []).filter((u) => parseEventSlug(u) || parseTournamentSlug(u) !== slug);
  const droppedBare = urls.length !== (cfg.startgg.eventUrls || []).length;
  for (const ev of t.events || []) {
    const game = gameForVideogame(ev.videogame && ev.videogame.id, ev.videogame && ev.videogame.name);
    const teams = !!(ev.teamRosterSize && (ev.teamRosterSize.maxPlayers || 0) > 1);
    const nonSingles = teams || /doubles|dubs|\b[23]v[23]\b|crew|squad|\bteams?\b/i.test(ev.name || '');
    const label = `${ev.name} (${(ev.videogame && ev.videogame.name) || 'unknown game'}${ev.numEntrants ? `, ${ev.numEntrants} entrants` : ''})`;
    if (game === 'other') { skipped.push(`${label}: game not set up in the recorder`); continue; }
    if (!stationGames().includes(game)) { skipped.push(`${label}: Smash-only mode is on`); continue; }
    if (nonSingles) { skipped.push(`${label}: not a singles bracket`); continue; }
    const eventUrl = `https://www.start.gg/${ev.slug}`;
    if (urls.some((u) => parseEventSlug(u) === parseEventSlug(eventUrl))) { skipped.push(`${label}: already added`); continue; }
    urls.push(eventUrl);
    added.push(label);
  }
  if (added.length || droppedBare) updateConfig({ startgg: { eventUrls: urls } });
  return { tournament: t.name, added, skipped, eventUrls: urls };
}

async function gql(query, variables, token = cfg.startgg.token) {
  let res;
  try {
    res = await fetch(cfg.startgg.apiUrl || STARTGG_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw Object.assign(new Error('No connection to start.gg'), { kind: 'network' });
  }
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('start.gg rejected the API token'), { kind: 'auth' });
  // A token start.gg does not know comes back as HTTP 400 with "Invalid authentication token".
  if (res.status === 400) {
    const text = await res.text().catch(() => '');
    if (/authentication token/i.test(text)) throw Object.assign(new Error('start.gg rejected the API token'), { kind: 'auth' });
    throw Object.assign(new Error(`start.gg answered HTTP 400${text ? `: ${text.slice(0, 120)}` : ''}`), { kind: 'gql' });
  }
  if (res.status === 429) throw Object.assign(new Error('start.gg rate limit hit, will retry'), { kind: 'network' });
  if (!res.ok) throw Object.assign(new Error(`start.gg answered HTTP ${res.status}`), { kind: 'network' });
  const body = await res.json();
  if (body.errors && body.errors.length) {
    throw Object.assign(new Error(body.errors.map((e) => e.message).join('; ')), { kind: 'gql' });
  }
  return body.data;
}
function normalizeRoundText(text) {
  return String(text || '')
    .replace(/Grand Final Reset/i, 'Grand Finals Reset')
    .replace(/Quarter-?Finals?/i, 'Quarters')
    .replace(/Semi-?Finals?/i, 'Semis')
    .replace(/\bFinal\b/i, 'Finals')
    .trim();
}
function mapState(s) {
  switch (s) {
    case 3: return 'completed';
    case 2: return 'in_progress';
    case 6: return 'called';
    default: return 'pending';
  }
}
function entrantNames(e) {
  if (!e) return { tag: '', full: '' };
  const full = String(e.name || '').replace(/\s*\/\s*/g, ' & ').trim();
  const tags = (e.participants || []).map((p) => String(p.gamerTag || '').trim()).filter(Boolean);
  // Crews (3+ players) are titled by the crew name; singles and doubles keep the player tags.
  if (tags.length >= 3 && full) return { tag: full.replace(/^.*\|\s*/, ''), full };
  return { tag: tags.length ? tags.join(' & ') : full.replace(/^.*\|\s*/, ''), full };
}
function mapSet(n, phaseOrder) {
  const phase = (n.phaseGroup && n.phaseGroup.phase) || {};
  const phaseId = String(phase.id || '');
  if (!phaseOrder.has(phaseId)) phaseOrder.set(phaseId, phaseOrder.size);
  const phaseName = phase.name || '';
  const isPools = /pool/i.test(phaseName);
  const slots = n.slots || [];
  const e1 = entrantNames(slots[0] && slots[0].entrant);
  const e2 = entrantNames(slots[1] && slots[1].entrant);
  const roundLabel = normalizeRoundText(n.fullRoundText);
  return {
    id: String(n.id), letter: n.identifier || '', roundNum: n.round || 0,
    roundLabel, round: isPools ? 'Pools' : roundLabel,
    phase: phaseName, phaseIdx: phaseOrder.get(phaseId), isPools,
    pool: (n.phaseGroup && n.phaseGroup.displayIdentifier) || '',
    state: mapState(n.state),
    p1Tag: e1.tag, p1Full: e1.full, p2Tag: e2.tag, p2Full: e2.full,
    p1Id: slots[0] && slots[0].entrant ? String(slots[0].entrant.id) : '',
    p2Id: slots[1] && slots[1].entrant ? String(slots[1].entrant.id) : '',
    winnerId: n.winnerId ? String(n.winnerId) : '',
    startedAt: n.startedAt || null, completedAt: n.completedAt || null,
  };
}

const eventSlugs = () => [...new Set((cfg.startgg.eventUrls || []).map(parseEventSlug).filter(Boolean))];

async function fetchEvent(slug, phaseOrder) {
  const sets = [];
  let page = 1;
  let totalPages = 1;
  let meta = null;
  do {
    const data = await gql(SETS_QUERY, { slug, page, perPage: 40 });
    const ev = data && data.event;
    if (!ev) throw Object.assign(new Error(`Event not found: ${slug}`), { kind: 'gql' });
    if (!meta) {
      const videogameId = ev.videogame ? Number(ev.videogame.id) : 0;
      meta = {
        slug, eventName: ev.name || '', tournamentName: (ev.tournament && ev.tournament.name) || '',
        videogameId, videogameName: (ev.videogame && ev.videogame.name) || '', game: gameForVideogame(videogameId, ev.videogame && ev.videogame.name),
      };
    }
    totalPages = (ev.sets && ev.sets.pageInfo && ev.sets.pageInfo.totalPages) || 1;
    for (const node of (ev.sets && ev.sets.nodes) || []) sets.push({ ...mapSet(node, phaseOrder), eventSlug: slug, eventName: meta.eventName, game: meta.game });
    page += 1;
  } while (page <= totalPages && page <= 40);
  // Phases that run several pools (San Japan: "Bracket" with pools A1, A2, ...) repeat the set letters
  // per pool, so flag them and let the UI and file names carry the pool along.
  const poolsByPhase = new Map();
  for (const s of sets) {
    if (!poolsByPhase.has(s.phaseIdx)) poolsByPhase.set(s.phaseIdx, new Set());
    if (s.pool) poolsByPhase.get(s.phaseIdx).add(s.pool);
  }
  for (const s of sets) s.multiPool = (poolsByPhase.get(s.phaseIdx) || new Set()).size > 1;
  return { ...meta, setCount: sets.length, sets };
}

async function syncStartgg() {
  const slugs = eventSlugs();
  if (!cfg.startgg.token || !slugs.length) {
    if (sg.status !== 'off') { sg.status = 'off'; sg.lastError = ''; broadcast(); }
    return;
  }
  if (sg.syncing) return;
  sg.syncing = true;
  broadcast();
  try {
    // Several brackets can run on one station in a night (Ultimate, SF6, Tekken). Each start.gg
    // event is fetched in turn and its sets are tagged with the event and the game they belong to.
    const phaseOrder = new Map();
    const events = [];
    const sets = [];
    const failures = [];
    for (const slug of slugs) {
      try {
        const ev = await fetchEvent(slug, phaseOrder);
        if (!stationGames().includes(ev.game)) { failures.push(`${ev.eventName} (${ev.videogameName}) skipped, Smash-only mode is on`); continue; }
        events.push({ slug: ev.slug, eventName: ev.eventName, tournamentName: ev.tournamentName, videogameId: ev.videogameId, videogameName: ev.videogameName, game: ev.game, setCount: ev.setCount });
        sets.push(...ev.sets);
      } catch (e) {
        if (e.kind === 'gql') failures.push(e.message); else throw e;
      }
    }
    if (!events.length) throw Object.assign(new Error(failures.join('; ') || 'No events could be loaded'), { kind: 'gql' });

    const previous = new Map(bracket.sets.map((s) => [s.id, s]));
    bracket = {
      slug: events[0].slug, eventName: events.map((e) => e.eventName).join(' + '), tournamentName: events[0].tournamentName,
      events, sets, updatedAt: nowIso(),
    };
    writeJson(BRACKET_PATH, bracket);

    // If the selected set was TBD when picked, fill the names in as they appear on start.gg.
    if (state.current.source === 'startgg' && state.current.setId) {
      const fresh = sets.find((s) => s.id === state.current.setId);
      const old = previous.get(state.current.setId);
      if (fresh && old) {
        for (const n of [1, 2]) {
          const key = `p${n}`;
          if (!state.current[key] || state.current[key] === pickName(old, n)) state.current[key] = pickName(fresh, n);
        }
        if (!state.current.round || state.current.round === roundForSet(old)) state.current.round = roundForSet(fresh);
        persistState();
      }
    }
    sg.status = 'live';
    sg.lastSync = nowIso();
    sg.lastError = failures.length ? `Some events failed: ${failures.join('; ')}` : '';
    broadcastBracket();
    if (themeId() === 'tt' && !logoFile() && !autoLogoTried) {
      autoLogoTried = true;
      fetchStartggLogo().catch((e) => log(`Branding: no logo from start.gg (${e.message})`));
    }
  } catch (e) {
    sg.lastError = e.message;
    sg.status = e.kind === 'auth' || e.kind === 'gql' ? 'error' : 'offline';
    log(`start.gg sync failed: ${e.message}`);
    if (e.kind === 'auth') recoverToken();
  } finally {
    sg.syncing = false;
    broadcast();
  }
}
// start.gg turned the token down. Another copy on this PC may have saved a newer one since this copy
// started, or this copy's own older token (spareToken) may still work: try those before anyone has to
// paste again. At most once a minute.
let recoverAt = 0;
async function recoverToken() {
  if (Date.now() - recoverAt < 60000) return;
  recoverAt = Date.now();
  const pc = pctoken.read();
  const tries = [...new Set([pc && pc.token, spareToken])].filter((t) => t && t !== cfg.startgg.token);
  for (const t of tries) {
    try { await gql('query { currentUser { id } }', {}, t); } catch { continue; }
    cfg.startgg.token = t;
    if (pc && pc.token === t) { tokenOnPc = true; tokenSavedAt = pc.savedAt; } else rememberToken(t, null);
    spareToken = '';
    saveConfig();
    log(`start.gg: switched to ${pc && pc.token === t ? 'the newer token saved on this PC' : "this copy's earlier token"}, which start.gg accepts`);
    syncStartgg();
    return;
  }
}
let pollTimer = null;
function schedulePoll() {
  clearInterval(pollTimer);
  const secs = Math.max(15, Number(cfg.startgg.pollSeconds) || 45);
  pollTimer = setInterval(() => syncStartgg(), secs * 1000);
}

// ---------- disk ----------
async function checkDisk() {
  const dir = recordDirectory();
  const p = dir && fs.existsSync(dir) ? dir : os.homedir();
  try {
    const s = await fsp.statfs(p);
    disk.freeBytes = Number(s.bavail) * Number(s.bsize);
    disk.path = p;
    disk.low = disk.freeBytes < LOW_DISK_BYTES;
    disk.checkedAt = nowIso();
  } catch {
    disk.freeBytes = null;
  }
  broadcast();
}

// ---------- config ----------
function publicConfig() {
  return {
    ...cfg,
    obs: { ...cfg.obs, password: '', hasPassword: !!cfg.obs.password },
    vmix: { ...cfg.vmix, password: '', hasPassword: !!cfg.vmix.password },
    startgg: {
      ...cfg.startgg, token: '', hasToken: !!cfg.startgg.token,
      // Saved for every copy on this PC (lib/pctoken.js), and when it was pasted (null if copied from an older config).
      tokenOnPc: tokenOnPc && !!cfg.startgg.token, tokenSavedAt: tokenOnPc ? tokenSavedAt : null,
      eventSlug: eventSlugs()[0] || '', eventSlugs: eventSlugs(),
    },
    gameList: stationGames().map(gameSummary),
    // Every game, for the title-suffix fields in Settings (hidden ones keep their values in Smash-only mode).
    gameListAll: Object.keys(GAMES).map(gameSummary),
  };
}
function gameSummary(id) {
  const g = gameProfile(id);
  return { id, name: g.name, short: g.short, suffix: g.suffix, characters: !!g.characters, team: !!g.team };
}
function updateConfig(body) {
  const incoming = body && typeof body === 'object' ? body : {};
  if (incoming.startgg && incoming.startgg.token) incoming.startgg.token = String(incoming.startgg.token).trim();
  if (incoming.startgg && !incoming.startgg.token) delete incoming.startgg.token;
  const tokenPasted = !!(incoming.startgg && incoming.startgg.token && (incoming.startgg.token !== cfg.startgg.token || !tokenOnPc));
  if (incoming.obs && !incoming.obs.password) delete incoming.obs.password;
  if (incoming.vmix && !incoming.vmix.password) delete incoming.vmix.password;
  if (incoming.startgg && typeof incoming.startgg.eventUrls === 'string') {
    incoming.startgg.eventUrls = incoming.startgg.eventUrls.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
  }
  if (incoming.startgg && Array.isArray(incoming.startgg.eventUrls)) incoming.startgg.eventUrl = incoming.startgg.eventUrls[0] || '';
  const next = mergeConfig(cfg, incoming);
  next.port = Number(next.port) || 8420;
  next.obs.port = Number(next.obs.port) || 4455;
  next.switcher = next.switcher === 'vmix' ? 'vmix' : 'obs';
  if (next.switcher !== switcherId() && (state.rec.active || stopInProgress || (testRec && testRec.running))) {
    throw new Error(`Stop the recording in ${swName()} before switching the production software.`);
  }
  next.vmix = {
    host: String(next.vmix.host || '').trim() || '127.0.0.1', port: Number(next.vmix.port) || 8088,
    user: String(next.vmix.user || '').trim(), password: String(next.vmix.password || ''),
    overlayChannel: Math.min(4, Math.max(0, Math.round(Number(next.vmix.overlayChannel) || 0))),
    recordDirectory: String(next.vmix.recordDirectory || '').trim(),
  };
  next.startgg.pollSeconds = Math.max(15, Number(next.startgg.pollSeconds) || 45);
  // A start.gg link pasted as the event name belongs in start.gg live sync: move it there and leave the
  // name blank, so titles use the tournament's own name. Any other link is refused.
  const nameLink = String((next.event && next.event.name) || '').trim();
  if (looksLikeUrl(nameLink)) {
    const tournament = parseTournamentSlug(nameLink);
    if (!tournament) throw new Error('The event name is a link. Type the name of the event, or leave it blank to use the name from start.gg.');
    const eventSlug = parseEventSlug(nameLink);
    const urls = [...(next.startgg.eventUrls || [])];
    const known = eventSlug ? urls.some((u) => parseEventSlug(u) === eventSlug) : urls.some((u) => parseTournamentSlug(u) === tournament);
    if (!known) urls.push(`https://www.start.gg/${eventSlug || `tournament/${tournament}`}`);
    next.startgg.eventUrls = urls;
    next.startgg.eventUrl = urls[0] || '';
    next.event.name = '';
    log(`Settings: the event name was a start.gg link, ${known ? 'already in' : 'moved to'} start.gg live sync`);
  }
  // Only a PIN sent with this save is cleaned and checked, so an odd one saved by an older version
  // does not block unrelated saves; Settings always sends it, and asks for a proper one there.
  const pinSent = !!(incoming.network && incoming.network.pin !== undefined);
  const pin = String((next.network && next.network.pin) || '');
  next.network = { lan: !!(next.network && next.network.lan), pin: pinSent ? pin.replace(/\D/g, '') : pin };
  if (pinSent && next.network.pin && (next.network.pin.length < 4 || next.network.pin.length > 8)) {
    throw new Error('The network PIN must be 4 to 8 digits. Leave it blank to have one made for you.');
  }
  if (next.network.lan && !next.network.pin) next.network.pin = String(crypto.randomInt(100000, 1000000));
  const lanChanged = !!next.network.lan !== !!(cfg.network && cfg.network.lan);
  next.detect.samplesMaxMb = Math.max(0, Math.round(Number(next.detect.samplesMaxMb) || 0));
  next.detect.stages = next.detect.stages !== false;
  next.overlay = cleanOverlay(next.overlay, cfg.overlay.wins);
  next.setup = { dismissed: !!(next.setup && next.setup.dismissed) };
  const mmIn = (next.branding && next.branding.mm) || {};
  next.branding = {
    theme: THEMES[next.branding && next.branding.theme] ? next.branding.theme : 'tec',
    label: String((next.branding && next.branding.label) || '').trim().slice(0, 40),
    mm: {
      mode: mmIn.mode === 'event' ? 'event' : 'promo',
      ticker: splitLines(mmIn.ticker).map((l) => l.slice(0, 120)).slice(0, 12).join('\n'),
      corners: mmIn.corners !== false,
    },
    motion: !(next.branding && next.branding.motion === false),
    conf: (() => {
      const c = { ...((cfg.branding && cfg.branding.conf) || {}), ...((next.branding && next.branding.conf) || {}) };
      return {
        title: String(c.title || '').trim().slice(0, 40) || 'Fall Finals',
        game: String(c.game ?? '').trim().slice(0, 60),
        promo: c.promo !== false,
        season: String(c.season ?? 'Fall Mini-Season').trim().slice(0, 40),
        venue: String(c.venue ?? '').trim().slice(0, 60),
      };
    })(),
    host: (() => {
      const h = { ...((cfg.branding && cfg.branding.host) || {}), ...((next.branding && next.branding.host) || {}) };
      return {
        name: String(h.name ?? '').trim().slice(0, 40),
        sub: String(h.sub ?? '').trim().slice(0, 40),
        title: String(h.title ?? '').trim().slice(0, 48),
        venue: String(h.venue ?? '').trim().slice(0, 60),
        game: String(h.game ?? '').trim().slice(0, 60),
        color: hexColor(h.color, '#003C57'),
        ink: hexColor(h.ink, '#292929'),
        promo: h.promo !== false,
        ticker: splitLines(h.ticker).map((l) => l.slice(0, 120)).slice(0, 12).join('\n'),
      };
    })(),
    col: (() => {
      const c = { ...((cfg.branding && cfg.branding.col) || {}), ...((next.branding && next.branding.col) || {}) };
      return {
        title: String(c.title || '').trim().slice(0, 40) || 'Fall Split',
        game: String(c.game ?? '').trim().slice(0, 60),
        promo: c.promo !== false,
      };
    })(),
  };
  const cr = next.crews || {};
  next.crews = {
    enabled: !!cr.enabled,
    stocks: Math.max(1, Math.min(99, Math.round(Number(cr.stocks) || 12))),
    list: splitLines(cr.list).map((l) => l.slice(0, 60)).slice(0, 32).join('\n'),
  };
  // Turning crew battles on (or changing the stock count) with no crews typed yet resets the empty set's
  // score to the full stock count, so the first crew battle does not start at 0-0.
  const crewsChanged = next.crews.enabled !== crewsOn() || next.crews.stocks !== crewStocks();
  next.smashOnly = !!next.smashOnly;
  const sc = next.scenes || {};
  next.scenes = { autoSwitch: !!sc.autoSwitch, gameplay: String(sc.gameplay || '').trim(), after: String(sc.after || '').trim(), to: sc.to === 'program' ? 'program' : 'preview' };
  next.mode = next.mode === 'broadcast' ? 'broadcast' : 'record';
  const rp = next.replay || {};
  next.replay = {
    enabled: rp.enabled !== false,
    seconds: Math.min(60, Math.max(5, Math.round(Number(rp.seconds) || 15))),
    speed: clampSpeed(rp.speed),
    autoReturn: rp.autoReturn !== false,
    withSound: !!rp.withSound,
    hear: !!rp.hear,
    playOn: rp.playOn !== false,
    inRecord: !!rp.inRecord,
    fade: rp.fade !== false,
  };
  const soundChanged = ['withSound', 'hear'].some((k) => next.replay[k] !== cfg.replay[k]);
  const st = next.stinger || {};
  next.stinger = { enabled: !!st.enabled, name: String(st.name || '').trim().slice(0, 120) };
  const stingerChanged = next.stinger.enabled !== !!(cfg.stinger && cfg.stinger.enabled);
  const pc = next.playerCam || {};
  next.playerCam = { enabled: !!pc.enabled, source: String(pc.source || '').trim().slice(0, 200), ...(pc.boxes && typeof pc.boxes === 'object' ? { boxes: pc.boxes } : {}) };
  const modeChanged = next.mode !== cfg.mode;
  // The buffer runs in Broadcast mode (and in Record mode only with inRecord), so a mode switch can start or stop it.
  const replayChanged = modeChanged || ['enabled', 'seconds', 'inRecord', 'fade'].some((k) => next.replay[k] !== cfg.replay[k]);
  const obsChanged = JSON.stringify(next.obs) !== JSON.stringify(cfg.obs);
  const vmixChanged = ['host', 'port', 'user', 'password'].some((k) => next.vmix[k] !== cfg.vmix[k]);
  // Turning Smash-only on drops any SF6/Tekken bracket on the next sync, so sync right away.
  const sgChanged = JSON.stringify(next.startgg) !== JSON.stringify(cfg.startgg) || next.smashOnly !== !!cfg.smashOnly;
  const themeChanged = next.branding.theme !== themeId();
  cfg = next;
  if (crewsChanged && !state.rec.active && !state.current.p1 && !state.current.p2) {
    state.current.score1 = startScore();
    state.current.score2 = startScore();
    persistState();
  }
  if (cfg.smashOnly && state.current.game !== 'ssbu') {
    state.current.game = 'ssbu';
    cfg.game = 'ssbu';
    persistState();
  }
  if (themeChanged && cfg.branding.theme === 'tt' && !logoFile() && cfg.startgg.token && eventSlugs().length) {
    autoLogoTried = true;
    fetchStartggLogo().catch((e) => log(`Branding: no logo from start.gg (${e.message})`));
  }
  if (lanChanged) setTimeout(rebindServer, 200);
  if (tokenPasted) { rememberToken(cfg.startgg.token); spareToken = ''; }
  saveConfig();
  if (!useSwitcher()) {
    if (sw === obs && obsChanged) obs.connect();
    if (sw === vmix && vmixChanged) vmix.connect();
  }
  if (sgChanged) { schedulePoll(); syncStartgg(); } else broadcastBracket();
  if (replayChanged) replay.configChanged();
  if (soundChanged) replay.soundChanged();
  // A new theme brings its own stinger; ticking the box takes OBS's stinger over straight away.
  if (cfg.stinger.enabled && (themeChanged || stingerChanged)) syncStinger({ makeCurrent: true, adopt: stingerChanged }).catch(() => {});
  if (modeChanged) log(`Dashboard mode: ${cfg.mode === 'broadcast' ? 'Broadcast' : 'Record'}`);
  broadcast();
  // A bare tournament link has no bracket of its own: with a token, swap it for the tournament's events as Add events does.
  if (cfg.startgg.token) {
    const bare = new Set((cfg.startgg.eventUrls || []).filter((u) => !parseEventSlug(u)).map(parseTournamentSlug).filter(Boolean));
    for (const slug of bare) {
      importTournament(`https://www.start.gg/tournament/${slug}`)
        .then((r) => log(`start.gg: ${r.tournament} link swapped for its events${r.added.length ? ` (${r.added.join('; ')})` : ' (none to add)'}`))
        .catch((e) => log(`start.gg: could not add the events of ${slug} (${e.message})`));
    }
  }
}

// ---------- HTTP + SSE ----------
function lanUrls() {
  const out = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${cfg.port}`);
  }
  return out;
}
// What every page gets on each change: about 5 KB. The session log and the replay list (most of the
// weight late in a day: 170 KB and 45 KB with 400 sets) go out as their own events, only to the
// dashboard and only when they change; OBS's Browser Sources never read them.
function logPayload() {
  return { log: state.log.slice(0, 200), recentPlayers: state.recentPlayers, recordedSetIds: state.recordedSetIds };
}
function replaysPayload() {
  return { events: replay.eventList() };
}
// The whole picture in one object, for GET /api/state and diagnostics.
function snapshot() {
  const core = coreSnapshot();
  return { ...core, ...logPayload(), replay: { ...core.replay, ...replaysPayload() } };
}
function coreSnapshot() {
  return {
    // The production software in use (OBS or vMix); `snapshots` says whether the detector can get frames.
    sw: {
      id: switcherId(), name: swName(),
      status: sw.status, connected: sw.status === 'connected', recording: sw.recording,
      recordDirectory: recordDirectory(), version: sw.version, lastError: sw.lastError, snapshots: sw.canSnapshot(),
      // What is live and what is cued: OBS scenes, or vMix inputs (vMix always has a Preview).
      program: sw.program || '', preview: sw.preview || '', studioMode: !!sw.studioMode,
      // OBS's Virtual Camera is running (the dashboard's Smooth picture plays it on the OBS PC).
      virtualCam: !!sw.virtualCam,
      // The OBS scenes (or vMix inputs) that exist, so scene buttons are only offered for those.
      scenes: sw.status === 'connected' ? sw.scenes || [] : [],
    },
    mode: cfg.mode === 'broadcast' ? 'broadcast' : 'record',
    // OBS's own WebSocket settings found on this PC (never the password itself).
    obsAuto: { found: obsAuto.found, enabled: obsAuto.enabled, obsRunning: obsAuto.obsRunning, portable: obsAuto.portable, applied: obsAuto.applied },
    replay: replay.status({ events: false }),
    live: live.status(),
    rec: state.rec,
    startgg: {
      ...sg,
      configured: !!(cfg.startgg.token && eventSlugs().length),
      eventName: bracket.eventName, tournamentName: bracket.tournamentName, events: bracket.events || [],
      updatedAt: bracket.updatedAt, setCount: bracket.sets.length,
    },
    current: state.current,
    preview: buildLabel(state.current),
    // Free space to the nearest 50 MB, without the check time, so the 30-second disk check only sends
    // an update when the number shown would change.
    disk: { path: disk.path, low: disk.low, freeBytes: disk.freeBytes == null ? null : Math.round(disk.freeBytes / 5e7) * 5e7 },
    detect: detectSummary(),
    train: trainer.status(),
    config: publicConfig(),
    eventDisplayName: eventDisplayName(),
    lan: cfg.network && cfg.network.lan ? lanUrls() : [],
    network: { lan: !!(cfg.network && cfg.network.lan), pin: (cfg.network && cfg.network.pin) || '' },
    art: artStatus(),
    branding: brandingInfo(),
    screens: state.screens,
    screenLayout: CASTER_LAYOUT,
    // Where the player cam's window is on the gameplay screen for the game being played, and whether it shows.
    playerCam: playerCamView(),
    stinger: stingerInfo(),
    screenScenes: screensNow().map((s) => s.scene),
    localBracket: themeId() === 'host' ? localBracket.view() : null,
    stageList: STAGES,
    // Team games: modes, map suggestions and header sizes, and the series on the current set.
    teamGames: teamGameInfo(),
    series: isTeamGame(state.current.game) ? seriesState(state.current) : null,
    // Audio check: audio-only sources not heard on every stream scene, or muted (OBS only).
    audio: audioState ? { scenes: audioState.scenes, issues: audioIssues(), checked: audioState.sources.length } : null,
    // The logos that match the current set's two names ('' where there is none), for every scoreboard.
    teamLogos: { p1: teamLogoFor(state.current.p1), p2: teamLogoFor(state.current.p2) },
    version: APP_VERSION,
    update: updater.status(),
    overlay: { ...overlayCache, checkedAt: undefined },
    overlayDemoUntil,
    testRec,
    samples: { ...samplesInfo, checkedAt: undefined },
  };
}
// The detector fields the pages show. The per-frame counters (frames, last frame time and score, the HUD
// read-out) stay in /api/detect/status, so a running detector does not make every update look new.
function detectSummary() {
  const { lastFrameAt, frames, lastScore, hud, locked, lastVsAt, ...shown } = detector.status();
  return shown;
}
function bracketPayload() {
  return {
    slug: bracket.slug, eventName: bracket.eventName, tournamentName: bracket.tournamentName, updatedAt: bracket.updatedAt,
    events: bracket.events || [],
    sets: bracket.sets.map((s) => ({ ...s, p1: pickName(s, 1), p2: pickName(s, 2) })),
  };
}

// Each client is the response of an open /api/events. `full` (the dashboard, ?full=1) also gets the log
// and replay list; the OBS pages and the training page get the core state only.
const sseClients = new Set();
function sseSend(res, event, data) {
  sseWrite(res, event, JSON.stringify(data));
}
function sseWrite(res, event, json) {
  res.write(`event: ${event}\ndata: ${json}\n\n`);
}
let broadcastTimer = null;
const lastSent = { state: '', log: '', replays: '' };
// Debounced; each part goes out only when it differs from what was last sent, so a change that alters
// nothing anyone can see sends nothing. The log and replays go first, so the dashboard has them when
// the state event redraws it.
function broadcast() {
  // The player cam follows the game and doubles; this does nothing until something it depends on changed.
  if (cfg.playerCam && cfg.playerCam.source) syncPlayerCam();
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const parts = { state: JSON.stringify(coreSnapshot()), log: JSON.stringify(logPayload()), replays: JSON.stringify(replaysPayload()) };
    const changed = Object.keys(parts).filter((k) => parts[k] !== lastSent[k]);
    if (!changed.length) return;
    Object.assign(lastSent, parts);
    for (const c of sseClients) {
      for (const k of ['log', 'replays', 'state']) if (changed.includes(k) && (k === 'state' || c.full)) sseWrite(c, k, parts[k]);
    }
  }, 30);
}
function broadcastBracket() {
  const b = bracketPayload();
  for (const c of sseClients) sseSend(c, 'bracket', b);
}
setInterval(() => { for (const c of sseClients) c.write(': ping\n\n'); }, 20000);

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) { reject(new Error('Body too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm',
};
// A video file with byte ranges, so the browser can seek in a replay clip and start playing before it has it all.
function serveVideo(req, res, file) {
  let size;
  try { size = fs.statSync(file).size; } catch { return sendJson(res, 404, { error: 'not found' }); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (!m || (!m[1] && !m[2])) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file).pipe(res);
  }
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  start = Math.max(0, start);
  end = Math.max(start, end);
  res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file, { start, end }).pipe(res);
}
function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error(`File too large (over ${Math.round(limit / 1048576)} MB)`)); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function serveStatic(res, pathname, url) {
  if (pathname === '/theme.js') {
    res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
    return res.end(themeScript());
  }
  if (pathname === '/branding/photo') {
    const file = photoFile();
    if (!file) return sendJson(res, 404, { error: 'No Be Right Back photo saved' });
    return fs.readFile(file, (err, data) => {
      if (err) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': LOGO_TYPES[path.extname(file).slice(1)], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  if (pathname.startsWith('/branding/teams/')) {
    const name = decodeURIComponent(pathname.slice('/branding/teams/'.length));
    const entry = teamLogos.find((e) => e.file === name);
    if (!entry) return sendJson(res, 404, { error: 'No such team logo' });
    return fs.readFile(path.join(TEAMS_DIR, entry.file), (err, data) => {
      if (err) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': LOGO_TYPES[path.extname(entry.file).slice(1)], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  if (pathname === '/stingers/host.webm') {
    if (!fs.existsSync(HOST_STINGER)) return sendJson(res, 404, { error: 'No Host event stinger saved' });
    return fs.readFile(HOST_STINGER, (err, data) => {
      if (err) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': MIME['.webm'], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  if (pathname === '/branding/logo') {
    const file = logoFile(themeParam(url));
    if (!file) return sendJson(res, 404, { error: 'No logo saved for this theme' });
    return fs.readFile(file, (err, data) => {
      if (err) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': LOGO_TYPES[path.extname(file).slice(1)], 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  const rel = pathname === '/' ? 'index.html' : pathname === '/train' ? 'train.html' : pathname === '/overlay' ? 'overlay.html' : pathname === '/slate' ? (themeId() === 'host' ? 'host.html' : themeId() === 'conf' ? 'conference.html' : collegiateStyle() ? 'collegiate.html' : 'slate.html') : pathname === '/casters' ? 'casters.html' : pathname === '/replay' ? 'replay.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
function openFolder() {
  const last = state.log.find((e) => e.status === 'saved' && e.path);
  const dir = last ? path.dirname(last.path) : (recordDirectory() || os.homedir());
  if (process.platform === 'win32') spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
  return dir;
}

// ---------- character detection + training ----------
const detector = new Detector({
  dataDir: DATA_DIR,
  screenshot: (sourceName, width, height) => sw.screenshot(sourceName, width, height),
  rosterNames: readJson(FIGHTERS_PATH, []).map((f) => f.name),
  getCfg: () => cfg,
  log,
  shouldRun: () => sw.status === 'connected' && sw.canSnapshot() && !!cfg.detect.enabled && !trainer.isScanning() && !!currentGame().characters,
  // Blank means the program output: OBS's current program scene, or vMix's output snapshot.
  // The program scene is tracked from OBS's events, so there is no need to ask for it every frame.
  getSource: async () => cfg.detect.source || (sw === obs ? obs.program || (await obs.request('GetCurrentProgramScene')).currentProgramSceneName : ''),
  onDetection: ({ side, character, score, costume = -1, kind = 'vs' }) => {
    const chars = state.current[`chars${side}`];
    if (costume >= 0) state.current[`costume${side}`] = costume;
    if (chars.includes(character) || chars.length >= 8) { persistState(); broadcast(); return; }
    chars.push(character);
    state.current[`auto${side}`] = [...(state.current[`auto${side}`] || []), character];
    persistState();
    broadcast();
    log(`Auto-tagged P${side}: ${character}${costume >= 0 ? ` (costume ${costume + 1})` : ''} via ${kind} (${score.toFixed(2)})`);
  },
  onReview: (item) => trainer.enqueue(item),
  knownCharacters: (side) => state.current[`chars${side}`] || [],
  // One entry per game on the current set. A stage the operator set or corrected is never overwritten.
  onStage: ({ gameId, stage, unsure = false }) => {
    const list = state.current.stages || (state.current.stages = []);
    const g = list.find((x) => x.gameId === gameId);
    if (!g) {
      list.push({ gameId, stage, auto: true, unsure });
      log(stage ? `Stage: game ${list.length} on ${stage}` : `Stage: game ${list.length} not recognized (pick it on the set to teach the reader)`);
    } else if (g.auto && g.stage !== stage) {
      g.stage = stage;
      g.unsure = unsure;
      log(`Stage: game ${list.indexOf(g) + 1} is ${stage} after all`);
    } else return;
    persistState();
    broadcast();
  },
});
const trainer = new Trainer({ dataDir: DATA_DIR, obs, detector, getCfg: () => cfg, log, onChange: () => broadcastTrain() });
// ---------- instant replay and the live output picture (Broadcast mode) ----------
// ---------- audio check (lib/audiocheck.js) ----------
// The scenes the stream uses: the gameplay scene, the recorder's screens and the replay scene, as OBS has them.
function streamScenes(scenes) {
  return [gameplaySceneName(scenes), ...SCREENS.map((s) => s.scene), REPLAY_SCENE].filter((n, i, a) => n && scenes.includes(n) && a.indexOf(n) === i);
}
let audioState = null;
let audioTimer = null;
function scheduleAudioCheck() {
  clearTimeout(audioTimer);
  audioTimer = setTimeout(() => runAudioCheck().catch((e) => log(`Audio check: ${e.message}`)), 800);
}
async function runAudioCheck() {
  if (sw !== obs || obs.status !== 'connected') { audioState = null; return null; }
  const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
  const was = JSON.stringify(audioIssues());
  audioState = await audioCheck.check(obs, streamScenes(scenes));
  const now = audioIssues();
  if (JSON.stringify(now) !== was) {
    for (const s of now) log(`Audio check: "${s.name}"${s.missing.length ? ` is not heard on ${s.missing.join(', ')}` : ''}${s.muted ? `${s.missing.length ? ' and' : ''} is muted` : ''}`);
    broadcast();
  }
  return audioState;
}
// What the dashboard shows: audio-only sources missing from a stream scene, or muted.
function audioIssues() {
  return audioState ? audioState.sources.filter((s) => s.missing.length || s.muted).map(({ name, missing, muted, inScenes }) => ({ name, missing, muted, inScenes })) : [];
}
// New scenes made by the recorder hear what the gameplay scene hears (audio-only sources), so the casters'
// Discord capture or a mic carries on when Starting Soon, BRB, End, Casters or Replay goes live.
async function copyGameplayAudio(targets) {
  if (sw !== obs || obs.status !== 'connected') return [];
  const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
  const gameplay = gameplaySceneName(scenes);
  if (!gameplay) return [];
  let special = {};
  try { special = await obs.request('GetSpecialInputs'); } catch { /* none */ }
  const globals = new Set(Object.values(special || {}).filter(Boolean));
  const done = [];
  for (const name of (await audioCheck.heardIn(obs, gameplay)).keys()) {
    if (globals.has(name)) continue;
    const added = await audioCheck.addToScenes(obs, name, targets.filter((t) => t !== gameplay && scenes.includes(t)));
    if (added.length) { log(`Audio: "${name}" from "${gameplay}" added to ${added.join(', ')}`); done.push(name); }
  }
  scheduleAudioCheck();
  return done;
}
const replay = new Replay({
  onSceneInstalled: (scene) => copyGameplayAudio([scene]),
  getCfg: () => cfg,
  saveConfig,
  log,
  onChange: () => { persistState(); broadcast(); },
  obs, vmix, getSw: () => sw,
  current: () => state.current,
  eventName: () => eventDisplayName(),
  recordDirectory: () => recordDirectory(),
  files: { targetDirFor, sanitizeFilename, uniquePath, remuxedSibling, waitForStableFile },
  sendScene: (name) => sendScene(name),
  scenesTo: () => scenesTo(),
  initial: savedState.replays,
  initialQueue: savedState.replayQueue,
});
// Milliseconds between frames: OBS answers a small JPEG quickly; vMix writes a full-size PNG to disk each time.
const LIVE_MS = { obs: { program: 200, preview: 500 }, vmix: { program: 700, preview: 1500 } };
// While no page asks for Program snapshots (Smooth picture plays Program from OBS's Virtual Camera), Preview takes
// Program's pace, about 5 frames a second: the same work for OBS as before.
function liveMs(which) {
  if (switcherId() === 'obs' && which === 'preview' && !live.watching('program')) return LIVE_MS.obs.program;
  return LIVE_MS[switcherId()][which];
}
const live = new LiveFeed({
  log,
  interval: (which) => liveMs(which),
  grab: async (which) => {
    if (sw.status !== 'connected') return null;
    if (sw === obs) return obs.liveFrame(which);
    if (!vmix.canSnapshot()) return null;
    if (which === 'preview') return vmix.preview ? { buf: await vmix.screenshot(vmix.preview), type: 'image/png' } : null;
    return { buf: await vmix.screenshot(''), type: 'image/png' };
  },
});
async function handleReplayApi(route, req, res, url) {
  const fail = (e, code = 409) => sendJson(res, code, { error: e.message });
  switch (route) {
    case 'GET /api/live.jpg': {
      // The newest frame; with ?after=<frame number the page already has>, 204 until a new one exists.
      const which = url.searchParams.get('which') === 'preview' ? 'preview' : 'program';
      const f = await live.frame(which);
      const headers = { 'Cache-Control': 'no-store', 'X-Interval': String(liveMs(which)) };
      if (!f) { res.writeHead(204, { ...headers, 'X-Frame': '0' }); res.end(); return true; }
      if (String(f.seq) === url.searchParams.get('after')) { res.writeHead(204, { ...headers, 'X-Frame': String(f.seq) }); res.end(); return true; }
      res.writeHead(200, { ...headers, 'Content-Type': f.type, 'Content-Length': f.buf.length, 'X-Frame': String(f.seq) });
      res.end(f.buf);
      return true;
    }
    // Where the replay on air is, for the countdown bar on the REPLAY badge.
    case 'GET /api/replay/progress':
      sendJson(res, 200, await replay.progress());
      return true;
    case 'POST /api/replay/save':
      try { sendJson(res, 200, { ok: true, event: await replay.save() }); } catch (e) { fail(e); }
      return true;
    case 'POST /api/replay/play': {
      const b = await readBody(req);
      try { sendJson(res, 200, { ok: true, ...(await replay.play(b.id ? String(b.id) : '', b.speed)) }); } catch (e) { fail(e); }
      return true;
    }
    case 'POST /api/replay/title': {
      const b = await readBody(req);
      try { const ev = await replay.setTitle(String(b.id || ''), b.title); sendJson(res, 200, { ok: true, title: ev.title, filename: ev.filename, note: ev.renameNote || '' }); } catch (e) { fail(e, 404); }
      return true;
    }
    case 'POST /api/replay/queue': {
      const b = await readBody(req);
      try { sendJson(res, 200, { ok: true, queue: replay.queueAction(String(b.action || ''), String(b.id || '')) }); } catch (e) { fail(e, 400); }
      return true;
    }
    case 'POST /api/replay/queue/play': {
      const b = await readBody(req);
      try { sendJson(res, 200, { ok: true, ...(await replay.playQueue(b.speed)) }); } catch (e) { fail(e); }
      return true;
    }
    case 'POST /api/replay/export':
      try {
        const r = await replay.exportStarred();
        if (process.platform === 'win32') spawn('explorer.exe', [r.dir], { detached: true, stdio: 'ignore' }).unref();
        sendJson(res, 200, { ok: true, ...r });
      } catch (e) { fail(e); }
      return true;
    case 'POST /api/replay/back':
      try { sendJson(res, 200, { ok: true, scene: await replay.back() }); } catch (e) { fail(e); }
      return true;
    case 'POST /api/replay/speed': {
      const b = await readBody(req);
      sendJson(res, 200, { ok: true, speed: replay.setSpeed(b.speed) });
      return true;
    }
    // The replay panel's "Play the clips after it" switch.
    case 'POST /api/replay/play-on': {
      const b = await readBody(req);
      sendJson(res, 200, { ok: true, playOn: replay.setPlayOn(!!b.on) });
      return true;
    }
    case 'POST /api/replay/star': {
      const b = await readBody(req);
      try { sendJson(res, 200, { ok: true, star: replay.star(String(b.id || '')) }); } catch (e) { fail(e, 404); }
      return true;
    }
    case 'POST /api/replay/remove': {
      const b = await readBody(req);
      sendJson(res, 200, { ok: replay.remove(String(b.id || '')) });
      return true;
    }
    case 'POST /api/replay/scene':
      try { sendJson(res, 200, await replay.installScene()); } catch (e) { fail(e, 400); }
      return true;
    case 'POST /api/replay/buffer': {
      const b = await readBody(req);
      try { await replay.setBuffer(!!b.on); sendJson(res, 200, { ok: true, active: replay.active }); } catch (e) { fail(e); }
      return true;
    }
    case 'GET /api/replay/clip': {
      const file = replay.clipPath(String(url.searchParams.get('id') || ''));
      if (!file) sendJson(res, 404, { error: 'That clip is not on this PC' });
      else serveVideo(req, res, file);
      return true;
    }
    case 'POST /api/replay/open-folder': {
      const last = replay.events.find((e) => e.path && fs.existsSync(e.path));
      const dir = last ? path.dirname(last.path) : replay.replayDir();
      if (!dir) { sendJson(res, 409, { error: `${swName()} has not reported its recordings folder yet` }); return true; }
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* opened below if it exists */ }
      if (process.platform === 'win32') spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
      sendJson(res, 200, { ok: true, dir });
      return true;
    }
    default:
      return false;
  }
}
function broadcastTrain() {
  const payload = { train: trainer.status(), detect: detector.status() };
  for (const c of sseClients) sseSend(c, 'train', payload);
  broadcast();
}
// ---------- stream overlay in OBS or vMix ----------
const OVERLAY_INPUT = 'TEC Overlay';
// OBS's browser holds at most six open connections to one host name, and every screen keeps one open. The five
// stream screens use localhost; the overlay and the REPLAY badge use 127.0.0.1, so a full set of screens never
// leaves the scoreboard waiting for a free one.
function overlayUrl() { return `http://127.0.0.1:${cfg.port || 8420}/overlay`; }
async function overlayStatus() {
  const out = { url: overlayUrl(), installed: false, scenes: [], inScenes: [], channel: 0, image: fs.existsSync(path.join(PUBLIC_DIR, 'overlay', 'overlay.png')) };
  if (sw.status !== 'connected') return out;
  if (sw === vmix) {
    try { Object.assign(out, await vmix.overlayState(OVERLAY_INPUT)); } catch { /* leave defaults */ }
    return out;
  }
  try {
    out.scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName).reverse();
    for (const sceneName of out.scenes) {
      const items = (await obs.request('GetSceneItemList', { sceneName })).sceneItems || [];
      if (items.some((i) => i.sourceName === OVERLAY_INPUT)) out.inScenes.push(sceneName);
    }
    out.installed = out.inScenes.length > 0;
  } catch { /* leave defaults */ }
  return out;
}
// Cached overlay state for the dashboard chip: which scenes hold the source and what OBS is showing right now.
let overlayCache = { installed: false, inScenes: [], scene: '', currentScene: '', checkedAt: null };
let overlayDemoUntil = 0;
// With vMix the overlay is a Browser input; `channel` is the overlay channel it is on (0 = none, not on air).
async function refreshOverlayCache() {
  if (sw.status !== 'connected') { overlayCache = { ...overlayCache, installed: false, inScenes: [], currentScene: '', channel: 0, checkedAt: nowIso() }; return overlayCache; }
  if (sw === vmix) {
    try {
      const st = await vmix.overlayState(OVERLAY_INPUT);
      overlayCache = { installed: st.installed, channel: st.channel, inScenes: [], scene: '', currentScene: '', checkedAt: nowIso() };
    } catch { /* keep the last known state */ }
    broadcast();
    return overlayCache;
  }
  try {
    const st = await overlayStatus();
    let currentScene = '';
    try { currentScene = (await obs.request('GetCurrentProgramScene')).currentProgramSceneName; } catch { /* leave blank */ }
    overlayCache = { installed: st.installed, inScenes: st.inScenes, scene: cfg.overlay.scene || '', currentScene, checkedAt: nowIso() };
  } catch { /* keep the last known state */ }
  broadcast();
  return overlayCache;
}
// vMix: the overlay page as a Browser input called "TEC Overlay" on an overlay channel (the one set in
// Settings, else the first free one), so it sits over whatever is in Program.
async function installVmixOverlay(channel) {
  if (vmix.status !== 'connected') throw new Error('vMix is not connected');
  const r = await vmix.installOverlay({ title: OVERLAY_INPUT, url: overlayUrl(), channel: channel === undefined || channel === '' ? cfg.vmix.overlayChannel : channel });
  overlayDemoUntil = Date.now() + 30000;
  log(`Overlay added to vMix as input ${r.number} "${OVERLAY_INPUT}" on overlay channel ${r.channel}`);
  refreshOverlayCache();
  return { ok: true, vmix: true, input: OVERLAY_INPUT, number: r.number, channel: r.channel, url: overlayUrl(), visibleNow: true };
}
// Add the overlay page as a Browser Source at the top of a scene (the "Gameplay" scene by default).
async function installOverlay(sceneName) {
  if (obs.status !== 'connected') throw new Error('OBS is not connected');
  const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
  const target = sceneName && scenes.includes(sceneName) ? sceneName
    : scenes.find((s) => /gameplay|game/i.test(s)) || (await obs.request('GetCurrentProgramScene')).currentProgramSceneName;
  const inputs = (await obs.request('GetInputList')).inputs.map((i) => i.inputName);
  const settings = { url: overlayUrl(), width: 1920, height: 1080, fps_custom: false, shutdown: false, restart_when_active: false, reroute_audio: false };
  let sceneItemId;
  const existing = ((await obs.request('GetSceneItemList', { sceneName: target })).sceneItems || []).find((i) => i.sourceName === OVERLAY_INPUT);
  if (existing) {
    sceneItemId = existing.sceneItemId;
    await obs.request('SetInputSettings', { inputName: OVERLAY_INPUT, inputSettings: settings });
  } else if (inputs.includes(OVERLAY_INPUT)) {
    await obs.request('SetInputSettings', { inputName: OVERLAY_INPUT, inputSettings: settings });
    sceneItemId = (await obs.request('CreateSceneItem', { sceneName: target, sourceName: OVERLAY_INPUT, sceneItemEnabled: true })).sceneItemId;
  } else {
    sceneItemId = (await obs.request('CreateInput', { sceneName: target, inputName: OVERLAY_INPUT, inputKind: 'browser_source', inputSettings: settings, sceneItemEnabled: true })).sceneItemId;
  }
  // Top of the stack so nothing added later covers the names.
  const count = ((await obs.request('GetSceneItemList', { sceneName: target })).sceneItems || []).length;
  await obs.request('SetSceneItemIndex', { sceneName: target, sceneItemId, sceneItemIndex: Math.max(0, count - 1) });
  // The page is laid out for 1920x1080; scale the item so it covers a smaller or larger canvas the same way.
  let canvas = null;
  try { const v = await obs.request('GetVideoSettings'); canvas = { w: v.baseWidth, h: v.baseHeight }; } catch { canvas = null; }
  const scaleX = canvas && canvas.w ? canvas.w / 1920 : 1;
  const scaleY = canvas && canvas.h ? canvas.h / 1080 : 1;
  await obs.request('SetSceneItemTransform', { sceneName: target, sceneItemId, sceneItemTransform: { positionX: 0, positionY: 0, scaleX, scaleY } }).catch(() => {});
  cfg.overlay.scene = target;
  saveConfig();
  let currentScene = '';
  try { currentScene = (await obs.request('GetCurrentProgramScene')).currentProgramSceneName; } catch { /* unknown */ }
  // Show sample names for half a minute so the new layer is visible in OBS even before a set is picked.
  overlayDemoUntil = Date.now() + 30000;
  log(`Overlay added to OBS scene "${target}"${currentScene && currentScene !== target ? ` (OBS is showing "${currentScene}")` : ''}`);
  refreshOverlayCache();
  return { ok: true, scene: target, url: overlayUrl(), currentScene, visibleNow: !currentScene || currentScene === target, canvas };
}
// ---------- stream screens: Starting Soon, BRB, Casters ----------
// The Casters page draws the Metroplex Major frame with two transparent windows; the gameplay capture
// and the camera sit underneath, placed into these boxes (1920x1080 coordinates, scaled to the canvas).
const CASTER_LAYOUT = {
  game: { x: 60, y: 168, w: 1280, h: 720 }, cam: { x: 1380, y: 168, w: 480, h: 270 },
  // The player cam, under the caster cards (shown when Settings turns the player cam on).
  player: { x: 1404, y: 716, w: 432, h: 243 },
};
// ---------- stinger transition ----------
// Every theme ships a 1.2 second transparent stinger, public/stingers/<theme>.webm (60 fps VP9 with alpha,
// rendered with Remotion in TEC's motion project). Each covers the whole screen from about 0.3 to 0.95 seconds,
// so OBS cuts to the next scene at 600 ms. Preloading the video to RAM and decoding it in software means it
// plays from its first frame the moment the transition starts: a cut that lands before the stinger covers
// the screen shows the next scene for a frame or two, which is what a Frame-type point of 18 did with the
// 60 fps Major stinger. OBS's WebSocket can change and pick a transition but cannot create one, so the
// operator adds one Stinger in OBS once; "Set up stinger in OBS" takes it over and the theme keeps it current.
const STINGER_DIR = path.join(ROOT, 'public', 'stingers');
const STINGER_KIND = 'obs_stinger_transition';
const STINGER_POINT_MS = 600;
// A Host event's stinger carries the host's artwork, so it is the station's own file (Settings, Host stinger),
// kept in data/branding with the host logo and never shipped in public/.
const HOST_STINGER = path.join(BRANDING_DIR, 'host-stinger.webm');
const stingerTheme = (id = themeId()) => (id === 'host' ? (fs.existsSync(HOST_STINGER) ? 'host' : 'tec')
  : fs.existsSync(path.join(STINGER_DIR, `${id}.webm`)) ? id : 'tec');
const stingerPath = (id = themeId()) => (stingerTheme(id) === 'host' ? HOST_STINGER : path.join(STINGER_DIR, `${stingerTheme(id)}.webm`));
function saveHostStinger(buffer, contentType) {
  if (!/^video\/webm\b/i.test(String(contentType || ''))) throw new Error('Use a .webm video (VP9 with a transparent background)');
  if (!buffer || buffer.length < 1000) throw new Error('That video is empty');
  fs.mkdirSync(BRANDING_DIR, { recursive: true });
  fs.writeFileSync(HOST_STINGER, buffer);
  log(`Branding: Host event stinger saved (${Math.round(buffer.length / 1024)} KB)`);
  if (cfg.stinger.enabled && themeId() === 'host') syncStinger().catch(() => {});
  broadcast();
}
function removeHostStinger() {
  fs.rmSync(HOST_STINGER, { force: true });
  if (cfg.stinger.enabled && themeId() === 'host') syncStinger().catch(() => {});
  broadcast();
}
let stingerState = { state: '', name: '', error: '' };
function stingerInfo() {
  const theme = stingerTheme();
  const st = cfg.stinger || {};
  return {
    enabled: !!st.enabled, name: st.name || '', theme, url: `/stingers/${theme}.webm`, path: stingerPath(), pointMs: STINGER_POINT_MS,
    hostFile: fs.existsSync(HOST_STINGER),
    // ready | missing (no Stinger in OBS yet) | error | vmix | '' (not checked)
    state: switcherId() === 'vmix' ? 'vmix' : stingerState.state, active: stingerState.name || '', error: stingerState.error,
  };
}
async function obsTransitionNow() {
  return obs.request('GetCurrentSceneTransition');
}
// Makes `name` OBS's current transition and waits until OBS reports it: the request returns before OBS
// has switched, and settings sent too soon land on the old transition.
async function useTransition(name) {
  await obs.request('SetCurrentSceneTransition', { transitionName: name });
  for (let i = 0; i < 30; i += 1) {
    if ((await obsTransitionNow()).transitionName === name) return;
    await sleep(100);
  }
  throw new Error(`OBS did not switch to the transition "${name}"`);
}
let stingerBusy = null;
function syncStinger(opts = {}) {
  // One at a time: a theme change while a sync runs waits for it, then runs again.
  const run = () => syncStingerNow(opts);
  stingerBusy = (stingerBusy || Promise.resolve()).catch(() => {}).then(run);
  return stingerBusy;
}
// adopt: no stinger picked yet, so take OBS's "TEC Stinger", else the current transition if it is a stinger,
// else the first stinger. makeCurrent leaves it as OBS's transition; otherwise the operator's pick is put back.
async function syncStingerNow({ makeCurrent = false, adopt = false } = {}) {
  if (sw !== obs) { stingerState = { state: 'vmix', name: '', error: '' }; broadcast(); return stingerInfo(); }
  if (obs.status !== 'connected') throw new Error('OBS is not connected');
  try {
    const list = await obs.request('GetSceneTransitionList');
    const stingers = (list.transitions || []).filter((t) => t.transitionKind === STINGER_KIND).map((t) => t.transitionName);
    let name = stingers.includes(cfg.stinger.name) ? cfg.stinger.name : '';
    if (!name && adopt) {
      name = stingers.includes('TEC Stinger') ? 'TEC Stinger'
        : stingers.includes(list.currentSceneTransitionName) ? list.currentSceneTransitionName : stingers[0] || '';
    }
    if (!name) {
      stingerState = { state: 'missing', name: '', error: '' };
      broadcast();
      throw new Error(stingers.length
        ? `The stinger "${cfg.stinger.name}" is no longer in OBS. Press Set up stinger in OBS to use "${stingers[0]}"`
        : 'OBS has no Stinger transition yet. In OBS, Scene Transitions dock: press +, pick Stinger, name it TEC Stinger, OK, then OK again. Then press Set up stinger in OBS');
    }
    const before = list.currentSceneTransitionName;
    await useTransition(name);
    await obs.request('SetCurrentSceneTransitionSettings', {
      transitionSettings: { path: stingerPath(), tp_type: 0, transition_point: STINGER_POINT_MS, preload: true, hw_decode: false },
      overlay: true,
    });
    if (!makeCurrent && before && before !== name) await useTransition(before);
    if (cfg.stinger.name !== name) { cfg.stinger = { ...cfg.stinger, name }; saveConfig(); }
    stingerState = { state: 'ready', name, error: '' };
    log(`Stinger: "${name}" plays the ${THEMES[stingerTheme()].name} stinger${makeCurrent ? ' and is OBS\'s transition' : ''} (cut at ${STINGER_POINT_MS} ms)`);
    broadcast();
    return stingerInfo();
  } catch (e) {
    if (stingerState.state !== 'missing') stingerState = { state: 'error', name: '', error: e.message };
    else stingerState.error = e.message;
    log(`Stinger: ${e.message}`);
    broadcast();
    throw e;
  }
}

// ---------- player cam ----------
// Its window on the gameplay screen (1920x1080 coordinates; the overlay draws the frame around it and the
// camera sits underneath in OBS). Ultimate's 1v1 HUD panels end at x 720 and start at x 1140, so the
// camera is centred between them on x 930, level with the bottom of the HUD; Tekken 8 and SF6 keep their
// HUD at the top, so it sits bottom centre. Ultimate doubles fills the bottom with four panels, so the
// player cam stays off for doubles sets. playerCam.boxes in config.json overrides a game's window.
const PLAYER_CAM = { ssbu: { x: 754, y: 852, w: 352, h: 198 }, other: { x: 784, y: 852, w: 352, h: 198 } };
const isDoubles = () => (state.current.game || 'ssbu') === 'ssbu' && [state.current.p1, state.current.p2].some((n) => / & /.test(n || ''));
function playerCamView() {
  const game = state.current.game || cfg.game || 'ssbu';
  const pc = cfg.playerCam || {};
  const box = (pc.boxes && pc.boxes[game]) || PLAYER_CAM[game] || PLAYER_CAM.other;
  return { enabled: !!pc.enabled, show: !!pc.enabled && !isDoubles(), box, source: pc.source || '' };
}
// Keeps the camera in OBS where the frames are: moved when the game changes, shown or hidden with the
// setting (and for doubles). Only the scene items "Add player cam to OBS" made are touched.
let pcamSig = '';
let pcamBusy = false;
let pcamAgain = false;
async function syncPlayerCam({ force = false } = {}) {
  if (sw !== obs || obs.status !== 'connected') return;
  const v = playerCamView();
  if (!v.source) return;
  const sig = `${v.source}|${v.enabled}|${v.show}|${JSON.stringify(v.box)}`;
  if (!force && sig === pcamSig) return;
  if (pcamBusy) { pcamAgain = true; return; }
  pcamBusy = true;
  try {
    let canvas = { w: 1920, h: 1080 };
    try { const vs = await obs.request('GetVideoSettings'); canvas = { w: vs.baseWidth || 1920, h: vs.baseHeight || 1080 }; } catch { /* assume 1080p */ }
    const kx = canvas.w / 1920;
    const ky = canvas.h / 1080;
    const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
    for (const [scene, box, visible] of [[gameplaySceneName(scenes), v.box, v.show], ['MM Casters', CASTER_LAYOUT.player, v.enabled]]) {
      if (!scene || !scenes.includes(scene)) continue;
      const it = ((await obs.request('GetSceneItemList', { sceneName: scene })).sceneItems || []).find((i) => i.sourceName === v.source);
      if (!it) continue;
      await obs.request('SetSceneItemTransform', {
        sceneName: scene, sceneItemId: it.sceneItemId,
        sceneItemTransform: { positionX: box.x * kx, positionY: box.y * ky, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: box.w * kx, boundsHeight: box.h * ky },
      });
      if (!!it.sceneItemEnabled !== visible) await obs.request('SetSceneItemEnabled', { sceneName: scene, sceneItemId: it.sceneItemId, sceneItemEnabled: visible });
    }
    pcamSig = sig;
  } catch (e) {
    log('Player cam: could not update OBS', e.message);
  } finally {
    pcamBusy = false;
    if (pcamAgain) { pcamAgain = false; syncPlayerCam(); }
  }
}
// Puts the camera input into the gameplay scene (just under the overlay, which draws its frame) and into
// MM Casters (just under the Casters page), then places it.
async function installPlayerCam(source) {
  if (sw !== obs || obs.status !== 'connected') throw new Error('OBS is not connected');
  if (source !== undefined) { cfg.playerCam = { ...cfg.playerCam, source: String(source || '').trim() }; saveConfig(); }
  const src = cfg.playerCam.source;
  if (!src) throw new Error('Pick the player camera in Settings, Player cam, first');
  const inputs = (await obs.request('GetInputList')).inputs.map((i) => i.inputName);
  if (!inputs.includes(src)) throw new Error(`OBS has no source called "${src}"`);
  const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
  const gameplay = gameplaySceneName(scenes);
  if (!gameplay) throw new Error('No gameplay scene found in OBS: pick it in Settings, Stream screens');
  const done = [];
  for (const [scene, under] of [[gameplay, OVERLAY_INPUT], ['MM Casters', 'MM Casters Frame']]) {
    if (!scenes.includes(scene)) continue;
    const items = async () => (await obs.request('GetSceneItemList', { sceneName: scene })).sceneItems || [];
    if (!(await items()).some((i) => i.sourceName === src)) await obs.request('CreateSceneItem', { sceneName: scene, sourceName: src, sceneItemEnabled: true });
    const list = await items();
    const me = list.find((i) => i.sourceName === src);
    const top = list.find((i) => i.sourceName === under);
    if (me && top) await obs.request('SetSceneItemIndex', { sceneName: scene, sceneItemId: me.sceneItemId, sceneItemIndex: me.sceneItemIndex > top.sceneItemIndex ? top.sceneItemIndex : top.sceneItemIndex - 1 }).catch(() => {});
    done.push(scene);
  }
  await syncPlayerCam({ force: true });
  log(`Player cam: "${src}" placed in ${done.join(' and ')}`);
  broadcast();
  return { ok: true, scenes: done, source: src };
}
const SCREENS = [
  { id: 'starting', scene: 'MM Starting Soon', input: 'MM Starting Soon Screen', path: '/slate?scene=starting' },
  { id: 'brb', scene: 'MM BRB', input: 'MM BRB Screen', path: '/slate?scene=brb' },
  { id: 'end', scene: 'MM End', input: 'MM End Screen', path: '/slate?scene=end' },
  { id: 'casters', scene: 'MM Casters', input: 'MM Casters Frame', path: '/casters' },
  // The local bracket's screen, for the Host event theme only (other themes have no bracket page).
  { id: 'bracket', scene: 'MM Bracket', input: 'MM Bracket Screen', path: '/slate?scene=bracket', host: true },
];
const screensNow = () => SCREENS.filter((s) => !s.host || themeId() === 'host');
const screenUrl = (s) => `http://localhost:${cfg.port || 8420}${s.path}`;
const NOT_VIDEO = /^(browser_source|text_|image_source|color_source|slideshow|wasapi_|coreaudio_|pulse_|alsa_|jack_|scene|group)/;
const BROWSER_SETTINGS = (url) => ({ url, width: 1920, height: 1080, fps_custom: false, shutdown: false, restart_when_active: false, reroute_audio: false });
// Adds (or refreshes) the three scenes in OBS. Casters also gets the gameplay capture (the detector's
// source when it is an input, else the first video source in the gameplay scene) and, when there is a
// second camera-type input, that camera.
async function installScenes() {
  if (obs.status !== 'connected') throw new Error('OBS is not connected');
  let canvas = { w: 1920, h: 1080 };
  try { const v = await obs.request('GetVideoSettings'); canvas = { w: v.baseWidth || 1920, h: v.baseHeight || 1080 }; } catch { /* assume 1080p */ }
  const kx = canvas.w / 1920;
  const ky = canvas.h / 1080;
  const scenes = (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName);
  const inputs = (await obs.request('GetInputList')).inputs;
  const gameplayScene = gameplaySceneName(scenes);
  const items = async (sceneName) => ((await obs.request('GetSceneItemList', { sceneName })).sceneItems || []);
  const place = (sceneName, sceneItemId, box) => obs.request('SetSceneItemTransform', {
    sceneName, sceneItemId,
    sceneItemTransform: box
      ? { positionX: box.x * kx, positionY: box.y * ky, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: box.w * kx, boundsHeight: box.h * ky }
      : { positionX: 0, positionY: 0, alignment: 5, boundsType: 'OBS_BOUNDS_NONE', scaleX: kx, scaleY: ky },
  }).catch(() => {});
  async function addItem(sceneName, sourceName, box) {
    const have = (await items(sceneName)).find((i) => i.sourceName === sourceName);
    const id = have ? have.sceneItemId : (await obs.request('CreateSceneItem', { sceneName, sourceName, sceneItemEnabled: true })).sceneItemId;
    await place(sceneName, id, box);
    return id;
  }
  // The capture source: the detector's input if one is set, else the bottom-most video source of the gameplay scene.
  let game = inputs.find((i) => i.inputName === cfg.detect.source && !NOT_VIDEO.test(i.inputKind || '')) || null;
  if (!game && gameplayScene) {
    const it = (await items(gameplayScene)).find((i) => i.sourceType !== 'OBS_SOURCE_TYPE_SCENE' && !i.isGroup && !NOT_VIDEO.test(i.inputKind || '') && i.sourceName !== OVERLAY_INPUT);
    if (it) game = { inputName: it.sourceName, inputKind: it.inputKind };
  }
  const cams = inputs.filter((i) => /dshow_input|av_capture_input|v4l2_input/.test(i.inputKind || '') && (!game || i.inputName !== game.inputName));
  const cam = cams.find((i) => /cam|caster|face|desk/i.test(i.inputName)) || cams[0] || null;
  const done = [];
  for (const s of screensNow()) {
    if (!scenes.includes(s.scene)) await obs.request('CreateScene', { sceneName: s.scene });
    if (s.id === 'casters') {
      if (game) await addItem(s.scene, game.inputName, CASTER_LAYOUT.game);
      if (cam) await addItem(s.scene, cam.inputName, CASTER_LAYOUT.cam);
    }
    // The page itself, on top of everything in the scene.
    if (inputs.some((i) => i.inputName === s.input)) {
      await obs.request('SetInputSettings', { inputName: s.input, inputSettings: BROWSER_SETTINGS(screenUrl(s)) });
      await addItem(s.scene, s.input, null);
    } else {
      const id = (await obs.request('CreateInput', { sceneName: s.scene, inputName: s.input, inputKind: 'browser_source', inputSettings: BROWSER_SETTINGS(screenUrl(s)), sceneItemEnabled: true })).sceneItemId;
      await place(s.scene, id, null);
    }
    const list = await items(s.scene);
    const top = list.find((i) => i.sourceName === s.input);
    if (top) await obs.request('SetSceneItemIndex', { sceneName: s.scene, sceneItemId: top.sceneItemId, sceneItemIndex: Math.max(0, list.length - 1) }).catch(() => {});
    done.push(s.scene);
  }
  if (!cfg.scenes.after) cfg.scenes.after = 'MM BRB';
  if (!cfg.scenes.gameplay && gameplayScene) cfg.scenes.gameplay = gameplayScene;
  saveConfig();
  // The casters' Discord capture (or any audio-only source) in the gameplay scene goes into these scenes too.
  const audio = await copyGameplayAudio(SCREENS.map((s) => s.scene)).catch((e) => { log(`Audio: ${e.message}`); return []; });
  log(`Scenes ready in OBS: ${done.join(', ')}${game ? `; Casters shows "${game.inputName}"` : ''}${cam ? ` and camera "${cam.inputName}"` : ''}`);
  broadcast();
  return { ok: true, scenes: done, game: game ? game.inputName : '', cam: cam ? cam.inputName : '', audio };
}
// vMix: the three pages as Browser inputs. The camera and gameplay go into Casters as layers in vMix
// (Input settings, Layers), which the README walks through.
async function installVmixScenes() {
  if (vmix.status !== 'connected') throw new Error('vMix is not connected');
  const done = [];
  for (const s of screensNow()) { await vmix.installBrowserInput({ title: s.scene, url: screenUrl(s) }); done.push(s.scene); }
  if (!cfg.scenes.after) cfg.scenes.after = 'MM BRB';
  saveConfig();
  log(`Screens added to vMix as inputs: ${done.join(', ')}`);
  broadcast();
  return { ok: true, vmix: true, scenes: done };
}
function gameplaySceneName(scenes) {
  return [cfg.scenes.gameplay, cfg.overlay.scene].find((n) => n && scenes.includes(n)) || scenes.find((n) => /gameplay|game/i.test(n)) || '';
}
// Auto-switch (Settings, Stream screens): a failed cut is logged and never blocks a recording.
async function autoCut(which) {
  if (!cfg.scenes.autoSwitch || sw.status !== 'connected') return;
  let target = which === 'gameplay' ? cfg.scenes.gameplay : cfg.scenes.after;
  try {
    if (which === 'gameplay' && !target && sw === obs) target = gameplaySceneName((await obs.request('GetSceneList')).scenes.map((s) => s.sceneName));
    if (!target) return;
    await sendScene(target);
  } catch (e) { log(`Could not switch ${swName()} to "${target}": ${e.message}`); }
}
// A scene change from the recorder: into Preview (the default; the operator takes it live) or straight to Program.
const scenesTo = () => (cfg.scenes && cfg.scenes.to === 'program' ? 'program' : 'preview');
async function sendScene(name) {
  if (scenesTo() === 'program') {
    await sw.setProgramScene(name);
    log(`Switched ${swName()} to "${name}"`);
  } else {
    await sw.setPreviewScene(name);
    log(`"${name}" is in ${swName()}'s Preview, ready for the transition`);
  }
}
// OBS reports the recordings folder while connected, vMix while it records; keep the last one so tools
// work with the app closed.
function recordDirectory() {
  return sw.recordDirectory || (sw === vmix ? cfg.vmix.recordDirectory : cfg.lastRecordDirectory) || '';
}
function safeFileName(name) {
  const s = String(name || '');
  if (!s || s.includes('/') || s.includes(String.fromCharCode(92)) || s.includes('..')) return '';
  return s;
}
async function handleDetectApi(route, req, res, url) {
  switch (route) {
    case 'GET /api/detect/status':
      sendJson(res, 200, { detect: detector.status(), train: trainer.status() });
      return true;
    case 'GET /api/detect/sources': {
      let sources = { inputs: [], scenes: [] };
      try { sources = await sw.listSources(); } catch { /* not connected */ }
      sendJson(res, 200, sources);
      return true;
    }
    case 'GET /api/templates':
      sendJson(res, 200, { summary: detector.store.summary(), items: detector.store.items.map(({ mask, ...t }) => t) });
      return true;
    case 'POST /api/templates/remove': {
      const { id } = await readBody(req);
      sendJson(res, 200, { ok: detector.store.remove(String(id)) });
      broadcastTrain();
      return true;
    }
    case 'GET /api/train/videos':
      sendJson(res, 200, trainer.listVideos());
      return true;
    case 'GET /api/train/queue':
      sendJson(res, 200, { pending: trainer.pending(), status: trainer.status(), templates: detector.store.summary() });
      return true;
    case 'POST /api/train/scan': {
      const body = await readBody(req);
      try {
        await trainer.startScan(String(body.path || ''), { strideMs: Number(body.strideMs) || 2500, startSec: Number(body.startSec) || 0, lanes: Number(body.lanes) || 4 });
        sendJson(res, 200, { ok: true });
      } catch (e) { sendJson(res, 409, { error: e.message }); }
      return true;
    }
    case 'POST /api/train/cancel':
      trainer.cancelScan();
      sendJson(res, 200, { ok: true });
      return true;
    case 'POST /api/train/confirm': {
      const body = await readBody(req);
      try { sendJson(res, 200, { ok: true, item: trainer.confirm(String(body.id), { isVs: body.isVs !== false, p1: body.p1, p2: body.p2 }) }); }
      catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'POST /api/train/skip': {
      const { id } = await readBody(req);
      try { sendJson(res, 200, { ok: true, item: trainer.skip(String(id)) }); } catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'POST /api/train/clear-reviewed':
      trainer.clearReviewed();
      sendJson(res, 200, { ok: true });
      return true;
    case 'GET /api/train/image': {
      const dir = url.searchParams.get('dir') === 'templates' ? detector.store.dir : detector.samplesDir;
      const file = safeFileName(url.searchParams.get('file'));
      const full = file ? path.join(dir, file) : '';
      if (!full || !full.startsWith(dir) || !fs.existsSync(full)) { sendJson(res, 404, { error: 'not found' }); return true; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(full));
      return true;
    }
    case 'GET /api/overlay/status': {
      sendJson(res, 200, await overlayStatus());
      return true;
    }
    case 'POST /api/overlay/install': {
      const body = await readBody(req);
      try { sendJson(res, 200, sw === vmix ? await installVmixOverlay(body.channel) : await installOverlay(String(body.scene || ''))); }
      catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    // Smooth picture: starts OBS's Virtual Camera (it then runs until it is stopped in OBS, since other apps
    // such as a Discord call may be using it too).
    case 'POST /api/virtualcam/start': {
      try {
        if (switcherId() === 'vmix') throw new Error('Smooth picture uses OBS\'s Virtual Camera; with vMix the picture stays on snapshots');
        const st = await obs.request('GetVirtualCamStatus');
        // obs.virtualCam is already set while a start from a moment ago is still coming up in OBS.
        if (!st.outputActive && !obs.virtualCam) {
          await obs.request('StartVirtualCam');
          log('OBS: Virtual Camera started for the Smooth picture');
        }
        obs.virtualCam = true;
        broadcast();
        sendJson(res, 200, { ok: true });
      } catch (e) { sendJson(res, 409, { error: `OBS could not start its Virtual Camera: ${e.message}` }); }
      return true;
    }
    // "Add player cam to OBS" (Settings, Player cam): body.source picks the camera input.
    // Settings, Stinger transition: take over OBS's Stinger, give it the theme's file and make it current.
    case 'POST /api/stinger/setup': {
      try {
        if (switcherId() === 'vmix') throw new Error(`vMix sets its stingers in its own settings: load ${stingerPath()} into a Stinger transition there, with the transition point at ${STINGER_POINT_MS} ms`);
        cfg.stinger = { ...cfg.stinger, enabled: true };
        saveConfig();
        sendJson(res, 200, { ok: true, stinger: await syncStinger({ makeCurrent: true, adopt: true }) });
      } catch (e) { sendJson(res, 409, { error: e.message, stinger: stingerInfo() }); }
      return true;
    }
    case 'POST /api/playercam/install': {
      const b = await readBody(req);
      try { sendJson(res, 200, await installPlayerCam(b.source)); }
      catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'POST /api/scenes/install': {
      try { sendJson(res, 200, sw === vmix ? await installVmixScenes() : await installScenes()); }
      catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'POST /api/scenes/switch': {
      const body = await readBody(req);
      try {
        if (sw.status !== 'connected') throw new Error(`${swName()} is not connected`);
        await sendScene(String(body.scene || ''));
        sendJson(res, 200, { ok: true, to: scenesTo() });
      } catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    // Audio check: make every stream scene hear a source, or unmute it.
    case 'POST /api/audio/fix': {
      const b = await readBody(req);
      try {
        if (sw !== obs || obs.status !== 'connected') throw new Error('OBS is not connected');
        await runAudioCheck();
        const s = audioState && audioState.sources.find((x) => x.name === String(b.source || ''));
        if (!s) throw new Error('That source is not in the stream scenes any more');
        const added = s.missing.length ? await audioCheck.addToScenes(obs, s.name, s.missing) : [];
        if (b.unmute && s.muted) await obs.request('SetInputMute', { inputName: s.name, inputMuted: false });
        log(`Audio: "${s.name}"${added.length ? ` added to ${added.join(', ')}` : ''}${b.unmute && s.muted ? ' unmuted' : ''}`);
        await runAudioCheck();
        broadcast();
        sendJson(res, 200, { ok: true, added });
      } catch (e) { sendJson(res, 409, { error: e.message }); }
      return true;
    }
    case 'POST /api/scenes/transition': {
      try {
        if (sw.status !== 'connected') throw new Error(`${swName()} is not connected`);
        await sw.transition();
        log(`Transition: ${swName()} Preview taken to Program`);
        sendJson(res, 200, { ok: true });
      } catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'PATCH /api/screens': {
      state.screens = cleanScreens({ ...state.screens, ...(await readBody(req)) });
      persistState();
      broadcast();
      sendJson(res, 200, { ok: true, screens: state.screens });
      return true;
    }
    case 'POST /api/overlay/remove': {
      try {
        if (sw === vmix) await vmix.removeOverlay(OVERLAY_INPUT);
        else await obs.request('RemoveInput', { inputName: OVERLAY_INPUT });
      } catch (e) { if (!/not found|does not exist/i.test(e.message)) { sendJson(res, 400, { error: e.message }); return true; } }
      overlayDemoUntil = 0;
      refreshOverlayCache();
      sendJson(res, 200, { ok: true });
      return true;
    }
    // Set, correct or remove a game's stage ({ gameId, stage }; stage '' removes), or add a game the
    // reader missed ({ stage } without gameId). A correction teaches the reader this station's look.
    case 'POST /api/current/stage': {
      const b = await readBody(req);
      const stage = String(b.stage || '');
      if (stage && !STAGES.includes(stage)) { sendJson(res, 400, { error: 'Unknown stage' }); return true; }
      const list = state.current.stages || (state.current.stages = []);
      let learned = false;
      if (b.gameId) {
        const i = list.findIndex((x) => x.gameId === String(b.gameId));
        if (i < 0) { sendJson(res, 404, { error: 'That game is no longer on the set' }); return true; }
        if (!stage) list.splice(i, 1);
        else {
          const wasAuto = list[i].auto;
          list[i] = { ...list[i], stage, auto: false, unsure: false };
          learned = detector.learnStage(list[i].gameId, stage);
          if (learned && wasAuto) log(`Stage: learned this station's ${stage} from game ${i + 1}`);
        }
      } else if (stage) {
        list.push({ gameId: `m${Date.now().toString(36)}`, stage, auto: false });
      }
      persistState();
      broadcast();
      sendJson(res, 200, { ok: true, stages: list, learned });
      return true;
    }
    // Team games: a map's mode, name and bans, a map result, or taking the last result back.
    // Team games: move the scoreboard's header (per game and mode) or the team plates up or down a few
    // pixels from the dashboard, when a game's HUD sits differently. Kept in config.json, overlay.team.
    case 'POST /api/overlay/nudge': {
      const b = await readBody(req);
      const team = cfg.overlay.team || (cfg.overlay.team = { nudge: {} });
      const nudge = team.nudge || (team.nudge = {});
      const key = b.part === 'plates' ? `${b.game || 'ow'}:plates` : `${b.game || 'ow'}:${String(b.mode || '').slice(0, 30)}`;
      const next = b.reset ? 0 : Math.max(-80, Math.min(80, (Number(nudge[key]) || 0) + (Number(b.delta) || 0)));
      if (next) nudge[key] = next; else delete nudge[key];
      saveConfig();
      broadcast();
      sendJson(res, 200, { ok: true, key, value: next });
      return true;
    }
    case 'POST /api/current/map': {
      const b = await readBody(req);
      if (!isTeamGame(state.current.game)) { sendJson(res, 400, { error: 'Maps are for team games (Overwatch, Marvel Rivals)' }); return true; }
      try {
        const s = applyMapAction(state.current, state.current.game, b);
        persistState();
        broadcast();
        sendJson(res, 200, { ok: true, series: s });
      } catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    case 'POST /api/current/score': {
      // +1 / -1 on one side of the scoreboard (wins in the set).
      const { side, delta } = await readBody(req);
      const n = Number(side) === 2 ? 2 : 1;
      setScore(n, (state.current[`score${n}`] || 0) + (Number(delta) || 0));
      persistState();
      broadcast();
      sendJson(res, 200, { ok: true, score1: state.current.score1, score2: state.current.score2 });
      return true;
    }
    case 'POST /api/recorded/toggle': {
      // Undo (or set) the "recorded" mark on a set, e.g. after a test recording against a real bracket.
      const { setId } = await readBody(req);
      const id = String(setId || '');
      if (!id) { sendJson(res, 400, { error: 'setId required' }); return true; }
      const had = state.recordedSetIds.includes(id);
      state.recordedSetIds = had ? state.recordedSetIds.filter((x) => x !== id) : [...state.recordedSetIds, id];
      persistState();
      broadcast();
      sendJson(res, 200, { ok: true, recorded: !had });
      return true;
    }
    // Post-event upload package for the YouTube Studio helper (served with CORS so studio.youtube.com can read it).
    case 'GET /api/upload-package': {
      const ev = String(url.searchParams.get('event') || '');
      const dir = ev && recordDirectory() ? path.join(recordDirectory(), sanitizeFilename(ev), '_upload') : '';
      if (!dir || !fs.existsSync(path.join(dir, 'upload-manifest.csv'))) { sendJson(res, 404, { error: 'No upload package for that event' }); return true; }
      const lines = fs.readFileSync(path.join(dir, 'upload-manifest.csv'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).slice(1);
      const parse = (line) => {
        const out = []; let cur = ''; let q = false;
        for (let i = 0; i < line.length; i += 1) {
          const ch = line[i];
          if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch; }
          else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
        }
        out.push(cur);
        return out;
      };
      const thumbs = fs.existsSync(path.join(dir, 'thumbnails')) ? fs.readdirSync(path.join(dir, 'thumbnails')).filter((f) => f.endsWith('.png')) : [];
      const items = lines.map(parse).map((r) => {
        const n = String(r[0]).padStart(2, '0');
        const thumb = thumbs.find((t) => t.startsWith(`${n} - `));
        let description = '';
        try { description = fs.readFileSync(path.join(dir, 'descriptions', r[14]), 'utf8'); } catch { description = ''; }
        return {
          n: Number(r[0]), title: r[1].replace(/\.mp4$/i, ''), description,
          thumbnailUrl: thumb ? `http://localhost:${cfg.port || 8420}/api/upload-package/thumb?event=${encodeURIComponent(ev)}&file=${encodeURIComponent(thumb)}` : null,
        };
      });
      const body = JSON.stringify(items);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      res.end(body);
      return true;
    }
    case 'GET /api/upload-package/thumb': {
      const ev = String(url.searchParams.get('event') || '');
      const file = safeFileName(url.searchParams.get('file'));
      const full = ev && file && recordDirectory() ? path.join(recordDirectory(), sanitizeFilename(ev), '_upload', 'thumbnails', file) : '';
      if (!full || !fs.existsSync(full)) { sendJson(res, 404, { error: 'not found' }); return true; }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(full));
      return true;
    }
    case 'POST /api/obs/enable-websocket':
      try {
        const r = await obsfind.enableWebsocket(cfg.obs.settingsFile || '');
        log(`OBS: WebSocket server turned on in OBS's settings (port ${r.port}); it starts with OBS`);
        await tryObsAutoConfig({ force: true });
        sendJson(res, 200, { ok: true, port: r.port });
      } catch (e) { sendJson(res, 409, { error: e.message }); }
      return true;
    case 'POST /api/obs/find': {
      await tryObsAutoConfig({ force: true });
      sendJson(res, 200, { ok: true, ...obsAuto });
      return true;
    }
    // Checks a start.gg token (the one typed in Settings, or the saved one) and says whose it is.
    case 'POST /api/startgg/check-token': {
      const body = await readBody(req);
      const token = String(body.token || '').trim() || cfg.startgg.token;
      if (!token) { sendJson(res, 400, { error: 'Paste a token first' }); return true; }
      try {
        const data = await gql('query { currentUser { id slug player { gamerTag } } }', {}, token);
        const u = data && data.currentUser;
        sendJson(res, 200, { ok: true, gamerTag: (u && u.player && u.player.gamerTag) || (u && u.slug) || 'your account' });
      } catch (e) { sendJson(res, 400, { error: e.kind === 'auth' ? 'start.gg turned that token down: copy it again, or make a new one' : e.message }); }
      return true;
    }
    // Removes the token from this PC (for a borrowed PC, or before handing a station on). Other copies
    // that are open keep theirs in memory until they close.
    case 'POST /api/startgg/forget-token': {
      try { pctoken.clear(); } catch (e) { sendJson(res, 500, { error: `Could not remove the saved token: ${e.message}` }); return true; }
      cfg.startgg.token = '';
      spareToken = '';
      tokenOnPc = false;
      tokenSavedAt = null;
      saveConfig();
      log('start.gg: token removed from this PC');
      syncStartgg();
      broadcast();
      sendJson(res, 200, { ok: true });
      return true;
    }
    case 'POST /api/startgg/import': {
      const body = await readBody(req);
      try { sendJson(res, 200, { ok: true, ...(await importTournament(String(body.url || ''))) }); }
      catch (e) { sendJson(res, 400, { error: e.message }); }
      return true;
    }
    default:
      return false;
  }
}

// ---------- detector sample frames: keep the folder under a size cap ----------
let samplesInfo = { bytes: 0, files: 0, checkedAt: null, maxMb: 0, removed: 0 };
function protectedSampleFiles() {
  const keep = new Set();
  for (const q of trainer.queue || []) {
    if (q.status !== 'pending') continue;
    for (const f of [q.frameFile, q.p1 && q.p1.maskFile, q.p1 && q.p1.cropFile, q.p1 && q.p1.hudCropFile, q.p2 && q.p2.maskFile, q.p2 && q.p2.cropFile, q.p2 && q.p2.hudCropFile]) if (f) keep.add(f);
  }
  return keep;
}
// Oldest frames go first; frames still waiting for review are never touched. clearAll removes every unreferenced frame.
function sweepSamples({ clearAll = false } = {}) {
  const dir = detector.samplesDir;
  let entries = [];
  try {
    entries = fs.readdirSync(dir).map((f) => { try { const st = fs.statSync(path.join(dir, f)); return st.isFile() ? { f, size: st.size, mtime: st.mtimeMs } : null; } catch { return null; } }).filter(Boolean);
  } catch { entries = []; }
  const keep = protectedSampleFiles();
  const maxMb = Math.max(0, Number(cfg.detect.samplesMaxMb) || 0);
  let total = entries.reduce((sum, e) => sum + e.size, 0);
  let removed = 0;
  if (clearAll || (maxMb > 0 && total > maxMb * 1048576)) {
    const victims = entries.filter((e) => !keep.has(e.f)).sort((a, b) => a.mtime - b.mtime);
    for (const v of victims) {
      if (!clearAll && total <= maxMb * 1048576 * 0.9) break;
      try { fs.unlinkSync(path.join(dir, v.f)); total -= v.size; removed += 1; } catch { /* in use */ }
    }
  }
  samplesInfo = { bytes: total, files: entries.length - removed, checkedAt: nowIso(), maxMb, removed };
  if (removed) log(`Detector samples: removed ${removed} old frames, ${(total / 1048576).toFixed(0)} MB left`);
  return samplesInfo;
}
// ---------- updates (Settings, Check for updates, then Update now) ----------
// TEC_UPDATE_API points the check at another releases/latest URL, for testing the updater without publishing.
const updater = new Updater({ root: ROOT, dataDir: DATA_DIR, version: APP_VERSION, repoUrl: REPO_URL, apiUrl: process.env.TEC_UPDATE_API, log, onChange: () => broadcast() });
function updateBlocker() {
  if (state.rec.active || stopInProgress) return 'Finish the recording first: End & Save, then update.';
  if (testRec && testRec.running) return 'Wait for the test recording to finish.';
  if (trainer.isScanning()) return 'Wait for the training scan to finish, or cancel it.';
  if (state.log.some((e) => e.status === 'saving')) return 'Wait for the last recording to finish saving.';
  return '';
}
async function installUpdate() {
  const busy = updateBlocker();
  if (busy) throw new Error(busy);
  const version = await updater.install();
  if (!underSupervisor()) {
    updater.set({ stage: 'installed-manual' }, true);
    return;
  }
  // The supervisor starts the new version in this same window as soon as this process exits.
  updater.set({ stage: 'restarting' }, true);
  log(`Restarting to run v${version}...`);
  setTimeout(() => { persistState(); process.exit(RESTART_CODE); }, 1500);
}

// ---------- character art packs (downloaded on demand, never shipped) ----------
let artJob = null;
// The file counts come from listing the pack folders (about 700 portraits), so they are read once and
// again after a download, rather than on every state update.
let artCounts = null;
function artStatus() {
  if (!artCounts) artCounts = { portrait: art.packStatus(DATA_DIR, 'portrait'), icon: art.packStatus(DATA_DIR, 'icon') };
  return { ...artCounts, job: artJob, source: art.SOURCE_URL };
}
function startArtDownload(pack) {
  if (artJob && artJob.running) throw new Error('A download is already running');
  artJob = { pack, running: true, total: 0, done: 0, failed: 0, error: '', startedAt: nowIso() };
  broadcast();
  let lastSent = 0;
  art.downloadPack(DATA_DIR, pack, (prog) => {
    Object.assign(artJob, prog);
    if (prog.done - lastSent >= 40) { lastSent = prog.done; broadcast(); }
  })
    .then((r) => { Object.assign(artJob, r, { running: false }); const n = detector.reloadArt(); log(`Character art: ${r.done} files in ${r.dir} (${n} portraits loaded)`); })
    .catch((e) => { artJob.running = false; artJob.error = e.message; log('Character art download failed:', e.message); })
    .finally(() => { artCounts = null; broadcast(); });
}

// ---------- dashboard access ----------
// The dashboard listens on localhost only unless network.lan is on. Requests from other devices then need the PIN:
// the dashboard stores it as a cookie after POST /api/pin; the overlay page can carry it as ?pin= in its URL.
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function isLocalRequest(req) { return LOCAL_ADDRESSES.has(req.socket.remoteAddress || ''); }
function pinMatches(given) {
  const pin = String((cfg.network && cfg.network.pin) || '');
  const g = String(given || '');
  return pin.length > 0 && g.length === pin.length && crypto.timingSafeEqual(Buffer.from(g), Buffer.from(pin));
}
function requestHasPin(req, url) {
  if (!cfg.network || !cfg.network.pin) return true;
  const cookie = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith('tec_pin='));
  const given = url.searchParams.get('pin') || req.headers['x-pin'] || (cookie ? decodeURIComponent(cookie.slice(8)) : '');
  return pinMatches(given);
}
function listenHost() { return cfg.network && cfg.network.lan ? '0.0.0.0' : '127.0.0.1'; }
function rebindServer() {
  for (const c of sseClients) { try { c.end(); } catch { /* already gone */ } }
  sseClients.clear();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => server.listen(cfg.port, listenHost(), () => {
    log(`Dashboard now ${cfg.network.lan ? 'open to this network' : 'on this PC only'} (${listenHost()}:${cfg.port})`);
    for (const u of (cfg.network.lan ? lanUrls() : [])) log(`  also on this network: ${u}`);
  }));
}

// ---------- Stream Deck ----------
// Every action is a plain link, http://localhost:8420/deck/<key>/<action>, so a Stream Deck key (the Stream Deck
// app's Website action with "GET request in background" ticked) or Bitfocus Companion (Generic HTTP) can press
// it. The key keeps web pages open in a browser on this PC from pressing them; New key in Settings changes it.
function deckKey() {
  if (!cfg.deck || !/^[a-f0-9]{12}$/.test(cfg.deck.key || '')) {
    cfg.deck = { ...(cfg.deck || {}), key: crypto.randomBytes(6).toString('hex') };
    saveConfig();
  }
  return cfg.deck.key;
}
const DECK_ACTIONS = [
  ['transition', 'Transition: take Preview live'],
  ['scene/gameplay', 'Gameplay scene'],
  ['scene/starting', 'Starting Soon scene'],
  ['scene/brb', 'BRB scene'],
  ['scene/end', 'End scene'],
  ['scene/casters', 'Casters scene'],
  ['replay', 'REPLAY: save the last seconds'],
  ['replay/play', 'Play last replay on air'],
  ['replay/back', 'Back from the replay'],
  ['record/toggle', 'Start recording / End & Save'],
  ['score/1/up', 'Team 1 +1 (wins, maps or stocks)'],
  ['score/1/down', 'Team 1 -1'],
  ['score/2/up', 'Team 2 +1'],
  ['score/2/down', 'Team 2 -1'],
  ['map/1/won', 'Team 1 won the map (Overwatch, Marvel Rivals)'],
  ['map/2/won', 'Team 2 won the map'],
  ['map/undo', 'Undo last map'],
];
function deckInfo() {
  const base = `http://localhost:${cfg.port || 8420}/deck/${deckKey()}`;
  return { base, actions: DECK_ACTIONS.map(([path, label]) => ({ label, url: `${base}/${path}` })) };
}
// The scene a Stream Deck key names: gameplay, starting, brb, end, casters or replay, else a scene by its name.
async function deckScene(word) {
  const scenes = sw === obs ? (await obs.request('GetSceneList')).scenes.map((s) => s.sceneName) : (sw.scenes || []);
  const w = String(word || '').toLowerCase();
  const screen = SCREENS.find((s) => s.id === w);
  const name = w === 'gameplay' ? gameplaySceneName(scenes) : screen ? screen.scene : w === 'replay' ? REPLAY_SCENE
    : scenes.find((n) => n.toLowerCase() === w) || '';
  if (!name || !scenes.includes(name)) throw new Error(`No "${word}" scene in ${swName()}`);
  return name;
}
async function handleDeck(req, res, url) {
  const text = (code, body) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  const [, key, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!key || key !== deckKey()) return text(403, 'Wrong Stream Deck key: copy the links again from Settings, Stream Deck');
  const action = rest.join('/').toLowerCase();
  const need = () => { if (sw.status !== 'connected') throw new Error(`${swName()} is not connected`); };
  try {
    let done = '';
    if (action === 'transition') {
      need();
      await sw.transition();
      done = 'Preview taken to Program';
    } else if (rest[0] === 'scene' && rest[1]) {
      need();
      const name = await deckScene(rest.slice(1).join('/'));
      await sendScene(name);
      done = `"${name}" sent to ${scenesTo() === 'program' ? 'Program' : 'Preview'}`;
    } else if (action === 'replay' || action === 'replay/save') {
      await replay.save();
      done = 'Replay saved';
    } else if (action === 'replay/play') {
      await replay.play('', undefined);
      done = 'Last replay on air';
    } else if (action === 'replay/back') {
      await replay.back();
      done = 'Back from the replay';
    } else if (action === 'record/start' || (action === 'record/toggle' && !state.rec.active)) {
      await startRecording();
      done = 'Recording';
    } else if (action === 'record/stop' || action === 'record/toggle') {
      await stopRecording();
      done = 'Ended and saved';
    } else if (rest[0] === 'score' && /^[12]$/.test(rest[1] || '') && /^(up|down)$/.test(rest[2] || '')) {
      const n = rest[1] === '2' ? 2 : 1;
      setScore(n, (state.current[`score${n}`] || 0) + (rest[2] === 'up' ? 1 : -1));
      persistState();
      broadcast();
      done = `${state.current.score1} - ${state.current.score2}`;
    } else if (rest[0] === 'map' && (action === 'map/undo' || (/^[12]$/.test(rest[1] || '') && rest[2] === 'won'))) {
      if (!isTeamGame(state.current.game)) throw new Error('Maps are for team games (Overwatch, Marvel Rivals)');
      applyMapAction(state.current, state.current.game, action === 'map/undo' ? { action: 'undo' } : { action: 'win', side: Number(rest[1]) });
      persistState();
      broadcast();
      done = action === 'map/undo' ? 'Last map undone' : `Map to ${state.current[`p${rest[1]}`] || `Team ${rest[1]}`}`;
    } else return text(404, `No Stream Deck action "${action}". The list is in Settings, Stream Deck`);
    log(`Stream Deck: ${done}`);
    return text(200, `OK: ${done}`);
  } catch (e) {
    log(`Stream Deck (${action}): ${e.message}`);
    return text(409, `Error: ${e.message}`);
  }
}
async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  switch (route) {
    case 'GET /api/state': return sendJson(res, 200, snapshot());
    case 'GET /api/bracket': return sendJson(res, 200, bracketPayload());
    case 'GET /api/fighters': return sendJson(res, 200, readJson(FIGHTERS_PATH, []));
    case 'GET /api/log': return sendJson(res, 200, state.log);
    case 'GET /api/config': return sendJson(res, 200, publicConfig());
    // Settings, Stream Deck: the links, and a new key (the old links stop working).
    case 'GET /api/deck': return sendJson(res, 200, deckInfo());
    case 'POST /api/deck/new-key':
      cfg.deck = { ...(cfg.deck || {}), key: '' };
      return sendJson(res, 200, deckInfo());
    case 'GET /api/events': {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      res.full = url.searchParams.get('full') === '1';
      if (res.full) { sseSend(res, 'log', logPayload()); sseSend(res, 'replays', replaysPayload()); }
      sseSend(res, 'state', coreSnapshot());
      sseSend(res, 'bracket', bracketPayload());
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return undefined;
    }
    case 'PUT /api/config':
      try { updateConfig(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, config: publicConfig() });
    case 'PATCH /api/current':
      patchCurrent(await readBody(req));
      return sendJson(res, 200, { ok: true, current: state.current, preview: buildLabel(state.current) });
    case 'POST /api/current/clear':
      // The set format (Bo1/Bo3/Bo5) is a property of the day, not the set, so it survives a clear.
      state.current = { ...emptyCurrent(), bestOf: state.current.bestOf || 1 };
      detector.resetLocks();
      persistState();
      broadcast();
      return sendJson(res, 200, { ok: true });
    case 'POST /api/current/swap': {
      const c = state.current;
      [c.p1, c.p2] = [c.p2, c.p1];
      [c.chars1, c.chars2] = [c.chars2, c.chars1];
      [c.auto1, c.auto2] = [c.auto2 || [], c.auto1 || []];
      [c.score1, c.score2] = [c.score2 || 0, c.score1 || 0];
      [c.wins1, c.wins2] = [c.wins2 || 0, c.wins1 || 0];
      persistState();
      broadcast();
      return sendJson(res, 200, { ok: true, current: state.current });
    }
    case 'PUT /api/local-bracket':
      try { localBracket.update(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true });
    case 'POST /api/local-bracket/result':
      try { localBracket.result(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true });
    case 'POST /api/local-bracket/clear':
      try { localBracket.clear((await readBody(req)).division); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true });
    case 'POST /api/local-bracket/load': {
      // Puts a match from the local bracket on the scoreboard, as picking a start.gg set does.
      const { division, match } = await readBody(req);
      let set;
      try { set = localBracket.setFor(division, match); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      const same = state.current.setId === set.setId;
      state.current = {
        ...emptyCurrent(), ...(same ? state.current : {}),
        setId: set.setId, setLetter: '', round: set.round, p1: set.p1, p2: set.p2,
        bestOf: state.current.bestOf || 1, source: 'local', game: state.current.game || cfg.game || 'ssbu', eventName: '',
      };
      detector.resetLocks();
      persistState();
      broadcast();
      return sendJson(res, 200, { ok: true, current: state.current });
    }
    case 'POST /api/select-set': {
      const { id } = await readBody(req);
      const s = bracket.sets.find((x) => x.id === String(id));
      if (!s) return sendJson(res, 404, { error: 'Set not found' });
      selectSet(s);
      return sendJson(res, 200, { ok: true, current: state.current });
    }
    case 'POST /api/record/start':
      try { await startRecording(); return sendJson(res, 200, { ok: true, rec: state.rec }); } catch (e) { return sendJson(res, 409, { error: e.message }); }
    case 'POST /api/record/stop':
      try { const entry = await stopRecording(); return sendJson(res, 200, { ok: true, entry }); } catch (e) { return sendJson(res, 409, { error: e.message }); }
    case 'POST /api/startgg/sync':
      syncStartgg();
      return sendJson(res, 200, { ok: true });
    case 'POST /api/log/retry': {
      const { id } = await readBody(req);
      const entry = state.log.find((x) => x.id === id);
      if (!entry) return sendJson(res, 404, { error: 'Entry not found' });
      if (entry.status === 'saving') return sendJson(res, 409, { error: 'Already saving' });
      finalizeEntry(entry);
      return sendJson(res, 200, { ok: true });
    }
    case 'POST /api/pin': {
      const { pin } = await readBody(req);
      if (!pinMatches(pin)) return sendJson(res, 401, { error: 'Wrong PIN', pinRequired: true });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `tec_pin=${encodeURIComponent(pin)}; Path=/; SameSite=Lax; Max-Age=2592000` });
      return res.end('{"ok":true}');
    }
    case 'GET /api/version': return sendJson(res, 200, { version: APP_VERSION, repo: REPO_URL });
    case 'POST /api/update/check':
      try { return sendJson(res, 200, await updater.check()); } catch (e) { return sendJson(res, 200, { version: APP_VERSION, error: e.message }); }
    case 'POST /api/update/install': {
      const busy = updateBlocker() || updater.blocker();
      if (busy) return sendJson(res, 409, { error: busy });
      if (updater.status() && updater.status().running) return sendJson(res, 409, { error: 'An update is already running' });
      // Runs in the background; progress reaches the dashboard through the state stream.
      installUpdate().catch(() => { /* the error is in updater.status() */ });
      return sendJson(res, 200, { ok: true });
    }
    case 'GET /api/diagnostics': {
      const snap = snapshot();
      const conf = publicConfig();
      delete conf.gameList;
      conf.network = { ...(conf.network || {}), pin: conf.network && conf.network.pin ? '(set)' : '' };
      const body = {
        generatedAt: nowIso(),
        app: { name: 'TEC Match Recorder', version: APP_VERSION, node: process.version, platform: `${os.platform()} ${os.release()}`, arch: os.arch(), uptimeSec: Math.round(process.uptime()) },
        config: conf,
        switcher: snap.sw,
        startgg: { ...snap.startgg, events: (snap.startgg.events || []).map((e) => e.name || e.slug || e) },
        disk: snap.disk, detect: snap.detect, train: snap.train,
        art: { portraitFiles: snap.art.portrait.files, iconFiles: snap.art.icon.files },
        samples: samplesInfo, testRecording: testRec,
        mode: snap.mode,
        replay: { ...snap.replay, events: snap.replay.events.slice(0, 10) },
        live: snap.live,
        recentRecordings: state.log.slice(0, 20).map((e) => ({ ts: e.ts, status: e.status, error: e.error, title: e.title, filename: e.filename, durationSec: e.durationSec })),
        log: logLines.slice(-300),
      };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="tec-recorder-diagnostics-${localDate()}-${localTime()}.json"` });
      return res.end(JSON.stringify(body, null, 2));
    }
    case 'POST /api/record/test': {
      const { seconds } = await readBody(req);
      try { return sendJson(res, 200, await testRecording(seconds)); } catch (e) { return sendJson(res, 409, { error: e.message }); }
    }
    case 'GET /api/detect/samples': return sendJson(res, 200, sweepSamples());
    case 'POST /api/detect/samples/clear': return sendJson(res, 200, sweepSamples({ clearAll: true }));
    case 'GET /api/art/status': return sendJson(res, 200, artStatus());
    case 'POST /api/art/download': {
      const { pack = 'portrait' } = await readBody(req);
      try { startArtDownload(pack); } catch (e) { return sendJson(res, 409, { error: e.message }); }
      return sendJson(res, 200, { ok: true, art: artStatus() });
    }
    case 'POST /api/open-folder':
      return sendJson(res, 200, { ok: true, dir: openFolder() });
    case 'POST /api/branding/logo':
      try { saveLogo(await readRawBody(req, 15 * 1048576), req.headers['content-type'], themeParam(url)); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    case 'POST /api/branding/logo/startgg':
      try { const r = await fetchStartggLogo(themeParam(url)); return sendJson(res, 200, { ok: true, ...r, branding: brandingInfo() }); } catch (e) { return sendJson(res, 409, { error: e.message }); }
    case 'POST /api/branding/photo':
      try { savePhoto(await readRawBody(req, 15 * 1048576), req.headers['content-type']); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    case 'DELETE /api/branding/photo':
      removePhoto();
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    case 'POST /api/branding/stinger':
      try { saveHostStinger(await readRawBody(req, 30 * 1048576), req.headers['content-type']); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, stinger: stingerInfo() });
    case 'DELETE /api/branding/stinger':
      removeHostStinger();
      return sendJson(res, 200, { ok: true, stinger: stingerInfo() });
    case 'DELETE /api/branding/logo':
      removeLogo(themeParam(url));
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    // Team logos: POST ?name= with the image as the body, PATCH { file, name } renames, DELETE ?file= removes.
    case 'POST /api/team-logos':
      try { saveTeamLogo(await readRawBody(req, 15 * 1048576), req.headers['content-type'], url.searchParams.get('name')); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    case 'PATCH /api/team-logos': {
      const b = await readBody(req);
      try { renameTeamLogo(String(b.file || ''), b.name); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    }
    case 'DELETE /api/team-logos':
      removeTeamLogo(String(url.searchParams.get('file') || ''));
      return sendJson(res, 200, { ok: true, branding: brandingInfo() });
    default:
      if (await handleReplayApi(route, req, res, url)) return undefined;
      if (await handleDetectApi(route, req, res, url)) return undefined;
      return sendJson(res, 404, { error: `No route ${route}` });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/pin' && !isLocalRequest(req) && !requestHasPin(req, url)) {
      return sendJson(res, 401, { error: 'This dashboard needs the PIN from Settings on the recording PC', pinRequired: true });
    }
    if (url.pathname.startsWith('/deck/')) await handleDeck(req, res, url);
    else if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(res, url.pathname, url);
  } catch (e) {
    log('Request failed:', e.message);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${cfg.port} is already in use. Is the recorder already running?`);
  else console.error('Server error:', e.message);
  process.exit(1);
});

// ---------- startup ----------
process.on('uncaughtException', (e) => log('Unexpected error:', e));
process.on('unhandledRejection', (e) => log('Unexpected error:', e));

fs.mkdirSync(DATA_DIR, { recursive: true });
for (const entry of state.log) {
  if (entry.status === 'saving') { entry.status = 'error'; entry.error = 'The app was restarted before this file was renamed'; }
}
setTimeout(() => {
  for (const entry of state.log) {
    if (entry.status === 'error' && entry.sourcePath && fs.existsSync(entry.sourcePath)) finalizeEntry(entry);
  }
}, 3000);

server.listen(cfg.port, listenHost(), () => {
  log(`TEC Match Recorder: dashboard at http://localhost:${cfg.port}`);
  if (cfg.network.lan) for (const u of lanUrls()) log(`  also on this network: ${u} (PIN required)`);
  else log('  other devices cannot open it; turn on network access in Settings if you need a phone or a second laptop');
  sw.connect();
  schedulePoll();
  syncStartgg();
  checkDisk();
  setInterval(checkDisk, 30000);
  sweepSamples();
  setInterval(sweepSamples, 10 * 60 * 1000);
  // The overlay check is one cheap read in vMix but a walk through every scene in OBS: every 10 s vs 30 s.
  let overlayTicks = 0;
  setInterval(() => {
    overlayTicks += 1;
    if (sw.status === 'connected' && (sw === vmix || overlayTicks % 3 === 0)) refreshOverlayCache();
  }, 10000);
  detector.start();
  if (OPEN_BROWSER && process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', `http://localhost:${cfg.port}`], { detached: true, stdio: 'ignore' }).unref();
  }
});
