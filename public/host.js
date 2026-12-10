/* TEC Match Recorder: helpers for the Host event theme (another organization's event, in its own look), shared by
   the screens (host.html), the overlay and the Casters scene. The host's colours come from Settings and are put on
   the page as CSS variables: --host (the band colour), --host-deep (a darker shade for backgrounds and gradients),
   --host-ink (the footer and the text on white boxes). */
(() => {
  'use strict';
  const hex = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '')); const n = m ? parseInt(m[1], 16) : 0x003c57; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const mix = (h, k, to = [0, 0, 0]) => `rgb(${hex(h).map((v, i) => Math.round(v + (to[i] - v) * k)).join(',')})`;
  function settings(S) { return (S && S.branding && S.branding.host) || {}; }
  // Puts the host's colours on the page.
  function apply(S, root = document.documentElement) {
    const h = settings(S);
    const color = h.color || '#003C57';
    root.style.setProperty('--host', color);
    root.style.setProperty('--host-deep', mix(color, 0.45));
    root.style.setProperty('--host-lift', mix(color, 0.16, [255, 255, 255]));
    root.style.setProperty('--host-rgb', hex(color).join(','));
    root.style.setProperty('--host-ink', h.ink || '#292929');
  }
  // "Sam R. [Lincoln]" is the name and the school, as the host's bracket sheet prints them.
  function split(line) {
    const s = String(line || '').trim();
    const m = /^(.*?)\s*[[(]([^\])]*)[\])]\s*$/.exec(s);
    return m ? { name: m[1].trim(), school: m[2].trim() } : { name: s, school: '' };
  }
  // The crawl: the host's lines (the event, the TEC credit, the Nintendo notice), the set on the station, the
  // message typed in the dashboard, then the Metroplex Major beat while its promo is on.
  function lines(S, { scene = '' } = {}) {
    const h = settings(S);
    const out = (h.ticker || []).slice();
    const c = (S && S.current) || {};
    if (c.p1 && c.p2 && scene !== 'end') {
      const a = split(c.p1).name;
      const b = split(c.p2).name;
      out.splice(1, 0, `${S.rec && S.rec.active ? 'On now' : 'Up next'} ◆ ${a} vs ${b}${c.round ? ` ◆ ${c.round}` : ''}`);
    }
    const msg = (S && S.screens && S.screens.message) || '';
    if (msg) out.splice(1, 0, msg);
    if (h.promo !== false) out.push(...(h.promoLines || []));
    return out;
  }
  window.HOST = { apply, split, lines, settings, mix };
})();
