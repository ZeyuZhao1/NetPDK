import {
  rankText,
  cardRank,
  strength,
  wildCard,
  exchangeOptions,
  shapes,
  higher,
} from '../static/js/variants.js';

// Input is deliberately a single player's public snapshot, never the table.
function bidValue(hand, bid) {
  const counts = Array(18).fill(0);
  for (const c of hand) counts[cardRank(c)]++;
  const power =
    counts[17] * 2.3 +
    counts[16] * 1.3 +
    counts[2] * 1.1 +
    counts[14] * 0.45 +
    counts.filter((n) => n === 4).length * 3 +
    (counts[16] && counts[17] ? 1.6 : 0) +
    counts.filter((n) => n === 3).length * 0.45;
  const want = power >= 6 ? 3 : power >= 4.4 ? 2 : power >= 3.1 ? 1 : 0;
  return want > bid ? want : 0;
}

// Give every physical card its own bit (27 maximum). A move needs one
// unused copy of each printed card. Grouping by rank alone would falsely
// certify overlapping straight flushes as a two-turn exit.
function planner(hand, pool, gd, level) {
  const bits = new Map();
  hand.forEach((card, i) => bits.set(card, (bits.get(card) || 0) | (1 << i)));
  const all = (1 << hand.length) - 1;
  const codes = hand.map((c) => (gd && c === wildCard(level) ? 1 : cardRank(c)));
  const take = (mask, m) => {
    for (const card of m.cards) {
      const available = bits.get(card) & mask;
      if (!available) return -1;
      mask ^= available & -available;
    }
    return mask;
  };
  const weight = (m) => m.n - 1 + (m.power ? 1.6 : 0);
  const groups = pool.filter((m) => m.n > 1).sort((a, b) => weight(b) - weight(a));
  const cache = new Map([[0, 0]]);
  const greedy = (mask) => {
    if (cache.has(mask)) return cache.get(mask);
    let rest = mask,
      cost = 0;
    for (const move of groups) {
      const after = take(rest, move);
      if (after < 0) continue;
      cost += move.power ? 0.68 : 1;
      rest = after;
      if (!rest) break;
    }
    const ranks = new Set();
    while (rest) {
      const bit = rest & -rest;
      ranks.add(codes[31 - Math.clz32(bit)]);
      rest ^= bit;
    }
    for (const r of ranks) cost += r === 1 ? 0.7 : strength(r, gd ? 'gd' : 'ddz', level) >= 15 ? 0.84 : 1;
    cache.set(mask, cost);
    return cost;
  };
  // In short hands solve a bounded exact cover over representative plays.
  // The greedy estimate is used for ordering only; the exact search always
  // allows the pivot to be played as a single.
  let budget = 600;
  const memo = new Map([[0, 0]]);
  function solve(mask) {
    if (memo.has(mask)) return memo.get(mask);
    if (--budget < 0) return greedy(mask);
    const pivot = mask & -mask;
    let best = Infinity;
    for (const move of groups) {
      const rest = take(mask, move);
      if (rest < 0 || rest & pivot) continue;
      best = Math.min(best, (move.power ? 0.68 : 1) + solve(rest));
      if (best <= 1 || budget <= 0) break;
    }
    if (best > 1) best = Math.min(best, 1 + solve(mask ^ pivot));
    memo.set(mask, best);
    return best;
  }
  return { rest: (m) => take(all, m), greedy, solve };
}

// Infer only from public cards. In the final Guandan duel all remaining
// cards are determined. In Dou Dizhu sample plausible allocations, locking
// unplayed exposed bottom cards to the landlord. Compare team outcomes
// against optimal replies within each sample, including voluntary passes.
function closingMove(view, options, preferred) {
  const {
    player_order: ids,
    my_sid: me,
    round: r,
    my_hand: mine,
    room_settings: { mode },
  } = view;
  const gd = mode === 'gd',
    active = ids.filter((s) => !r.out.includes(s)),
    index = active.indexOf(me);
  const sizes = active.map((s) => view.players.find((p) => p.sid === s).card_count);
  const totalLeft = sizes.reduce((a, b) => a + b, 0);
  if (gd ? active.length !== 2 || totalLeft > 13 : totalLeft > 10) return preferred;
  const unseen = [];
  for (let deck = 0; deck < (gd ? 2 : 1); deck++) {
    for (let v = 2; v <= 14; v++) for (const suit of ['♠', '♣', '♥', '♦']) unseen.push(suit + rankText(v));
    unseen.push('小王', '大王');
  }
  for (const c of [...mine, ...r.seen]) {
    const i = unseen.indexOf(c);
    if (i < 0) return preferred;
    unseen.splice(i, 1);
  }
  if (unseen.length + mine.length !== totalLeft) return preferred;
  const others = active.map((_, i) => i).filter((i) => i !== index);
  const us = active.map((s) => (gd ? s === me : (s === r.landlord) === (me === r.landlord)));
  const pass = { event: 'pass_turn', data: {} };
  const choices = options
    .slice(0, 6)
    .map(({ m }) => ({ event: 'play_cards', data: { cards: m.cards, key: m.key } }));
  if (r.last) choices.push(pass);
  const isPreferred = (d) =>
    d.event === preferred.event &&
    d.data.key === preferred.data.key &&
    String(d.data.cards) === String(preferred.data.cards);
  choices.sort((a, b) => Number(isPreferred(b)) - Number(isPreferred(a)));
  const totals = choices.map(() => 0);
  const available = new Map();
  const legalFor = (h) => {
    const key = h.join(',');
    if (!available.has(key))
      available.set(
        key,
        shapes(h, mode, r.level).sort((a, b) => b.n - a.n || b.value - a.value),
      );
    return available.get(key);
  };
  let seed = unseen.reduce((a, c) => (a * 31 + cardRank(c)) | 0, 29),
    budget = 900;
  const consume = (cards, used) => {
    const h = cards.slice();
    for (const card of used) h.splice(h.indexOf(card), 1);
    return h;
  };
  const samples = gd ? 1 : 10;
  for (let k = 0; k < samples; k++) {
    const hands = [];
    hands[index] = mine;
    const free = unseen.slice();
    if (gd) hands[others[0]] = free;
    else {
      const first = others.find((i) => active[i] === r.landlord) ?? others[0];
      const known = active[first] === r.landlord ? r.bottom.filter((c) => free.includes(c)) : [];
      if (known.length > sizes[first]) return preferred;
      for (const c of known) free.splice(free.indexOf(c), 1);
      for (let j = free.length - 1; j > 0; j--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const pos = seed % (j + 1);
        [free[j], free[pos]] = [free[pos], free[j]];
      }
      hands[first] = known.concat(free.splice(0, sizes[first] - known.length));
      hands[others.find((i) => i !== first)] = free;
    }
    const memo = new Map();
    function outcome(h, turn, last, passes) {
      const key = turn + ';' + passes + ';' + (last?.key || '') + ';' + h.join('|');
      if (memo.has(key)) return memo.get(key);
      if (--budget < 0) return null;
      const next = (turn + 1) % h.length;
      const win = us[turn];
      for (const m of legalFor(h[turn])) {
        if (!higher(m, last)) continue;
        if (m.n === h[turn].length) {
          memo.set(key, win);
          return win;
        }
        const rest = h.slice();
        rest[turn] = consume(h[turn], m.cards);
        const result = outcome(rest, next, m, 0);
        if (result === null) return null;
        if (result === win) {
          memo.set(key, win);
          return win;
        }
      }
      let result = !win;
      if (last)
        result = passes + 1 === h.length - 1 ? outcome(h, next, null, 0) : outcome(h, next, last, passes + 1);
      memo.set(key, result);
      return result;
    }
    const row = [];
    for (const choice of choices) {
      const next = (index + 1) % hands.length;
      let result;
      if (choice.event === 'pass_turn') {
        const wind = r.out.includes(view.last_player_sid);
        const end = r.passes + 1 >= hands.length - (wind ? 0 : 1);
        const leader = wind ? active.indexOf(ids[(ids.indexOf(view.last_player_sid) + 2) % 4]) : next;
        result = end ? outcome(hands, leader, null, 0) : outcome(hands, next, r.last, r.passes + 1);
      } else {
        const rest = hands.slice();
        rest[index] = consume(mine, choice.data.cards);
        result = outcome(rest, next, options.find((o) => o.m.key === choice.data.key).m, 0);
      }
      if (result === null) break;
      row.push(Number(result));
    }
    if (row.length !== choices.length) break;
    row.forEach((v, i) => (totals[i] += v));
  }
  return choices[totals.indexOf(Math.max(...totals))];
}

export function teamBot(view) {
  const {
    round: r,
    room_settings: { mode },
    my_hand: hand,
    my_sid: me,
    player_order: ids,
  } = view;
  const gd = mode === 'gd',
    level = r.level;
  if (r.phase === 'bid') return { event: 'bid', data: { bid: bidValue(hand, r.bid) } };
  const rank = (c) => strength(cardRank(c), mode, level);
  const frequencies = Array(18).fill(0);
  for (const card of hand) frequencies[cardRank(card)]++;
  if (r.phase !== 'play') {
    const legal = exchangeOptions(hand, r);
    const cost = (c) =>
      frequencies[cardRank(c)] * 10 +
      rank(c) +
      hand.filter((d) => d[0] === c[0] && Math.abs(cardRank(c) - cardRank(d)) <= 2).length;
    legal.sort((a, b) => cost(a) - cost(b));
    return { event: 'play_cards', data: { cards: legal.slice(0, 1) } };
  }
  const pass = { event: 'pass_turn', data: {} };
  const play = (m) => ({ event: 'play_cards', data: { cards: m.cards, key: m.key } });
  const pool = shapes(hand, mode, level);
  const legal = pool.filter((m) => higher(m, r.last));
  if (!legal.length) return pass;
  const finish = legal.filter((m) => m.n === hand.length).sort((a, b) => b.power - a.power)[0];
  if (finish) return play(finish);
  const team = (s) => (gd ? ids.indexOf(s) % 2 : Number(s === r.landlord));
  const ally = (s) => team(s) === team(me);
  const remaining = (s) => view.players.find((p) => p.sid === s).card_count;
  const active = ids.filter((s) => s !== me && remaining(s) > 0);
  const enemy = active.filter((s) => !ally(s));
  const threat = Math.min(...enemy.map(remaining));
  const next = ids
    .slice(ids.indexOf(me) + 1)
    .concat(ids)
    .find((s) => active.includes(s));
  const partnerLeads = r.last && ally(view.last_player_sid);
  const feed = next && ally(next) && remaining(next) <= 2;
  if (
    partnerLeads &&
    (!remaining(view.last_player_sid) ||
      r.last.power ||
      remaining(view.last_player_sid) <= 2 ||
      threat > 2 ||
      !next ||
      ally(next) ||
      remaining(next) !== r.last.n)
  )
    return pass;
  const unseen = Array.from({ length: 18 }, (_, i) => (i < 15 ? 4 : 1) * (gd ? 2 : 1));
  for (const c of [...hand, ...r.seen]) unseen[cardRank(c)]--;
  const wild = gd ? wildCard(level) : '';
  const potentialWild = gd ? 2 - [...hand, ...r.seen].filter((c) => c === wild).length : 0;
  function control(move) {
    if (move.power === 99) return 1;
    if (move.power) return 0.91;
    if (enemy.every((s) => remaining(s) < move.n)) return 0.98;
    if (move.n > 3) return move.value >= 13 ? 0.87 : 0.52;
    let larger = 0;
    for (let i = 2; i <= 17; i++)
      if (
        i !== 15 &&
        strength(i, mode, level) > move.value &&
        unseen[i] > 0 &&
        unseen[i] + (i < 15 ? potentialWild : 0) >= move.n
      )
        larger += unseen[i];
    return 1 / (1 + larger * 0.46);
  }
  const plan = planner(hand, pool, gd, level);
  const urgent = threat <= 2;
  const options = legal.map((m) => {
    const rest = plan.rest(m);
    const winControl = control(m);
    let penalty = m.value * 1.45;
    if (m.power) penalty += urgent ? 8 : 95;
    const used = Array(18).fill(0);
    for (const c of m.cards) {
      const v = cardRank(c);
      used[v]++;
      if (c === wild) penalty += m.power ? 12 : 26;
      if (rank(c) >= 15 && m.value !== rank(c) && !m.power) penalty += 12;
    }
    for (let v = 2; v <= 17; v++)
      if (used[v] && used[v] < frequencies[v]) penalty += frequencies[v] >= 4 && !m.power ? 55 : 9;
    if (!gd && frequencies[16] && frequencies[17] && used[16] !== used[17]) penalty += 110;
    if (!r.last) {
      // Open weak, hard-to-discard groups first; feed a partner on the left.
      penalty += m.n * 3;
      if (feed && m.n === remaining(next) && !m.power) penalty -= 220 - m.value * 8;
      if (enemy.some((s) => remaining(s) === m.n) && m.n <= 3) penalty += 330 - 17 * m.value;
    } else if (urgent) {
      if (m.n === threat && m.n <= 2) penalty -= m.value * 25;
      if (m.power) penalty -= 55;
    }
    if (!gd && me !== r.landlord && threat > 2) {
      if (next === r.landlord) {
        if (r.last && m.n <= 2 && !m.power) penalty += Math.max(0, 12 - m.value) * 12;
        if (!r.last && m.n <= 2) penalty += 50;
      } else if (!r.last && m.n <= 2) penalty -= 25;
    }
    return { m, rest, turns: plan.greedy(rest), penalty, winControl };
  });
  const score = (o) => {
    if (o.turns <= 1) return -800 - 260 * o.winControl + o.penalty * 0.15;
    return o.turns * 100 + o.penalty - o.winControl * (o.turns <= 2 ? 75 : urgent ? 55 : 10);
  };
  options.sort((a, b) => score(a) - score(b));
  if (hand.length <= 12) {
    for (const o of options.slice(0, 28)) o.turns = plan.solve(o.rest);
    options.sort((a, b) => score(a) - score(b));
  }
  const best = options[0];
  if (r.last && !urgent && best.turns > 2 && best.m.power && threat > 5) return pass;
  return closingMove(view, options, play(best.m));
}
