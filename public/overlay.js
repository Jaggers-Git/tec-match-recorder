/* TEC Match Recorder: stream overlay page (loaded by an OBS Browser Source or a vMix Browser input at 1920x1080) */
(() => {
  'use strict';
  const $ = (sel) => document.querySelector(sel);
  const px = (n) => `${Math.round(n)}px`;

  // Two layouts.
  //  bar:     one flush strip (name | score | centre | score | name), used where the game keeps its
  //           HUD elsewhere (Ultimate: bottom of the screen).
  //  notched: two deep name plates above the health bars joined by a thin bridge across the
  //           top-centre, leaving the timer and round-win markers uncovered (Tekken 8, SF6).
  const LAYOUTS = {
    // ticker: Ultimate's HUD fills the bottom from x 380 to 1470 in a 1v1, so the Metroplex Major ticker
    // wraps inside the free corner left of player 1's panel (x 44-364) instead of running over it.
    ssbu: { type: 'bar', bar: { x: 300, y: 4, w: 1320, h: 54 }, badge: 56, centerW: 340, endSlant: 22, ticker: { w: 320, size: 16 } },
    tekken8: {
      type: 'notched',
      plate1: { x: 212, y: 0, w: 490, h: 62 }, plate2: { x: 1218, y: 0, w: 490, h: 62 },
      bridge: { x: 696, y: 0, w: 528, h: 34 }, badge: 52, endSlant: 22,
    },
    // corners: false keeps the Metroplex Major ticker and lockup off SF6's meters in the bottom corners.
    sf6: {
      type: 'notched',
      plate1: { x: 240, y: 0, w: 470, h: 50 }, plate2: { x: 1210, y: 0, w: 470, h: 50 },
      bridge: { x: 704, y: 0, w: 512, h: 34 }, badge: 46, endSlant: 20, corners: false,
    },
    // Marvel Tokon (measured at 1080p on a Midwest Mixfest 2026 top 8): character portraits in both top corners,
    // the health bars from about y 65 to 110 (x 195 to 1770), the timer centred from y 48 with the round dots
    // beside it at y 55, and the meters along the bottom from y 1015. The plates stay between the portraits
    // and above the health bars, the bridge above the timer, and the bottom corners clear. The plates are a little
    // shorter and the game pips tucked in (y 47 to 64), so the pips finish above the health bars too.
    tokon: {
      type: 'notched',
      plate1: { x: 260, y: 0, w: 435, h: 44 }, plate2: { x: 1225, y: 0, w: 435, h: 44 },
      bridge: { x: 689, y: 0, w: 542, h: 34 }, badge: 44, endSlant: 20, corners: false, pipGap: 3,
    },
    // Rivals of Aether II (measured at 1080p on a GOML 2026 set): the match timer at top centre from about y 60,
    // the damage cards and stocks at bottom centre (x 600 to 1320, from y 850). The notched shape keeps the
    // timer clear (a full-width bar would cover it), and the Metroplex Major ticker wraps in the free corner left
    // of the damage cards.
    roa2: {
      type: 'notched',
      plate1: { x: 240, y: 0, w: 470, h: 50 }, plate2: { x: 1210, y: 0, w: 470, h: 50 },
      bridge: { x: 704, y: 0, w: 512, h: 34 }, badge: 46, endSlant: 20, ticker: { w: 520, size: 18 },
    },
    // Team games: plates over the top corners and a header over the objective (renderTeam). The bottom
    // corners carry the followed player's abilities and the kill feed, so they stay clear.
    ow: { type: 'team', corners: false },
    mrivals: { type: 'team', corners: false },
  };
  // Texas Esports Collegiate scoreboard (bar-type games). Any of these can be overridden from config.json
  // under overlay.col.
  const COLB = { top: 22, h: 60, nameW: 390, cell: 76, mark: 84, nameSize: 27, scoreSize: 34, bandGap: 10, bandSize: 16 };
  // Metroplex Major scoreboard (bar-type games), sized off the MM stream kit's game overlay at 1920x1080.
  // Any of these can be overridden from config.json under overlay.mm.
  const MMB = { top: 24, h: 62, nameW: 380, cell: 72, crown: 100, nameSize: 27, scoreSize: 32, roundGap: 10, roundSize: 17 };
  // Tuesday Takedown scoreboard (bar-type games only). Measured off the TT stream at 1920x1080: plates
  // y 28-84 in a black frame from y 18, the belt logo over the centre gap, 24 px bands underneath.
  // Any of these can be overridden from config.json under overlay.tt.
  const TT = {
    cx: 960, top: 18, plateY: 28, plateH: 56, plateW: 318, gap: 72, cell: 52, pad: 8, slant: 18,
    bandH: 24, bandW: 236, bandSlant: 10, logo: 176, logoY: -12,
    nameSize: 34, subSize: 16, scoreSize: 30, labelSize: 40, labelGap: 18,
  };
  let G = LAYOUTS.ssbu;
  let mode = 'round';
  // What the operator put on the scoreboard (Current set, On stream; also in Settings): the score as a number,
  // as a bubble per game won, both or neither, and whether the match length is written out.
  let showScores = true;
  let showPips = true;
  let showFormat = true;
  let S = null;
  // Bo3 = 2 pips, Bo5 = 3, Bo1 = none.
  const pipCount = (bestOf) => (!showPips ? 0 : bestOf === 5 ? 3 : bestOf === 3 ? 2 : 0);

  function place(el, box) {
    el.style.left = px(box.x);
    el.style.top = px(box.y);
    el.style.width = px(box.w);
    el.style.height = px(box.h);
  }
  // A piece is a white edge layer plus a dark face layer, both clipped to the same shape.
  function piece(box, clip, extraClass) {
    const make = (layer) => {
      const outer = document.createElement('div');
      outer.className = `piece ${extraClass || ''}`;
      place(outer, box);
      const inner = document.createElement('div');
      inner.className = layer;
      if (clip) inner.style.clipPath = clip;
      outer.appendChild(inner);
      return outer;
    };
    return [make('edge'), make('face')];
  }
  const slantLeft = (s) => `polygon(0 0, 100% 0, 100% 100%, ${s}px 100%)`;
  const slantRight = (s) => `polygon(0 0, 100% 0, calc(100% - ${s}px) 100%, 0 100%)`;
  const slantBoth = (s) => `polygon(0 0, 100% 0, calc(100% - ${s}px) 100%, ${s}px 100%)`;

  // Shrink the font until the text fits its area; long tags stay readable instead of being cut.
  function fit(el, text, maxPx) {
    const span = el.querySelector('span');
    span.textContent = text || '';
    let size = maxPx;
    span.style.fontSize = px(size);
    const room = el.clientWidth - 20;
    while (size > 12 && span.scrollWidth > room) { size -= 1; span.style.fontSize = px(size); }
  }

  function layoutBar() {
    const { bar, badge, centerW, endSlant } = G;
    const bw = showScores ? badge : 0;
    const center = { x: Math.round(bar.x + bar.w / 2 - centerW / 2), w: centerW };
    const s1 = { x: center.x - bw, w: bw };
    const s2 = { x: center.x + centerW, w: bw };
    const [edge, face] = piece(bar, slantBoth(endSlant));
    $('#edges').replaceChildren(edge);
    $('#faces').replaceChildren(face);
    const inner = { y: bar.y + 3, h: bar.h - 6 };
    place($('#segC'), { x: center.x, y: inner.y, w: center.w, h: inner.h });
    $('#segC').style.display = 'block';
    place($('#s1'), { x: s1.x, y: inner.y, w: bw, h: inner.h });
    place($('#s2'), { x: s2.x, y: inner.y, w: bw, h: inner.h });
    place($('#p1'), { x: bar.x + endSlant, y: inner.y, w: s1.x - bar.x - endSlant, h: inner.h });
    place($('#p2'), { x: s2.x + bw, y: inner.y, w: bar.x + bar.w - endSlant - (s2.x + bw), h: inner.h });
    place($('#center'), { x: center.x, y: inner.y, w: center.w, h: inner.h });
    // Pips hang just below the bar, hugging the score badges.
    const pipY = bar.y + bar.h + 8;
    return { textH: inner.h, centerH: inner.h, pip1: { xRight: s1.x + bw, y: pipY }, pip2: { xLeft: s2.x, y: pipY } };
  }
  function layoutNotched() {
    const { plate1, plate2, bridge, badge, endSlant } = G;
    const bw = showScores ? badge : 0;
    const [e1, f1] = piece(plate1, slantLeft(endSlant));
    const [e2, f2] = piece(plate2, slantRight(endSlant));
    // The bridge overlaps both plates a little so its face hides the white seams at the joints.
    const bridgeBox = { x: bridge.x - 6, y: bridge.y, w: bridge.w + 12, h: bridge.h };
    const [eb, fb] = piece(bridgeBox, null, 'bridge');
    $('#edges').replaceChildren(e1, e2, eb);
    $('#faces').replaceChildren(f1, f2, fb);
    $('#segC').style.display = 'none';
    const in1 = { y: plate1.y + 3, h: plate1.h - 6 };
    const in2 = { y: plate2.y + 3, h: plate2.h - 6 };
    place($('#s1'), { x: plate1.x + plate1.w - 3 - bw, y: in1.y, w: bw, h: in1.h });
    place($('#s2'), { x: plate2.x + 3, y: in2.y, w: bw, h: in2.h });
    place($('#p1'), { x: plate1.x + endSlant, y: in1.y, w: plate1.w - endSlant - 3 - bw, h: in1.h });
    place($('#p2'), { x: plate2.x + 3 + bw, y: in2.y, w: plate2.w - endSlant - 3 - bw, h: in2.h });
    place($('#center'), { x: bridge.x, y: bridge.y + 3, w: bridge.w, h: bridge.h - 6 });
    return {
      textH: in1.h, centerH: bridge.h - 6,
      // pipGap (per game) tucks the game pips closer under the plates where a HUD starts high.
      pip1: { xRight: plate1.x + plate1.w - 3, y: plate1.y + plate1.h + (G.pipGap ?? 8) },
      pip2: { xLeft: plate2.x + 3, y: plate2.y + plate2.h + (G.pipGap ?? 8) },
    };
  }
  // P1's row is right-aligned to its badge, P2's left-aligned.
  function layoutPips(sizes) {
    const c = S.current;
    const bestOf = Number(c.bestOf) || 1;
    const need = pipCount(bestOf);
    for (const [id, anchor, wins] of [['#w1', sizes.pip1, c.wins1], ['#w2', sizes.pip2, c.wins2]]) {
      const el = $(id);
      if (!need) { el.style.display = 'none'; continue; }
      el.replaceChildren(...Array.from({ length: need }, (_, i) => {
        const d = document.createElement('div');
        d.className = `pip${i < (Number(wins) || 0) ? ' on' : ''}`;
        return d;
      }));
      el.style.display = 'flex';
      el.style.top = px(anchor.y);
      el.style.left = anchor.xLeft !== undefined ? px(anchor.xLeft) : '';
      el.style.right = anchor.xRight !== undefined ? px(1920 - anchor.xRight) : '';
    }
  }
  function centerText() {
    if (!S) return '';
    const c = S.current;
    const game = (S.config.gameList || []).find((g) => g.id === (c.game || 'ssbu'));
    switch (mode) {
      case 'round': return c.round || '';
      case 'score': return `${c.score1 || 0} - ${c.score2 || 0}`;
      case 'set': return c.setLetter || '';
      case 'game': return game ? game.short || game.name : '';
      case 'event': return (S.startgg && S.startgg.tournamentName) || S.eventDisplayName || '';
      default: return '';
    }
  }
  function ttPips(el, wins, need, box, alignRight) {
    if (!need) { el.style.display = 'none'; return; }
    el.replaceChildren(...Array.from({ length: need }, (_, i) => {
      const d = document.createElement('div');
      d.className = `pip${i < (Number(wins) || 0) ? ' on' : ''}`;
      return d;
    }));
    el.style.display = 'flex';
    el.style.top = px(box.y);
    el.style.left = alignRight ? '' : px(box.x);
    el.style.right = alignRight ? px(1920 - box.x) : '';
  }
  function renderTT(ov, demo) {
    const g = { ...TT, ...(ov.tt || {}) };
    const c = S.current;
    const b = S.branding || {};
    const frameB = g.plateY + g.plateH + 4;          // where the black frame ends and the bands begin
    const cell = showScores ? g.cell : 0;
    const ps = Math.round((g.slant * g.plateH) / (frameB - g.top));
    const bestOf = Number(c.bestOf) || 1;
    const need = pipCount(bestOf);
    const sub = [demo ? 'Overlay ready' : centerText(), !showFormat ? '' : demo ? 'Best of 3' : bestOf > 1 ? `Best of ${bestOf}` : ''];
    let labelRight = 0;
    for (const side of [1, 2]) {
      const left = side === 1;
      const inner = left ? g.cx - g.gap : g.cx + g.gap;                      // plate edge beside the logo
      const plateX = left ? inner - g.plateW : inner;
      const outer = left ? plateX - cell - g.pad : plateX + g.plateW + cell + g.pad;
      if (left) labelRight = outer;
      const frame = $(`#tt-frame${side}`);
      place(frame, left ? { x: outer, y: g.top, w: g.cx - outer, h: frameB - g.top } : { x: g.cx, y: g.top, w: outer - g.cx, h: frameB - g.top });
      frame.style.clipPath = left ? `polygon(${g.slant}px 0, 100% 0, 100% 100%, 0 100%)` : `polygon(0 0, calc(100% - ${g.slant}px) 0, 100% 100%, 0 100%)`;
      const plate = $(`#tt-plate${side}`);
      place(plate, { x: plateX, y: g.plateY, w: g.plateW, h: g.plateH });
      plate.style.clipPath = left ? `polygon(${ps}px 0, 100% 0, 100% 100%, 0 100%)` : `polygon(0 0, calc(100% - ${ps}px) 0, 100% 100%, 0 100%)`;
      place($(`#tt-n${side}`), left ? { x: plateX + ps, y: g.plateY, w: g.plateW - ps, h: g.plateH } : { x: plateX, y: g.plateY, w: g.plateW - ps, h: g.plateH });
      fit($(`#tt-n${side}`), demo ? `Player ${side}` : c[`p${side}`], g.nameSize);
      const score = $(`#tt-s${side}`);
      score.style.display = cell ? 'flex' : 'none';
      if (cell) {
        place(score, { x: left ? plateX - cell + 4 : plateX + g.plateW - 4, y: g.plateY, w: cell, h: g.plateH });
        const span = score.querySelector('span');
        span.textContent = String(c[`score${side}`] || 0);
        span.style.fontSize = px(g.scoreSize);
      }
      // Band under the plate: round on the left, set format on the right; hidden when there is nothing to say.
      // A long round ("Redemption Winners Round 1") widens its band outwards, up to the plate's width,
      // before the text is shrunk.
      const band = $(`#tt-band${side}`);
      const subEl = $(`#tt-sub${side}`);
      const text = sub[side - 1];
      const span = subEl.querySelector('span');
      span.textContent = text;
      span.style.fontSize = px(g.subSize);
      const bandW = Math.min(g.plateW + cell, Math.max(g.bandW, span.scrollWidth + 28 + g.bandSlant));
      band.style.display = text ? 'block' : 'none';
      place(band, left ? { x: inner - bandW, y: frameB, w: g.cx - (inner - bandW), h: g.bandH } : { x: g.cx, y: frameB, w: inner + bandW - g.cx, h: g.bandH });
      band.style.clipPath = left ? `polygon(0 0, 100% 0, 100% 100%, ${g.bandSlant}px 100%)` : `polygon(0 0, 100% 0, calc(100% - ${g.bandSlant}px) 100%, 0 100%)`;
      place(subEl, left ? { x: inner - bandW + g.bandSlant, y: frameB + 1, w: bandW - g.bandSlant, h: g.bandH } : { x: inner, y: frameB + 1, w: bandW - g.bandSlant, h: g.bandH });
      fit(subEl, text, g.subSize);
      ttPips($(`#tt-w${side}`), c[`wins${side}`], need, { x: left ? inner - bandW - 10 : inner + bandW + 10, y: frameB + 6 }, left);
    }
    const label = $('#tt-label');
    place(label, { x: 0, y: g.plateY, w: Math.max(0, labelRight - g.labelGap), h: g.plateH });
    fit(label, b.label || '', g.labelSize);
    const logoBox = { x: g.cx - g.logo / 2, y: g.logoY, w: g.logo, h: g.logo };
    const img = $('#tt-logo');
    img.hidden = !b.logo;
    $('#tt-emblem').hidden = !!b.logo;
    if (b.logo && img.getAttribute('src') !== b.logo) img.src = b.logo;
    place(img, logoBox);
    place($('#tt-emblem'), { x: g.cx - 60, y: 10, w: 120, h: 120 });
  }
  // Metroplex Major: midnight name plates, gold score cells, the crown between them, the round and the
  // set length on a gold band underneath, and a gem per game won under each name.
  function renderMM(ov, demo) {
    const g = { ...MMB, ...(ov.mm || {}) };
    const c = S.current;
    const board = $('#mm-board');
    board.style.top = px(g.top);
    board.style.height = px(g.h);
    for (const side of [1, 2]) {
      const n = $(`#mm-n${side}`);
      n.style.width = px(g.nameW);
      fit(n, demo ? `Player ${side === 1 ? 'One' : 'Two'}` : c[`p${side}`], g.nameSize);
      const s = $(`#mm-s${side}`);
      s.style.display = showScores ? 'flex' : 'none';
      s.style.width = px(g.cell);
      const span = s.querySelector('span');
      span.textContent = String(demo ? (side === 1 ? 2 : 1) : c[`score${side}`] || 0);
      span.style.fontSize = px(g.scoreSize);
    }
    $('#mm-cr').style.width = px(g.crown);
    const bestOf = Number(c.bestOf) || 1;
    const parts = (demo ? ['Overlay ready', showFormat ? 'Best of 3' : ''] : [centerText(), showFormat && bestOf > 1 ? `Best of ${bestOf}` : '']).filter(Boolean);
    const round = $('#mm-round');
    round.style.display = parts.length ? 'block' : 'none';
    round.style.top = px(g.top + g.h + g.roundGap);
    round.style.fontSize = px(g.roundSize);
    round.querySelector('span').innerHTML = window.MM.gems(parts.join(' ◆ '));
    // Gems hang under the name plates, against the score cells.
    const need = pipCount(bestOf);
    const half = g.crown / 2 + 2 + (showScores ? g.cell : 0);
    const y = g.top + g.h + 14;
    for (const side of [1, 2]) {
      const el = $(`#mm-w${side}`);
      if (!need) { el.style.display = 'none'; continue; }
      el.replaceChildren(...Array.from({ length: need }, (_, i) => {
        const d = document.createElement('div');
        d.className = `gem-pip${i < (Number(c[`wins${side}`]) || 0) ? ' on' : ''}`;
        return d;
      }));
      el.style.display = 'flex';
      el.style.top = px(y);
      // Keep clear of the round band: start past its edge on each side.
      const clear = Math.max(half + 24, round.offsetWidth / 2 + 24);
      el.style.left = side === 2 ? px(960 + clear) : '';
      el.style.right = side === 1 ? px(960 + clear) : '';
      el.style.flexDirection = side === 1 ? 'row-reverse' : 'row';
    }
  }
  // Texas Esports Collegiate: crew (or player) names on near-black plates, blue cells with the score (each
  // crew's stocks left when crew battles are on), the TEC mark between them, and the event, round and
  // format on a band underneath. Game-win pips (a best-of-3 grand final) hang under the plates.
  function renderCOL(ov, demo) {
    const g = { ...COLB, ...(ov.col || {}) };
    const c = S.current;
    const b = S.branding || {};
    const crews = !!(b.crews && b.crews.enabled);
    const board = $('#col-board');
    board.style.top = px(g.top);
    board.style.height = px(g.h);
    for (const side of [1, 2]) {
      const n = $(`#col-n${side}`);
      n.style.width = px(g.nameW);
      if (b.theme === 'host' && !demo) {
        // Host events print players as "Sam R. [Lincoln]": the name, then the school, smaller and lighter.
        const p = window.HOST.split(c[`p${side}`]);
        fit(n, p.school ? `${p.name}  ${p.school}` : p.name, g.nameSize);
        const span = n.querySelector('span');
        span.innerHTML = p.school ? `${escHtml(p.name)}<small class="sch">${escHtml(p.school)}</small>` : escHtml(p.name);
      } else fit(n, demo ? `${crews ? 'Crew' : 'Player'} ${side === 1 ? 'One' : 'Two'}` : c[`p${side}`], g.nameSize);
      const s = $(`#col-s${side}`);
      s.style.display = showScores ? 'flex' : 'none';
      s.style.width = px(g.cell);
      const span = s.querySelector('span');
      const full = (b.crews && b.crews.stocks) || 12;
      span.textContent = String(demo ? (crews ? (side === 1 ? full : full - 3) : (side === 1 ? 2 : 1)) : c[`score${side}`] || 0);
      span.style.fontSize = px(g.scoreSize);
    }
    // Logo tiles at the outer ends (Settings, Team logos). When either side has a logo both get a tile (the
    // other shows its initials), so the mark stays in the middle of the screen.
    const logos = demo ? {} : (S.teamLogos || {});
    const anyLogo = !!(logos.p1 || logos.p2);
    for (const side of [1, 2]) {
      const lg = $(`#col-l${side}`);
      lg.hidden = !anyLogo;
      if (!anyLogo) continue;
      lg.style.width = px(g.h);
      const url = logos[`p${side}`] || '';
      const im = lg.querySelector('img');
      im.hidden = !url;
      if (url && im.getAttribute('src') !== url) im.src = url;
      const sp = lg.querySelector('span');
      sp.hidden = !!url;
      sp.textContent = url ? '' : teamTag(c[`p${side}`]);
      sp.style.fontSize = px(Math.round(g.h * 0.36));
    }
    const mk = $('#col-mk');
    mk.style.width = px(g.mark);
    const hostLogo = b.theme === 'host' ? (b.logos || {}).host || '' : '';
    const art = b.theme === 'conf' ? 'conf' : b.theme === 'host' ? `host:${hostLogo}:${(b.host || {}).name || ''}` : 'col';
    if (mk.dataset.art !== art) {
      mk.dataset.art = art;
      mk.innerHTML = art === 'conf' ? window.CONF.mark() : b.theme === 'host'
        ? (hostLogo ? `<img src="${escHtml(hostLogo)}" alt="">` : `<span class="hn">${escHtml(((b.host || {}).name || 'Host').split(/\s+/)[0])}</span>`)
        : window.COL.mark();
    }
    const bestOf = Number(c.bestOf) || 1;
    const col = (b.theme === 'conf' ? b.conf : b.theme === 'host' ? b.host : b.col) || {};
    // Host events read the format as "first to N", the same across games.
    const format = showFormat && bestOf > 1 ? (b.theme === 'host' ? `First to ${Math.ceil(bestOf / 2)}` : `Best of ${bestOf}`) : '';
    const parts = demo
      ? [col.title || 'Fall Split', 'Overlay ready', crews ? 'Crew battle' : '']
      : [col.title || '', centerText(), crews ? 'Crew battle' : '', format];
    const band = $('#col-band');
    const text = parts.filter(Boolean);
    band.style.display = text.length ? 'block' : 'none';
    band.style.top = px(g.top + g.h + g.bandGap);
    band.style.fontSize = px(g.bandSize);
    band.querySelector('span').innerHTML = window.MM.gems(text.join(' ◆ '));
    // Pips beside the band, level with its middle and clear of its ends.
    const need = pipCount(bestOf);
    const y = g.top + g.h + g.bandGap + Math.max(0, Math.round((band.offsetHeight - 14) / 2));
    for (const side of [1, 2]) {
      const el = $(`#col-w${side}`);
      if (!need) { el.style.display = 'none'; continue; }
      el.replaceChildren(...Array.from({ length: need }, (_, i) => {
        const d = document.createElement('div');
        d.className = `pip${i < (Number(c[`wins${side}`]) || 0) ? ' on' : ''}`;
        return d;
      }));
      el.style.display = 'flex';
      el.style.top = px(y);
      const clear = Math.max(g.mark / 2 + (showScores ? g.cell : 0) + 24, band.offsetWidth / 2 + 24);
      el.style.left = side === 2 ? px(960 + clear) : '';
      el.style.right = side === 1 ? px(960 + clear) : '';
      el.style.flexDirection = side === 1 ? 'row-reverse' : 'row';
    }
  }
  // Ticker and crown lockup in the bottom corners, for every game whose HUD leaves the corners free.
  let mmTicker = null;
  let tickerFit = null;
  // In a narrow corner each short part between the gems stays on one line, so a line breaks at the gems
  // ("Feb 5-7, 2027" never splits); a part too long for one line still wraps.
  function tickerHtml(line) {
    if (!tickerFit) return window.MM.gems(line);
    return String(line).split(/\s*(?:◆|<>)\s*/)
      .map((part) => (part.length <= 26 ? `<span class="nb">${window.MM.gems(part)}</span>` : window.MM.gems(part)))
      .join(window.MM.GEM);
  }
  function renderMMCorners(show) {
    $('#mm-corners').hidden = !show;
    if (!show) return;
    const mm = S.branding.mm || {};
    $('#mm-sub').innerHTML = mm.mode === 'event' ? '' : window.MM.gems('Feb 5-7, 2027 ◆ UNT Dallas');
    // A game with a narrow free corner (G.ticker) gets the ticker wrapped to that width, and with the player
    // cam on, the ticker stops 30 px short of the cam's frame.
    const t = $('#mm-ticker');
    let tk = G.ticker || null;
    const pc = S.playerCam || {};
    if (pc.show && pc.box && (!tk || 44 + tk.w > pc.box.x - 34)) tk = { w: pc.box.x - 78, size: tk ? tk.size : 20 };
    tickerFit = tk;
    t.style.maxWidth = tk ? px(tk.w) : '';
    t.style.whiteSpace = tk ? 'normal' : '';
    t.style.fontSize = tk ? px(tk.size || 16) : '';
    t.style.letterSpacing = tk ? '.05em' : '';
    t.style.lineHeight = tk ? '1.3' : '';
    if (!mmTicker) mmTicker = window.MM.ticker($('#mm-ticker'), () => (S.branding.theme === 'host' ? window.HOST.lines(S, { scene: 'gameplay' }).filter((l) => !/^(up next|on now)\b/i.test(l)) : window.MM.lines(S)), 7000, tickerHtml);
    else mmTicker.refresh();
  }
  // The player cam's frame, drawn around the window the server places the camera in (S.playerCam: on for
  // the game being played, off for Ultimate doubles).
  function renderPlayerCam() {
    const pc = S.playerCam || {};
    const el = $('#pcam');
    el.hidden = !(pc.show && pc.box);
    if (el.hidden) return;
    el.style.left = px(pc.box.x - 4);
    el.style.top = px(pc.box.y - 4);
    el.style.width = px(pc.box.w);
    el.style.height = px(pc.box.h);
  }
  // Right after "Add overlay to OBS" the server opens a short window in which sample names are shown,
  // so the new layer is visible in OBS before any set is picked.
  // ---------- team games ----------
  // A tag for a team without a logo: its initials (Cigarroa = CIG, United Varsity = UV).
  function teamTag(name) {
    const words = String(name || '').replace(/[^\p{L}\p{N}&' ]/gu, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
    return words.map((w) => w[0]).join('').slice(0, 4).toUpperCase();
  }
  // Puts html in an element's span and shrinks it until it fits the element.
  function fitIn(el, html, maxPx, minPx = 10) {
    const span = el.querySelector('span');
    if (span.innerHTML !== html) span.innerHTML = html;
    let size = maxPx;
    span.style.fontSize = px(size);
    const room = el.clientWidth || el.parentElement.clientWidth;
    while (size > minPx && span.scrollWidth > room) { size -= 1; span.style.fontSize = px(size); }
  }
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  function renderTeam(ov, demo) {
    const c = S.current;
    const game = c.game;
    const info = (S.teamGames || {})[game] || { modes: [] };
    const sr = S.series || { maps: [], live: 0, done: false, winner: 0 };
    const firstTo = Math.max(1, Math.ceil((Number(c.bestOf) || 1) / 2));
    const live = sr.live >= 0 ? (sr.maps[sr.live] || {}) : {};
    const last = [...sr.maps].reverse().find((m) => m.mode) || {};
    const mode = live.mode || last.mode || '';
    const size = (info.modes.find((m) => m.name === mode) || {}).header || 'full';
    const nudge = ((ov.team || {}).nudge) || {};
    $('#team').style.setProperty('--tm-plates', px(Number(nudge[`${game}:plates`]) || 0));
    const head = $('#tm-head');
    head.className = `tm-head ${size}`;
    head.style.setProperty('--tm-nudge', px(Number(nudge[`${game}:${mode}`]) || 0));
    const names = [1, 2].map((n) => (demo ? `Team ${n}` : c[`p${n}`] || `Team ${n}`));
    for (const n of [1, 2]) {
      const el = $(`#tm-${n}`);
      const mark = el.querySelector('.tm-mark');
      // The team's logo (Settings, Team logos) on a light tile, else its initials.
      const logo = demo ? '' : ((S.teamLogos || {})[`p${n}`] || '');
      const key = logo || `tag:${teamTag(names[n - 1])}`;
      if (mark.dataset.key !== key) {
        mark.dataset.key = key;
        mark.classList.toggle('logo', !!logo);
        mark.innerHTML = logo ? `<img src="${escHtml(logo)}" alt="">` : `<span>${escHtml(teamTag(names[n - 1]))}</span>`;
      }
      fitIn(el.querySelector('.tm-name'), escHtml(names[n - 1]), 28, 14);
      const won = Number(c[`score${n}`]) || 0;
      el.querySelector('.tm-pips').innerHTML = showPips && firstTo > 1 ? Array.from({ length: firstTo }, (_, i) => `<i class="${i < won ? 'on' : ''}"></i>`).join('') : '';
      const ban = !sr.done && live[`ban${n}`] ? live[`ban${n}`] : '';
      const banEl = el.querySelector('.tm-ban');
      banEl.hidden = !ban;
      banEl.querySelector('span').textContent = ban;
      el.querySelector('.tm-score').textContent = String(won);
      el.querySelector('.tm-score').style.display = showScores ? '' : 'none';
    }
    // The map number and name, or the winner once the series is decided; then the event, round and format.
    const mapNo = sr.live >= 0 ? sr.live + 1 : sr.maps.length;
    const l1 = sr.done && sr.winner ? `${escHtml(names[sr.winner - 1])} wins`
      : demo ? 'Overlay ready' : `Map ${mapNo}${live.map ? `<em>${escHtml(live.map)}</em>` : ''}`;
    const b = S.branding || {};
    const title = (b.theme === 'conf' && b.conf && b.conf.title) || (b.theme === 'col' && b.col && b.col.title) || (b.theme === 'host' && b.host && b.host.title) || S.eventDisplayName || '';
    const l2 = [title, c.round, showFormat && firstTo > 1 ? `first to ${firstTo}` : ''].filter(Boolean).map(escHtml).join(', ');
    const l1el = head.querySelector('.tm-l1');
    const l2el = head.querySelector('.tm-l2');
    if (size === 'slim') {
      // One line: the map takes what it needs, the event and format get the rest.
      l1el.style.flex = 'none';
      l2el.style.maxWidth = '';
      fitIn(l1el, l1, 18, 12);
      l2el.style.maxWidth = px(Math.max(80, 560 - 36 - 16 - l1el.getBoundingClientRect().width));
      fitIn(l2el, l2, 11, 8);
    } else {
      l1el.style.flex = '';
      l2el.style.maxWidth = '';
      fitIn(l1el, l1, 22, 13);
      fitIn(l2el, l2, 12, 8);
    }
  }

  let demoTimer = null;
  function demoActive() {
    const until = Number(S && S.overlayDemoUntil) || 0;
    const active = until > Date.now() && !(S.current.p1 || S.current.p2);
    clearTimeout(demoTimer);
    if (active) demoTimer = setTimeout(render, until - Date.now() + 200);
    return active;
  }
  function render() {
    if (!S) return;
    const ov = S.config.overlay || {};
    const game = S.current.game || 'ssbu';
    G = { ...(LAYOUTS[game] || LAYOUTS.ssbu), ...(ov.geometry || {}), ...((ov.byGame && ov.byGame[game]) || {}) };
    mode = ov.center || 'round';
    showScores = ov.wins !== 'bubbles' && ov.wins !== 'none';
    showPips = ov.wins !== 'numbers' && ov.wins !== 'none';
    showFormat = ov.format !== false;
    // Tuesday Takedown: its own scoreboard where the HUD is at the bottom (Ultimate); the notched shape
    // for Tekken and SF6 keeps the timer clear and just takes the TT colours.
    const tt = !!(S.branding && S.branding.theme === 'tt');
    const useTT = tt && G.type !== 'notched';
    // Metroplex Major works the same way: its scoreboard for Ultimate, MM colours on the notched shape.
    const mm = !!(S.branding && S.branding.theme === 'mm');
    const useMM = mm && G.type !== 'notched';
    // Texas Esports Collegiate: its scoreboard for Ultimate, Collegiate Blue on the notched shape.
    const conf = !!(S.branding && S.branding.theme === 'conf');
    // Host event: the Collegiate scoreboard's shape in the host's colours, with its logo in the middle.
    const host = !!(S.branding && S.branding.theme === 'host');
    if (host) window.HOST.apply(S);
    document.documentElement.classList.toggle('still', !!(S.branding && S.branding.motion === false));
    const col = conf || host || !!(S.branding && S.branding.theme === 'col');
    const useCOL = col && G.type !== 'notched';
    const team = G.type === 'team';
    document.body.classList.toggle('tt-colors', tt);
    document.body.classList.toggle('mm-colors', mm);
    document.body.classList.toggle('col-colors', col);
    document.body.classList.toggle('conf-colors', conf);
    document.body.classList.toggle('host-colors', host);
    $('#team').hidden = !team;
    $('#tt').hidden = !useTT || team;
    $('#mm').hidden = !useMM || team;
    $('#col').hidden = !useCOL || team;
    $('#tec').hidden = useTT || useMM || useCOL || team;
    // Ultimate doubles shows four HUD panels across the whole bottom, so the corners stay off. Doubles
    // teams arrive as "A & B" (entrantNames on the server); crews are titled by the crew's name. A crew
    // typed by hand with "&" in it (A&M-San Antonio) has no spaces round it, so it is not doubles.
    const doubles = game === 'ssbu' && [S.current.p1, S.current.p2].some((n) => / & /.test(n || ''));
    renderPlayerCam();
    // In the Collegiate theme the bottom-left corner carries the Metroplex Major ticker (when its promo
    // is on) and the bottom-right the Collegiate lockup instead of the crown.
    const cornersOk = G.corners !== false && !doubles && (S.branding.mm || {}).corners !== false;
    // Host events always carry their crawl lines there (the event, the TEC credit, the Nintendo notice).
    renderMMCorners(cornersOk && (mm || host || (col && ((conf ? S.branding.conf : S.branding.col) || {}).promo !== false)));
    const lockup = $('#col-lockup');
    const hostLogo = host ? (S.branding.logos || {}).host || '' : '';
    lockup.hidden = !(col && cornersOk) || (host && !hostLogo);
    const lockArt = conf ? 'conf' : host ? `host:${hostLogo}` : 'col';
    if (!lockup.hidden && lockup.dataset.art !== lockArt) { lockup.dataset.art = lockArt; lockup.innerHTML = conf ? window.CONF.lockup() : host ? `<img src="${escHtml(hostLogo)}" alt="">` : window.COL.lockup(); }
    if (team) { renderTeam(ov, demoActive()); return; }
    if (useTT) { renderTT(ov, demoActive()); return; }
    if (useMM) { renderMM(ov, demoActive()); return; }
    if (useCOL) { renderCOL(ov, demoActive()); return; }
    const sizes = G.type === 'notched' ? layoutNotched() : layoutBar();
    for (const id of ['#s1', '#s2']) $(id).style.display = showScores ? 'flex' : 'none';
    const demo = demoActive();
    fit($('#p1'), demo ? 'PLAYER 1' : S.current.p1, Math.round(sizes.textH * 0.5));
    fit($('#p2'), demo ? 'PLAYER 2' : S.current.p2, Math.round(sizes.textH * 0.5));
    fit($('#center'), demo ? 'OVERLAY READY' : centerText(), Math.round(sizes.centerH * 0.62));
    layoutPips(sizes);
    for (const [id, val] of [['#s1', S.current.score1], ['#s2', S.current.score2]]) {
      const span = $(id).querySelector('span');
      span.textContent = String(val || 0);
      span.style.fontSize = px(sizes.textH * 0.6);
    }
  }
  // OBS and vMix keep a browser source's page loaded for as long as they run, so after an update the
  // recorder comes back on a new version while this page still has the old look. Reload when that happens.
  let loadedVersion = '';
  function connect() {
    const es = new EventSource('/api/events');
    es.addEventListener('state', (ev) => {
      S = JSON.parse(ev.data);
      if (S.version && loadedVersion && S.version !== loadedVersion) { location.reload(); return; }
      loadedVersion = loadedVersion || S.version || '';
      render();
    });
    es.onerror = () => { /* EventSource reconnects on its own */ };
  }
  // Text is measured for fitting, so re-run once the display font has actually loaded. Fonts load only
  // when first used, so fonts.ready can resolve before Tomorrow has even started; loadingdone catches the
  // load the first render sets off (a long crew name otherwise keeps a size fitted to the fallback font).
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => render());
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => render());
  connect();
})();
