import {
  cardRank,
  strength,
  wildCard,
  rankText,
  declarations,
  exchangeOptions,
  seatsFor,
} from '../static/js/variants.js';

const checkTurn = (ok, message) => {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
};
const nameOf = (g, s) => g.players[s].name;
const teamOf = (g, s) => g.player_order.indexOf(s) % 2;
const partner = (g, s) => g.player_order[(g.player_order.indexOf(s) + 2) % 4];
const nextSeat = (g, s) => g.player_order[(g.player_order.indexOf(s) + 1) % g.player_order.length];
const teamTitle = (i) => (i ? '蓝队' : '金队');
function note(g, message) {
  g.round.log = [...g.round.log.slice(-6), message];
  return message;
}
export function tableView(g, sid) {
  const view = g.get_game_state(sid);
  if (!g.round) return view;
  const { bottom, ...visible } = g.round;
  // Never serialize the sealed bottom cards in the auction, even for bidders.
  view.round = { ...visible, bottom: visible.landlord ? bottom : [] };
  return view;
}
function shuffleDeal(g, mode) {
  const deck = [];
  for (let copy = 0; copy < (mode === 'gd' ? 2 : 1); copy++) {
    for (let i = 2; i <= 14; i++) for (const suit of ['♠', '♣', '♥', '♦']) deck.push(suit + rankText(i));
    deck.push('小王', '大王');
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  for (const s of g.player_order) g.players[s].hand = g._sort_hand(deck.splice(0, mode === 'gd' ? 27 : 17));
  return deck;
}
export function beginTable(g, redeal = false) {
  const mode = g.room_settings.mode,
    ids = g.player_order;
  checkTurn((!g.game_started || redeal) && ids.length === seatsFor(mode), '请按玩法人数入座，不可重复开局。');
  const old = g.round;
  const keep = old && !old.champion && old.phase === 'ended';
  const previous = keep ? old.out : [];
  const levels = keep ? old.levels : [2, 2];
  const declarer = previous.length ? teamOf(g, previous[0]) : 0;
  g.round = {
    phase: mode === 'ddz' ? 'bid' : 'play',
    log: [],
    last: null,
    passes: 0,
    seen: [],
    out: [],
    bottom: shuffleDeal(g, mode),
    landlord: null,
    bid: 0,
    bids: [],
    multiplier: 1,
    counts: ids.map(() => 0),
    scores: old?.scores || ids.map(() => 0),
    deal: (old?.deal || 0) + 1,
    levels,
    level: levels[declarer],
    declarer,
    attempts: keep ? old.attempts : [0, 0],
  };
  g.last_player_sid = null;
  g.last_played_cards = [];
  g.game_started = true;
  g.current_turn_sid = redeal ? nextSeat(g, old.bids[0].sid) : ids[Math.floor(Math.random() * ids.length)];
  if (mode === 'ddz')
    return note(g, (redeal ? '无人叫分，重新发牌。' : '') + nameOf(g, g.current_turn_sid) + ' 先叫分');
  if (!previous.length) return note(g, '首局打 2，' + nameOf(g, g.current_turn_sid) + ' 先出');
  return setupTribute(g, previous);
}
export function setupTribute(g, previous) {
  const r = g.round;
  delete r.exchange;
  const double = partner(g, previous[0]) === previous[1];
  const payers = double ? previous.slice(2) : [previous[3]];
  if (payers.flatMap((s) => g.players[s].hand).filter((c) => c === '大王').length === 2) {
    g.current_turn_sid = previous[0];
    r.phase = 'play';
    return note(g, '双大王抗贡，' + nameOf(g, previous[0]) + ' 先出');
  }
  r.phase = 'tribute';
  r.exchange = { payers, receivers: previous.slice(0, payers.length), offers: [], index: 0 };
  g.current_turn_sid = payers[0];
  return note(g, (double ? '双贡' : '单贡') + '，请交出除红心级牌外最大的牌');
}
function transfer(g, s, cards) {
  const r = g.round,
    x = r.exchange,
    hand = g.players[s].hand;
  checkTurn(
    cards.length === 1 && exchangeOptions(hand, r).includes(cards[0]),
    r.phase === 'tribute' ? '请选择除红心级牌外最大的牌。' : '请还 10 及以下的非级牌，没有则还最小牌。',
  );
  const card = cards[0];
  if (r.phase === 'tribute') {
    x.offers.push({ sid: s, card });
    if (x.offers.length === x.payers.length) {
      const weight = (o) => strength(cardRank(o.card), 'gd', r.level);
      x.offers.sort(
        (a, b) =>
          weight(b) - weight(a) ||
          Number(b.sid === nextSeat(g, x.receivers[0])) - Number(a.sid === nextSeat(g, x.receivers[0])),
      );
      r.phase = 'return';
      g.current_turn_sid = x.receivers[0];
    } else g.current_turn_sid = x.payers[x.offers.length];
    return note(g, nameOf(g, s) + ' 进贡 ' + card);
  }
  const offer = x.offers[x.index];
  const payer = g.players[offer.sid].hand;
  payer[payer.indexOf(offer.card)] = card;
  hand[hand.indexOf(card)] = offer.card;
  const message = nameOf(g, s) + ' 还给 ' + nameOf(g, offer.sid) + ' ' + card;
  if (++x.index === x.offers.length) {
    r.phase = 'play';
    g.current_turn_sid = x.offers[0].sid;
    delete r.exchange;
    return note(g, message + '，' + nameOf(g, g.current_turn_sid) + ' 先出');
  }
  g.current_turn_sid = x.receivers[x.index];
  return note(g, message);
}
function auction(g, s, bid) {
  const r = g.round;
  checkTurn(
    Number.isInteger(bid) && bid >= 0 && bid <= 3 && (!bid || bid > r.bid),
    '只能不叫或叫更高的分值。',
  );
  r.bids.push({ sid: s, bid });
  if (bid) {
    r.bid = bid;
    r.high = s;
  }
  if (bid === 3 || r.bids.length === 3) {
    if (!r.bid) return beginTable(g, true);
    r.landlord = g.current_turn_sid = r.high;
    r.phase = 'play';
    g.players[r.high].hand.push(...r.bottom);
    return note(g, nameOf(g, r.high) + ' 以 ' + r.bid + ' 分成为地主，获得底牌');
  }
  g.current_turn_sid = nextSeat(g, s);
  return note(g, nameOf(g, s) + (bid ? ' 叫 ' + bid + ' 分' : ' 不叫'));
}
function finishLandlord(g, s) {
  const r = g.round,
    landlord = g.player_order.indexOf(r.landlord),
    won = s === r.landlord;
  const spring = won ? r.counts.every((n, i) => i === landlord || !n) : r.counts[landlord] === 1;
  if (spring) r.multiplier *= 2;
  const unit = r.bid * r.multiplier * (won ? 1 : -1);
  r.change = r.scores.map((_, i) => unit * (i === landlord ? 2 : -1));
  r.scores = r.scores.map((v, i) => v + r.change[i]);
  r.winner = won ? '地主' : '农民';
  r.summary =
    r.winner +
    '获胜' +
    (spring ? (won ? ' · 春天' : ' · 反春') : '') +
    ' · ' +
    r.bid +
    ' 分 × ' +
    r.multiplier +
    ' 倍';
}
function finishGuandan(g) {
  const r = g.round,
    team = teamOf(g, r.out[0]);
  const mateIndex = r.out.indexOf(partner(g, r.out[0]));
  const gain = 4 - mateIndex;
  const onAce = r.level === 14;
  r.champion = onAce && r.declarer === team && mateIndex < 3;
  if (!r.champion) {
    r.levels[team] = Math.min(14, r.levels[team] + gain);
    if (onAce && ++r.attempts[r.declarer] === 3) {
      r.levels[r.declarer] = 2;
      r.attempts[r.declarer] = 0;
    }
  }
  r.winner = teamTitle(team);
  r.summary =
    r.winner +
    ' ' +
    ['', '双上', '一三游', '一四游'][mateIndex] +
    (r.champion
      ? ' · 过 A，整场获胜！'
      : ' · 金队 ' +
        rankText(r.levels[0]) +
        ' / 蓝队 ' +
        rankText(r.levels[1]) +
        (onAce && r.levels[r.declarer] === 2 ? ' · 三次未过 A，降回 2' : ''));
}
function advanceTable(g) {
  do g.current_turn_sid = nextSeat(g, g.current_turn_sid);
  while (g.round.out.includes(g.current_turn_sid));
}
export function tableAction(g, s, event, data = {}) {
  const r = g.round,
    mode = g.room_settings.mode;
  checkTurn(g.game_started && r && g.current_turn_sid === s, '还没轮到你。');
  if (r.phase === 'bid') {
    checkTurn(event === 'bid', '请先完成叫分。');
    return auction(g, s, data.bid);
  }
  if (event === 'pass_turn') {
    checkTurn(r.phase === 'play' && r.last, '当前不能过牌。');
    const active = g.player_order.length - r.out.length;
    const need = active - (r.out.includes(g.last_player_sid) ? 0 : 1);
    if (++r.passes >= need) {
      const last = g.last_player_sid;
      const wind = r.out.includes(last);
      g.current_turn_sid = wind ? partner(g, last) : last;
      g.last_played_cards = [];
      g.last_player_sid = null;
      r.last = null;
      r.passes = 0;
      return note(g, nameOf(g, s) + ' 过牌，' + nameOf(g, g.current_turn_sid) + (wind ? ' 接风' : ' 领出'));
    }
    advanceTable(g);
    return note(g, nameOf(g, s) + ' 过牌');
  }
  const cards = data.cards;
  checkTurn(
    event === 'play_cards' && Array.isArray(cards) && cards.length && cards.length <= 27,
    '请选择要出的牌。',
  );
  const hand = g.players[s].hand.slice();
  for (const card of cards) {
    const i = hand.indexOf(card);
    checkTurn(i >= 0, '手牌中没有这些牌。');
    hand.splice(i, 1);
  }
  if (r.phase === 'tribute' || r.phase === 'return') return transfer(g, s, cards);
  const options = declarations(cards, mode, r);
  const play = data.key === undefined ? options[0] : options.find((m) => m.key === data.key);
  checkTurn(play, '牌型不合法、声明不匹配或未压过桌面。');
  g.players[s].hand = hand;
  r.last = play;
  r.passes = 0;
  r.seen.push(...cards);
  r.counts[g.player_order.indexOf(s)]++;
  if (mode === 'ddz' && play.power) r.multiplier *= 2;
  g.last_player_sid = s;
  g.last_played_cards = cards.slice();
  const message = nameOf(g, s) + ' · ' + play.label;
  if (!hand.length) {
    r.out.push(s);
    const sweep = r.out.length === 2 && partner(g, s) === r.out[0];
    if (mode === 'ddz' || sweep || r.out.length === 3) {
      if (mode === 'gd') {
        r.out.push(...g.player_order.filter((id) => !r.out.includes(id)));
        finishGuandan(g);
      } else finishLandlord(g, s);
      r.phase = 'ended';
      g.game_started = false;
      g.current_turn_sid = null;
      return note(g, message + ' · ' + r.summary);
    }
  }
  advanceTable(g);
  const text = message + (!hand.length ? ' · 第 ' + r.out.length + ' 名出完' : '');
  note(g, text + '　' + cards.join(' '));
  return text;
}
