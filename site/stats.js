// Pure statistics over index entries; no DOM, so it can be tested with Node.

export const DAY = 86400;
export const sum = (list, get = (x) => x) => list.reduce((total, item) => total + get(item), 0);
export const mean = (list, get) => (list.length ? sum(list, get) / list.length : null);
export const analysed = (games) => games.filter((g) => g.a && g.a.me.acc !== null);

const POINTS = { W: 1, D: 0.5, L: 0 };

/** Score in percent with the half-width of its 95 % interval. */
export function score(games) {
  const n = games.length;
  if (!n) return { n, value: null, margin: null, W: 0, D: 0, L: 0 };
  const count = { W: 0, D: 0, L: 0 };
  for (const g of games) count[g.result] += 1;
  const p = sum(games, (g) => POINTS[g.result]) / n;
  // Four pseudo-games keep the interval honest when every game had the same result.
  const adjusted = (p * n + 2) / (n + 4);
  const margin = 1.96 * Math.sqrt((adjusted * (1 - adjusted)) / (n + 4));
  return { n, value: 100 * p, margin: 100 * margin, ...count };
}

export function filterGames(games, { site = 'all', timeClass, color, days }, now) {
  return games.filter((g) =>
    (site === 'all' || g.site === site) &&
    (timeClass === 'all' || g.class === timeClass) &&
    (color === 'all' || g.color === color) &&
    (!days || g.end > now - days * DAY));
}

/** The equally long period directly before the selected one. */
export function previousPeriod(games, filter, now) {
  if (!filter.days) return [];
  const earlier = now - filter.days * DAY;
  return filterGames(games, filter, earlier).filter((g) => g.end <= earlier);
}

// Order of the move grades; must match GRADES in pipeline/analysis.py.
export const GRADES = 'BGbegkfimx';
export const gradeCount = (side, grade) => side.grades[GRADES.indexOf(grade)];
const ratio = (part, whole) => (whole ? (100 * part) / whole : null);

export function errorRates(games) {
  const list = analysed(games);
  return {
    n: list.length,
    acc: mean(list, (g) => g.a.me.acc),
    oppAcc: mean(list, (g) => g.a.opp.acc),
    blunders: mean(list, (g) => gradeCount(g.a.me, 'x')),
    oppBlunders: mean(list, (g) => gradeCount(g.a.opp, 'x')),
  };
}

/** Sum [count, amount] pairs of one table over all games; result: moves and average. */
function average(list, side, table, key) {
  const cells = list.map((g) => g.a[side][table]?.[key]).filter(Boolean);
  const moves = sum(cells, (c) => c[0]);
  return { moves, value: moves ? sum(cells, (c) => c[1]) / moves : null };
}
const compare = (games, table, keys) => {
  const list = analysed(games);
  return keys.map((key) => ({ key, me: average(list, 'me', table, key), opp: average(list, 'opp', table, key) }));
};

/** Average loss of win probability per move, always for both players. */
export const lossByPhase = (games) => compare(games, 'phases', ['o', 'm', 'e']);
export const lossByState = (games) => compare(games, 'states', ['ahead', 'even', 'behind']);
export const lossByPiece = (games) => compare(games, 'pieces', ['P', 'N', 'B', 'R', 'Q', 'K']);
export const lossByMoveNumber = (games) => compare(games, 'numbers', [0, 1, 2, 3, 4, 5, 6, 7, 8]);
/** Seconds per move. */
export const timeByPhase = (games) => compare(games, 'time', ['o', 'm', 'e']);
/** Blunders per 100 moves by remaining clock time. */
export const blundersByClock = (games) => compare(games, 'clock', [0, 1, 2, 3])
  .map((row) => {
    for (const side of [row.me, row.opp]) if (side.value !== null) side.value *= 100;
    return row;
  });

/** Share of each move grade in percent. */
export function moveQuality(games) {
  const list = analysed(games);
  const total = (side) => sum(list, (g) => sum(g.a[side].grades));
  const [mine, theirs] = [total('me'), total('opp')];
  return [...GRADES].map((grade) => {
    const [me, opp] = ['me', 'opp'].map((side) => sum(list, (g) => gradeCount(g.a[side], grade)));
    return { grade, me: ratio(me, mine), opp: ratio(opp, theirs), count: me };
  });
}

export function tactics(games) {
  const list = analysed(games);
  return ['fork', 'pin', 'mate'].map((name) => {
    const side = (who) => {
      const found = sum(list, (g) => g.a[who].tactics[name][0]);
      const total = found + sum(list, (g) => g.a[who].tactics[name][1]);
      return { found, total, rate: ratio(found, total) };
    };
    return { name, me: side('me'), opp: side('opp') };
  });
}

/** Pieces left hanging per 10 games. */
export function hungPieces(games) {
  const list = analysed(games);
  const rate = (who, piece) => (10 * sum(list, (g) => g.a[who].hung[piece] ?? 0)) / list.length;
  return ['N', 'B', 'R', 'Q'].map((piece) => ({ piece, me: rate('me', piece), opp: rate('opp', piece) }));
}

export function missedChances(games) {
  const list = analysed(games);
  return { me: mean(list, (g) => g.a.me.missed), opp: mean(list, (g) => g.a.opp.missed) };
}

/** How often winning positions were won and losing positions saved. */
export function conversion(games) {
  const list = analysed(games);
  const winning = list.filter((g) => g.a.best >= 80);
  const losing = list.filter((g) => g.a.worst <= 20);
  return {
    winning: winning.length,
    won: winning.filter((g) => g.result === 'W').length,
    losing: losing.length,
    saved: losing.filter((g) => g.result !== 'L').length,
  };
}

/** Results per group. pick returns one of the names, or null to leave the game out. */
export function resultsBy(games, names, pick) {
  const groups = new Map(names.map((name) => [name, []]));
  for (const g of games) groups.get(pick(g))?.push(g);
  return [...groups].filter(([, list]) => list.length).map(([name, list]) => ({ name, ...score(list) }));
}

const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const HOURS = ['0–6 Uhr', '6–12 Uhr', '12–18 Uhr', '18–24 Uhr'];
/** Local time of the reader's browser. */
export const byWeekday = (games) => resultsBy(games, DAYS, (g) => DAYS[(new Date(g.end * 1000).getDay() + 6) % 7]);
export const byDaytime = (games) => resultsBy(games, HOURS, (g) => HOURS[Math.floor(new Date(g.end * 1000).getHours() / 6)]);

const GAPS = ['über 100 schwächer', '26–100 schwächer', 'etwa gleich stark', '26–100 stärker', 'über 100 stärker'];
export const byOpponent = (games) => resultsBy(games, GAPS, (g) => {
  if (!g.oppRating || !g.rating) return null; // anonymous opponent
  const gap = g.oppRating - g.rating;
  if (gap < -100) return GAPS[0];
  if (gap < -25) return GAPS[1];
  if (gap <= 25) return GAPS[2];
  return gap <= 100 ? GAPS[3] : GAPS[4];
});

const CASTLING = ['kurz', 'lang', 'nicht rochiert'];
export const byCastling = (games) => resultsBy(analysed(games), CASTLING, (g) => {
  const castled = g.a.me.castled;
  return castled ? CASTLING[castled[0] === 'k' ? 0 : 1] : CASTLING[2];
});

const SHAPES = ['ausgeglichen', 'einseitig', 'einmal gekippt', 'mehrfach gekippt'];
/** Shape of the evaluation curve; "tipped" means a clear lead (70 %) changed sides. */
export const byShape = (games) => resultsBy(analysed(games), SHAPES, (g) => {
  if (g.a.swings > 1) return SHAPES[3];
  if (g.a.swings === 1) return SHAPES[2];
  return g.a.best >= 70 || g.a.worst <= 30 ? SHAPES[1] : SHAPES[0];
});

const PHASES = { o: 'Eröffnung', m: 'Mittelspiel', e: 'Endspiel' };
export const byEndPhase = (games) => resultsBy(analysed(games), Object.values(PHASES), (g) => PHASES[g.a.endPhase]);

const ENTRIES = ['besser (ab 65 %)', 'ausgeglichen', 'schlechter (bis 35 %)'];
export const byEndgameEntry = (games) => resultsBy(analysed(games), ENTRIES, (g) => {
  if (g.a.endgame === null) return null;
  return g.a.endgame >= 65 ? ENTRIES[0] : g.a.endgame <= 35 ? ENTRIES[2] : ENTRIES[1];
});

export function openings(games) {
  const groups = Map.groupBy(games.filter((g) => g.family), (g) => `${g.color}|${g.family}`);
  return [...groups.values()].map((list) => {
    const evaluated = analysed(list);
    // Book knowledge is only visible where the player, not the opponent, left the book first.
    const left = evaluated.filter((g) => g.a.leftBook === 'me');
    return {
      name: list[0].family,
      color: list[0].color,
      ...score(list),
      acc: mean(evaluated, (g) => g.a.me.acc),
      after: mean(evaluated.filter((g) => g.a.afterOpening !== null), (g) => g.a.afterOpening),
      book: mean(left, (g) => g.a.me.book),
    };
  }).sort((a, b) => b.n - a.n);
}

export function bookLeaving(games) {
  const list = analysed(games).filter((g) => g.a.leftBook);
  const mine = list.filter((g) => g.a.leftBook === 'me');
  return { n: list.length, share: ratio(mine.length, list.length), moves: mean(mine, (g) => g.a.me.book) };
}

const REASONS = {
  checkmated: 'Matt', resigned: 'Aufgabe', timeout: 'Zeit', abandoned: 'Verlassen',
};
const DRAWS = {
  agreed: 'Remis vereinbart', draw: 'Remis', repetition: 'Stellungswiederholung', stalemate: 'Patt',
  insufficient: 'Zu wenig Material', '50move': '50-Züge-Regel', timevsinsufficient: 'Zeit gegen zu wenig Material',
};
export const reasonName = (g) => REASONS[g.reason] ?? DRAWS[g.reason] ?? 'Sonstiges';

export function endings(games) {
  return Object.values(REASONS).map((name) => ({
    name,
    W: games.filter((g) => g.result === 'W' && reasonName(g) === name).length,
    L: games.filter((g) => g.result === 'L' && reasonName(g) === name).length,
  })).filter((row) => row.W + row.L);
}

/** Analysed losses on time although the final position was at least equal. */
export function lostOnTime(games) {
  const lost = analysed(games).filter((g) => g.result === 'L');
  const n = lost.filter((g) => g.reason === 'timeout' && g.a.final >= 50).length;
  return { lost: lost.length, n, share: ratio(n, lost.length) };
}

/**
 * Score if every game the player left counted with the win probability of its last position.
 * Dropping those games instead would flatter the player, as some were already lost.
 */
export function scoreWithoutLeaving(games) {
  const list = analysed(games);
  const left = (g) => g.result === 'L' && g.reason === 'abandoned';
  const n = list.filter(left).length;
  if (n < 5 || list.length < 0.9 * games.length) return null;
  return { n, value: (100 * sum(list, (g) => (left(g) ? g.a.final / 100 : POINTS[g.result]))) / list.length };
}

export function draws(games) {
  return [...Map.groupBy(games.filter((g) => g.result === 'D'), reasonName)]
    .map(([name, list]) => ({ name, n: list.length })).sort((a, b) => b.n - a.n);
}

/** Games per calendar month. */
export function activity(games) {
  const month = (g) => new Date(g.end * 1000).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
  return [...Map.groupBy(games, month)].map(([name, list]) => ({ name, ...score(list) }));
}

/** Last rating of each day, one line per time class. */
export function ratingSeries(games) {
  const series = {};
  for (const g of games) {
    if (!g.rated) continue;
    const day = Math.floor(g.end / DAY) * DAY;
    const line = (series[g.class] ??= []);
    if (line.length && line.at(-1).x === day) line.at(-1).y = g.rating;
    else line.push({ x: day, y: g.rating });
  }
  return series;
}

/** Mean accuracy per week (up to four months of data) or per calendar month. */
export function accuracySeries(games) {
  const list = analysed(games);
  if (!list.length) return { unit: 'Monat', points: [] };
  const weekly = list.at(-1).end - list[0].end < 120 * DAY;
  const start = (t) => {
    const d = new Date(t * 1000);
    if (!weekly) return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    const monday = (d.getUTCDay() + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - monday) / 1000;
  };
  const groups = Map.groupBy(list, (g) => start(g.end));
  return {
    unit: weekly ? 'Woche' : 'Monat',
    points: [...groups].map(([x, group]) => ({ x, y: mean(group, (g) => g.a.me.acc), n: group.length })),
  };
}

/** Noteworthy own moves that pass the test, best or worst first. */
export function moments(games, test, limit = 8) {
  return analysed(games)
    .flatMap((g) => g.a.notes.map(([ply, grade, loss, san, better, missed]) => ({ g, ply, grade, loss, san, better, missed })))
    .filter(test)
    .sort((a, b) => b.loss - a.loss || b.g.end - a.g.end)
    .slice(0, limit);
}

const fmt = (value, digits = 0) => value.toLocaleString('de-DE', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});

/** Statements the data supports. Each has a minimum sample; weak evidence stays silent. */
export function findings(games) {
  const result = [];
  const names = { o: 'Eröffnung', m: 'Mittelspiel', e: 'Endspiel' };

  const clock = lostOnTime(games);
  if (clock.lost >= 20 && clock.share >= 15) {
    result.push({
      title: 'Die Uhr kostet dich gute Stellungen',
      text: `In ${clock.n} von ${clock.lost} Niederlagen (${fmt(clock.share)} %) lief deine Zeit ab, obwohl du mindestens gleich gut standest.`,
    });
  }

  const gaps = lossByPhase(games)
    .filter((p) => p.me.moves >= 200 && p.opp.moves >= 200)
    .map((p) => ({ ...p, gap: p.me.value - p.opp.value }))
    .sort((a, b) => b.gap - a.gap);
  if (gaps.length && gaps[0].gap > 0.3) {
    const p = gaps[0];
    result.push({
      title: `Größter Rückstand: ${names[p.key]}`,
      text: `Pro Zug verlierst du dort im Schnitt ${fmt(p.me.value, 1)} Prozentpunkte Gewinnchance, deine Gegner ${fmt(p.opp.value, 1)}.`,
    });
  }

  const buckets = blundersByClock(games);
  const low = buckets[3].me;
  const high = buckets[0].me;
  if (low.moves >= 100 && high.moves >= 100 && low.value > 1.5 * high.value && low.value - high.value > 1) {
    result.push({
      title: 'Zeitnot kostet dich Partien',
      text: `Mit unter 10 % Restzeit passieren ${fmt(low.value, 1)} Patzer pro 100 Züge, mit über 50 % nur ${fmt(high.value, 1)}.`,
    });
  }

  const conv = conversion(games);
  if (conv.winning >= 20 && conv.won / conv.winning < 0.8) {
    result.push({
      title: 'Gewonnene Stellungen gehen verloren',
      text: `In ${conv.winning} Partien standest du klar auf Gewinn, gewonnen hast du ${conv.won} davon (${fmt((100 * conv.won) / conv.winning)} %).`,
    });
  }

  // Among dozens of openings one always looks bad by chance, hence the wider margin.
  const weak = openings(games)
    .filter((o) => o.n >= 15 && o.value + 1.5 * o.margin < 50)
    .sort((a, b) => a.value - b.value)[0];
  if (weak) {
    result.push({
      title: `Schwache Eröffnung: ${weak.name}`,
      text: `Mit ${weak.color === 'w' ? 'Weiß' : 'Schwarz'} holst du ${fmt(weak.value)} % aus ${weak.n} Partien. Das ist kaum noch Zufall.`,
    });
  }

  const weakest = tactics(games)
    .filter((t) => t.me.total >= 30 && t.opp.total >= 30 && t.opp.rate - t.me.rate > 10)
    .sort((a, b) => (b.opp.rate - b.me.rate) - (a.opp.rate - a.me.rate))[0];
  if (weakest) {
    const name = { fork: 'Gabeln', pin: 'Fesselungen', mate: 'Matt in 1 bis 3' }[weakest.name];
    result.push({
      title: `Übersehene Taktik: ${name}`,
      text: `Du findest ${fmt(weakest.me.rate)} % der Gelegenheiten, deine Gegner ${fmt(weakest.opp.rate)} %.`,
    });
  }
  return result;
}
