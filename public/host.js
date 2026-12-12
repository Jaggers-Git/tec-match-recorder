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
  // The ambient layer (motion.css, .ambient): three waves at their own speeds and two fields of dots, put into
  // `el` once. The dots are placed by a fixed sequence, so every screen and every reload shows the same field.
  const WAVES = [
    { h: 420, base: 130, amp: [46, 18, 8], phase: [0, 1.1, 2.3], bottom: -20, every: 46, bob: 13 },
    { h: 340, base: 110, amp: [38, 22, 7], phase: [2.1, 0.4, 1.2], bottom: -40, every: 34, bob: 10, back: true },
    { h: 260, base: 90, amp: [30, 16, 9], phase: [4.0, 2.6, 0.3], bottom: -50, every: 25, bob: 8 },
  ];
  function wavePath({ h, base, amp, phase }) {
    let d = `M0 ${h}`;
    for (let x = 0; x <= 3840; x += 16) {
      const t = (x / 1920) * Math.PI * 2;
      d += `L${x} ${(base + amp[0] * Math.sin(t + phase[0]) + amp[1] * Math.sin(2 * t + phase[1]) + amp[2] * Math.sin(3 * t + phase[2])).toFixed(1)}`;
    }
    return `${d}L3840 ${h}Z`;
  }
  function dotField(count, rMin, rMax, seed) {
    let n = seed;
    const rnd = () => { n = (n * 16807) % 2147483647; return n / 2147483647; };
    let out = '';
    for (let i = 0; i < count; i += 1) {
      const x = (12 + rnd() * 1896).toFixed(0);
      const y = 12 + rnd() * 1056;
      const r = (rMin + rnd() * (rMax - rMin)).toFixed(1);
      const o = (0.35 + rnd() * 0.65).toFixed(2);
      for (const k of [0, 1080]) out += `<circle cx="${x}" cy="${(y + k).toFixed(0)}" r="${r}" opacity="${o}"/>`;
    }
    return out;
  }
  function ambient(el) {
    if (!el || el.childNodes.length) return;
    el.classList.add('ambient');
    el.innerHTML = `<svg class="amb-dots" viewBox="0 0 1920 2160" style="animation-duration:84s">${dotField(46, 1.4, 2.6, 71)}</svg>`
      + `<svg class="amb-dots" viewBox="0 0 1920 2160" style="animation-duration:52s">${dotField(22, 2.8, 4.6, 1913)}</svg>`
      + WAVES.map((w) => `<div class="amb-bob" style="bottom:${w.bottom}px;animation-duration:${w.bob}s"><svg class="amb-wave" viewBox="0 0 3840 ${w.h}" style="height:${w.h}px;animation-duration:${w.every}s${w.back ? ';animation-direction:reverse' : ''}"><path d="${wavePath(w)}"/></svg></div>`).join('');
  }
  window.HOST = { apply, split, lines, settings, mix, ambient };
})();
