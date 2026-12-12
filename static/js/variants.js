// This enumerator serves both exact validation (all declarations for the
// selected cards) and planning (one representative per equivalent suit).
export const gameNames = { pdk: '跑得快', ddz: '斗地主', gd: '掼蛋' };
export const seatsFor = (mode) => (mode === 'gd' ? 4 : mode === 'ddz' ? 3 : 12);
const faces = ['', '', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '', '小王', '大王'];
export const rankText = (n) => faces[n];
export const cardRank = (c) => (c === '大王' ? 17 : c === '小王' ? 16 : faces.indexOf(c.slice(1)));
export const strength = (r, mode, level) => (r === (mode === 'gd' ? level : 2) ? 15 : r);
export const wildCard = (level) => '♥' + faces[level];
export function higher(m, last) {
  if (!last) return true;
  if (m.power !== last.power) return m.power > last.power;
  return m.type === last.type && m.n === last.n && m.value > last.value;
}
export function shapes(hand, mode, level, exact = false) {
  const gd = mode === 'gd',
    size = hand.length,
    moves = [],
    wild = [],
    groups = Array.from({ length: 18 }, () => []);
  if (!size || size > (gd ? 27 : 20)) return moves;
  for (const card of hand) {
    const r = cardRank(card);
    if (r < 2 || r === 15) return [];
    if (gd && card === wildCard(level)) wild.push(card);
    else groups[r].push(card);
  }
  const natural = groups.map((g) => g.length);
  const wanted = (n) => (exact ? n === size : n <= size);
  const push = (type, r, cards, power = 0, sequence = false, extra = '') => {
    const value = sequence ? r : strength(r, mode, level);
    const n = cards.length;
    const key = [type, n, value, power, extra].join('/');
    const label =
      power === 99
        ? type
        : (type === '炸弹' ? n + '张' : '') + type + ' · ' + faces[r] + (sequence ? '高' : '') + extra;
    moves.push({ type, n, value, power, key, label, cards });
  };
  if (wanted(gd ? 4 : 2) && natural[16] + natural[17] === (gd ? 4 : 2))
    push(gd ? '四王炸' : '火箭', 17, [...groups[16], ...groups[17]], 99);
  // Consecutive combinations ignore the promoted rank. A may be low in
  // Guandan but a run may never wrap through both ends.
  function form(type, r, parts, power = 0, sequence = false, suit = '', extra = '') {
    const cards = [];
    let missing = 0;
    for (const [rank, num] of parts) {
      const pool = suit ? groups[rank].filter((c) => c[0] === suit) : groups[rank];
      const take = Math.min(pool.length, num);
      if (take < num && rank >= 16) return;
      missing += num - take;
      if (missing > wild.length) return;
      for (let i = 0; i < take; i++) cards.push(pool[i]);
    }
    if (exact && cards.length + missing !== size) return;
    // If using only heart level cards for a single or pair, their rank is fixed.
    if (!cards.length && r !== level) return;
    if (missing) cards.push(...wild.slice(0, missing));
    if (gd && type === '顺子' && !missing && cards.every((c) => c[0] === cards[0][0])) {
      // A natural flush is always a bomb. Try a mixed suit for planning.
      const at = cards.findIndex((c) => groups[cardRank(c)].some((d) => d[0] !== c[0]));
      if (at < 0) return;
      cards[at] = groups[cardRank(cards[at])].find((d) => d[0] !== cards[at][0]);
    }
    push(type, r, cards, power, sequence, extra);
  }
  for (let r = 2; r <= 17; r++) {
    if (r === 15) continue;
    const max = natural[r] + (r < 15 ? wild.length : 0);
    for (let n = 1; n <= max; n++)
      if (wanted(n)) form(['', '单张', '对子', '三张'][n] || '炸弹', r, [[r, n]], n >= 4 ? n : 0);
    if (gd && wanted(5) && max >= 3) {
      for (let k = 2; k <= 17; k++)
        if (k !== 15 && k !== r && natural[k] + wild.length >= 2)
          form(
            '三带二',
            r,
            [
              [r, 3],
              [k, 2],
            ],
            0,
            false,
            '',
            ' 带' + faces[k],
          );
    }
  }
  for (const [copies, min, widthMax, name] of [
    [1, 5, 12, '顺子'],
    [2, 3, 10, '连对'],
    [3, 2, 6, gd ? '钢板' : '飞机'],
  ]) {
    for (let width = min; width <= (gd ? min : widthMax); width++) {
      if (!wanted(width * copies)) continue;
      for (let low = gd ? 1 : 3; low + width - 1 <= 14; low++) {
        const parts = Array.from({ length: width }, (_, i) => [low + i === 1 ? 14 : low + i, copies]);
        const hi = low + width - 1;
        form(name, hi, parts, 0, true);
        if (gd && copies === 1)
          for (const suit of ['♠', '♦', '♣', '♥']) form('同花顺', hi, parts, 5.5, true, suit);
      }
    }
  }
  if (gd) return moves;
  // Classic three-player rules: the core can't supply attachments. Wings
  // may include 2 or a joker but never both jokers. Paired wings are distinct.
  function attach(core, count, paired, name) {
    const units = paired ? 2 : 1;
    const base = core.flatMap(([r, n]) => groups[r].slice(0, n));
    if (!wanted(base.length + count * units)) return;
    const choices = groups
      .map((_, r) => r)
      .filter((r) => natural[r] >= units && !core.some(([v]) => v === r))
      .sort((a, b) => natural[a] - natural[b] || strength(a, mode) - strength(b, mode));
    let emitted = 0;
    function visit(i, left, used, jokers) {
      if (!left) {
        push(name, core.at(-1)[0], base.concat(used), 0, core.length > 1);
        emitted++;
        return;
      }
      for (let j = i; j < choices.length; j++) {
        const k = choices[j];
        if (k >= 16 && jokers) continue;
        const limit = paired ? 1 : Math.min(2, left, natural[k]);
        for (let take = limit; take >= 1; take--) {
          visit(j + 1, left - take, used.concat(groups[k].slice(0, take * units)), jokers || k >= 16);
          if (!exact && emitted >= 40) return;
        }
      }
    }
    visit(0, count, [], false);
  }
  for (let r = 2; r <= 14; r++)
    if (natural[r] >= 3) {
      for (const paired of [false, true]) {
        attach([[r, 3]], 1, paired, paired ? '三带二' : '三带一');
        if (natural[r] === 4) attach([[r, 4]], 2, paired, paired ? '四带两对' : '四带两单');
      }
      if (r === 2) continue;
      const core = [[r, 3]];
      for (let hi = r + 1; hi <= 14 && natural[hi] >= 3; hi++) {
        core.push([hi, 3]);
        attach(core, core.length, false, '飞机带单');
        attach(core, core.length, true, '飞机带对');
      }
    }
  return moves;
}

export function declarations(cards, mode, round) {
  return shapes(cards, mode, round.level, true)
    .filter((m) => higher(m, round.last))
    .sort((a, b) => b.power - a.power || b.value - a.value);
}
export function exchangeOptions(hand, round) {
  const rank = (c) => strength(cardRank(c), 'gd', round.level);
  const candidates = hand.filter((c) => c !== wildCard(round.level));
  if (round.phase === 'tribute') {
    const max = Math.max(...candidates.map(rank));
    return candidates.filter((c) => rank(c) === max);
  }
  const low = candidates.filter((c) => rank(c) <= 10);
  if (low.length) return low;
  const min = Math.min(...candidates.map(rank));
  return candidates.filter((c) => rank(c) === min);
}
