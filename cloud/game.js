// Server-owned game state. Public snapshots reveal only the requesting player's hand.
export const CARD_VALUES = Object.fromEntries(['3','4','5','6','7','8','9','10','J','Q','K','A','2','小王','大王'].map((rank, i) => [rank, i + 3]));
const SUITS = ['♠','♥','♣','♦'];
const RANKS = Object.keys(CARD_VALUES).filter(rank => !rank.includes('王')).sort((a,b) => CARD_VALUES[a] - CARD_VALUES[b]);
export const HandType = Object.freeze(Object.fromEntries(['UNKNOWN','SINGLE','PAIR','THREE_OF_A_KIND','THREE_WITH_ONE','THREE_WITH_TWO','STRAIGHT','CONSECUTIVE_PAIRS','AIRPLANE','AIRPLANE_WITH_SINGLES','AIRPLANE_WITH_PAIRS','BOMB','FOUR_WITH_TWO','ROCKET'].map((name,i) => [name,i])));
const defaults = {num_decks: 1, include_jokers: true, allow_airplane_wings: true, allow_four_with_two: true, allow_rocket: true};
const clone = value => JSON.parse(JSON.stringify(value));
const countsOf = values => { const result = new Map(); for (const value of values) result.set(value, (result.get(value) || 0) + 1); return result; };
const info = (hand_type, value, length, sequence_length = 0) => ({hand_type,value,length,sequence_length});

export class Game {
  constructor(state) {
    this.players = Object.create(null);
    this.player_order = [];
    this.game_started = false;
    this.current_turn_sid = null;
    this.last_played_cards = [];
    this.last_player_sid = null;
    this.room_settings = {...defaults};
    this.deck = [];
    if (state) {
      const saved = clone(state);
      for (const key of ['player_order','game_started','current_turn_sid','last_played_cards','last_player_sid','deck']) {
        if (saved[key] !== undefined) this[key] = saved[key];
      }
      this.players = Object.assign(Object.create(null), saved.players || {});
      this.update_room_settings(saved.room_settings);
    }
  }
  toJSON() {
    return clone({players: this.players, player_order: this.player_order, game_started: this.game_started,
      current_turn_sid: this.current_turn_sid, last_played_cards: this.last_played_cards,
      last_player_sid: this.last_player_sid, room_settings: this.room_settings, deck: this.deck});
  }
  update_room_settings(settings) {
    if (!settings || typeof settings !== 'object') return;
    if (settings.num_decks !== undefined) this.room_settings.num_decks = Math.min(6, Math.max(1, Math.trunc(Number(settings.num_decks)) || 1));
    for (const key of Object.keys(defaults).filter(key => key !== 'num_decks')) {
      if (typeof settings[key] === 'boolean') this.room_settings[key] = settings[key];
    }
  }
  add_player(sid, name, is_bot = false) {
    if (this.game_started || this.players[sid] || this.player_order.length >= 12 || typeof sid !== 'string' || !sid) return false;
    this.players[sid] = {name, hand: [], is_bot: Boolean(is_bot)};
    this.player_order.push(sid);
    return true;
  }
  remove_player(sid) {
    const index = this.player_order.indexOf(sid);
    if (index < 0) return;
    delete this.players[sid];
    this.player_order.splice(index,1);
    if (this.player_order.length < 2) {
      this.game_started = false;
      this.current_turn_sid = this.player_order[0] || null;
      this.last_player_sid = null;
      this.last_played_cards = [];
    } else {
      if (this.current_turn_sid === sid) this.current_turn_sid = this.player_order[index % this.player_order.length];
      if (this.last_player_sid === sid) { this.last_player_sid = null; this.last_played_cards = []; }
    }
  }
  start_game(num_decks = 1) {
    if (this.game_started || this.player_order.length < 2) return false;
    this.update_room_settings({num_decks: this.room_settings.num_decks ?? num_decks});
    const deck = [];
    for (let n = 0; n < this.room_settings.num_decks; n++) {
      for (const suit of SUITS) for (const rank of RANKS) deck.push(suit + rank);
      if (this.room_settings.include_jokers) deck.push('小王','大王');
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i+1));
      [deck[i],deck[j]] = [deck[j],deck[i]];
    }
    this.deck = deck;
    const size = Math.floor(deck.length / this.player_order.length);
    this.player_order.forEach((sid,i) => { this.players[sid].hand = this._sort_hand(deck.slice(i*size,(i+1)*size)); });
    this.game_started = true;
    this.current_turn_sid = this.player_order[0];
    this.last_player_sid = this.current_turn_sid;
    this.last_played_cards = [];
    return true;
  }
  _get_card_value(card) {
    if (typeof card !== 'string') return 0;
    return CARD_VALUES[card] || (SUITS.includes(card[0]) ? CARD_VALUES[card.slice(1)] : 0) || 0;
  }
  _sort_hand(hand) { return [...hand].sort((a,b) => this._get_card_value(a) - this._get_card_value(b)); }
  _get_play_info(cards) {
    const n = Array.isArray(cards) ? cards.length : 0;
    const unknown = () => info(HandType.UNKNOWN,0,n);
    if (!n || cards.some(card => !this._get_card_value(card))) return unknown();
    const counts = countsOf(cards.map(card => this._get_card_value(card)));
    const values = [...counts.keys()].sort((a,b) => a-b);
    const sizes = [...counts.values()];
    if (this.room_settings.allow_rocket && n === 2 && cards.includes('小王') && cards.includes('大王')) return info(HandType.ROCKET,99,n);
    if (counts.size === 1 && n <= 4) return info([0,HandType.SINGLE,HandType.PAIR,HandType.THREE_OF_A_KIND,HandType.BOMB][n],values[0],n);
    if (counts.size === 2 && sizes.includes(3) && (n === 4 || n === 5)) return info(n === 4 ? HandType.THREE_WITH_ONE : HandType.THREE_WITH_TWO,values.find(v => counts.get(v) === 3),n);
    if (this.room_settings.allow_four_with_two && [6,8].includes(n) && sizes.includes(4)) {
      const kickers = sizes.filter(c => c !== 4).sort((a,b) => a-b).join(',');
      if (['1,1','2','2,2'].includes(kickers)) return info(HandType.FOUR_WITH_TWO,values.find(v => counts.get(v) === 4),n);
    }
    if (values.some(v => v >= 15)) return unknown();
    const consecutive = values.at(-1) - values[0] === values.length - 1;
    if (consecutive) {
      if (n >= 5 && counts.size === n) return info(HandType.STRAIGHT,values.at(-1),n,values.length);
      if (n >= 6 && sizes.every(c => c === 2)) return info(HandType.CONSECUTIVE_PAIRS,values.at(-1),n,values.length);
      if (n >= 6 && sizes.every(c => c === 3)) return info(HandType.AIRPLANE,values.at(-1),n,values.length);
    }
    if (this.room_settings.allow_airplane_wings) {
      const threes = values.filter(v => counts.get(v) === 3);
      if (threes.length >= 2 && threes.at(-1) - threes[0] === threes.length - 1) {
        if (n === threes.length * 4) return info(HandType.AIRPLANE_WITH_SINGLES,threes.at(-1),n,threes.length);
        if (n === threes.length * 5 && sizes.every(c => c === 2 || c === 3)) return info(HandType.AIRPLANE_WITH_PAIRS,threes.at(-1),n,threes.length);
      }
    }
    return unknown();
  }
  _validate_play(cards) {
    const play = this._get_play_info(cards);
    if (play.hand_type === HandType.UNKNOWN) return [false,'不合法的牌型。'];
    if (!this.last_played_cards.length || this.current_turn_sid === this.last_player_sid) return [true,'OK'];
    const last = this._get_play_info(this.last_played_cards);
    if (play.hand_type === HandType.ROCKET) return [true,'OK'];
    if (last.hand_type === HandType.ROCKET) return [false,'王炸是最大的！'];
    if (play.hand_type === HandType.BOMB && last.hand_type !== HandType.BOMB) return [true,'OK'];
    if (play.hand_type === last.hand_type && play.length === last.length && play.sequence_length === last.sequence_length) {
      return play.value > last.value ? [true,'OK'] : [false,'出的牌要比上家大。'];
    }
    return [false,'必须出与上家相同类型、相同张数的牌，或使用炸弹。'];
  }
  play_turn(sid,cards) {
    if (!this.game_started || sid !== this.current_turn_sid || !this.players[sid]) return [null,'还没轮到你。'];
    if (!Array.isArray(cards) || !cards.length || cards.length > this.players[sid].hand.length || cards.some(card => typeof card !== 'string')) return [null,'不合法的牌型。'];
    const hand = this.players[sid].hand;
    const available = countsOf(hand);
    for (const card of cards) {
      if (!(available.get(card) > 0)) return [null,'试图打出不存在的牌。'];
      available.set(card,available.get(card)-1);
    }
    const [valid, reason] = this._validate_play(cards);
    if (!valid) return [null,reason];
    for (const card of cards) hand.splice(hand.indexOf(card),1);
    this.last_played_cards = this._sort_hand(cards);
    this.last_player_sid = sid;
    if (!hand.length) { this.game_started = false; return ['WIN',null]; }
    this._next_turn();
    return ['OK',null];
  }
  pass_turn(sid) {
    if (!this.game_started || sid !== this.current_turn_sid) return [false,'还没轮到你。'];
    if (sid === this.last_player_sid || !this.last_played_cards.length) return [false,'你是新一轮，必须出牌。'];
    this._next_turn();
    if (this.current_turn_sid === this.last_player_sid) this.last_played_cards = [];
    return [true,null];
  }
  _next_turn() {
    const current = this.player_order.indexOf(this.current_turn_sid);
    for (let step=1; step <= this.player_order.length; step++) {
      const sid = this.player_order[(current+step) % this.player_order.length];
      if (this.players[sid]?.hand.length) { this.current_turn_sid = sid; return; }
    }
    this.game_started = false;
  }
  get_game_state(for_sid) {
    return clone({game_started: this.game_started, my_hand: this.players[for_sid]?.hand || [], my_sid: for_sid,
      players: this.player_order.map(sid => ({sid,name: this.players[sid].name,card_count: this.players[sid].hand.length,is_bot: this.players[sid].is_bot})),
      player_order: this.player_order, current_turn_sid: this.current_turn_sid, last_played_cards: this.last_played_cards,
      last_player_sid: this.last_player_sid, room_settings: this.room_settings});
  }
}

// Strategy operates on rank counts, own cards and public card counts only. It
// never reads another player's card identities (nor the shuffled server deck).
const rankCount = hand => {
  const counts = Array(15).fill(0);
  for (const card of hand) counts[(CARD_VALUES[card] || CARD_VALUES[card.slice(1)]) - 3]++;
  return counts;
};
const subtract = (counts, used) => counts.map((n,i) => n-used[i]);
const fits = (counts, used) => used.every((n,i) => counts[i] >= n);
const total = counts => counts.reduce((a,b) => a+b,0);
const isBomb = move => move.type === HandType.BOMB || move.type === HandType.ROCKET;

// Attachment selection is exhaustive in small hands. For large multi-deck
// hands, a beam retains eight distinct allocations for each attachment size.
// This bounds the combinatorial wing choices while preserving every base shape.
function attachments(counts, excluded, size, paired, small) {
  let beam = new Map([[0,[{used:Array(15).fill(0),cost:0}]]]);
  for (let rank=0; rank<counts.length; rank++) {
    if (excluded.has(rank) || !counts[rank]) continue;
    const next = new Map();
    for (const [amount,states] of beam) for (const state of states) {
      const limit = paired ? Math.min(1,Math.floor(counts[rank]/2),size-amount) : Math.min(counts[rank],size-amount);
      for (let take=0;take<=limit;take++) {
        // A third wing of one rank would itself become a triple and change the
        // airplane core under the original Python classifier.
        if (!paired && size > 2 && take === 3) continue;
        const used = state.used.slice();
        used[rank] = take * (paired ? 2 : 1);
        const left = counts[rank]-used[rank];
        const split = take && left ? (counts[rank] % 4 === 0 ? 6 : counts[rank] === 2 ? 3 : 1) : 0;
        const cost = state.cost + split + used[rank]*(rank+3)*0.025;
        const key = amount+take;
        if (!next.has(key)) next.set(key,[]);
        next.get(key).push({used,cost});
      }
    }
    if (!small) for (const [key,states] of next) next.set(key,states.sort((a,b)=>a.cost-b.cost).slice(0,8));
    beam = next;
  }
  return (beam.get(size)||[]).map(state=>state.used);
}

function generateMoves(counts, settings, small) {
  const moves = [];
  const seen = new Set();
  const add = (used,type,value,sequence=0) => {
    const key = used.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    moves.push({used,type,value,length:total(used),sequence});
  };
  const group = (rank,n) => {const used=Array(15).fill(0);used[rank]=n;return used;};
  for (let rank=0;rank<15;rank++) {
    for (let n=1;n<=Math.min(4,counts[rank]);n++) add(group(rank,n),[0,1,2,3,11][n],rank+3);
    if (counts[rank]>=3) for (let other=0;other<15;other++) if (other!==rank) {
      for (const n of [1,2]) if (counts[other]>=n) {
        const used=group(rank,3);used[other]=n;
        add(used,n===1 ? HandType.THREE_WITH_ONE : HandType.THREE_WITH_TWO,rank+3);
      }
    }
    if (counts[rank]>=4 && settings.allow_four_with_two) {
      for (const paired of [false,true]) for (const wings of attachments(counts,new Set([rank]),2,paired,small)) {
        wings[rank]=4;add(wings,HandType.FOUR_WITH_TWO,rank+3);
      }
    }
  }
  if (settings.allow_rocket && counts[13] && counts[14]) {
    const used=group(13,1);used[14]=1;add(used,HandType.ROCKET,99);
  }
  for (const kind of [1,2,3]) for (let start=0;start<12;start++) {
    const used=Array(15).fill(0);
    for (let end=start;end<12 && counts[end]>=kind;end++) {
      used[end]=kind;
      const length=end-start+1;
      if (length < (kind===1 ? 5 : kind===2 ? 3 : 2)) continue;
      add(used.slice(),kind===1 ? HandType.STRAIGHT : kind===2 ? HandType.CONSECUTIVE_PAIRS : HandType.AIRPLANE,end+3,length);
      if (kind===3 && settings.allow_airplane_wings) {
        const excluded=new Set([12,13,14]); // Original rules exclude 2/jokers, including wings.
        for (let rank=start;rank<=end;rank++) excluded.add(rank);
        for (const paired of [false,true]) for (const wings of attachments(counts,excluded,length,paired,small)) {
          for (let rank=start;rank<=end;rank++) wings[rank]=3;
          add(wings,paired ? HandType.AIRPLANE_WITH_PAIRS : HandType.AIRPLANE_WITH_SINGLES,end+3,length);
        }
      }
    }
  }
  return moves;
}

// Cheap residual-hand decompositions, tried in several orders. Sequences and
// attachment slots are consumed as groups instead of rewarding raw card count.
function estimateTurns(counts,settings) {
  let best=Infinity;
  for (const order of [[3,2,1],[1,3,2],[2,3,1]]) {
    const rest=counts.slice();let turns=0;const planes=[];
    if (settings.allow_rocket) {
      const rockets=Math.min(rest[13],rest[14]);rest[13]-=rockets;rest[14]-=rockets;turns+=rockets;
    }
    for (const kind of order) {
      const minimum=kind===1 ? 5 : kind===2 ? 3 : 2;
      for (let start=0;start<12;) {
        if (rest[start]<kind) {start++;continue;}
        let end=start;
        while (end<12 && rest[end]>=kind) end++;
        if (end-start>=minimum) {
          for (let rank=start;rank<end;rank++) rest[rank]-=kind;
          turns++;
          if (kind===3) planes.push(end-start);
          // Multi-deck ranks can provide several copies of the sequence.
        } else start=end;
      }
    }
    let bombs=0,triples=0,pairs=0,singles=0,lowPairs=0,lowSingles=0;
    for (let rank=0;rank<15;rank++) {
      bombs+=Math.floor(rest[rank]/4);
      const n=rest[rank]%4;
      if (n===3) triples++;
      if (n===2) {pairs++;if(rank<12)lowPairs++;}
      if (n===1) {singles++;if(rank<12)lowSingles++;}
    }
    if (settings.allow_airplane_wings) for (const size of planes) {
      if (lowPairs>=size) {pairs-=size;lowPairs-=size;}
      else if (lowSingles>=size) {singles-=size;lowSingles-=size;}
      else {
        // A pair can also be two single wings (e.g. 33344455).
        const pairsNeeded=Math.max(0,Math.ceil((size-lowSingles)/2));
        const singlesNeeded=size-pairsNeeded*2;
        if (pairsNeeded<=lowPairs && singlesNeeded>=0 && singlesNeeded<=lowSingles) {
          pairs-=pairsNeeded;lowPairs-=pairsNeeded;singles-=singlesNeeded;lowSingles-=singlesNeeded;
        }
      }
    }
    // Each triple can take a pair or single without increasing its turn count.
    const pairWings=Math.min(triples,pairs);pairs-=pairWings;
    singles-=Math.min(triples-pairWings,singles);
    if (settings.allow_four_with_two) {
      let slots=bombs;
      const pairWings=Math.min(slots,Math.floor(pairs/2));pairs-=pairWings*2;slots-=pairWings;
      const pairAsSingles=Math.min(slots,pairs);pairs-=pairAsSingles;slots-=pairAsSingles;
      singles-=Math.min(Math.floor(singles/2),slots)*2;
    }
    turns+=bombs+triples+pairs+singles;
    best=Math.min(best,turns);
  }
  return best;
}

function damage(counts,move,settings) {
  let penalty=0;
  for (let rank=0;rank<15;rank++) if (move.used[rank]) {
    const left=counts[rank]-move.used[rank];
    if (left && counts[rank]===2) penalty+=9;
    if (left && counts[rank]===3) penalty+=12;
    if (left && counts[rank]%4===0) penalty+=28;
  }
  if (settings.allow_rocket && counts[13] && counts[14] && move.used[13]!==move.used[14]) penalty+=65;
  return penalty;
}

function beats(move,last) {
  if (!last) return true;
  if (move.type===HandType.ROCKET) return true;
  if (last.hand_type===HandType.ROCKET) return false;
  if (move.type===HandType.BOMB && last.hand_type!==HandType.BOMB) return true;
  return move.type===last.hand_type && move.length===last.length && move.sequence===last.sequence_length && move.value>last.value;
}

export function suggestMove(game,sid) {
  if (!game.game_started || game.current_turn_sid!==sid || !game.players[sid]) return ['pass'];
  const hand=game.players[sid].hand;
  if (game._validate_play(hand)[0]) return hand.slice();
  const counts=rankCount(hand);
  const settings=game.room_settings;
  const small=hand.length<=18;
  const pool=generateMoves(counts,settings,small);
  const lead=!game.last_played_cards.length || sid===game.last_player_sid;
  const last=lead ? null : game._get_play_info(game.last_played_cards);
  const candidates=pool.filter(move=>beats(move,last));
  if (!candidates.length) return ['pass'];
  // Card counts are public information. Do not use opponent identities here.
  const rivals=game.player_order.filter(other=>other!==sid).map(other=>game.players[other].hand.length);
  const threat=Math.min(...rivals);
  const urgent=threat<=3;
  const estimateCache=new Map();
  const estimate=remaining=> {
    const key=remaining.join(',');
    if (!estimateCache.has(key)) estimateCache.set(key,estimateTurns(remaining,settings));
    return estimateCache.get(key);
  };
  const strategicCost=move=> {
    let cost=damage(counts,move,settings)+move.value*0.5;
    if (isBomb(move)) cost+=urgent ? 9 : 65;
    if (lead) {
      // A player with one card cannot follow a pair or sequence. If only
      // singles remain, lead high to make their immediate finish less likely.
      if (threat===1 && move.length===1) cost+=280-move.value*16;
      if (threat===2 && move.type===HandType.PAIR) cost+=220-move.value*12;
      if (threat<=2 && move.length>threat) cost-=35;
    } else {
      if (threat===1 && move.type===HandType.SINGLE) cost-=move.value*45;
      if (threat<=2 && move.type===HandType.PAIR) cost-=move.value*40;
      if (threat<=3 && isBomb(move)) cost-=45;
    }
    return cost;
  };
  let ranked=candidates.map(move=> {
    const remaining=subtract(counts,move.used);
    return {move,remaining,turns:estimate(remaining),cost:strategicCost(move)};
  });
  ranked.sort((a,b)=>(a.turns*100+a.cost)-(b.turns*100+b.cost));

  // A shared, deterministic node budget bounds search CPU. Small endgames use
  // a memoized rank partition search; large hands retain the three greedy
  // decompositions above instead of searching a six-deck state space.
  if (small) {
    const byRank=Array.from({length:15},(_,rank)=>pool.filter(move=>move.used[rank]));
    const memo=new Map();let nodes=0;const budget=1200;
    const solve=remaining=> {
      const key=remaining.join(',');
      if (memo.has(key)) return memo.get(key);
      const size=total(remaining);
      if (!size) return 0;
      let best=estimate(remaining);
      if (nodes++>=budget) return best;
      const pivot=remaining.findIndex(n=>n>0);
      const choices=byRank[pivot].filter(move=>fits(remaining,move.used)).sort((a,b)=>b.length-a.length);
      for (const move of choices) {
        if (move.length===size) {best=1;break;}
        if (nodes>=budget) break;
        best=Math.min(best,1+solve(subtract(remaining,move.used)));
        if (best===2) break;
      }
      memo.set(key,best);return best;
    };
    // Keep all candidates for ordering: tactical urgency may outweigh a one
    // turn improvement, so shortlist by the combined strategy score first.
    for (const entry of ranked.slice(0,32)) entry.turns=solve(entry.remaining);
    ranked.sort((a,b)=>(a.turns*100+a.cost)-(b.turns*100+b.cost));
  }
  const chosen=ranked[0];
  if (!lead && !urgent && isBomb(chosen.move) && hand.length>8 && chosen.turns>2) return ['pass'];
  const groups=Array.from({length:15},()=>[]);
  for (const card of hand) groups[(CARD_VALUES[card] || CARD_VALUES[card.slice(1)])-3].push(card);
  const result=chosen.move.used.flatMap((n,rank)=>groups[rank].slice(0,n));
  // Final check shares the authoritative rules, including optional room flags.
  return game._validate_play(result)[0] ? result : lead ? [hand[0]] : ['pass'];
}

export const botMove = suggestMove;
