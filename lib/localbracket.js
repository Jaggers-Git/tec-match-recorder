'use strict';
// Local bracket: a 16-player double-elimination bracket kept on this PC, for events that run their bracket on
// paper or in a spreadsheet rather than on start.gg (Northside ISD's Fall 2026 Championships, two divisions of
// 16). The match numbers follow the printed sheet those events use: 1-8, 13-16, 23-24 and 28 on the main
// bracket; 9-12, 17-22, 25-27 and 29 on the Redemption (losers) bracket; then the grand final and, when the
// station turns it on, a reset if the Redemption winner takes the first grand final.
//
// Players are typed one per line in seed-sheet order (top of match 1 down to the bottom of match 8), as
// "Sam R. [Lincoln]": the name, then the school in square brackets. A blank line is a bye: the other
// player goes through on their own. Each result is stored as the winning player's slot (0-15), so a result
// whose match no longer has that player (an earlier result was changed) drops away by itself.

const fs = require('fs');

const W = (n) => ({ w: n });
const L = (n) => ({ l: n });
const P = (i) => ({ p: i });
// The bracket's shape: each match's two sides, where a side is a seed slot, the winner of a match or the loser
// of one. `col` and `row` place it on the bracket screen (`row` in match heights, halves allowed).
const MATCHES = [
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n, a: P((n - 1) * 2), b: P((n - 1) * 2 + 1), part: 'main', col: 0, row: n - 1, round: 'Round 1' })),
  { n: 13, a: W(1), b: W(2), part: 'main', col: 1, row: 0.5, round: 'Round 2' },
  { n: 14, a: W(3), b: W(4), part: 'main', col: 1, row: 2.5, round: 'Round 2' },
  { n: 15, a: W(5), b: W(6), part: 'main', col: 1, row: 4.5, round: 'Round 2' },
  { n: 16, a: W(7), b: W(8), part: 'main', col: 1, row: 6.5, round: 'Round 2' },
  { n: 23, a: W(13), b: W(14), part: 'main', col: 2, row: 1.5, round: 'Semifinal' },
  { n: 24, a: W(15), b: W(16), part: 'main', col: 2, row: 5.5, round: 'Semifinal' },
  { n: 28, a: W(23), b: W(24), part: 'main', col: 3, row: 3.5, round: 'Final' },
  { n: 9, a: L(1), b: L(2), part: 'red', col: 0, row: 0, round: 'Round 1' },
  { n: 10, a: L(3), b: L(4), part: 'red', col: 0, row: 1, round: 'Round 1' },
  { n: 11, a: L(5), b: L(6), part: 'red', col: 0, row: 2, round: 'Round 1' },
  { n: 12, a: L(7), b: L(8), part: 'red', col: 0, row: 3, round: 'Round 1' },
  { n: 20, a: L(16), b: W(9), part: 'red', col: 1, row: 0, round: 'Round 2' },
  { n: 19, a: L(15), b: W(10), part: 'red', col: 1, row: 1, round: 'Round 2' },
  { n: 18, a: L(14), b: W(11), part: 'red', col: 1, row: 2, round: 'Round 2' },
  { n: 17, a: L(13), b: W(12), part: 'red', col: 1, row: 3, round: 'Round 2' },
  { n: 22, a: W(20), b: W(19), part: 'red', col: 2, row: 0.5, round: 'Round 3' },
  { n: 21, a: W(18), b: W(17), part: 'red', col: 2, row: 2.5, round: 'Round 3' },
  { n: 25, a: L(23), b: W(22), part: 'red', col: 3, row: 0.5, round: 'Round 4' },
  { n: 26, a: L(24), b: W(21), part: 'red', col: 3, row: 2.5, round: 'Round 4' },
  { n: 27, a: W(25), b: W(26), part: 'red', col: 4, row: 1.5, round: 'Semifinal' },
  { n: 29, a: L(28), b: W(27), part: 'red', col: 5, row: 1.5, round: 'Final' },
  { n: 30, a: W(28), b: W(29), part: 'gf', col: 6, row: 0, round: 'Grand Final' },
  { n: 31, a: W(28), b: W(29), part: 'gf', col: 6, row: 1, round: 'Grand Final Reset' },
];
const BY_N = new Map(MATCHES.map((m) => [m.n, m]));
const SIZE = 16;
const DEFAULT_DIVISIONS = [
  { id: 'ms', name: 'Middle School' },
  { id: 'hs', name: 'High School' },
];

const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
// "Sam R. [Lincoln]" -> { name: 'Sam R.', school: 'Lincoln' }; a line without brackets is all name.
function splitPlayer(line) {
  const s = clean(line, 80);
  const m = /^(.*?)\s*[[(]([^\])]*)[\])]\s*$/.exec(s);
  return m ? { name: m[1].trim(), school: m[2].trim() } : { name: s, school: '' };
}

function create({ file, onChange = () => {} }) {
  let data = { divisions: [], featured: '' };
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first start: the two default divisions */ }
  function normalize(d) {
    const src = d && typeof d === 'object' ? d : {};
    const list = Array.isArray(src.divisions) && src.divisions.length ? src.divisions : DEFAULT_DIVISIONS;
    const divisions = list.slice(0, 4).map((x, i) => {
      const players = Array.from({ length: SIZE }, (_, k) => clean((x.players || [])[k], 80));
      const winners = {};
      for (const [k, v] of Object.entries(x.winners || {})) if (BY_N.has(Number(k)) && Number.isInteger(v) && v >= 0 && v < SIZE) winners[k] = v;
      return {
        id: clean(x.id, 12).replace(/[^a-z0-9_-]/gi, '') || `d${i + 1}`,
        name: clean(x.name, 40) || `Division ${i + 1}`,
        players,
        winners,
        reset: !!x.reset,
      };
    });
    const featured = divisions.some((x) => x.id === src.featured) ? src.featured : (divisions[0] || {}).id || '';
    return { divisions, featured, title: clean(src.title, 60) };
  }
  data = normalize(data);
  // Who plays in each match, from the seed slots and the results so far. A result whose winner is not one of
  // the match's two players any more is dropped, and so are the results that depended on it.
  function resolve(div) {
    const out = new Map();
    const side = (ref) => {
      if (ref.p !== undefined) return { slot: ref.p, bye: !div.players[ref.p] };
      const m = out.get(ref.w || ref.l);
      if (!m || m.winner == null) return null;
      if (ref.w) return m.winnerSide;
      return m.loserSide;
    };
    let changed = false;
    for (const def of MATCHES.slice().sort((x, y) => order(x) - order(y))) {
      const a = side(def.a);
      const b = side(def.b);
      let winner = null;
      let auto = false;
      if (a && b) {
        if (a.bye && b.bye) { winner = a.slot; auto = true; }
        else if (a.bye) { winner = b.slot; auto = true; }
        else if (b.bye) { winner = a.slot; auto = true; }
        else if (div.winners[def.n] === a.slot || div.winners[def.n] === b.slot) winner = div.winners[def.n];
      }
      if (def.n === 31 && !(div.reset && out.get(30) && out.get(30).winner != null && out.get(30).winnerSide === out.get(30).b)) {
        // The reset is played only when it's turned on and the Redemption side won the first grand final.
        out.set(31, { def, a, b, winner: null, off: true });
        if (div.winners[31] !== undefined) { delete div.winners[31]; changed = true; }
        continue;
      }
      if (!auto && winner == null && div.winners[def.n] !== undefined) { delete div.winners[def.n]; changed = true; }
      const winnerSide = winner == null ? null : (a && a.slot === winner ? a : b);
      const loserSide = winner == null ? null : (winnerSide === a ? b : a);
      out.set(def.n, { def, a, b, winner, winnerSide, loserSide, auto });
    }
    return { out, changed };
  }
  // Matches in the order they can be decided (the printed numbers almost are; 28 and 29 come before 30).
  function order(def) { return def.n; }
  function champion(div, out) {
    const gf = out.get(30);
    if (!gf || gf.winner == null) return null;
    const reset = out.get(31);
    if (reset && !reset.off) return reset.winner == null ? null : reset.winner;
    return gf.winner;
  }
  function view() {
    let dirty = false;
    const divisions = data.divisions.map((div) => {
      const { out, changed } = resolve(div);
      dirty = dirty || changed;
      const who = (s) => (s && !s.bye ? { slot: s.slot, line: div.players[s.slot], ...splitPlayer(div.players[s.slot]) } : s && s.bye ? { slot: s.slot, bye: true } : null);
      const matches = MATCHES.map((def) => {
        const m = out.get(def.n);
        return {
          n: def.n, part: def.part, col: def.col, row: def.row, round: def.round,
          a: who(m.a), b: who(m.b), winner: m.winner, auto: !!m.auto, off: !!m.off,
          // Where an empty side's player will come from, for the screen ("Loser of 16").
          fromA: refText(def.a), fromB: refText(def.b),
          ready: !!(m.a && m.b && !m.a.bye && !m.b.bye) && !m.off,
        };
      });
      const champ = champion(div, out);
      return {
        id: div.id, name: div.name, reset: div.reset, players: div.players.slice(),
        filled: div.players.filter(Boolean).length,
        matches,
        champion: champ == null ? null : { slot: champ, ...splitPlayer(div.players[champ]) },
      };
    });
    if (dirty) save();
    return { divisions, featured: data.featured, title: data.title };
  }
  function refText(ref) {
    if (ref.p !== undefined) return '';
    return ref.w ? `Winner of ${ref.w}` : `Loser of ${ref.l}`;
  }
  function save() {
    try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch { /* the next change tries again */ }
  }
  const find = (id) => {
    const div = data.divisions.find((x) => x.id === id);
    if (!div) throw new Error('No such division');
    return div;
  };
  function changed() { save(); onChange(); }
  return {
    view,
    // Settings for one division: its name, its 16 players (text, one per line) and the reset switch.
    update(body) {
      const b = body || {};
      if (b.featured !== undefined) { find(String(b.featured)); data.featured = String(b.featured); }
      if (b.title !== undefined) data.title = clean(b.title, 60);
      if (b.division) {
        const div = find(String(b.division));
        if (b.name !== undefined) div.name = clean(b.name, 40) || div.name;
        if (b.reset !== undefined) div.reset = !!b.reset;
        if (b.players !== undefined) {
          const lines = Array.isArray(b.players) ? b.players : String(b.players).split(/\r?\n/);
          const next = Array.from({ length: SIZE }, (_, k) => clean(lines[k], 80));
          // A changed seed slot takes its results with it.
          const moved = next.some((p, k) => p !== div.players[k]);
          div.players = next;
          if (moved && b.keepResults !== true) div.winners = {};
        }
      }
      changed();
    },
    // A match result: the winning side ('a' or 'b'), or '' to clear it.
    result({ division, match, side }) {
      const div = find(String(division));
      const n = Number(match);
      if (!BY_N.has(n)) throw new Error('No such match');
      const { out } = resolve(div);
      const m = out.get(n);
      if (!side) { delete div.winners[n]; changed(); return; }
      const s = side === 'a' ? m.a : side === 'b' ? m.b : null;
      if (!s || s.bye || !m.a || !m.b || m.off) throw new Error('That match is not ready yet');
      div.winners[n] = s.slot;
      changed();
    },
    clear(division) {
      const div = find(String(division));
      div.winners = {};
      changed();
    },
    // The two players and the round label for a match, to put on the scoreboard.
    setFor(division, match) {
      const v = view().divisions.find((x) => x.id === String(division));
      if (!v) throw new Error('No such division');
      const m = v.matches.find((x) => x.n === Number(match));
      if (!m) throw new Error('No such match');
      if (!m.a || !m.b || m.a.bye || m.b.bye) throw new Error('Both players are not known yet');
      const part = m.part === 'main' ? 'Bracket' : m.part === 'red' ? 'Redemption' : '';
      const round = [v.name, part, m.round].filter(Boolean).join(' ');
      // "Sam R. (Lincoln)": the school in parentheses reads better in the video's title and file name.
      const line = (p) => (p.school ? `${p.name} (${p.school})` : p.name);
      return { p1: line(m.a), p2: line(m.b), round, setId: `local:${v.id}:${m.n}` };
    },
  };
}

module.exports = { create, splitPlayer, MATCHES };
