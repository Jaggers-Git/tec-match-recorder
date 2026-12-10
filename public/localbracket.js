/* TEC Match Recorder: the dashboard's Event bracket tab, for the Host event theme. It runs the station's own
   16-player double-elimination bracket (lib/localbracket.js) when the event's bracket lives on paper rather than
   on start.gg: type the players once, tap each match's winner as the monitors report, and put any match on the
   scoreboard. The bracket screen (/slate?scene=bracket) follows straight away. app.js calls render() with each
   state update. */
(() => {
  'use strict';
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The order matches can be played in, as the printed sheet runs them.
  const ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31];
  const PART = { main: 'Bracket', red: 'Redemption', gf: '' };
  let ctx = null;
  let S = null;
  let div = '';
  let key = '';
  let opened = false;

  async function call(method, path, body) {
    try { await ctx.api(method, path, body); } catch (e) { ctx.toast(e.message, { error: true }); }
  }
  function sideHtml(m, side) {
    const p = m[side];
    if (!p) return `<span class="lb-p wait">${esc(side === 'a' ? m.fromA : m.fromB) || 'TBD'}</span>`;
    if (p.bye) return '<span class="lb-p wait">Bye</span>';
    const cls = m.winner == null ? '' : m.winner === p.slot ? ' win' : ' lose';
    return `<button type="button" class="lb-p${cls}" data-n="${m.n}" data-side="${side}" ${m.ready ? '' : 'disabled'} title="Tap if ${esc(p.name)} won">${esc(p.name)}${p.school ? ` <small>${esc(p.school)}</small>` : ''}</button>`;
  }
  function render(state, helpers) {
    S = state;
    ctx = helpers || ctx;
    const tab = $('.tab[data-tab="local"]');
    const host = !!(S && S.branding && S.branding.theme === 'host' && S.localBracket);
    if (tab) tab.hidden = !host;
    if (!host) {
      if (tab && tab.classList.contains('active')) document.querySelector('.tab[data-tab="bracket"]').click();
      return;
    }
    // A Host event station opens on this tab once, since start.gg has nothing to show.
    if (!opened) { opened = true; if (!(S.startgg && S.startgg.configured)) tab.click(); }
    const lb = S.localBracket;
    if (!lb.divisions.some((d) => d.id === div)) div = lb.featured || (lb.divisions[0] || {}).id || '';
    const d = lb.divisions.find((x) => x.id === div);
    const hide = $('#lb-hide-done') ? $('#lb-hide-done').checked : true;
    const k = JSON.stringify([lb, div, hide, S.current && S.current.setId, S.rec && S.rec.active]);
    if (k === key) return;
    key = k;
    $('#lb-divs').innerHTML = lb.divisions.map((x) => `<button type="button" class="tab${x.id === div ? ' active' : ''}" data-div="${esc(x.id)}">${esc(x.name)}</button>`).join('')
      + `<span class="muted" style="align-self:center;margin-left:8px">${lb.featured === div ? 'On the Bracket screen' : `<button type="button" class="small" id="lb-feature">Show on the Bracket screen</button>`}</span>`;
    if (!d) return;
    const players = $('#lb-players');
    if (document.activeElement !== players) players.value = d.players.join('\n').replace(/\n+$/, '');
    $('#lb-reset').checked = !!d.reset;
    $('#lb-players-count').textContent = `${d.filled} of 16`;
    $('#lb-champ').textContent = d.champion ? `Champion: ${d.champion.name}${d.champion.school ? `, ${d.champion.school}` : ''}` : '';
    const nowId = (S.current && S.current.setId) || '';
    const rows = ORDER.map((n) => d.matches.find((m) => m.n === n)).filter((m) => m && !m.off)
      .filter((m) => !(hide && (m.winner != null)))
      .map((m) => {
        const label = [PART[m.part], m.round].filter(Boolean).join(' ');
        const now = nowId === `local:${d.id}:${m.n}`;
        const state = m.winner != null ? 'done' : m.ready ? 'ready' : 'wait';
        return `<div class="lb-row ${state}${now ? ' now' : ''}"><span class="lb-n">${m.n}</span><span class="lb-rd">${esc(label)}</span>${sideHtml(m, 'a')}<i>vs</i>${sideHtml(m, 'b')}`
          + `<span class="lb-act">${m.ready ? `<button type="button" class="small lb-load" data-n="${m.n}" title="Put this match on the scoreboard">${now ? 'On scoreboard' : 'Scoreboard'}</button>` : ''}${m.winner != null && !m.auto ? `<button type="button" class="small lb-undo" data-n="${m.n}" title="Clear this result">Undo</button>` : ''}</span></div>`;
      });
    $('#lb-list').innerHTML = rows.join('') || `<div class="muted" style="padding:10px 2px">${d.filled ? 'Every match so far is decided.' : 'Type the 16 players above to start this bracket.'}</div>`;
  }
  function wire() {
    $('#lb-divs').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-div]');
      if (b) { div = b.dataset.div; key = ''; render(S); return; }
      if (ev.target.closest('#lb-feature')) call('PUT', '/api/local-bracket', { featured: div });
    });
    $('#lb-list').addEventListener('click', (ev) => {
      const p = ev.target.closest('.lb-p[data-side]');
      if (p) { call('POST', '/api/local-bracket/result', { division: div, match: Number(p.dataset.n), side: p.dataset.side }); return; }
      const load = ev.target.closest('.lb-load');
      if (load) { call('POST', '/api/local-bracket/load', { division: div, match: Number(load.dataset.n) }); return; }
      const undo = ev.target.closest('.lb-undo');
      if (undo) call('POST', '/api/local-bracket/result', { division: div, match: Number(undo.dataset.n), side: '' });
    });
    $('#lb-save-players').addEventListener('click', async () => {
      const d = S && S.localBracket && S.localBracket.divisions.find((x) => x.id === div);
      const had = d && d.matches.filter((m) => m.winner != null && !m.auto).length;
      if (had && !confirm('Changing the players clears this division\'s results. Save anyway?')) return;
      await call('PUT', '/api/local-bracket', { division: div, players: $('#lb-players').value });
      key = '';
    });
    $('#lb-reset').addEventListener('change', () => call('PUT', '/api/local-bracket', { division: div, reset: $('#lb-reset').checked }));
    $('#lb-hide-done').addEventListener('change', () => { key = ''; render(S); });
    $('#lb-clear').addEventListener('click', () => {
      if (confirm('Clear every result in this division? The players stay.')) call('POST', '/api/local-bracket/clear', { division: div });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  window.LOCALBRACKET = { render };
})();
