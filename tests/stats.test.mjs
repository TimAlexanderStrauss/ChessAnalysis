import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as S from '../site/stats.js';
import { fromChesscom, fromLichess, monthsSince } from '../site/fresh.js';

const game = (changes = {}) => ({
  id: 'x', end: 1_700_000_000, class: 'blitz', rated: true, color: 'w', rating: 900,
  result: 'W', reason: 'resigned', family: 'Italian Game', a: null, ...changes,
});

test('score counts draws as half and stays uncertain for few games', () => {
  const s = S.score([game(), game({ result: 'D' }), game({ result: 'L' }), game({ result: 'L' })]);
  assert.equal(s.value, 37.5);
  assert.ok(s.margin > 25);
  assert.ok(S.score([game(), game()]).margin > 0);
});

test('previous period does not overlap the current one', () => {
  const now = 100 * S.DAY;
  const list = [5, 35, 65, 95].map((d) => game({ end: d * S.DAY }));
  const filter = { timeClass: 'all', color: 'all', days: 30 };
  assert.deepEqual(S.filterGames(list, filter, now).map((g) => g.end / S.DAY), [95]);
  assert.deepEqual(S.previousPeriod(list, filter, now).map((g) => g.end / S.DAY), [65]);
});

test('games can be filtered by site', () => {
  const list = [game({ site: 'chesscom' }), game({ site: 'lichess' })];
  const filter = { site: 'lichess', timeClass: 'all', color: 'all', days: 0 };
  assert.deepEqual(S.filterGames(list, filter, 0).map((g) => g.site), ['lichess']);
});

test('rating keeps the last value of a day', () => {
  const list = [game({ rating: 900 }), game({ rating: 910, end: 1_700_000_060 }), game({ rated: false, rating: 1 })];
  assert.deepEqual(S.ratingSeries(list).blitz.map((p) => p.y), [910]);
});

test('no findings without evidence', () => {
  assert.deepEqual(S.findings([game()]), []);
});

test('results are grouped by rating gap and empty groups are dropped', () => {
  const rows = S.byOpponent([game({ oppRating: 700 }), game({ oppRating: 925, result: 'L' }), game({ oppRating: 926 })]);
  assert.deepEqual(rows.map((r) => [r.name, r.n, r.value]),
    [['über 100 schwächer', 1, 100], ['etwa gleich stark', 1, 0], ['26–100 stärker', 1, 100]]);
});

const lost = (reason, final) => game({ result: 'L', reason, a: { me: { acc: 80 }, final } });

test('time losses count only if the position was not lost', () => {
  const list = [lost('timeout', 90), lost('timeout', 10), lost('abandoned', 90), lost('resigned', 60), game({ result: 'L', reason: 'timeout' })];
  assert.deepEqual(S.lostOnTime(list), { lost: 4, n: 1, share: 25 });
});

test('games left by the player are rated by their last position', () => {
  const wins = Array.from({ length: 5 }, () => game({ a: { me: { acc: 80 }, final: 90 } }));
  const left = [100, 100, 50, 0, 0].map((final) => lost('abandoned', final));
  assert.deepEqual(S.scoreWithoutLeaving([...wins, ...left]), { n: 5, value: 75 });
  assert.equal(S.scoreWithoutLeaving([...wins, ...left, game(), game()]), null); // too little is analysed
});

test('grade order matches the pipeline', () => {
  const source = readFileSync(new URL('../pipeline/analysis.py', import.meta.url), 'utf8');
  assert.equal(source.match(/^GRADES = "(\w+)"/m)[1], S.GRADES);
});

test('months are listed across the turn of the year', () => {
  assert.deepEqual(monthsSince(Date.UTC(2026, 10, 30) / 1000, new Date(Date.UTC(2027, 0, 1))), ['2026/11', '2026/12', '2027/01']);
});

test('games loaded in the browser look like those of the pipeline', { skip: !process.env.PYTHON }, () => {
  const script = `
import json
from pipeline import chesscom, lichess
from tests.test_pipeline import raw_game, lichess_game
cc = [raw_game(), raw_game(rules="chess960"), raw_game(eco=None), raw_game(accuracies={"white": 81.26, "black": 70.0}),
      raw_game(white={"username": "ME", "rating": 1, "result": "timevsinsufficient"}, black={"username": "O", "rating": 2, "result": "timevsinsufficient"})]
names = [*lichess.FAMILIES, "Queen's Gambit Declined: Exchange, Main", "Gr\\u00fcnfeld Defense", "Van't Kruijs Opening", "Ruy Lopez: Berlin"]
li = [lichess_game(opening={"eco": "A00", "name": n}) for n in names]
li += [lichess_game(), lichess_game(opening={"eco": "A43", "name": "Benoni Defense: Old Benoni"}), lichess_game(opening=None),
       lichess_game(status="outoftime", winner=None), lichess_game(status="aborted"), lichess_game(speed="correspondence", clock=None, daysPerTurn=3),
       lichess_game(clock={"initial": 180, "increment": 2})]
print(json.dumps([[r, m.summarize(r, "me") if m.is_supported(r) else None] for m, rs in ((chesscom, cc), (lichess, li)) for r in rs] + [len(cc)]))`;
  const cases = JSON.parse(execFileSync(process.env.PYTHON, ['-c', script], { cwd: new URL('..', import.meta.url) }));
  const split = cases.pop();
  cases.forEach(([raw, expected], i) => assert.deepEqual((i < split ? fromChesscom : fromLichess)(raw, 'me'), expected));
});

test('board positions match FENs of python-chess', { skip: !process.env.PYTHON }, async () => {
  globalThis.document = {};
  const { positions } = await import('../site/board.js');
  // Castling both ways, en passant, promotion with capture of a rook.
  const script = `
import chess, json, random
out = []
for seed in range(60):
    r, b, moves, fens = random.Random(seed), chess.Board(), [], [chess.STARTING_FEN]
    while not b.is_game_over() and len(moves) < 200:
        legal = list(b.legal_moves)
        special = [m for m in legal if b.is_castling(m) or b.is_en_passant(m) or m.promotion]
        m = r.choice(special or legal)
        b.push(m); moves.append(m.uci()); fens.append(b.fen(en_passant="fen"))
    out.append([moves, fens])
print(json.dumps(out))`;
  const cases = JSON.parse(execFileSync(process.env.PYTHON, ['-c', script], { maxBuffer: 1e8 }));
  for (const [moves, fens] of cases) assert.deepEqual(positions(moves).map((p) => p.fen), fens);
});
