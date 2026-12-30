// Fetches the newest games straight from both sites, before GitHub has analysed them.
// The entries have the same fields as summarize() in pipeline/chesscom.py and
// pipeline/lichess.py; tests/stats.test.mjs compares both implementations.

const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);
const ENDINGS = new Set(['Defense', 'Opening', 'Game', 'Gambit', 'Attack', 'System', 'Formation']);

function family(name) {
  if (!name) return null;
  const words = name.split(' ');
  const end = words.findIndex((word) => ENDINGS.has(word));
  return end < 0 ? name : words.slice(0, end + 1).join(' ');
}

export function fromChesscom(raw, player) {
  if (raw.rules !== 'chess' || !raw.pgn || [raw.white.result, raw.black.result].includes('aborted')) return null;
  const color = raw.white.username.toLowerCase() === player.toLowerCase() ? 'white' : 'black';
  const [me, opp] = color === 'white' ? [raw.white, raw.black] : [raw.black, raw.white];
  const [kind, number] = raw.url.split('/').slice(-2);
  const slug = raw.eco?.split('/').at(-1).split(/-?\d+\./)[0].replace(/^[-.]+|[-.]+$/g, '');
  const opening = slug?.replaceAll('-', ' ') || null;
  const moves = raw.pgn.split('\n\n').at(-1).replace(/\{[^}]*\}/g, ' ').split(/\s+/)
    .filter((token) => /^[a-zA-Z]/.test(token));
  return {
    id: `${kind}-${number}`, url: raw.url, end: raw.end_time, class: raw.time_class, tc: raw.time_control,
    rated: raw.rated, color: color[0], rating: me.rating, opp: opp.username, oppRating: opp.rating,
    result: me.result === 'win' ? 'W' : DRAWS.has(me.result) ? 'D' : 'L',
    reason: me.result === 'win' ? opp.result : me.result,
    eco: raw.pgn.match(/\[ECO "([^"]*)"\]/)?.[1] ?? null, opening, family: family(opening), plies: moves.length,
    chesscomAcc: raw.accuracies ? Math.round(raw.accuracies[color] * 10) / 10 : null, a: null,
  };
}

const REASONS = {
  mate: 'checkmated', resign: 'resigned', outoftime: 'timeout', timeout: 'abandoned',
  stalemate: 'stalemate', insufficientMaterialClaim: 'insufficient',
};
const CLASSES = { ultraBullet: 'ultra', correspondence: 'daily' };
const FAMILIES = {
  'Queens Pawn Game': 'Queens Pawn Opening', 'Kings Pawn Game': 'Kings Pawn Opening',
  'Horwitz Defense': 'Queens Pawn Opening', 'Indian Defense': 'Indian Game',
  'Nimzo Larsen Attack': 'Nimzowitsch Larsen Attack', 'Zukertort Opening': 'Reti Opening',
  'Hungarian Opening': 'Kings Fianchetto Opening', 'Alekhine Defense': 'Alekhines Defense',
  'Bird Opening': 'Birds Opening', 'Ruy Lopez': 'Ruy Lopez Opening',
};
const plain = (name) => name.normalize('NFKD').replace(/[^\x00-\x7f]/g, '')
  .replaceAll("'s", 's').replace(/['-]/g, ' ').replace(/[:,]/g, '').split(/\s+/).filter(Boolean).join(' ');

export function fromLichess(raw, player) {
  const { white, black } = raw.players;
  if (raw.variant !== 'standard' || ['created', 'started', 'aborted', 'noStart'].includes(raw.status)
    || !raw.moves || 'aiLevel' in white || 'aiLevel' in black) return null;
  const color = white.user?.name.toLowerCase() === player.toLowerCase() ? 'white' : 'black';
  const [me, opp] = color === 'white' ? [white, black] : [black, white];
  const rating = (side) => (side.rating ?? 0) + (side.ratingDiff ?? 0);
  const { eco = null, name = null } = raw.opening ?? {};
  const group = name && family(plain(name.split(':')[0]));
  const result = !raw.winner ? 'D' : raw.winner === color ? 'W' : 'L';
  const { initial, increment } = raw.clock ?? {};
  return {
    id: `lichess-${raw.id}`, url: `https://lichess.org/${raw.id}/${color}`, end: Math.floor(raw.lastMoveAt / 1000),
    class: CLASSES[raw.speed] ?? raw.speed,
    tc: raw.clock ? `${initial}${increment ? `+${increment}` : ''}` : `1/${(raw.daysPerTurn ?? 0) * 86400}`,
    rated: raw.rated, color: color[0], rating: rating(me), opp: opp.user?.name ?? 'Anonym', oppRating: rating(opp),
    result,
    // Repetition or 50 moves would need the board; the pipeline fills in the exact kind of draw.
    reason: result === 'D' && raw.status === 'outoftime' ? 'timevsinsufficient' : REASONS[raw.status] ?? raw.status,
    eco, opening: name && plain(name), family: eco === 'A43' ? 'Old Benoni Defense' : FAMILIES[group] ?? group,
    plies: raw.moves.split(' ').length, chesscomAcc: null, a: null,
  };
}

async function get(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.text();
}

/** Months from the given time until now as 'YYYY/MM'. */
export function monthsSince(seconds, now = new Date()) {
  const start = new Date(seconds * 1000);
  const list = [];
  for (let i = start.getUTCFullYear() * 12 + start.getUTCMonth(); i <= now.getUTCFullYear() * 12 + now.getUTCMonth(); i += 1) {
    list.push(`${Math.floor(i / 12)}/${String((i % 12) + 1).padStart(2, '0')}`);
  }
  return list;
}

/** Games of one site since the given time (seconds). */
export const loaders = {
  async chesscom(player, since) {
    const list = [];
    for (const month of monthsSince(since)) { // one after the other, as the API asks
      list.push(...JSON.parse(await get(`https://api.chess.com/pub/player/${encodeURIComponent(player.toLowerCase())}/games/${month}`)).games);
    }
    return list.map((raw) => fromChesscom(raw, player)).filter(Boolean);
  },
  async lichess(player, since) {
    const text = await get(`https://lichess.org/api/games/user/${encodeURIComponent(player)}?opening=true&since=${(since - 86400) * 1000}`,
      { headers: { Accept: 'application/x-ndjson' } });
    return text.split('\n').filter(Boolean).map((line) => fromLichess(JSON.parse(line), player)).filter(Boolean);
  },
};
