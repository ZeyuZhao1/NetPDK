// Server-owned game state. Public snapshots reveal only the requesting player's hand.
export const CARD_VALUES = Object.fromEntries(
  ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '小王', '大王'].map((rank, i) => [
    rank,
    i + 3,
  ]),
);
const SUITS = ['♠', '♥', '♣', '♦'];
const RANKS = Object.keys(CARD_VALUES)
  .filter((rank) => !rank.includes('王'))
  .sort((a, b) => CARD_VALUES[a] - CARD_VALUES[b]);
export const HandType = Object.freeze(
  Object.fromEntries(
    [
      'UNKNOWN',
      'SINGLE',
      'PAIR',
      'THREE_OF_A_KIND',
      'THREE_WITH_ONE',
      'THREE_WITH_TWO',
      'STRAIGHT',
      'CONSECUTIVE_PAIRS',
      'AIRPLANE',
      'AIRPLANE_WITH_SINGLES',
      'AIRPLANE_WITH_PAIRS',
      'BOMB',
      'FOUR_WITH_TWO',
      'ROCKET',
    ].map((name, i) => [name, i]),
  ),
);
const defaults = {
  mode: 'pdk',
  num_decks: 1,
  include_jokers: true,
  allow_airplane_wings: true,
  allow_four_with_two: true,
  allow_rocket: true,
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const countsOf = (values) => {
  const result = new Map();
  for (const value of values) result.set(value, (result.get(value) || 0) + 1);
  return result;
};
const info = (hand_type, value, length, sequence_length = 0) => ({
  hand_type,
  value,
  length,
  sequence_length,
});

export class Game {
  constructor(state) {
    this.players = Object.create(null);
    this.player_order = [];
    this.game_started = false;
    this.current_turn_sid = null;
    this.last_played_cards = [];
    this.last_player_sid = null;
    this.room_settings = { ...defaults };
    this.played = Array(15).fill(0);
    this.round = null;
    if (state) {
      const saved = clone(state);
      for (const key of [
        'player_order',
        'game_started',
        'current_turn_sid',
        'last_played_cards',
        'last_player_sid',
        'played',
        'round',
      ]) {
        if (saved[key] !== undefined) this[key] = saved[key];
      }
      this.players = Object.assign(Object.create(null), saved.players || {});
      this.update_room_settings(saved.room_settings);
    }
  }
  toJSON() {
    return clone({
      players: this.players,
      player_order: this.player_order,
      game_started: this.game_started,
      current_turn_sid: this.current_turn_sid,
      last_played_cards: this.last_played_cards,
      last_player_sid: this.last_player_sid,
      room_settings: this.room_settings,
      played: this.played,
      round: this.round,
    });
  }
  update_room_settings(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (['pdk', 'gd', 'ddz'].includes(settings.mode)) this.room_settings.mode = settings.mode;
    if (settings.num_decks !== undefined)
      this.room_settings.num_decks = Math.min(6, Math.max(1, Math.trunc(Number(settings.num_decks)) || 1));
    for (const key of Object.keys(defaults).filter((key) => key !== 'num_decks' && key !== 'mode')) {
      if (typeof settings[key] === 'boolean') this.room_settings[key] = settings[key];
    }
  }
  add_player(sid, name, is_bot = false) {
    if (
      this.game_started ||
      this.players[sid] ||
      this.player_order.length >= 12 ||
      typeof sid !== 'string' ||
      !sid
    )
      return false;
    this.players[sid] = { name, hand: [], is_bot: Boolean(is_bot) };
    this.player_order.push(sid);
    return true;
  }
  remove_player(sid) {
    const index = this.player_order.indexOf(sid);
    if (index < 0) return;
    delete this.players[sid];
    this.player_order.splice(index, 1);
    if (this.player_order.length < 2) {
      this.game_started = false;
      this.current_turn_sid = this.player_order[0] || null;
      this.last_player_sid = null;
      this.last_played_cards = [];
    } else {
      if (this.current_turn_sid === sid)
        this.current_turn_sid = this.player_order[index % this.player_order.length];
      if (this.last_player_sid === sid) {
        this.last_player_sid = null;
        this.last_played_cards = [];
      }
    }
  }
  start_game(num_decks = 1) {
    if (this.game_started || this.player_order.length < 2) return false;
    this.update_room_settings({ num_decks: this.room_settings.num_decks ?? num_decks });
    const deck = [];
    for (let n = 0; n < this.room_settings.num_decks; n++) {
      for (const suit of SUITS) for (const rank of RANKS) deck.push(suit + rank);
      if (this.room_settings.include_jokers) deck.push('小王', '大王');
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    this.played.fill(0);
    const size = Math.floor(deck.length / this.player_order.length);
    this.player_order.forEach((sid, i) => {
      this.players[sid].hand = this._sort_hand(deck.slice(i * size, (i + 1) * size));
    });
    this.game_started = true;
    this.current_turn_sid = this.player_order[0];
    this.last_player_sid = this.current_turn_sid;
    this.last_played_cards = [];
    return true;
  }
  _get_card_value(card) {
    if (typeof card !== 'string') return 0;
    if (Object.hasOwn(CARD_VALUES, card)) return CARD_VALUES[card];
    return SUITS.includes(card[0]) && RANKS.includes(card.slice(1)) ? CARD_VALUES[card.slice(1)] : 0;
  }
  _sort_hand(hand) {
    return [...hand].sort((a, b) => this._get_card_value(a) - this._get_card_value(b));
  }
  _get_play_info(cards) {
    const n = Array.isArray(cards) ? cards.length : 0;
    const unknown = () => info(HandType.UNKNOWN, 0, n);
    if (!n || cards.some((card) => !this._get_card_value(card))) return unknown();
    const counts = countsOf(cards.map((card) => this._get_card_value(card)));
    const values = [...counts.keys()].sort((a, b) => a - b);
    const sizes = [...counts.values()];
    if (this.room_settings.allow_rocket && n === 2 && cards.includes('小王') && cards.includes('大王'))
      return info(HandType.ROCKET, 99, n);
    if (counts.size === 1 && n <= 4)
      return info(
        [0, HandType.SINGLE, HandType.PAIR, HandType.THREE_OF_A_KIND, HandType.BOMB][n],
        values[0],
        n,
      );
    if (counts.size === 2 && sizes.includes(3) && (n === 4 || n === 5))
      return info(
        n === 4 ? HandType.THREE_WITH_ONE : HandType.THREE_WITH_TWO,
        values.find((v) => counts.get(v) === 3),
        n,
      );
    if (this.room_settings.allow_four_with_two && [6, 8].includes(n) && sizes.includes(4)) {
      const kickers = sizes
        .filter((c) => c !== 4)
        .sort((a, b) => a - b)
        .join(',');
      if (['1,1', '2', '2,2'].includes(kickers))
        return info(
          HandType.FOUR_WITH_TWO,
          values.find((v) => counts.get(v) === 4),
          n,
        );
    }
    if (values.some((v) => v >= 15)) return unknown();
    const consecutive = values.at(-1) - values[0] === values.length - 1;
    if (consecutive) {
      if (n >= 5 && counts.size === n) return info(HandType.STRAIGHT, values.at(-1), n, values.length);
      if (n >= 6 && sizes.every((c) => c === 2))
        return info(HandType.CONSECUTIVE_PAIRS, values.at(-1), n, values.length);
      if (n >= 6 && sizes.every((c) => c === 3))
        return info(HandType.AIRPLANE, values.at(-1), n, values.length);
    }
    if (this.room_settings.allow_airplane_wings) {
      const threes = values.filter((v) => counts.get(v) === 3);
      if (threes.length >= 2 && threes.at(-1) - threes[0] === threes.length - 1) {
        if (n === threes.length * 4)
          return info(HandType.AIRPLANE_WITH_SINGLES, threes.at(-1), n, threes.length);
        if (n === threes.length * 5 && sizes.every((c) => c === 2 || c === 3))
          return info(HandType.AIRPLANE_WITH_PAIRS, threes.at(-1), n, threes.length);
      }
    }
    return unknown();
  }
  _validate_play(cards) {
    const play = this._get_play_info(cards);
    if (play.hand_type === HandType.UNKNOWN) return [false, '不合法的牌型。'];
    if (!this.last_played_cards.length || this.current_turn_sid === this.last_player_sid) return [true, 'OK'];
    const last = this._get_play_info(this.last_played_cards);
    if (last.hand_type === HandType.ROCKET) return [false, '王炸是最大的！'];
    if (play.hand_type === HandType.ROCKET) return [true, 'OK'];
    if (play.hand_type === HandType.BOMB && last.hand_type !== HandType.BOMB) return [true, 'OK'];
    if (
      play.hand_type === last.hand_type &&
      play.length === last.length &&
      play.sequence_length === last.sequence_length
    ) {
      return play.value > last.value ? [true, 'OK'] : [false, '出的牌要比上家大。'];
    }
    return [false, '必须出与上家相同类型、相同张数的牌，或使用炸弹。'];
  }
  play_turn(sid, cards) {
    if (!this.game_started || sid !== this.current_turn_sid || !this.players[sid])
      return [null, '还没轮到你。'];
    if (
      !Array.isArray(cards) ||
      !cards.length ||
      cards.length > this.players[sid].hand.length ||
      cards.some((card) => typeof card !== 'string')
    )
      return [null, '不合法的牌型。'];
    const hand = this.players[sid].hand;
    const available = countsOf(hand);
    for (const card of cards) {
      if (!(available.get(card) > 0)) return [null, '试图打出不存在的牌。'];
      available.set(card, available.get(card) - 1);
    }
    const [valid, reason] = this._validate_play(cards);
    if (!valid) return [null, reason];
    for (const card of cards) {
      hand.splice(hand.indexOf(card), 1);
      this.played[this._get_card_value(card) - 3]++;
    }
    this.last_played_cards = this._sort_hand(cards);
    this.last_player_sid = sid;
    if (!hand.length) {
      this.game_started = false;
      return ['WIN', null];
    }
    this._next_turn();
    return ['OK', null];
  }
  pass_turn(sid) {
    if (!this.game_started || sid !== this.current_turn_sid) return [false, '还没轮到你。'];
    if (sid === this.last_player_sid || !this.last_played_cards.length)
      return [false, '你是新一轮，必须出牌。'];
    this._next_turn();
    if (this.current_turn_sid === this.last_player_sid) this.last_played_cards = [];
    return [true, null];
  }
  _next_turn() {
    const current = this.player_order.indexOf(this.current_turn_sid);
    for (let step = 1; step <= this.player_order.length; step++) {
      const sid = this.player_order[(current + step) % this.player_order.length];
      if (this.players[sid]?.hand.length) {
        this.current_turn_sid = sid;
        return;
      }
    }
    this.game_started = false;
  }
  get_game_state(for_sid) {
    return clone({
      game_started: this.game_started,
      my_hand: this.players[for_sid]?.hand || [],
      my_sid: for_sid,
      players: this.player_order.map((sid) => ({
        sid,
        name: this.players[sid].name,
        card_count: this.players[sid].hand.length,
        is_bot: this.players[sid].is_bot,
      })),
      player_order: this.player_order,
      current_turn_sid: this.current_turn_sid,
      last_played_cards: this.last_played_cards,
      last_player_sid: this.last_player_sid,
      room_settings: this.room_settings,
    });
  }
}
