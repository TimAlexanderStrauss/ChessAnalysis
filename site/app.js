import * as S from './stats.js';
import { barChart, evalChart, hideTip, lineChart } from './charts.js';
import { drawBoard, positions } from './board.js';
import { loaders } from './fresh.js';

const main = document.getElementById('main');
const CLASSES = {
  bullet: ['Bullet', 'var(--s2)'], blitz: ['Blitz', 'var(--s1)'],
  rapid: ['Rapid', 'var(--s3)'], daily: ['Fernschach', 'var(--s4)'],
  ultra: ['UltraBullet', 'var(--s5)'], classical: ['Klassisch', 'var(--s6)'],
};
/** Every site has its own folder with the same layout. */
const SITES = { chesscom: ['Chess.com', 'data'], lichess: ['Lichess', 'data/lichess'] };
const RESULTS = { W: ['S', 'Sieg'], D: ['R', 'Remis'], L: ['N', 'Niederlage'] };
// Move grades of the pipeline: [name, sign, plural].
const GRADES = {
  B: ['Brillanter Zug', '!!', 'Brillant'], G: ['Starker Zug', '!', 'Stark (einziger Zug)'],
  b: ['Bester Zug', '', 'Bester Zug'], e: ['Ausgezeichnet', '', 'Ausgezeichnet'], g: ['Guter Zug', '', 'Gut'],
  k: ['Buchzug', '', 'Buch'], f: ['Einziger legaler Zug', '', 'Erzwungen'],
  i: ['Ungenauigkeit', '?!', 'Ungenauigkeit'], m: ['Fehler', '?', 'Fehler'], x: ['Patzer', '??', 'Patzer'],
};
const PIECES = { P: 'Bauer', N: 'Springer', B: 'Läufer', R: 'Turm', Q: 'Dame', K: 'König' };
const PHASES = { o: 'Eröffnung', m: 'Mittelspiel', e: 'Endspiel' };
const filter = { site: 'all', timeClass: 'all', color: 'all', days: 90 };
let games = [];
let players = {}; // site -> user name
let leave = () => {};

// ---------- helpers ----------

/** h('div.card', { title: 'x' }, child, …). Text is always inserted as text. */
function h(selector, attributes = {}, ...children) {
  const [tag, ...classes] = selector.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [key, value] of Object.entries(attributes)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return node;
}

const num = (value, digits = 0) => (value === null || value === undefined ? '–'
  : value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const percent = (value, digits = 0) => (value === null ? '–' : `${num(value, digits)} %`);
const signed = (value, digits = 0) => {
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : '±'}${num(Math.abs(rounded), digits)}`;
};
/** Score with its uncertainty; below five games a percentage would only mislead. */
const scoreText = (row) => (row.n < 5 ? 'zu wenige' : `${percent(row.value)} ± ${num(row.margin)}`);
const day = (t) => new Date(t * 1000).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
const time = (t) => new Date(t * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' um ');
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const moveNumber = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : '.'}`;
const badge = (grade) => (GRADES[grade][1] ? h(`span.badge.g-${grade}`, { title: GRADES[grade][0] }, GRADES[grade][1]) : null);
/** Engine and PGN use English piece letters; German players read S, L, T, D. */
const german = (san) => san?.replace(/[NBRQ]/g, (c) => ({ N: 'S', B: 'L', R: 'T', Q: 'D' })[c]);

async function getJson(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

const width = (node) => Math.max(280, Math.round(node.clientWidth - 40));

function card(title, subtitle, body, { wide = false, data = null } = {}) {
  const node = h(wide ? 'section.card.wide' : 'section.card', {}, h('h2', {}, title), subtitle ? h('p.sub', {}, subtitle) : null);
  // Charts need the final width, so they are drawn once the card is in the page.
  node.fill = () => node.append(...[body(width(node))].flat(), ...(data ? [dataTable(...data)] : []));
  return node;
}

function dataTable(head, rows) {
  return h('details', {}, h('summary', {}, 'Als Tabelle'), h('div.scroll', {},
    h('table', {},
      h('thead', {}, h('tr', {}, head.map((c, i) => h(i ? 'th.r' : 'th', {}, c)))),
      h('tbody', {}, rows.map((row) => h('tr', {}, row.map((c, i) => h(i ? 'td.r' : 'td', {}, c))))))));
}

const legend = (items) => h('div.legend', {}, items.map(([name, color]) =>
  h('span', {}, h('i', { style: `background:${color}` }), name)));

function filters(onChange) {
  const select = (label, key, options) => h('label', {}, label,
    h('select', { onchange: (e) => { filter[key] = key === 'days' ? Number(e.target.value) : e.target.value; onChange(); } },
      options.map(([value, name]) => h('option', { value, selected: String(filter[key]) === String(value) }, name))));
  const present = Object.keys(CLASSES).filter((c) => games.some((g) => g.class === c));
  const sites = Object.keys(players);
  return h('div.filters', {},
    sites.length > 1 ? select('Plattform', 'site', [['all', 'Beide'], ...sites.map((site) => [site, SITES[site][0]])]) : null,
    select('Zeitraum', 'days', [[30, '30 Tage'], [90, '90 Tage'], [365, '12 Monate'], [0, 'Gesamt']]),
    select('Bedenkzeit', 'timeClass', [['all', 'Alle'], ...present.map((c) => [c, CLASSES[c][0]])]),
    select('Farbe', 'color', [['all', 'Beide'], ['w', 'Weiß'], ['b', 'Schwarz']]),
    refresher());
}

// ---------- new games without waiting for GitHub ----------

const STORE = 'neue-partien';
let refresh = { busy: false, text: '', analyse: false };

/** Page of the workflow in the repository that serves this site, or null elsewhere. */
const workflowUrl = () => {
  const owner = location.hostname.match(/^(.+)\.github\.io$/)?.[1];
  return owner ? `https://github.com/${owner}/${location.pathname.split('/')[1]}/actions/workflows/update.yml` : null;
};

function refresher() {
  const url = workflowUrl();
  return h('div.refresh', {},
    h('button.more', { onclick: loadNew, disabled: refresh.busy }, refresh.busy ? 'Lade …' : 'Neue Partien laden'),
    h('span.sub', { role: 'status' }, refresh.text,
      refresh.analyse && url ? [' ', h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Analyse sofort starten')] : null));
}

/** Games loaded by the button stay in this browser until the published data contains them. */
function addStored() {
  let stored = [];
  try {
    stored = JSON.parse(localStorage.getItem(STORE)) ?? [];
  } catch { /* storage is blocked or damaged: start without it */ }
  return addGames(stored.filter((g) => players[g.site]));
}

function addGames(list) {
  const known = new Set(games.map((g) => g.id));
  const fresh = list.filter((g) => !known.has(g.id));
  games = [...games, ...fresh].sort((a, b) => a.end - b.end);
  try {
    localStorage.setItem(STORE, JSON.stringify(games.filter((g) => g.local)));
  } catch { /* they are then loaded again next time */ }
  showPlayers();
  return fresh.length;
}

// Chess.com was seen serving the same cached answer for 11 minutes, so an empty search is repeated.
const RETRY_SECONDS = 60;
const RETRIES = 15;
let retry = null;

async function loadNew() {
  await search(RETRIES);
}

async function search(retries) {
  clearTimeout(retry);
  const first = retries === RETRIES;
  if (first) {
    refresh = { busy: true, text: '', analyse: false };
    redraw();
  }
  const sites = Object.keys(players);
  const results = await Promise.allSettled(sites.map((site) =>
    loaders[site](players[site], games.findLast((g) => g.site === site).end)));
  const failed = sites.filter((_, i) => results[i].status === 'rejected');
  results.filter((r) => r.status === 'rejected').forEach((r) => console.error(r.reason));
  const list = results.flatMap((r, i) => (r.value ?? []).map((g) => ({ ...g, site: sites[i], local: true })));
  const added = addGames(list);
  const waiting = games.filter((g) => g.local).length;
  const again = !added && retries > 0;
  if (again) retry = setTimeout(() => search(retries - 1), RETRY_SECONDS * 1000);
  const text = [
    added ? `${plural(added, 'neue Partie', 'neue Partien')} geladen.` : failed.length ? '' : `Keine neue Partie seit ${time(games.at(-1).end)} Uhr.`,
    again ? 'Chess.com liefert oft gut 10 Minuten verspätet, die Suche läuft 15 Minuten weiter.' : '',
    waiting ? `${plural(waiting, 'Partie wartet', 'Partien warten')} auf die Analyse.` : '',
    failed.length ? `${failed.map((site) => SITES[site][0]).join(' und ')} antwortet gerade nicht.${again ? '' : ' Versuch es später noch einmal.'}` : '',
  ].filter(Boolean).join(' ');
  const changed = text !== refresh.text;
  refresh = { busy: false, text, analyse: waiting > 0 };
  if (first || changed) redraw(); // repeated searches must not disturb the reader
}

/** Draw the current page again, unless the reader opened a single game meanwhile. */
function redraw() {
  if (document.querySelector('.refresh')) route(true).catch(fail);
}

function showPlayers() {
  document.getElementById('who').textContent = `${[...new Set(Object.values(players))].join(' und ')} · letzte Partie ${day(games.at(-1).end)}`;
}

const now = () => Date.now() / 1000;

// ---------- statistics pages ----------

/** Cards per page. A card function returns null when its data is missing. */
const PAGES = {
  '': { cards: (l) => [...ratingCards(l), accuracyCard(l), findingsCard(l), phaseCard(l), stateCard(l), activityCard(l)], tiles },
  eroeffnungen: { cards: (l) => [openingsCard(l, 'w'), openingsCard(l, 'b')], tiles: openingTiles },
  taktik: { cards: (l) => [tacticsCard(l), hungCard(l), qualityCard(l), pieceCard(l), numberCard(l), blunderCard(l), missedCard(l), brilliantCard(l)] },
  muster: { cards: (l) => [clockCard(l), timeCard(l), endingsCard(l), drawsCard(l),
    resultCard('Stärke der Gegner', 'Nach Ratingunterschied zum Zeitpunkt der Partie.', 'Gegner', S.byOpponent(l)),
    resultCard('Partieverlauf', 'Gekippt heißt: Ein klarer Vorteil (70 % Gewinnchance) wechselte die Seite.', 'Verlauf', S.byShape(l)),
    resultCard('Übergang ins Endspiel', 'Deine Gewinnchance beim Eintritt ins Endspiel und was daraus wurde.', 'Stellung', S.byEndgameEntry(l)),
    resultCard('Phase am Partieende', null, 'Ende im', S.byEndPhase(l)),
    resultCard('Rochade', 'Beschreibt nur einen Zusammenhang. Wer früh verliert, rochiert oft gar nicht mehr.', 'Rochade', S.byCastling(l)),
    resultCard('Tageszeit', 'In der Zeitzone deines Geräts.', 'Uhrzeit', S.byDaytime(l)),
    resultCard('Wochentag', null, 'Tag', S.byWeekday(l))] },
};

function statistics(page) {
  const body = h('div');
  const render = () => { hideTip(); drawPage(body, PAGES[page]); };
  main.replaceChildren(filters(render), body);
  render();
  let last = innerWidth;
  const resize = () => { if (innerWidth !== last) { last = innerWidth; render(); } };
  addEventListener('resize', resize);
  leave = () => removeEventListener('resize', resize);
}

function drawPage(body, page) {
  const list = S.filterGames(games, filter, now());
  if (!list.length) {
    body.replaceChildren(h('p.note', {}, 'In dieser Auswahl gibt es keine Partien. Wähle einen längeren Zeitraum oder eine andere Bedenkzeit.'));
    return;
  }
  const cards = page.cards(list).filter(Boolean);
  if (!cards.length) {
    body.replaceChildren(h('p.note', {}, 'Für diese Auswahl liegt noch keine Engine-Analyse vor. Neue Partien werden auf GitHub Schritt für Schritt ergänzt. Bullet- und Blitz-Partien, die älter als der Analysezeitraum in config.json sind, bekommen keine.'));
    return;
  }
  body.replaceChildren(...[page.tiles?.(list), h('div.grid', {}, cards)].filter(Boolean));
  for (const c of cards) c.fill();
}

const tile = (label, value, ...lines) => h('div.tile', {}, h('span.sub', {}, label), h('b', {}, value),
  lines.filter(Boolean).map((line) => h('span.sub', {}, line)));

function tiles(list) {
  const previous = S.previousPeriod(games, filter, now());
  const [current, before] = [S.score(list), S.score(previous)];
  const [errors, errorsBefore] = [S.errorRates(list), S.errorRates(previous)];
  const conv = S.conversion(list);
  const stayed = S.scoreWithoutLeaving(list);
  // A change is only shown when both periods hold enough games to compare.
  const change = (a, b, enough, digits) => (enough && a !== null && b !== null
    ? `${signed(a - b, digits)} zum Zeitraum davor` : null);
  const open = list.length - errors.n;
  const enough = errors.n >= 10 && errorsBefore.n >= 10;
  return h('div.tiles', {},
    tile('Partien', num(list.length), `${num(current.W)} S · ${num(current.D)} R · ${num(current.L)} N`, open ? `${num(open)} ohne Engine-Analyse` : null),
    tile('Punktausbeute', percent(current.value), `Unsicherheit ± ${num(current.margin)}`,
      change(current.value, before.value, current.n >= 10 && before.n >= 10, 0),
      stayed ? `${percent(stayed.value)}, wenn ${num(stayed.n)} verlassene Partien nach Stellung zählen` : null),
    tile('Genauigkeit', num(errors.acc, 1), errors.n ? `Gegner ${num(errors.oppAcc, 1)}` : 'noch keine Analyse',
      change(errors.acc, errorsBefore.acc, enough, 1)),
    tile('Patzer pro Partie', num(errors.blunders, 1), errors.n ? `Gegner ${num(errors.oppBlunders, 1)}` : 'noch keine Analyse',
      change(errors.blunders, errorsBefore.blunders, enough, 1)),
    tile('Gewinnstellungen verwertet', conv.winning ? percent((100 * conv.won) / conv.winning) : '–',
      conv.winning ? `${conv.won} von ${conv.winning}` : 'keine im Zeitraum',
      conv.losing ? `${conv.saved} von ${conv.losing} Verluststellungen gerettet` : null));
}

function openingTiles(list) {
  const book = S.bookLeaving(list);
  if (!book.n) return null;
  const opening = S.lossByPhase(list)[0];
  return h('div.tiles', {},
    tile('Du verlässt das Buch zuerst', percent(book.share), `in ${num(book.n)} Partien`),
    tile('Deine Buchzüge bis dahin', num(book.moves, 1), 'nur Partien, in denen du zuerst abweichst'),
    tile('Verlust pro Eröffnungszug', num(opening.me.value, 1), `Gegner ${num(opening.opp.value, 1)} Prozentpunkte`));
}

/** One card per site: the two rating scales cannot be compared. */
function ratingCards(list) {
  const sites = Object.keys(players).filter((site) => list.some((g) => g.site === site));
  return sites.map((site) => ratingCard(list.filter((g) => g.site === site), Object.keys(players).length > 1 ? ` auf ${SITES[site][0]}` : ''));
}

function ratingCard(list, where) {
  const data = S.ratingSeries(list);
  const series = Object.keys(CLASSES).filter((c) => data[c])
    .map((c) => ({ name: CLASSES[c][0], color: CLASSES[c][1], points: data[c] }));
  if (!series.length) return null;
  return card(`Rating${where}`, 'Letzter Wert jedes Spieltags, nur gewertete Partien.', (w) => [
    legend(series.map((s) => [s.name, s.color])),
    lineChart(series, { width: w, label: 'Rating im Zeitverlauf', format: (v) => num(v) }),
  ], { data: [['Bedenkzeit', 'Start', 'Aktuell', 'Tiefst', 'Höchst'], series.map((s) => {
    const values = s.points.map((p) => p.y);
    return [s.name, num(values[0]), num(values.at(-1)), num(Math.min(...values)), num(Math.max(...values))];
  })] });
}

function accuracyCard(list) {
  const { unit, points } = S.accuracySeries(list);
  if (!points.length) return null;
  const mixed = new Set(list.map((g) => g.class)).size > 1;
  return card('Genauigkeit', `Durchschnitt pro ${unit}.${mixed ? ' Mischt mehrere Bedenkzeiten. Zum Vergleichen oben eine auswählen.' : ''}`,
    (w) => lineChart([{ name: 'Genauigkeit', color: 'var(--s1)', points: points.map((p) => ({ ...p, note: plural(p.n, 'Partie', 'Partien') })) }],
      { width: w, label: `Genauigkeit pro ${unit}`, format: (v) => num(v, 1), dots: true }),
    { data: [[unit === 'Woche' ? 'Woche ab' : 'Monat ab', 'Genauigkeit', 'Partien'], points.map((p) => [day(p.x), num(p.y, 1), num(p.n)])] });
}

function findingsCard(list) {
  if (!S.analysed(list).length) return null;
  const found = S.findings(list);
  return card('Woran du arbeiten solltest', null, () => (found.length
    ? h('ul.findings', {}, found.map((f) => h('li', {}, h('strong', {}, f.title), h('span', {}, f.text))))
    : h('p.sub', { style: 'margin-top:.5rem' }, 'Keine auffällige Schwäche oder zu wenige Partien für eine belastbare Aussage. Ein längerer Zeitraum hilft.')), { wide: true });
}

const YOU = ['Du', 'var(--s1)'];
const THEM = ['Gegner', 'var(--neutral)'];

/** Bars "you against your opponents". rows: [{ name, me: {value, moves}, opp }] */
function versusCard(title, subtitle, rows, { unit, digits = 1, head = 'Bereich', labelWidth }) {
  if (!rows.some((r) => r.me.moves)) return null;
  const bar = ([who, color], side) => ({
    value: side.value, color, tip: `${who}: ${num(side.value, digits)} ${unit}\n${plural(side.moves, 'Zug', 'Züge')}`,
  });
  return card(title, subtitle, (w) => [
    legend([YOU, THEM]),
    barChart(rows.map((r) => ({ name: r.name, bars: [bar(YOU, r.me), bar(THEM, r.opp)] })),
      { width: w, label: title, format: (v) => num(v, digits), labelWidth }),
  ], { data: [[head, 'Du', 'Gegner', 'Deine Züge'], rows.map((r) => [r.name, num(r.me.value, digits), num(r.opp.value, digits), num(r.me.moves)])] });
}

const named = (rows, names) => rows.map((r) => ({ ...r, name: names[r.key] }));
const LOSS = { unit: 'Prozentpunkte pro Zug' };

const phaseCard = (list) => versusCard('Fehler nach Partiephase', 'Verlorene Gewinnchance pro Zug in Prozentpunkten. Weniger ist besser.',
  named(S.lossByPhase(list), PHASES), { ...LOSS, head: 'Phase' });

const stateCard = (list) => versusCard('Fehler nach Stellung', 'Verlorene Gewinnchance pro Zug, je nachdem, wie du vor dem Zug standest.',
  named(S.lossByState(list), { ahead: 'im Vorteil', even: 'ausgeglichen', behind: 'im Nachteil' }), { ...LOSS, head: 'Stellung' });

const pieceCard = (list) => versusCard('Fehler nach Figur', 'Verlorene Gewinnchance pro Zug mit dieser Figur.',
  named(S.lossByPiece(list), PIECES), { ...LOSS, head: 'Figur' });

const numberCard = (list) => versusCard('Fehler nach Zugnummer', 'Verlorene Gewinnchance pro Zug im Verlauf der Partie.',
  S.lossByMoveNumber(list).filter((r) => r.me.moves).map((r) => ({ ...r, name: r.key === 8 ? 'ab Zug 41' : `Zug ${r.key * 5 + 1}–${r.key * 5 + 5}` })), { ...LOSS, head: 'Züge' });

const clockCard = (list) => versusCard('Patzer nach Restzeit', 'Patzer pro 100 Züge, je nach verbleibendem Anteil der Bedenkzeit.',
  named(S.blundersByClock(list), ['über 50 %', '25–50 %', '10–25 %', 'unter 10 %']), { unit: 'Patzer pro 100 Züge', head: 'Restzeit' });

const timeCard = (list) => versusCard('Zeit pro Zug', `Durchschnitt in Sekunden.${filter.timeClass === 'all' ? ' Aussagekräftig nur mit einer Bedenkzeit, die du oben auswählst.' : ''}`,
  named(S.timeByPhase(list), PHASES), { unit: 'Sekunden', head: 'Phase' });

function tacticsCard(list) {
  const rows = S.tactics(list);
  if (!rows.some((r) => r.me.total + r.opp.total)) return null;
  const names = { fork: 'Gabeln', pin: 'Fesselungen', mate: 'Matt in 1 bis 3' };
  const bar = ([who, color], side) => ({ value: side.rate, color, tip: `${who}: ${side.found} von ${side.total} gefunden` });
  const missed = S.missedChances(list);
  return card('Gefundene Taktik', `Anteil genutzter Gelegenheiten. Gabeln und Fesselungen zählen nur, wenn sie Material gewinnen. Grobe Gegnerfehler lässt du ${num(missed.me, 1)}-mal pro Partie ungestraft, deine Gegner ${num(missed.opp, 1)}-mal.`, (w) => [
    legend([YOU, THEM]),
    barChart(rows.map((r) => ({ name: names[r.name], bars: [bar(YOU, r.me), bar(THEM, r.opp)] })),
      { width: w, label: 'Gefundene Taktik', format: (v) => percent(v), labelWidth: 112 }),
  ], { data: [['Motiv', 'Du gefunden', 'Du übersehen', 'Gegner gefunden', 'Gegner übersehen'],
    rows.map((r) => [names[r.name], num(r.me.found), num(r.me.total - r.me.found), num(r.opp.found), num(r.opp.total - r.opp.found)])] });
}

function hungCard(list) {
  if (!S.analysed(list).length) return null;
  const rows = S.hungPieces(list);
  return card('Eingestellte Figuren', 'Figuren, die der Gegner sofort gewinnen konnte, pro 10 Partien.', (w) => [
    legend([YOU, THEM]),
    barChart(rows.map((r) => ({ name: PIECES[r.piece], bars: [
      { value: r.me, color: YOU[1], tip: `Du: ${num(r.me, 1)} pro 10 Partien` },
      { value: r.opp, color: THEM[1], tip: `Gegner: ${num(r.opp, 1)} pro 10 Partien` },
    ] })), { width: w, label: 'Eingestellte Figuren', format: (v) => num(v, 1) }),
  ], { data: [['Figur', 'Du', 'Gegner'], rows.map((r) => [PIECES[r.piece], num(r.me, 1), num(r.opp, 1)])] });
}

function qualityCard(list) {
  if (!S.analysed(list).length) return null;
  const rows = S.moveQuality(list);
  return card('Zugqualität', 'Anteil an allen Zügen.', (w) => [
    legend([YOU, THEM]),
    barChart(rows.map((r) => ({ name: GRADES[r.grade][2], bars: [
      { value: r.me, color: YOU[1], tip: `Du: ${percent(r.me, 1)} (${plural(r.count, 'Zug', 'Züge')})` },
      { value: r.opp, color: THEM[1], tip: `Gegner: ${percent(r.opp, 1)}` },
    ] })), { width: w, label: 'Zugqualität', format: (v) => percent(v, 1), labelWidth: 138 }),
  ], { data: [['Bewertung', 'Du', 'Gegner', 'Deine Züge'], rows.map((r) => [GRADES[r.grade][2], percent(r.me, 1), percent(r.opp, 1), num(r.count)])] });
}

const WDL = [['Siege', 'var(--win)'], ['Remis', 'var(--draw)'], ['Niederlagen', 'var(--loss)']];

function wdlBar(row) {
  const text = `${row.W} Siege, ${row.D} Remis, ${row.L} Niederlagen`;
  return h('div.wdl', { role: 'img', title: text, 'aria-label': text },
    ['W', 'D', 'L'].map((key, i) => (row[key] ? h('i', { style: `flex:${row[key]};background:${WDL[i][1]}` }) : null)));
}

/** Results per group with the uncertainty that comes from the number of games. */
function resultCard(title, subtitle, head, rows) {
  if (!rows.length) return null;
  return card(title, subtitle, () => [legend(WDL), h('div.scroll', {}, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, head), h('th.r', {}, 'Partien'), h('th', {}, 'Ergebnisse'), h('th.r', {}, 'Ausbeute'))),
    h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td.r', {}, num(r.n)), h('td', {}, wdlBar(r)),
      h('td.r', {}, scoreText(r)))))))]);
}

const activityCard = (list) => {
  const rows = S.activity(list);
  return card('Partien pro Monat', null, () => [legend(WDL), h('div.scroll', {}, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Monat'), h('th.r', {}, 'Partien'), h('th', {}, 'Ergebnisse'), h('th.r', {}, 'Ausbeute'))),
    h('tbody', {}, rows.toReversed().slice(0, 12).map((r) => h('tr', {}, h('td', {}, r.name), h('td.r', {}, num(r.n)), h('td', {}, wdlBar(r)),
      h('td.r', {}, percent(r.value)))))))], { wide: true });
};

function openingsCard(list, color) {
  const rows = S.openings(list).filter((o) => o.color === color);
  if (!rows.length) return null;
  return card(`Eröffnungen mit ${color === 'w' ? 'Weiß' : 'Schwarz'}`,
    '„Nach Zug 10“ ist deine durchschnittliche Gewinnchance laut Engine. „Buchzüge“ zählt, wie weit du in benannten Eröffnungen kamst, wenn du zuerst abgewichen bist.', () => [
      legend(WDL),
      h('div.scroll', {}, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Eröffnung'), h('th.r', {}, 'Partien'), h('th', {}, 'Ergebnisse'), h('th.r', {}, 'Ausbeute'),
          h('th.r', {}, 'Genauigkeit'), h('th.r', {}, 'Nach Zug 10'), h('th.r', {}, 'Buchzüge'))),
        h('tbody', {}, rows.slice(0, 10).map((o) => h('tr', {},
          h('td', {}, o.name), h('td.r', {}, num(o.n)), h('td', {}, wdlBar(o)), h('td.r', {}, scoreText(o)),
          h('td.r', {}, num(o.acc, 1)), h('td.r', {}, percent(o.after)), h('td.r', {}, num(o.book, 1))))))),
    ], { wide: true });
}

function endingsCard(list) {
  const rows = S.endings(list);
  if (!rows.length) return null;
  return card('Wie Partien enden', 'Anzahl der Partien nach Grund des Endes.', (w) => [
    legend([['Gewonnen', 'var(--win)'], ['Verloren', 'var(--loss)']]),
    barChart(rows.map((r) => ({ name: r.name, bars: [
      { value: r.W, color: 'var(--win)', tip: `${r.name}: ${r.W} gewonnen` },
      { value: r.L, color: 'var(--loss)', tip: `${r.name}: ${r.L} verloren` },
    ] })), { width: w, label: 'Partien nach Grund des Endes', format: (v) => num(v) }),
  ]);
}

function drawsCard(list) {
  const rows = S.draws(list);
  if (!rows.length) return null;
  return card('Arten von Remis', null, (w) => barChart(rows.map((r) => ({ name: r.name, bars: [
    { value: r.n, color: 'var(--neutral)', tip: `${r.name}: ${r.n}` }] })), { width: w, label: 'Arten von Remis', format: (v) => num(v), labelWidth: 190 }));
}

function momentsCard(title, subtitle, rows, column, value) {
  if (!rows.length) return null;
  return card(title, subtitle, () => h('div.scroll', {}, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Zug'), h('th', {}, 'Gegner'), h('th', {}, column), h('th', {}, 'Datum'))),
    h('tbody', {}, rows.map((m) => h('tr', {},
      h('td', {}, h('a', { href: `#/partie/${m.g.id}/${m.ply}` }, `${moveNumber(m.ply)} ${german(m.san)}`)),
      h('td', {}, m.g.opp), h('td.num', {}, value(m)), h('td.num', {}, day(m.g.end))))))));
}

const blunderCard = (list) => momentsCard('Deine teuersten Züge', 'Jeder Eintrag öffnet die Stellung vor dem Fehler. Such erst selbst nach dem besseren Zug.',
  S.moments(list, (m) => m.grade === 'x'), 'Verlust', (m) => percent(m.loss));

const MISSED = { fork: 'Gabel', pin: 'Fesselung', mate: 'Matt', chance: 'Gegnerfehler' };
const missedCard = (list) => momentsCard('Übersehene Chancen', 'Stellungen, in denen mehr drin war. Auch hier: erst selbst suchen.',
  S.moments(list, (m) => m.missed.some((name) => MISSED[name])), 'Übersehen',
  (m) => m.missed.map((name) => MISSED[name]).filter(Boolean).join(', '));

const brilliantCard = (list) => momentsCard('Deine besten Züge', 'Brillant (!!): ein Figurenopfer, das funktioniert. Stark (!): der einzige gute Zug.',
  S.moments(list, (m) => m.grade === 'B' || m.grade === 'G', 500)
    .sort((a, b) => (a.grade > b.grade) - (a.grade < b.grade) || b.g.end - a.g.end).slice(0, 8),
  'Bewertung', (m) => `${GRADES[m.grade][0]} ${GRADES[m.grade][1]}`);

// ---------- list of games ----------

function gameList() {
  const body = h('div');
  const both = Object.keys(players).length > 1;
  let shown = 50;
  const draw = () => {
    const list = S.filterGames(games, filter, now()).reverse();
    const rows = list.slice(0, shown).map((g) => {
      const link = g.a ? { href: `#/partie/${g.id}` } : { href: g.url, target: '_blank', rel: 'noopener' };
      return h('tr.link', {},
        h('td', {}, h(`span.res.${g.result}`, { title: RESULTS[g.result][1] }, RESULTS[g.result][0])),
        h('td', {}, h('a', link, h(`span.dot.${g.color}`, { title: g.color === 'w' ? 'Du mit Weiß' : 'Du mit Schwarz' }), `${g.opp} (${g.oppRating || '–'})`)),
        h('td.opening', {}, g.family ?? '–'),
        both ? h('td', {}, SITES[g.site][0]) : null,
        h('td', {}, CLASSES[g.class]?.[0] ?? g.class),
        h('td.r', {}, num(Math.ceil(g.plies / 2))),
        h('td.r', {}, g.a ? num(g.a.me.acc, 1) : '–'),
        h('td.r', {}, g.a ? num(S.gradeCount(g.a.me, 'x')) : '–'),
        h('td.r', {}, num(g.rating)),
        h('td.num', {}, day(g.end)));
    });
    body.replaceChildren(list.length ? h('section.card.wide', {},
      h('p.sub', {}, `${plural(list.length, 'Partie', 'Partien')}. Partien ohne Analyse öffnen sich auf der Plattform, auf der du gespielt hast.`),
      h('div.scroll', {}, h('table.games', {},
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Gegner'), h('th', {}, 'Eröffnung'), both ? h('th', {}, 'Plattform') : null, h('th', {}, 'Bedenkzeit'),
          h('th.r', {}, 'Züge'), h('th.r', {}, 'Genauigkeit'), h('th.r', {}, 'Patzer'), h('th.r', {}, 'Rating'), h('th', {}, 'Datum'))),
        h('tbody', {}, rows))),
      list.length > shown ? h('button.more', { onclick: () => { shown += 100; draw(); } }, 'Weitere Partien anzeigen') : null)
      : h('p.note', {}, 'In dieser Auswahl gibt es keine Partien.'));
  };
  main.replaceChildren(filters(() => { shown = 50; draw(); }), body);
  draw();
}

// ---------- single game ----------

async function gameView(id, startPly) {
  const g = games.find((entry) => entry.id === id);
  if (!g?.a) {
    main.replaceChildren(h('p.note', {}, 'Zu dieser Partie gibt es keine Analyse. ', h('a', { href: '#/partien' }, 'Zur Partienliste')));
    return;
  }
  const hash = location.hash;
  const detail = await getJson(`${SITES[g.site][1]}/games/${id}.json`);
  if (location.hash !== hash) return; // the reader moved on while it loaded

  const states = positions(detail.moves);
  const last = states.length - 1;
  let at = Math.min(startPly ?? 0, last);
  let flipped = g.color === 'b';
  let reveal = startPly === undefined; // coming from a blunder: let the reader think first

  const board = h('div.board', { role: 'img' });
  const fill = h('i');
  const [topName, bottomName] = [h('div.player'), h('div.player')];
  const explain = h('div.explain', { 'aria-live': 'polite' });
  const button = (label, name, go) => h('button', { 'aria-label': name, title: name, onclick: go }, label);
  const controls = [
    button('⏮', 'Zum Anfang', () => show(0)), button('◀', 'Zug zurück', () => show(at - 1)),
    button('▶', 'Zug vor', () => show(at + 1)), button('⏭', 'Zum Ende', () => show(last)),
    button('⇅', 'Brett drehen', () => { flipped = !flipped; show(at); }),
  ];
  const lichess = h('a', { target: '_blank', rel: 'noopener' }, 'Stellung in Lichess weiter analysieren');

  const moveButtons = detail.san.map((san, ply) => h('button', { onclick: () => { reveal = true; show(ply + 1); } }, german(san),
    badge(detail.grades[ply])));
  const moveList = h('div.moves', {}, moveButtons.flatMap((node, ply) => (ply % 2 ? [node] : [h('span', {}, `${ply / 2 + 1}.`), node])));

  const score = (value) => {
    if (typeof value === 'number') return value ? `${signed(value / 100, 2)}` : '0,00';
    const distance = value.replace(/[#-]/g, '');
    return distance === '0' ? 'Matt' : `Matt in ${distance} für ${value.includes('-') ? 'Schwarz' : 'Weiß'}`;
  };
  const describe = (i) => (i ? `${moveNumber(i - 1)} ${german(detail.san[i - 1])}\n` : 'Start\n')
    + `Gewinnchance Weiß ${percent(detail.wins[i])}`;

  const clock = (color) => {
    if (!detail.clocks) return '';
    for (let i = at - 1; i >= 0; i -= 1) {
      if (i % 2 === color && detail.clocks[i] !== null) {
        const t = detail.clocks[i];
        return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
      }
    }
    return '';
  };

  function comment() {
    if (!reveal) {
      explain.replaceChildren(h('p', {}, h('b', {}, `${moveNumber(at)} Du bist am Zug. `),
        `Hier hast du ${german(detail.san[at])} gespielt. ${'BG'.includes(detail.grades[at]) ? 'Das war stark. Siehst du, warum?' : 'Was ist besser?'}`),
      h('button.more', { onclick: () => { reveal = true; show(at + 1); } }, 'Auflösen'));
      return;
    }
    if (!at) {
      explain.replaceChildren(h('p', {}, 'Mit den Pfeiltasten oder den Tasten unter dem Brett durch die Partie gehen.'));
      return;
    }
    const ply = at - 1;
    const grade = detail.grades[ply];
    const bad = 'imx'.includes(grade);
    const drop = Math.abs(detail.wins[at] - detail.wins[ply]);
    const line = detail.better[ply];
    explain.replaceChildren(
      h('p', {}, h('b', {}, `${moveNumber(ply)} ${german(detail.san[ply])}`),
        badge(grade),
        ` Bewertung ${score(detail.evals[at])}`),
      h('p', {}, `${GRADES[grade][0]}${bad ? `: kostet ${percent(drop)} Gewinnchance` : ''}.`),
      line?.length ? h('p.sub', {}, `Besser war ${german(line[0])}${line.length > 1 ? `. Fortsetzung: ${line.slice(1).map(german).join(' ')}` : ''}`) : null);
  }

  const graphBox = h('div', { style: 'margin-top:.75rem' });
  let graph = null;
  const drawGraph = () => {
    graph = evalChart(detail.wins, detail.grades, { width: Math.max(280, graphBox.clientWidth), describe, onSelect: (i) => { reveal = true; show(i); } });
    graphBox.replaceChildren(graph);
    graph.select(at);
  };

  function show(next) {
    const moved = next !== at;
    at = Math.max(0, Math.min(last, next));
    if (moved) reveal = true;
    const graded = at > 0 && reveal && 'imx'.includes(detail.grades[at - 1]);
    // A graded move is shown with the better alternative as an arrow.
    drawBoard(board, states[at], { flipped, arrow: graded ? detail.best[at - 1] : null });
    board.setAttribute('aria-label', `Stellung ${at ? `nach ${moveNumber(at - 1)} ${german(detail.san[at - 1])}` : 'zu Beginn'}`);
    fill.style.height = `${detail.wins[at]}%`;
    fill.style[flipped ? 'top' : 'bottom'] = '0';
    fill.style[flipped ? 'bottom' : 'top'] = 'auto';
    const names = [[g.color === 'w' ? players[g.site] : g.opp, g.color === 'w' ? g.rating : g.oppRating],
      [g.color === 'b' ? players[g.site] : g.opp, g.color === 'b' ? g.rating : g.oppRating]];
    [[topName, flipped ? 0 : 1], [bottomName, flipped ? 1 : 0]].forEach(([node, color]) => {
      node.replaceChildren(h('span', {}, h(`span.dot.${'wb'[color]}`), h('b', {}, names[color][0]), ` (${names[color][1] || '–'})`), h('span.num', {}, clock(color)));
    });
    controls[0].disabled = controls[1].disabled = at === 0;
    controls[2].disabled = controls[3].disabled = at === last;
    moveButtons.forEach((node, ply) => (ply === at - 1 ? node.setAttribute('aria-current', 'true') : node.removeAttribute('aria-current')));
    const current = moveButtons[at - 1];
    if (current) moveList.scrollTop = current.offsetTop - moveList.clientHeight / 2;
    lichess.href = `https://lichess.org/analysis/standard/${states[at].fen.replaceAll(' ', '_')}?color=${flipped ? 'black' : 'white'}`;
    graph?.select(at);
    comment();
  }

  const both = (pick) => [pick(g.a.me), pick(g.a.opp)];
  const perMove = (cell) => (cell?.[0] ? num(cell[1] / cell[0], 1) : '–');
  const rows = [
    ['Genauigkeit', ...both((s) => num(s.acc, 1))],
    ...(g.chesscomAcc !== null ? [['Genauigkeit laut Chess.com', num(g.chesscomAcc, 1), '']] : []),
    ...Object.keys(GRADES).map((key) => [GRADES[key][2], ...both((s) => num(S.gradeCount(s, key)))]),
    ...Object.keys(PHASES).map((key) => [`Verlust pro Zug, ${PHASES[key]}`, ...both((s) => perMove(s.phases[key]))]),
    ...(g.a.me.time ? Object.keys(PHASES).map((key) => [`Sekunden pro Zug, ${PHASES[key]}`, ...both((s) => perMove(s.time[key]))]) : []),
  ];
  const summary = h('section.card', {}, h('h2', {}, 'Auswertung'), h('div.scroll', {}, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th.r', {}, 'Du'), h('th.r', {}, 'Gegner'))),
    h('tbody', {}, rows.map(([name, a, b]) => h('tr', {}, h('td', {}, name), h('td.r', {}, a), h('td.r', {}, b)))))));

  main.replaceChildren(h('div.game', {},
    h('div.game-head', {},
      h('a', { href: '#/partien' }, 'Alle Partien'),
      h('h1', {}, `${RESULTS[g.result][1]} gegen ${g.opp}`),
      h('p.sub', {}, [day(g.end), SITES[g.site][0], CLASSES[g.class]?.[0], S.reasonName(g), g.opening].filter(Boolean).join(' · '))),
    h('div', {},
      h('div.play', {}, topName, h('div.bar', { title: 'Gewinnchance von Weiß', style: 'grid-column:1;grid-row:2' }, fill), board, bottomName),
      graphBox, h('div.controls', {}, controls), explain),
    h('div.side', {},
      h('section.card', {}, h('h2', {}, 'Züge'), moveList),
      summary,
      h('div.links', {}, lichess, h('a', { href: g.url, target: '_blank', rel: 'noopener' }, `Partie auf ${SITES[g.site][0]}`)))));
  drawGraph();
  show(at);

  const keys = (event) => {
    if (event.target.closest('select, input') || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    show(target);
  };
  addEventListener('keydown', keys);
  addEventListener('resize', drawGraph);
  leave = () => { removeEventListener('keydown', keys); removeEventListener('resize', drawGraph); };
}

// ---------- routing ----------

async function route(stay = false) {
  leave();
  leave = () => {};
  hideTip();
  const [page, id, ply] = location.hash.replace(/^#\/?/, '').split('/');
  document.querySelectorAll('nav a').forEach((a) => {
    const target = a.getAttribute('href').slice(2);
    const active = target === (page === 'partie' ? 'partien' : page);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (!stay) scrollTo(0, 0);
  if (page === 'partien') gameList();
  else if (page === 'partie') await gameView(id, ply === undefined ? undefined : Number(ply));
  else statistics(page in PAGES ? page : '');
}

const fail = (error) => {
  console.error(error);
  main.replaceChildren(h('p.note', {}, 'Die Daten konnten nicht geladen werden. Lade die Seite neu oder prüfe den letzten Lauf unter „Actions“ im GitHub-Repository.'));
};

/** Games of one site, or none if it is not set up. */
async function loadSite(site) {
  const [, folder] = SITES[site];
  let meta;
  try {
    meta = await getJson(`${folder}/meta.json`);
  } catch {
    return [];
  }
  const months = await Promise.all(meta.months.map((month) => getJson(`${folder}/index/${month}.json`)));
  const list = months.flat();
  if (list.length) players[site] = meta.username;
  for (const g of list) {
    g.site = site;
    if (g.family === 'Undefined') g.family = null; // Chess.com's name for "no opening"
  }
  return list;
}

async function start() {
  const loaded = await Promise.all(Object.keys(SITES).map(loadSite));
  // Keep a fixed order of the sites, whichever answered first.
  players = Object.fromEntries(Object.keys(SITES).filter((site) => players[site]).map((site) => [site, players[site]]));
  games = loaded.flat().sort((a, b) => a.end - b.end);
  if (!games.length) {
    main.replaceChildren(h('p.note', {}, 'Noch keine Daten vorhanden. Sobald der Workflow „Partien aktualisieren“ auf GitHub zum ersten Mal durchgelaufen ist, erscheinen hier deine Partien.'));
    return;
  }
  addStored();
  if (!S.filterGames(games, filter, now()).length) filter.days = 0;
  addEventListener('hashchange', () => route().catch(fail));
  await route();
}

start().catch(fail);
