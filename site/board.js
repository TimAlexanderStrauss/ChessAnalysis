// Board state from UCI moves (already verified by the pipeline) and its drawing.
import { svg } from './charts.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const square = (name) => (name.charCodeAt(0) - 97) + 8 * (Number(name[1]) - 1);
const nameOf = (index) => 'abcdefgh'[index % 8] + (Math.floor(index / 8) + 1);

/** All positions of the game: { squares, fen, from, to }. */
export function positions(moves) {
  const squares = Array(64).fill(null);
  START.split('/').forEach((row, r) => {
    let file = 0;
    for (const c of row) {
      if (/\d/.test(c)) file += Number(c);
      else squares[(7 - r) * 8 + file++] = c;
    }
  });
  const castling = new Set('KQkq');
  const list = [{ squares: [...squares], fen: toFen(squares, 0, castling, '-', 0), from: null, to: null }];
  let quiet = 0;

  moves.forEach((uci, ply) => {
    const [from, to] = [square(uci.slice(0, 2)), square(uci.slice(2, 4))];
    const piece = squares[from];
    const pawn = piece.toLowerCase() === 'p';
    quiet = pawn || squares[to] ? 0 : quiet + 1;
    if (pawn && from % 8 !== to % 8 && !squares[to]) {
      squares[Math.floor(from / 8) * 8 + (to % 8)] = null; // en passant
    }
    if (piece.toLowerCase() === 'k' && Math.abs(from - to) === 2) {
      const [rookFrom, rookTo] = to > from ? [from + 3, from + 1] : [from - 4, from - 1];
      squares[rookTo] = squares[rookFrom];
      squares[rookFrom] = null;
    }
    const promoted = uci[4] && (ply % 2 ? uci[4] : uci[4].toUpperCase());
    squares[to] = promoted ?? piece;
    squares[from] = null;
    for (const [at, right] of [[4, 'KQ'], [7, 'K'], [0, 'Q'], [60, 'kq'], [63, 'k'], [56, 'q']]) {
      if (from === at || to === at) for (const r of right) castling.delete(r);
    }
    const passed = pawn && Math.abs(from - to) === 16 ? nameOf((from + to) / 2) : '-';
    list.push({ squares: [...squares], fen: toFen(squares, ply + 1, castling, passed, quiet), from, to });
  });
  return list;
}

function toFen(squares, ply, castling, passed, quiet) {
  const rows = [];
  for (let r = 7; r >= 0; r -= 1) {
    rows.push(squares.slice(r * 8, r * 8 + 8).map((p) => p ?? '1').join('').replace(/1+/g, (m) => m.length));
  }
  return `${rows.join('/')} ${ply % 2 ? 'b' : 'w'} ${[...castling].join('') || '-'} ${passed} ${quiet} ${Math.floor(ply / 2) + 1}`;
}

const NAMES = { p: 'Bauer', n: 'Springer', b: 'Läufer', r: 'Turm', q: 'Dame', k: 'König' };

/** Draw a position. arrow: UCI move of the engine's suggestion. */
export function drawBoard(container, position, { flipped, arrow }) {
  container.replaceChildren();
  for (let i = 0; i < 64; i += 1) {
    const [row, column] = [Math.floor(i / 8), i % 8];
    const index = flipped ? row * 8 + (7 - column) : (7 - row) * 8 + column;
    const cell = document.createElement('div');
    const dark = (Math.floor(index / 8) + (index % 8)) % 2 === 0;
    cell.className = `sq${dark ? ' dark' : ''}${index === position.from || index === position.to ? ' mark' : ''}`;
    const piece = position.squares[index];
    if (piece) {
      const image = new Image();
      const white = piece === piece.toUpperCase();
      image.src = `pieces/${white ? 'w' : 'b'}${piece.toUpperCase()}.svg`;
      image.alt = `${NAMES[piece.toLowerCase()]} ${white ? 'weiß' : 'schwarz'} ${nameOf(index)}`;
      image.draggable = false;
      cell.append(image);
    }
    const note = (kind, value) => {
      const small = document.createElement('small');
      small.className = kind;
      small.textContent = value;
      small.setAttribute('aria-hidden', 'true');
      cell.append(small);
    };
    if (row === 7) note('f', nameOf(index)[0]);
    if (column === 0) note('r', nameOf(index)[1]);
    container.append(cell);
  }
  if (arrow) container.append(drawArrow(arrow, flipped));
}

function drawArrow(uci, flipped) {
  const center = (name) => {
    const index = square(name);
    const [file, rank] = [index % 8, Math.floor(index / 8)];
    return flipped ? [7.5 - file, rank + 0.5] : [file + 0.5, 7.5 - rank];
  };
  const [[x1, y1], [x2, y2]] = [center(uci.slice(0, 2)), center(uci.slice(2, 4))];
  const length = Math.hypot(x2 - x1, y2 - y1);
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const [bx, by] = [x2 - ux * 0.42, y2 - uy * 0.42];
  return svg('svg', { viewBox: '0 0 8 8', 'aria-hidden': 'true' },
    svg('g', { opacity: 0.85, fill: '#0f4a96', stroke: '#0f4a96' },
      svg('line', { x1: x1 + ux * 0.25, y1: y1 + uy * 0.25, x2: bx, y2: by, 'stroke-width': 0.15 }),
      svg('path', { stroke: 'none', d: `M${x2} ${y2}L${bx - uy * 0.22} ${by + ux * 0.22}L${bx + uy * 0.22} ${by - ux * 0.22}Z` })));
}
