// ?v= must match the modulepreload href in index.html exactly, or the browser
// preloads one URL and then imports another. Bump it with the others there.
import { CROSS_CHECK_LINKS, RADAR_ANIM_URL, SATELLITE_ANIM_URL } from './config.js?v=21';

const ICON_WHITELIST = new Set(['sun', 'partly', 'cloud', 'fog', 'rain', 'snow', 'storm']);
const HAIL_LEVELS = { none: 0, low: 1, medium: 2, high: 3 };
const COMPASS = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'];
const SVGNS = 'http://www.w3.org/2000/svg';
// Indexed by Date#getDay (0 = Sunday). Same abbreviations blend.py writes into
// day.name for the week row, so the header names a day the way the row does.
const DAY_NAMES = ['NED', 'PON', 'TOR', 'SRE', 'ČET', 'PET', 'SOB'];
// One number for every cached asset — bump this and the three ?v= in
// index.html together, so a deploy can never serve new markup with old code.
const ICONS_VERSION = '21';

// null = default "today" view (zdaj + today's remaining blocks). Otherwise a
// day date string ("YYYY-MM-DD") whose hourly blocks fill the top row.
let selectedDate = null;
// Which day the top row was last auto-scrolled for, and the scroll offset at
// the moment of the last rebuild — together these keep a background refresh
// from moving the row under the user.
let lastScrolledDate = null;
let preservedScrollLeft = 0;
// The today row's block identities as last rendered, so a refresh can tell a
// same-content rebuild (restore the scroll) from one where a block has expired
// and everything shifted left by a cell (start from the left again).
let lastTodayKey = '';
// The staggered top-down reveal is for the first paint only — see paint().
let firstRender = true;

function iconRef(name, drops) {
  let resolved = ICON_WHITELIST.has(name) ? name : 'cloud';
  if (resolved === 'rain') resolved = drops >= 2 ? 'rain-heavy' : 'rain-light';
  return '#icon-' + resolved;
}

function compassLabel(deg) {
  if (deg == null) return '';
  return COMPASS[Math.round(deg / 45) % 8];
}

function makeIcon(name, drops) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.classList.add('cell__icon');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', iconRef(name, drops));
  svg.appendChild(use);
  return svg;
}

function makePop(pop) {
  const el = document.createElement('div');
  el.className = 'cell__pop';
  if (pop != null && pop >= 30) {
    el.textContent = Math.round(pop / 5) * 5 + ' %';
  }
  return el;
}

// Cold (blue) outranks everything, including the muted morning styling — a
// freezing morning is worth flagging. Hot stays off the morning value, which
// the spec keeps muted grey so the afternoon reads as the day's headline.
function tempClass(value, variant) {
  if (value == null) return variant || '';
  // Compare the rounded number, i.e. the one actually on screen: raw 4.6 prints
  // as "5" and must not be blue, raw 29.6 prints as "30" and must be red.
  const shown = Math.round(value);
  if (shown < 5) return 'cell__temp--cold';
  if (shown >= 30 && variant !== 'cell__temp--am') return 'cell__temp--hot';
  return variant || '';
}

function makeTemps(...parts) {
  const wrap = document.createElement('div');
  wrap.className = 'cell__temps';
  for (const { value, variant } of parts) {
    const span = document.createElement('span');
    span.className = tempClass(value, variant);
    if (value == null) {
      // Math.round(null) is 0, which printed a confident blue "0°" for a block
      // where no member reported a temperature at all.
      span.textContent = '–';
      span.setAttribute('aria-label', 'temperatura ni na voljo');
    } else {
      span.textContent = Math.round(value) + '°';
      span.setAttribute('aria-label', Math.round(value) + ' stopinj Celzija');
    }
    wrap.appendChild(span);
  }
  return wrap;
}

function makeHumidityBadge(t, rh) {
  const el = document.createElement('div');
  // rh is null whenever every station is stale (fetch_obs writes null rather
  // than guessing); without this check the badge rendered the string "null %".
  if (t == null || rh == null) {
    el.className = 'badge badge--spacer';
    return el;
  }
  // The station median can be fractional (47 and 48 -> 47.5); every other
  // refresh showed an integer, so round for a consistent badge.
  const shown = Math.round(rh);
  // Thresholds compare the rounded numbers, i.e. the ones actually on screen —
  // same rule as tempClass. Testing raw rh printed "60 %" in the neutral colour
  // whenever the median was 59.5 to 59.9, which reads as a plain mistake.
  const shownT = Math.round(t);
  if (shownT < 22) {
    el.className = 'badge badge--spacer';
    return el;
  }
  let cls = 'badge--neutral';
  if (shown >= 60 && shownT >= 26) cls = 'badge--red';
  else if (shown >= 60 && shownT >= 22) cls = 'badge--amber';
  el.className = 'badge ' + cls;
  // A hygrometer glyph disambiguates this percentage from the rain probability
  // shown under the icon — otherwise the two read identically.
  const dial = document.createElementNS(SVGNS, 'svg');
  dial.classList.add('badge__icon');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', '#icon-humidity');
  dial.appendChild(use);
  el.appendChild(dial);
  el.appendChild(document.createTextNode(shown + ' %'));
  el.setAttribute('aria-label', 'Vlažnost ' + shown + ' odstotkov');
  return el;
}

function makeUv(uv) {
  const el = document.createElement('div');
  if (uv == null || uv === 0) {
    el.className = 'cell__uv';
    return el;
  }
  let cls = 'cell__uv--grey';
  if (uv >= 8) cls = 'cell__uv--red cell__uv--bold';
  else if (uv >= 3) cls = 'cell__uv--orange';
  el.className = 'cell__uv ' + cls;
  el.textContent = 'UV ' + uv;
  el.setAttribute('aria-label', 'UV indeks ' + uv);
  return el;
}

// Simplified 3-tier scheme (calm/light hidden, then grey/orange/red) rather
// than a full Beaufort scale — matches common consumer weather-app
// conventions; the exact km/h cutoffs are a judgment call, not a standard.
function windColor(speed) {
  if (speed >= 20) return '#c93636';
  if (speed >= 12) return '#c98a12';
  return '#8a8a86';
}

function windFeathers(speed) {
  if (speed >= 20) return 3;
  if (speed >= 12) return 2;
  return 1;
}

function makeWindArrow(dir, speed) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.classList.add('cell__wind');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Veter ' + Math.round(speed) + ' km/h iz ' + compassLabel(dir));
  const color = windColor(speed);
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('stroke', color);
  g.setAttribute('stroke-width', '1.8');
  g.setAttribute('stroke-linecap', 'round');
  g.setAttribute('fill', color);
  g.setAttribute('transform', 'rotate(' + ((dir || 0) + 180) + ' 12 12)');

  const shaft = document.createElementNS(SVGNS, 'line');
  shaft.setAttribute('x1', '12'); shaft.setAttribute('y1', '20');
  shaft.setAttribute('x2', '12'); shaft.setAttribute('y2', '5');
  g.appendChild(shaft);

  const head = document.createElementNS(SVGNS, 'path');
  head.setAttribute('d', 'M8 8.5 L12 2 L16 8.5 Z');
  g.appendChild(head);

  const count = windFeathers(speed);
  for (let i = 0; i < count; i++) {
    const y = 20 - i * 2.6;
    const f = document.createElementNS(SVGNS, 'line');
    f.setAttribute('x1', '12'); f.setAttribute('y1', y);
    f.setAttribute('x2', '15'); f.setAttribute('y2', y - 2.2);
    g.appendChild(f);
  }

  svg.appendChild(g);
  return svg;
}

function buildCell({ label, icon, drops, pop, temps, rh, uv, wind_kmh, wind_dir, isZdaj, highlight, onClick, showHint }) {
  const cell = document.createElement('div');
  cell.className = 'cell card' + (isZdaj || highlight ? ' cell--selected' : '') + (onClick ? ' cell--tappable' : '');

  if (onClick) {
    cell.tabIndex = 0;
    cell.setAttribute('role', 'button');
    cell.addEventListener('click', onClick);
    cell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
    });
  }

  const labelEl = document.createElement('div');
  labelEl.className = 'cell__label';
  labelEl.textContent = label;
  cell.appendChild(labelEl);

  const iconPop = document.createElement('div');
  iconPop.className = 'cell__iconpop';
  iconPop.appendChild(makeIcon(icon, drops || 0));
  iconPop.appendChild(makePop(pop));
  cell.appendChild(iconPop);

  cell.appendChild(makeTemps(...temps));

  if (showHint) {
    const hint = document.createElement('div');
    hint.className = 'cell__hint cell__hint--hidden';
    // Explicit break so the two lines split where they read best.
    hint.append('Ponovni klik za', document.createElement('br'), 'današnjo napoved');
    cell.appendChild(hint);
  }

  cell.appendChild(makeHumidityBadge(temps[temps.length - 1].value, rh));
  cell.appendChild(makeUv(uv));

  // Calm wind renders an invisible spacer, not nothing — the cell uses
  // space-between, so a missing slot would redistribute all the others.
  // Direction must be known too: coercing a null bearing to 0 drew a confident
  // "from the north" arrow when the station reported speed but no direction.
  if (wind_kmh != null && wind_kmh > 5 && wind_dir != null) {
    cell.appendChild(makeWindArrow(wind_dir, wind_kmh));
  } else {
    const spacer = document.createElementNS(SVGNS, 'svg');
    spacer.classList.add('cell__wind', 'cell__wind--spacer');
    cell.appendChild(spacer);
  }

  return cell;
}

function renderHeader(forecast) {
  // The live clock was dropped: the header is two panels now, and a ticking
  // time is what forced a per-second timer to be re-armed on every render.
  // Guarded like everything else downstream: this is now the first thing drawn
  // after forecast.json lands, so a file written without sun times would throw
  // here and leave the whole page on the empty skeleton.
  const sun = forecast.sun || {};
  document.getElementById('header-sunrise').textContent = sun.sunrise || '--:--';
  document.getElementById('header-sunset').textContent = sun.sunset || '--:--';

  // Day and date too, not just the sun times. Both are derivable from the
  // forecast alone, and leaving them to renderTopRow meant the first line was
  // still half-empty when the day row appeared one paint later.
  const days = forecast.days || [];
  const tIdx = todayIndex(days);
  const todayDate = tIdx >= 0 ? days[tIdx].date : (days.length ? days[0].date : null);
  updateViewDay(selectedDate || todayDate);
}


// Scroll the row so targetCell sits at the left edge. The distance between two
// cells (targetCell.offsetLeft - firstCell.offsetLeft) is independent of
// layout/offset-parent, unlike a bare offsetLeft. Re-assert once after layout
// settles — iOS Safari otherwise ignores a scroll set right after DOM insertion.
function scrollRowTo(row, firstCell, targetCell) {
  if (!targetCell || targetCell === firstCell) return;
  const setX = () => { row.scrollLeft = targetCell.offsetLeft - firstCell.offsetLeft; };
  setX();
  requestAnimationFrame(setX);
}

function blockCell(block) {
  return buildCell({
    label: block.label,
    icon: block.icon,
    drops: block.drops,
    pop: block.pop,
    temps: [{ value: block.t }],
    rh: block.rh,
    uv: block.uv,
    wind_kmh: block.wind_kmh,
    wind_dir: block.wind_dir,
  });
}

// Today's date in Brda's timezone as YYYY-MM-DD, matching forecast.json's keys.
// Derived from the clock, never from days[0]: a skipped or late pipeline run
// leaves yesterday first in the file, and assuming otherwise showed an empty
// "today" while today's real forecast sat in the week row labelled as tomorrow.
function localToday() {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Ljubljana',
  }).format(new Date());
}

// Index of today in days[]. -1 when the data predates today entirely (a run
// skipped for more than a day), in which case callers fall back to days[0].
function todayIndex(days) {
  return days.findIndex((d) => d.date === localToday());
}

// "Danes, 26.07.26" — the day and date of whatever the top row is showing, so
// selecting a future day retitles the header rather than leaving today's date.
function updateViewDay(dateStr) {
  const el = document.getElementById('header-when');
  if (!el || !dateStr) return;
  // Midday avoids any date rolling when the string is parsed as UTC.
  const d = new Date(dateStr + 'T12:00:00');
  const today = localToday();
  const tomorrow = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Ljubljana',
  }).format(new Date(Date.now() + 86400000));

  // "danes"/"jutri" stay spelled out — they are not day names, and they read as
  // part of "Brda: danes, …". Every other day uses the same three-letter form
  // the week row shows, so the header and the row it describes match.
  let label;
  if (dateStr === today) label = 'danes';
  else if (dateStr === tomorrow) label = 'jutri';
  else label = DAY_NAMES[d.getDay()];
  const date = new Intl.DateTimeFormat('sl-SI', {
    day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Europe/Ljubljana',
  }).format(d).replace(/\s/g, '');
  el.textContent = label + ', ' + date;
}

// Briefly reveals the "back to today" hint on the day the user just selected.
let hintTimer = null;
function flashHint() {
  clearTimeout(hintTimer);
  const cell = document.querySelector('#week-row .cell--selected');
  const el = cell && cell.querySelector('.cell__hint');
  if (!el) return;
  el.classList.remove('cell__hint--hidden');
  cell.classList.add('cell--hinting');   // frees the humidity slot for it
  hintTimer = setTimeout(() => {
    el.classList.add('cell__hint--hidden');
    cell.classList.remove('cell--hinting');
  }, 2000);
}

// Hour a tapped day opens on, so the morning leads rather than the small hours.
// Matched on the block's real start time rather than its label: the labels are
// a pipeline detail that has already been re-phased once, and a hard-coded
// string silently stops matching the moment they change — leaving the row with
// no scroll target and no error to say so.
// 8 is the old 23:00-phased grid's morning block. It stays only until the last
// forecast.json written before the re-phasing has rolled off, which is one
// forecast run — without it a day tapped in that window finds no target and
// opens on its small hours again. Safe to drop after that.
const DAY_OPEN_HOURS = [9, 8];

function opensTheDay(block) {
  return DAY_OPEN_HOURS.includes(new Date(block.start).getHours());
}


// fetch_obs.py publishes measured_at with its UTC offset, so it parses on its
// own. The fallback is only for a now.json written by the previous pipeline,
// which lives at most one now.yml run: those are naive Ljubljana wall clock,
// and pinning the offset on is what this used to do unconditionally — wrong by
// an hour once the clocks go back, which silently aged every reading past the
// staleness cutoff and replaced it with a forecast block.
function parseMeasuredAt(value) {
  if (!value) return NaN;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
  return new Date(hasZone ? value : value + (isCestNow() ? '+02:00' : '+01:00')).getTime();
}

// Whether Europe/Ljubljana is on summer time right now, read off the zone
// itself rather than assumed, so the fallback above is right in both halves
// of the year.
function isCestNow() {
  const offset = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Ljubljana', timeZoneName: 'longOffset',
  }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
  return !offset || offset.value.includes('+02');
}


function renderTopRow(forecast, now) {
  const row = document.getElementById('today-row');
  // Captured before the rebuild so a same-day re-render can restore the user's
  // reading position instead of snapping back.
  preservedScrollLeft = row.scrollLeft;
  row.innerHTML = '';
  const days = forecast.days || [];
  const tIdx = todayIndex(days);
  const todayDate = tIdx >= 0 ? days[tIdx].date : (days.length ? days[0].date : null);

  // A future day is selected: show that day and no zdaj.
  if (selectedDate && selectedDate !== todayDate) {
    const dIdx = days.findIndex((d) => d.date === selectedDate);
    const day = dIdx >= 0 ? days[dIdx] : null;
    if (day && day.blocks) {
      // The day's own blocks, straight through: the grid runs midnight to
      // midnight now, so a day is exactly its eight blocks with nothing
      // borrowed from either neighbour.
      let firstCell = null, startCell = null;
      for (const block of day.blocks) {
        const cell = blockCell(block);
        if (!firstCell) firstCell = cell;
        if (opensTheDay(block)) startCell = cell;
        row.appendChild(cell);
      }
      // Only jump to the morning when the selection actually changed. A background
      // refresh (focus/pageshow/30-min timer) re-renders the same day, and
      // scrolling then yanked the user back from whatever hour they were reading.
      if (lastScrolledDate !== selectedDate) {
        scrollRowTo(row, firstCell, startCell);
        lastScrolledDate = selectedDate;
      } else {
        // Same two-phase assert scrollRowTo uses: iOS Safari drops a scrollLeft
        // set immediately after the cells are inserted, which silently undid the
        // restore and left the row back at the first cell of the day.
        const restore = () => { row.scrollLeft = preservedScrollLeft; };
        restore();
        requestAnimationFrame(restore);
      }
      updateViewDay(selectedDate);
      return;
    }
    selectedDate = null; // selection went stale (e.g. rolled past midnight)
  }

  // Default: zdaj + today's not-yet-expired blocks. `now` is null when both
  // now.json and the forecast fallback failed — show the forecast without a
  // current-conditions cell rather than fabricating one.
  if (now) {
    row.appendChild(buildCell({
      label: currentConditionsLabel(now),
      icon: now.icon,
      drops: now.drops || 0,
      pop: null,
      temps: [{ value: now.t }],
      rh: now.rh,
      uv: now.uv,
      wind_kmh: now.wind_kmh,
      wind_dir: now.wind_dir,
      isZdaj: true,
    }));
  }

  const nowTs = Date.now();
  const todayDay = tIdx >= 0 ? days[tIdx] : days[0];
  // Today and nothing else. The row used to carry tomorrow's blocks as well, so
  // that it still had something to show in the hour after 23:00 — but that put
  // the next day in a row headed "danes", and with the same eight labels on
  // every day it read as the row repeating itself.
  const candidates = (todayDay && todayDay.blocks) || forecast.blocks || [];
  const rendered = [];
  for (const block of candidates) {
    // With a zdaj cell present, drop the block that is currently running as
    // well as the expired ones: zdaj already covers those three hours, so
    // keeping it put the same period on screen twice, side by side. Without
    // zdaj the running block is the only thing showing the present, so it stays.
    const cutoff = now ? new Date(block.start).getTime() : new Date(block.end).getTime();
    if (cutoff <= nowTs) continue;
    row.appendChild(blockCell(block));
    rendered.push(block.start);
  }

  // Keep the user's reading position across a background refresh, the same way
  // the selected-day branch above does. Compared by block identity rather than
  // by how many there are: the row holds eight of them at every hour now, so a
  // count would call it unchanged across a 3h boundary and restore the scroll
  // onto a row that had silently shifted by one cell.
  const key = rendered.join(',');
  if (key && key === lastTodayKey) {
    // Two-phase assert, as in scrollRowTo: iOS Safari drops a scrollLeft set
    // immediately after the cells are inserted.
    const restore = () => { row.scrollLeft = preservedScrollLeft; };
    restore();
    requestAnimationFrame(restore);
  } else {
    row.scrollLeft = 0;
  }
  lastTodayKey = key;
  lastScrolledDate = null;  // so re-selecting a day scrolls to 08-11 again
  updateViewDay(todayDate);
}

function renderWeekRow(forecast, now) {
  const row = document.getElementById('week-row');
  row.innerHTML = '';
  // Days after today only. Today already fills the top row, and any day before
  // it (left over when a pipeline run is skipped) is in the past — neither
  // belongs here.
  const tIdx = todayIndex(forecast.days);
  const startIdx = tIdx >= 0 ? tIdx + 1 : 1;
  for (const day of forecast.days.slice(startIdx)) {
    row.appendChild(buildCell({
      label: day.name,
      icon: day.icon,
      drops: day.drops,
      pop: day.pop,
      temps: [
        { value: day.t_am, variant: 'cell__temp--am' },
        { value: day.t_pm, variant: 'cell__temp--pm' },
      ],
      rh: day.rh_pm,
      uv: day.uv_max,
      wind_kmh: day.wind_kmh,
      wind_dir: day.wind_dir,
      highlight: selectedDate === day.date,
      showHint: selectedDate === day.date,
      onClick: () => {
        // Re-tap the selected day to return to the zdaj (today) view.
        const selecting = selectedDate !== day.date;
        selectedDate = selecting ? day.date : null;
        renderTopRow(forecast, now);
        renderWeekRow(forecast, now);
        if (selecting) flashHint();
      },
    }));
  }
}

const HAIL_MAX_AGE_MS = 60 * 60 * 1000;
let hailExpiry;
function renderHailPill(hail) {
  clearTimeout(hailExpiry);
  const pill = document.getElementById('hail-pill');
  const stamp = hail?.observed_at;
  const observed = typeof stamp === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(stamp)
    ? Date.parse(stamp) : NaN;
  const age = Date.now() - observed;
  const valid = age >= 0 && age <= HAIL_MAX_AGE_MS && typeof hail.status === 'string'
    && Object.hasOwn(HAIL_LEVELS, hail.status);
  const level = valid ? HAIL_LEVELS[hail.status] : null;
  const tier = level >= 3 ? 'high' : level >= 2 ? 'medium' : 'low';
  pill.classList.remove('hail-pill--low', 'hail-pill--medium', 'hail-pill--high');
  pill.classList.add('hail-pill--' + tier);
  pill.textContent = 'Verjetnost toče: ' + (valid ? level + '/3' : 'ni podatka');
  pill.hidden = false;
  if (valid) hailExpiry = setTimeout(() => renderHailPill(null), HAIL_MAX_AGE_MS - age + 1);
}

function renderLinks() {
  const wrap = document.getElementById('links');
  wrap.innerHTML = '';
  for (const { label, href } of CROSS_CHECK_LINKS) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    // blur-panel as well as card: the buttons carried the glass gradient but
    // not the blur behind it, so they read flat next to the hail pill and the
    // radar panels, which have both.
    a.className = 'card blur-panel' + (label === 'ARSO' ? ' links__arso' : '');
    a.textContent = label;
    wrap.appendChild(a);
  }
}

function panelFallback(panel, href, label) {
  // Hide the media element rather than wiping the panel. `panel.innerHTML = ''`
  // deleted the very <img>/<video> that renderPanels() looks for, so a single
  // transient ARSO error locked the panel into this link for the life of the
  // page — the next refresh found nothing to retry with and skipped it.
  const media = panel.querySelector('img, video');
  if (media) media.hidden = true;
  // The link IS the content in this state, so the panel has to come out of
  // hiding even though the media never loaded.
  panel.hidden = false;
  if (panel.querySelector('.panel__fallback')) return;  // already showing
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.className = 'panel__fallback';
  a.textContent = label;
  panel.appendChild(a);
}

// Undo a previous fallback so this attempt starts from a clean panel: drop the
// link and show the media element again. If the source is still down the error
// handler simply puts the link back.
function resetPanel(panel) {
  if (!panel) return null;
  const old = panel.querySelector('.panel__fallback');
  if (old) old.remove();
  const media = panel.querySelector('img, video');
  if (media) media.hidden = false;
  return media;
}

function renderPanels() {
  // Cache-bust on every call: these are live nowcast loops, and without this a
  // page left open all day kept showing the animation it loaded at startup.
  const bust = '?t=' + Date.now();

  const radarPanel = document.getElementById('radar-panel');
  const radarImg = resetPanel(radarPanel);
  if (radarImg) {
    // Reveal only once there is something to show — see the comment on the
    // panel in index.html. A refresh leaves an already-visible panel alone.
    radarImg.onload = () => { radarPanel.hidden = false; };
    radarImg.onerror = () => panelFallback(
      radarPanel,
      'https://meteo.arso.gov.si/met/sl/weather/observ/radar', 'Radar padavin (ARSO)');
    radarImg.src = RADAR_ANIM_URL + bust;
  }

  const satPanel = document.getElementById('satellite-panel');
  const satVideo = resetPanel(satPanel);
  if (satVideo) {
    // Set src on the media element itself rather than on a <source> child: a
    // media element with a <source> never fires `error` on itself — only the
    // <source> does — so the fallback link could never appear if ARSO moved
    // the file (verified in Chrome).
    const staleSource = satVideo.querySelector('source');
    if (staleSource) staleSource.remove();
    satVideo.onloadeddata = () => { satPanel.hidden = false; };
    satVideo.onerror = () => panelFallback(
      satPanel,
      'https://meteo.arso.gov.si/met/sl/weather/observ/satelit', 'Satelitska slika (ARSO)');
    satVideo.src = SATELLITE_ANIM_URL + bust;
    satVideo.load();
  }
}

function renderStaleBanner(forecast) {
  const banner = document.getElementById('stale-banner');
  const generated = new Date(forecast.generated_at);
  const ageHours = (Date.now() - generated.getTime()) / 3600000;
  if (ageHours > (forecast.stale_after_hours ?? 24)) {
    const ts = new Intl.DateTimeFormat('sl-SI', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Ljubljana',
    }).format(generated);
    banner.textContent = 'Podatki zastareli (' + ts + ')';
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
}

// now.json can go missing or fail to parse (e.g. mid-write during a pipeline
// run); fall back to the current forecast block's values and say so in the
// console, never silently show stale/wrong data as if it were fresh (§7.8).
function currentConditionsLabel(now) {
  if (now.source === 'model_fallback') return 'danes';
  const observed = now.observed_at ? new Date(now.observed_at) : null;
  if (!observed || !Number.isFinite(observed.getTime())) return 'zdaj';
  const time = observed.toLocaleTimeString('sl-SI', {
    timeZone: 'Europe/Ljubljana', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return 'zdaj · ' + time;
}

function nowFromForecastFallback(forecast) {
  const nowTs = Date.now();
  // Search every day's blocks, not just the top-level (today's) list — after
  // 23:00 the bracketing block belongs to tomorrow. Returning blocks[0] when
  // nothing brackets now would have shown last night's 23:00 reading as current.
  const all = (forecast.days || []).flatMap((d) => d.blocks || []);
  const block = (all.length ? all : forecast.blocks || [])
    .find((b) => new Date(b.start) <= nowTs && nowTs < new Date(b.end));
  if (!block) return null;
  return {
    t: block.t, rh: block.rh, wind_kmh: block.wind_kmh, wind_dir: block.wind_dir,
    icon: block.icon, uv: block.uv,
    source: 'model_fallback',
  };
}

// Settles to {value} or {error} instead of rejecting, so a fetch started now
// and read several paints later can never become an unhandled rejection —
// including on the early return below, which leaves now.json in flight.
function fetchJson(name) {
  return fetch(name + '?t=' + Date.now())
    .then((r) => r.json())
    .then((value) => ({ value }), (error) => ({ error }));
}

async function loadAndRender() {
  // Both requests go out together. They used to run one after the other, and
  // since the header is drawn only after the second one lands, the first line
  // sat behind a round-trip it has no use for — nothing in it reads now.json.
  const forecastPromise = fetchJson('forecast.json');
  const nowPromise = fetchJson('now.json');

  const forecastResult = await forecastPromise;
  if (forecastResult.error) {
    console.error('forecast.json fetch/parse failed, keeping previous render', forecastResult.error);
    return;
  }
  const forecast = forecastResult.value;

  // Painted in the order the reader needs them, yielding a frame between each
  // so the browser shows a finished header before the rows exist rather than a
  // half-built page. Panels come last: the radar GIF alone is ~450 KB and used
  // to hold up everything behind it.
  renderHeader(forecast);
  renderStaleBanner(forecast);
  await paint();

  const nowResult = await nowPromise;
  let now;
  try {
    if (nowResult.error) throw nowResult.error;
    now = nowResult.value;
    if (now == null || typeof now.t !== 'number') throw new Error('now.json missing expected fields');
    // Without this an outage froze now.json and hours-old readings kept being
    // presented as current, with no banner and a live-ticking header clock.
    const measuredAge = (Date.now() - parseMeasuredAt(now.measured_at)) / 60000;
    if (!Number.isFinite(measuredAge) || measuredAge < 0 || measuredAge > 120) {
      throw new Error('now.json publication time is invalid, in the future, or stale');
    }
  } catch (e) {
    console.error('now.json unusable, falling back to the current forecast block', e);
    now = nowFromForecastFallback(forecast);
  }

  // A null fallback means no block brackets the current time either; render the
  // forecast rows without a zdaj cell rather than inventing a reading.
  renderTopRow(forecast, now);
  await paint();
  renderWeekRow(forecast, now);
  await paint();
  renderHailPill(nowResult.value?.hail);
  renderLinks();
  await paint();
  // Radar and satellite are live loops: refresh them with the data, or a page
  // left open keeps showing the animation it loaded hours ago.
  renderPanels();
  firstRender = false;
}

// Gap between sections on the very first render, in ms. setTimeout(0) alone
// only yielded the task queue — it does not guarantee the browser commits a
// frame, and all five sections finished inside ~30 ms anyway, so they landed
// together and the page still appeared all at once.
// Briefly raised to 200 ms when the reveal seemed not to be working. It was:
// the radar panel had no src until the last step and drew a broken-image icon
// the whole way down, so a slower cascade only held that on screen longer. The
// panels are hidden until they load now, and 80 ms is back. Four gaps, so:
// raise it to slow the cascade, lower it to speed it up, set it to 0 to go
// back to everything at once.
const STEP_MS = 80;

// Waits for the browser to actually paint what has been built so far.
// rAF fires only after the previous step is committed to the screen, but it
// does NOT fire in a hidden or background tab — so it is raced against a plain
// timeout, or a page opened in a background tab would stall here forever.
// After the first render the stagger is dropped: a 30-min background refresh
// should replace the page in one frame, not visibly rebuild itself line by line.
function paint() {
  if (!firstRender) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    requestAnimationFrame(() => setTimeout(finish, STEP_MS));
    setTimeout(finish, STEP_MS + 250);  // hidden-tab escape hatch
  });
}

async function init() {
  // Same-origin, self-authored sprite (not user/API data) — innerHTML is safe here.
  // Versioned, not time-stamped. A per-load cache-buster did guarantee fresh
  // icons but re-downloaded the sprite on every visit, which is part of why
  // first paint felt slow. Bump ICONS_VERSION whenever icons.svg changes.
  // Deliberately not awaited: a <use> reference resolves whenever the sprite
  // arrives, so the glyphs fill themselves in and nothing has to wait. Their
  // box is pinned in CSS, so none of them move when that happens. Awaiting it
  // put a whole round-trip in front of the header for no benefit.
  // Its own catch as well: this used to be a bare await in init(), so a sprite
  // that 404'd rejected init() and left the page permanently blank.
  fetch('icons.svg?v=' + ICONS_VERSION)
    .then((r) => r.text())
    .then((text) => { document.getElementById('icons-holder').innerHTML = text; })
    .catch((e) => console.error('icons.svg failed to load, icons will be missing', e));

  await loadAndRender();  // header -> rows -> buttons -> panels, in that order

  // Mobile browsers suspend timers aggressively; pageshow/focus cover the
  // wake-up paths visibilitychange misses, so a reopened page can't keep
  // showing hours-old zdaj values.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loadAndRender();
  });
  window.addEventListener('pageshow', loadAndRender);
  window.addEventListener('focus', loadAndRender);
  setInterval(loadAndRender, 30 * 60 * 1000);
}

init();
