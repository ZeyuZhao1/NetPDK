import { Game, CARD_VALUES, HandType } from '../static/js/rules.js';
export { Game, CARD_VALUES, HandType };

// Strategy operates on rank counts, own cards and public card counts only. It
// never reads another player's card identities (nor the shuffled server deck).
const rankCount = (hand) => {
  const counts = Array(15).fill(0);
  for (const card of hand) counts[(CARD_VALUES[card] || CARD_VALUES[card.slice(1)]) - 3]++;
  return counts;
};
const subtract = (counts, used) => counts.map((n, i) => n - used[i]);
const fits = (counts, used) => used.every((n, i) => counts[i] >= n);
const total = (counts) => counts.reduce((a, b) => a + b, 0);
const isBomb = (move) => move.type === HandType.BOMB || move.type === HandType.ROCKET;

// Attachment selection is exhaustive in small hands. For large multi-deck
// hands, a beam retains eight distinct allocations for each attachment size.
// This bounds the combinatorial wing choices while preserving every base shape.
function attachments(counts, excluded, size, paired, small) {
  let beam = new Map([[0, [{ used: Array(15).fill(0), cost: 0 }]]]);
  for (let rank = 0; rank < counts.length; rank++) {
    if (excluded.has(rank) || !counts[rank]) continue;
    const next = new Map();
    for (const [amount, states] of beam)
      for (const state of states) {
        const limit = paired
          ? Math.min(1, Math.floor(counts[rank] / 2), size - amount)
          : Math.min(counts[rank], size - amount);
        for (let take = 0; take <= limit; take++) {
          // A third wing of one rank would itself become a triple and change the
          // airplane core under the original Python classifier.
          if (!paired && size > 2 && take === 3) continue;
          const used = state.used.slice();
          used[rank] = take * (paired ? 2 : 1);
          const left = counts[rank] - used[rank];
          const split = take && left ? (counts[rank] % 4 === 0 ? 6 : counts[rank] === 2 ? 3 : 1) : 0;
          const cost = state.cost + split + used[rank] * (rank + 3) * 0.025;
          const key = amount + take;
          if (!next.has(key)) next.set(key, []);
          next.get(key).push({ used, cost });
        }
      }
    if (!small)
      for (const [key, states] of next) next.set(key, states.sort((a, b) => a.cost - b.cost).slice(0, 8));
    beam = next;
  }
  return (beam.get(size) || []).map((state) => state.used);
}

function generateMoves(counts, settings, small, target = null) {
  // Large hands don't use the partition search, so they only need the
  // matching family plus bombs when responding.
  const needed = (type, length) => !target || (type === target.hand_type && length === target.length);

  const moves = [];
  const seen = new Set();
  const add = (used, type, value, sequence = 0) => {
    const key = used.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    moves.push({ used, type, value, length: total(used), sequence });
  };
  const group = (rank, n) => {
    const used = Array(15).fill(0);
    used[rank] = n;
    return used;
  };
  for (let rank = 0; rank < 15; rank++) {
    for (let n = 1; n <= Math.min(4, counts[rank]); n++) add(group(rank, n), [0, 1, 2, 3, 11][n], rank + 3);
    if (counts[rank] >= 3)
      for (let other = 0; other < 15; other++)
        if (other !== rank) {
          for (const n of [1, 2])
            if (counts[other] >= n) {
              const used = group(rank, 3);
              used[other] = n;
              add(used, n === 1 ? HandType.THREE_WITH_ONE : HandType.THREE_WITH_TWO, rank + 3);
            }
        }
    if (counts[rank] >= 4 && settings.allow_four_with_two) {
      for (const paired of [false, true])
        if (needed(HandType.FOUR_WITH_TWO, paired ? 8 : 6))
          for (const wings of attachments(counts, new Set([rank]), 2, paired, small)) {
            wings[rank] = 4;
            add(wings, HandType.FOUR_WITH_TWO, rank + 3);
          }
    }
  }
  if (settings.allow_rocket && counts[13] && counts[14]) {
    const used = group(13, 1);
    used[14] = 1;
    add(used, HandType.ROCKET, 99);
  }
  for (const kind of [1, 2, 3])
    for (let start = 0; start < 12; start++) {
      const used = Array(15).fill(0);
      for (let end = start; end < 12 && counts[end] >= kind; end++) {
        used[end] = kind;
        const length = end - start + 1;
        if (length < (kind === 1 ? 5 : kind === 2 ? 3 : 2)) continue;
        add(
          used.slice(),
          kind === 1 ? HandType.STRAIGHT : kind === 2 ? HandType.CONSECUTIVE_PAIRS : HandType.AIRPLANE,
          end + 3,
          length,
        );
        if (kind === 3 && settings.allow_airplane_wings) {
          const excluded = new Set([12, 13, 14]); // Original rules exclude 2/jokers, including wings.
          for (let rank = start; rank <= end; rank++) excluded.add(rank);
          for (const paired of [false, true])
            if (
              needed(
                paired ? HandType.AIRPLANE_WITH_PAIRS : HandType.AIRPLANE_WITH_SINGLES,
                length * (paired ? 5 : 4),
              )
            )
              for (const wings of attachments(counts, excluded, length, paired, small)) {
                for (let rank = start; rank <= end; rank++) wings[rank] = 3;
                add(
                  wings,
                  paired ? HandType.AIRPLANE_WITH_PAIRS : HandType.AIRPLANE_WITH_SINGLES,
                  end + 3,
                  length,
                );
              }
        }
      }
    }
  return moves;
}

// Cheap residual-hand decompositions, tried in several orders. Sequences and
// attachment slots are consumed as groups instead of rewarding raw card count.
function estimateTurns(counts, settings) {
  let best = Infinity;
  for (const order of [
    [3, 2, 1],
    [1, 3, 2],
    [2, 3, 1],
  ]) {
    const rest = counts.slice();
    let turns = 0;
    const planes = [];
    if (settings.allow_rocket) {
      const rockets = Math.min(rest[13], rest[14]);
      rest[13] -= rockets;
      rest[14] -= rockets;
      turns += rockets;
    }
    for (const kind of order) {
      const minimum = kind === 1 ? 5 : kind === 2 ? 3 : 2;
      for (let start = 0; start < 12;) {
        if (rest[start] < kind) {
          start++;
          continue;
        }
        let end = start;
        while (end < 12 && rest[end] >= kind) end++;
        if (end - start >= minimum) {
          for (let rank = start; rank < end; rank++) rest[rank] -= kind;
          turns++;
          if (kind === 3) planes.push(end - start);
          // Multi-deck ranks can provide several copies of the sequence.
        } else start = end;
      }
    }
    let bombs = 0,
      triples = 0,
      pairs = 0,
      singles = 0,
      lowPairs = 0,
      lowSingles = 0;
    for (let rank = 0; rank < 15; rank++) {
      bombs += Math.floor(rest[rank] / 4);
      const n = rest[rank] % 4;
      if (n === 3) triples++;
      if (n === 2) {
        pairs++;
        if (rank < 12) lowPairs++;
      }
      if (n === 1) {
        singles++;
        if (rank < 12) lowSingles++;
      }
    }
    if (settings.allow_airplane_wings)
      for (const size of planes) {
        if (lowPairs >= size) {
          pairs -= size;
          lowPairs -= size;
        } else if (lowSingles >= size) {
          singles -= size;
          lowSingles -= size;
        } else {
          // A pair can also be two single wings (e.g. 33344455).
          const pairsNeeded = Math.max(0, Math.ceil((size - lowSingles) / 2));
          const singlesNeeded = size - pairsNeeded * 2;
          if (pairsNeeded <= lowPairs && singlesNeeded >= 0 && singlesNeeded <= lowSingles) {
            pairs -= pairsNeeded;
            lowPairs -= pairsNeeded;
            singles -= singlesNeeded;
            lowSingles -= singlesNeeded;
          }
        }
      }
    // Each triple can take a pair or single without increasing its turn count.
    const pairWings = Math.min(triples, pairs);
    pairs -= pairWings;
    singles -= Math.min(triples - pairWings, singles);
    if (settings.allow_four_with_two) {
      let slots = bombs;
      const pairWings = Math.min(slots, Math.floor(pairs / 2));
      pairs -= pairWings * 2;
      slots -= pairWings;
      const pairAsSingles = Math.min(slots, pairs);
      pairs -= pairAsSingles;
      slots -= pairAsSingles;
      singles -= Math.min(Math.floor(singles / 2), slots) * 2;
    }
    turns += bombs + triples + pairs + singles;
    best = Math.min(best, turns);
  }
  return best;
}

function damage(counts, move, settings) {
  let penalty = 0;
  for (let rank = 0; rank < 15; rank++)
    if (move.used[rank]) {
      const left = counts[rank] - move.used[rank];
      if (left && counts[rank] === 2) penalty += 9;
      if (left && counts[rank] === 3) penalty += 12;
      if (left && counts[rank] % 4 === 0) penalty += 28;
    }
  if (settings.allow_rocket && counts[13] && counts[14] && move.used[13] !== move.used[14]) penalty += 65;
  return penalty;
}

function beats(move, last) {
  if (!last) return true;
  if (last.hand_type === HandType.ROCKET) return false;
  if (move.type === HandType.ROCKET) return true;
  if (move.type === HandType.BOMB && last.hand_type !== HandType.BOMB) return true;
  return (
    move.type === last.hand_type &&
    move.length === last.length &&
    move.sequence === last.sequence_length &&
    move.value > last.value
  );
}

// Only subtract information available at the table. Undealt cards remain
// unknown. A v3 round restored mid-game lacks early history, so estimates
// remain conservative and exact duel search stays off until the next deal.
function unseenRanks(counts, played, settings) {
  return counts.map((n, i) =>
    Math.max(0, settings.num_decks * (i < 13 ? 4 : Number(settings.include_jokers)) - n - played[i]),
  );
}

// Estimate how often a higher core could be held by a single rival. Count
// matching subsets, weighted by the chance all their cards go to one seat.
// Ignore attachment requirements here (an upper estimate, not exact odds).
function pressureModel(unseen, rivals, settings) {
  const size = total(unseen),
    cache = new Map(),
    weights = new Map();
  function weight(n, minSize) {
    const key = n * 100 + minSize;
    if (!weights.has(key)) {
      let sum = 0;
      for (const cards of rivals)
        if (cards >= minSize && size >= n) {
          let p = 1;
          for (let i = 0; i < n; i++) p *= (cards - i) / (size - i);
          sum += p;
        }
      weights.set(key, sum);
    }
    return weights.get(key);
  }
  function choose(n, k) {
    if (n < k) return 0;
    let result = 1;
    for (let i = 0; i < k; i++) result *= (n - i) / (i + 1);
    return result;
  }
  const rocket = settings.allow_rocket ? unseen[13] * unseen[14] * weight(2, 2) : 0;
  const bombs = unseen.map((n) => choose(n, 4) * weight(4, 4));
  const bombRisk = total(bombs) + rocket;
  return (move) => {
    if (move.type === HandType.ROCKET) return 0;
    const key = move.type * 10000 + move.length * 100 + move.value;
    if (cache.has(key)) return cache.get(key);
    let risk = bombRisk;
    if (move.type === HandType.BOMB) risk = rocket + total(bombs.slice(move.value - 2));
    else {
      const width = move.sequence || 1;
      const copies = move.used[move.value - 3];
      const w = weight(copies * width, move.length);
      for (let end = move.value - 2; end < (move.sequence ? 12 : 15); end++) {
        let ways = 1;
        for (let i = 0; i < width; i++) ways *= choose(unseen[end - i], copies);
        risk += ways * w;
      }
    }
    const result = 1 - Math.exp(-risk);
    cache.set(key, result);
    return result;
  };
}

const targetOf = (move) => ({
  hand_type: move.type,
  value: move.value,
  length: move.length,
  sequence_length: move.sequence,
});

// In heads-up play with no undealt cards, counting reveals the exact
// remaining ranks. Prove a winning line, including voluntary passes.
// Unknown (budget exhausted) never counts as a forced win.
function duel(counts, unseen, pool, settings, last, ranked) {
  const pools = [pool, generateMoves(unseen, settings, true)].map((moves) =>
    [...moves].sort((a, b) => b.length - a.length || b.value - a.value),
  );
  const memo = new Map();
  let budget = 3500;
  function wins(mine, theirs, side, target) {
    const key =
      mine.join(',') +
      '|' +
      theirs.join(',') +
      '|' +
      side +
      '|' +
      (target ? [target.hand_type, target.value, target.length].join(',') : '-');
    if (memo.has(key)) return memo.get(key);
    if (--budget < 0) return null;
    const size = total(mine);
    for (const move of pools[side]) {
      if (!beats(move, target) || !fits(mine, move.used)) continue;
      const reply =
        move.length === size ? false : wins(theirs, subtract(mine, move.used), 1 - side, targetOf(move));
      if (reply === null) return null;
      if (!reply) {
        memo.set(key, true);
        return true;
      }
    }
    const result = target ? wins(theirs, mine, 1 - side, null) : true;
    if (result === null) return null;
    memo.set(key, !result);
    return !result;
  }
  for (const { move, remaining } of ranked) {
    const reply = wins(unseen, remaining, 1, targetOf(move));
    if (reply === null) return undefined;
    if (!reply) return move;
  }
  if (last && wins(unseen, counts, 1, null) === false) return null;
  return undefined;
}

export function suggestMove(game, sid) {
  if (!game.game_started || game.current_turn_sid !== sid || !game.players[sid]) return ['pass'];
  const hand = game.players[sid].hand;
  if (game._validate_play(hand)[0]) return hand.slice();
  const counts = rankCount(hand);
  const settings = game.room_settings;
  const small = hand.length <= 18;
  const lead = !game.last_played_cards.length || sid === game.last_player_sid;
  const last = lead ? null : game._get_play_info(game.last_played_cards);
  if (last?.hand_type === HandType.ROCKET) return ['pass'];
  const pool = generateMoves(counts, settings, small, small ? null : last);
  const candidates = pool.filter((move) => beats(move, last));
  if (!candidates.length) return ['pass'];
  // Card counts are public information. Do not use opponent identities here.
  const rivals = game.player_order
    .filter((other) => other !== sid)
    .map((other) => game.players[other].hand.length);
  const threat = Math.min(...rivals);
  const urgent = threat <= 3;
  // In multi-deck play bombs are common. Spend control differently until
  // the closing phase: keep high cards out of ordinary responses.
  const dense = settings.num_decks > 1 && hand.length > 10;
  const unseen = unseenRanks(counts, game.played, settings);
  const pressure = pressureModel(unseen, rivals, settings);
  const estimateCache = new Map();
  const estimate = (remaining) => {
    const key = remaining.join(',');
    if (!estimateCache.has(key)) estimateCache.set(key, estimateTurns(remaining, settings));
    return estimateCache.get(key);
  };
  const strategicCost = (move) => {
    let cost = damage(counts, move, settings) + (dense ? move.value * 0.5 : Math.min(move.value, 18) * 1.8);
    if (isBomb(move)) cost += urgent ? 8 : dense ? 65 : 80;
    if (lead) {
      cost += move.length * 4;
      if (rivals.includes(move.length) && move.length <= 3) cost += 300 - move.value * 15;
      if (threat <= 3 && move.length > threat) cost -= 45;
    } else {
      if (threat === 1 && move.type === HandType.SINGLE) cost -= move.value * 45;
      if (rivals.includes(2) && move.type === HandType.PAIR) cost -= move.value * 40;
      if (urgent && isBomb(move)) cost -= 45;
      if (dense && isBomb(move) && !urgent) cost += 110;
    }
    return cost;
  };
  let ranked = candidates.map((move) => {
    const remaining = subtract(counts, move.used);
    return { move, remaining, turns: estimate(remaining), cost: strategicCost(move) };
  });
  ranked.sort((a, b) => a.turns * 100 + a.cost - (b.turns * 100 + b.cost));

  // A shared, deterministic node budget bounds search CPU. Small endgames use
  // a memoized rank partition search; large hands retain the three greedy
  // decompositions above instead of searching a six-deck state space.
  if (small) {
    const byRank = Array.from({ length: 15 }, (_, rank) => pool.filter((move) => move.used[rank]));
    const memo = new Map();
    let nodes = 0;
    const budget = 1200;
    const solve = (remaining) => {
      const key = remaining.join(',');
      if (memo.has(key)) return memo.get(key);
      const size = total(remaining);
      if (!size) return 0;
      let best = estimate(remaining);
      if (nodes++ >= budget) return best;
      const pivot = remaining.findIndex((n) => n > 0);
      const choices = byRank[pivot]
        .filter((move) => fits(remaining, move.used))
        .sort((a, b) => b.length - a.length);
      for (const move of choices) {
        if (move.length === size) {
          best = 1;
          break;
        }
        if (nodes >= budget) break;
        best = Math.min(best, 1 + solve(subtract(remaining, move.used)));
        if (best === 2) break;
      }
      memo.set(key, best);
      return best;
    };
    // Keep all candidates for ordering: tactical urgency may outweigh a one
    // turn improvement, so shortlist by the combined strategy score first.
    for (const entry of ranked.slice(0, 32)) entry.turns = solve(entry.remaining);
    ranked.sort((a, b) => a.turns * 100 + a.cost - (b.turns * 100 + b.cost));
  }
  // Secure control before the final hand. For a longer plan avoid
  // spending stoppers (especially as kickers) just to save a small card.
  const shapes = small ? new Set(pool.map((move) => move.used.join(','))) : null;
  // Search for a three-play exit. Count a line as safe only when both
  // intermediate plays retain the lead against all possible higher cores.
  let chainBudget = 600;
  const canRun = (remaining) => {
    for (const next of pool) {
      if (--chainBudget < 0) break;
      if (
        pressure(next) === 0 &&
        fits(remaining, next.used) &&
        shapes.has(subtract(remaining, next.used).join(','))
      )
        return true;
    }
    return false;
  };
  for (const entry of ranked) {
    const { move, remaining, turns } = entry;
    if (dense) {
      entry.score = turns * 100 + entry.cost;
      continue;
    }
    const risk = small || urgent ? pressure(move) : 0;
    let score = turns * 100 + entry.cost;
    if (small && shapes.has(remaining.join(','))) score = -500 + 260 * risk + entry.cost * 0.12;
    else if (small && risk === 0 && turns <= 3 && canRun(remaining)) score = -400 + entry.cost * 0.1;
    else {
      score += risk * (urgent ? 40 : 0);
      for (let i = 11; i < 15; i++)
        if (move.used[i] && move.value !== i + 3 && !isBomb(move)) score += move.used[i] * (i - 10) * 12;
    }
    entry.score = score;
  }
  ranked.sort((a, b) => a.score - b.score);
  const chosen = ranked[0];
  let forced;
  if (rivals.length === 1 && total(unseen) === rivals[0] && rivals[0] + hand.length <= 16)
    forced = duel(counts, unseen, pool, settings, last, ranked);
  if (forced === null) return ['pass'];
  if (
    !forced &&
    !lead &&
    !urgent &&
    chosen.score >= 0 &&
    chosen.turns > 2 &&
    ((isBomb(chosen.move) && hand.length > 8 && (!dense || threat > 10)) ||
      (settings.num_decks === 1 && chosen.turns > estimate(counts)))
  )
    return ['pass'];
  const best = forced || chosen.move;
  const groups = Array.from({ length: 15 }, () => []);
  for (const card of hand) groups[(CARD_VALUES[card] || CARD_VALUES[card.slice(1)]) - 3].push(card);
  const result = best.used.flatMap((n, rank) => groups[rank].slice(0, n));
  // Final check shares the authoritative rules, including optional room flags.
  return game._validate_play(result)[0] ? result : lead ? [hand[0]] : ['pass'];
}

export const botMove = suggestMove;
