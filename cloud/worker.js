import { seatsFor, gameNames } from '../static/js/variants.js';
import { tableView, beginTable, tableAction } from './tables.js';
import { teamBot } from './team-ai.js';
import { Game, botMove } from './game.js';
import { assets } from './assets.js';

const json = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const uuid = () => crypto.randomUUID();
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function playerName(value) {
  const name = typeof value === 'string' ? value.trim().slice(0, 24) : '';
  if (!name) fail('请输入昵称。');
  return name;
}
function occupancy(room) {
  // An old client can reserve a human seat before sending join_game.
  const players = room.game.players;
  return (
    Object.keys(players).length +
    Object.keys(room.members).filter((sid) => !Object.hasOwn(players, sid)).length
  );
}
async function hash(value) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
}
function visible(room, sid) {
  return {
    ...tableView(new Game(room.game), sid),
    host_sid: room.host_sid,
    message: room.message || '',
    winner_name: room.winner_name || null,
    room: room.id,
    revision: room.revision,
  };
}
async function read(db, id) {
  const row = await db.prepare('SELECT revision, state FROM rooms WHERE id = ?').bind(id).first();
  if (!row) fail('房间不存在，请检查房间码。', 404);
  return { ...JSON.parse(row.state), revision: row.revision };
}
function apply(room, sid, event, data) {
  const game = new Game(room.game);
  const player = game.players[sid];
  const mode = game.room_settings.mode;
  function resetMatch() {
    game.round = null;
    room.winner_name = null;
    game.last_player_sid = game.current_turn_sid = null;
    game.last_played_cards = [];
    for (const p of Object.values(game.players)) p.hand = [];
  }
  if (event === 'join_game') {
    const name = playerName(data.name);
    if (!player && !game.add_player(sid, name, false)) fail('无法加入：对局已开始或房间已满。');
    if (!player) resetMatch();
    if (!room.host_sid) room.host_sid = sid;
    room.message = `${name} 加入了游戏！`;
  } else {
    if (!player) fail('请先加入游戏。', 403);
    if (
      ['start_game', 'add_bot', 'fill_bots', 'update_room_settings'].includes(event) &&
      room.host_sid !== sid
    )
      fail('只有房主可以操作。', 403);
    if (event === 'fill_bots') {
      if (mode === 'pdk' || game.game_started || occupancy(room) >= seatsFor(mode)) fail('当前无需补位。');
      while (occupancy(room) < seatsFor(mode)) apply(room, sid, 'add_bot', {});
      return;
    } else if (event === 'add_bot') {
      if (occupancy(room) >= seatsFor(room.game.room_settings.mode)) fail('房间已满。');
      const names = new Set(Object.values(game.players).map((p) => p.name));
      let number = 1;
      while (names.has(`机器人 ${number}`)) number++;
      if (!game.add_player('bot_' + uuid(), `机器人 ${number}`, true)) fail('游戏已开始或房间已满。');
      resetMatch();
      room.message = '机器人已加入。';
    } else if (event === 'remove_bot') {
      if (room.host_sid !== sid) fail('只有房主可以操作。', 403);
      if (game.game_started) fail('对局进行中，不能移除机器人。');
      if (typeof data.sid !== 'string' || !game.players[data.sid]?.is_bot) fail('只能移除机器人。');
      game.remove_player(data.sid);
      resetMatch();
      room.message = '机器人已移出房间。';
    } else if (event === 'update_room_settings') {
      if (game.game_started) fail('对局进行中，不能修改设置。');
      const selected = data.mode === undefined ? 'pdk' : data.mode;
      if (!['pdk', 'gd', 'ddz'].includes(selected)) fail('未知玩法。');
      if (occupancy(room) > seatsFor(selected)) fail('人数过多，请先移除多余的座位。');
      if (selected !== mode) resetMatch();
      if (selected !== 'pdk') {
        game.update_room_settings({
          mode: selected,
          num_decks: selected === 'gd' ? 2 : 1,
          include_jokers: true,
          allow_rocket: true,
        });
      } else {
        const decks = Number(data.num_decks);
        const presets = {
          full: [true, true, true, true],
          classic: [false, false, true, false],
          strict: [false, false, false, true],
        };
        if (
          typeof data.num_decks !== 'number' ||
          !Number.isInteger(decks) ||
          decks < 1 ||
          decks > 6 ||
          typeof data.preset !== 'string' ||
          !Object.hasOwn(presets, data.preset)
        )
          fail('无效的房间设置。');
        const [include_jokers, allow_rocket, allow_airplane_wings, allow_four_with_two] =
          presets[data.preset];
        game.update_room_settings({
          mode: selected,
          num_decks: decks,
          include_jokers,
          allow_rocket,
          allow_airplane_wings,
          allow_four_with_two,
          preset: data.preset,
        });
      }
      room.message = '玩法已保存 · ' + gameNames[selected];
    } else if (event === 'reset_match') {
      if (room.host_sid !== sid || game.game_started) fail('仅房主可在局间重置比赛。', 403);
      resetMatch();
      room.message = '已重置比赛。';
    } else if (event === 'start_game' && mode !== 'pdk') {
      room.message = beginTable(game);
      room.winner_name = null;
    } else if (mode !== 'pdk' && ['bid', 'pass_turn', 'play_cards'].includes(event)) {
      room.message = tableAction(game, sid, event, data);
      if (!game.game_started) room.winner_name = game.round.winner;
    } else if (event === 'start_game') {
      if (!game.start_game(game.room_settings.num_decks)) fail('至少需要两名玩家，且不能重复开始。');
      room.winner_name = null;
      room.message = '游戏开始！';
    } else if (event === 'play_cards') {
      if (
        !Array.isArray(data.cards) ||
        !data.cards.length ||
        data.cards.length > 324 ||
        data.cards.some((c) => typeof c !== 'string')
      )
        fail('无效的出牌数据。');
      const [status, message] = game.play_turn(sid, data.cards);
      if (!status) fail(message);
      room.message = `${player.name} 打出了 ${data.cards.join(' ')}`;
      if (status === 'WIN') room.winner_name = player.name;
    } else if (event === 'pass_turn') {
      const [ok, message] = game.pass_turn(sid);
      if (!ok) fail(message);
      room.message = `${player.name} 过牌。`;
    } else if (event === 'leave_room') {
      // End the current round if a human explicitly leaves; refresh/reconnect never removes a seat.
      game.game_started = false;
      game.current_turn_sid = null;
      game.last_player_sid = null;
      game.last_played_cards = [];
      game.remove_player(sid);
      resetMatch();
      delete room.members[sid];
      if (room.host_sid === sid)
        room.host_sid = game.player_order.find((s) => !game.players[s].is_bot) || null;
      room.message = `${player.name} 已离开，返回大厅。`;
      room.winner_name = null;
    } else fail('未知操作。');
  }
  if (game.game_started && game.players[game.current_turn_sid]?.is_bot) room.bot_after = Date.now() + 800;
  room.game = game.toJSON();
}
function tickBot(room) {
  const sid = room.game.current_turn_sid;
  if (!room.game.game_started || !room.game.players[sid]?.is_bot || Date.now() < (room.bot_after || 0))
    return false;
  const game = new Game(room.game);
  if (game.room_settings.mode !== 'pdk') {
    const decision = teamBot(tableView(game, sid));
    room.message = tableAction(game, sid, decision.event, decision.data);
    if (!game.game_started) room.winner_name = game.round.winner;
  } else {
    const move = botMove(game, sid);
    const [status, message] = move[0] === 'pass' ? game.pass_turn(sid) : game.play_turn(sid, move);
    if (!status) throw new Error('Bot move failed: ' + message);
    room.message = `${game.players[sid].name} ${move[0] === 'pass' ? '过牌' : `打出了 ${move.join(' ')}`}`;
    if (status === 'WIN') room.winner_name = game.players[sid].name;
  }
  room.game = game.toJSON();
  room.bot_after = Date.now() + 850;
  return true;
}
async function save(db, room, previous) {
  room.revision = previous + 1;
  const result = await db
    .prepare(
      'UPDATE rooms SET state = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
    )
    .bind(JSON.stringify(room), Date.now(), room.id, previous)
    .run();
  return result.meta.changes === 1;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(request.method)) return json({ message: 'Method not allowed' }, 405);
        const asset = assets[url.pathname];
        if (!asset) return new Response('Not found', { status: 404 });
        return new Response(request.method === 'HEAD' ? null : asset.body, {
          headers: {
            'content-type': asset.type,
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'same-origin',
          },
        });
      }
      if (!env.DB) fail('云端数据库尚未配置。', 503);
      if (!['POST', 'GET'].includes(request.method)) fail('Method not allowed', 405);
      if (request.method === 'POST') {
        const origin = request.headers.get('origin');
        if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site')
          fail('不允许跨站操作。', 403);
        if (!request.headers.get('content-type')?.includes('application/json')) fail('需要 JSON 请求。', 415);
        if (Number(request.headers.get('content-length') || 0) > 16384) fail('请求过大。', 413);
      }
      let data = {};
      if (request.method === 'POST') {
        const body = await request.text();
        if (body.length > 16384) fail('请求过大。', 413);
        try {
          data = JSON.parse(body);
        } catch {
          fail('无效 JSON。');
        }
        if (!isRecord(data)) fail('无效请求。');
      }
      if (url.pathname === '/api/rooms' && request.method === 'POST') {
        const joinNow = Object.hasOwn(data, 'name');
        if (joinNow) playerName(data.name);
        const token = uuid() + uuid(),
          sid = uuid(),
          memberHash = await hash(token);
        if (data.room) {
          const id = String(data.room).toUpperCase();
          if (!/^[A-F0-9]{8}$/.test(id)) fail('房间码为 8 位字母或数字。');
          for (let i = 0; i < 6; i++) {
            const room = await read(env.DB, id),
              rev = room.revision;
            if (occupancy(room) >= seatsFor(room.game.room_settings.mode)) fail('房间已满。');
            if (room.game.game_started) fail('游戏已经开始，请等待下一局。');
            room.members[sid] = memberHash;
            if (joinNow) apply(room, sid, 'join_game', { name: data.name });
            if (await save(env.DB, room, rev)) return json({ room: id, token, state: visible(room, sid) });
          }
          fail('房间繁忙，请重试。', 409);
        }
        const id = uuid().replaceAll('-', '').slice(0, 8).toUpperCase();
        const room = {
          id,
          revision: 0,
          game: new Game().toJSON(),
          members: { [sid]: memberHash },
          host_sid: null,
          message: '',
          recent: [],
        };
        if (joinNow) apply(room, sid, 'join_game', { name: data.name });
        if (joinNow && data.mode && data.mode !== 'pdk')
          apply(room, sid, 'update_room_settings', { mode: data.mode });
        // Quick play only applies to a newly created table. Commit the seats and
        // deal with the room so a failed setup never leaves a half-filled table.
        if (joinNow && data.quick === true) {
          if (room.game.room_settings.mode === 'pdk') {
            apply(room, sid, 'add_bot', {});
            apply(room, sid, 'add_bot', {});
          } else apply(room, sid, 'fill_bots', {});
          apply(room, sid, 'start_game', {});
        }
        await env.DB.prepare('INSERT INTO rooms (id, revision, state, updated_at) VALUES (?, 0, ?, ?)')
          .bind(id, JSON.stringify(room), Date.now())
          .run();
        return json({ room: id, token, state: visible(room, sid) });
      }
      const match = url.pathname.match(/^\/api\/rooms\/([A-Fa-f0-9]{8})$/);
      if (!match) fail('Not found', 404);
      if (request.method === 'POST') {
        if (Object.hasOwn(data, 'data') && !isRecord(data.data)) fail('操作数据必须为 JSON 对象。');
        if (typeof data.request_id !== 'string' || !data.request_id.trim() || data.request_id.length > 100)
          fail('缺少操作编号。');
      }
      const id = match[1].toUpperCase(),
        bearer = request.headers.get('authorization');
      if (!bearer?.startsWith('Bearer ')) fail('请重新加入房间。', 401);
      const memberHash = await hash(bearer.slice(7));
      for (let i = 0; i < 8; i++) {
        const room = await read(env.DB, id),
          rev = room.revision;
        const sid = Object.keys(room.members).find((s) => room.members[s] === memberHash);
        if (!sid) fail('房间凭据已失效，请重新加入。', 401);
        if (request.method === 'POST' && data.event === 'request_hint') {
          const game = new Game(room.game);
          if (!game.game_started || game.current_turn_sid !== sid) fail('轮到你时才能获取提示。');
          if (game.room_settings.mode !== 'pdk') {
            const { event, data: choice } = teamBot(tableView(game, sid));
            const message =
              event === 'bid'
                ? choice.bid
                  ? '建议叫 ' + choice.bid + ' 分'
                  : '建议不叫'
                : event === 'pass_turn'
                  ? '建议过牌'
                  : '已选好建议牌，请确认。';
            return json({ state: visible(room, sid), hint: { cards: [], ...choice, message } });
          }
          const cards = botMove(game, sid);
          return json({
            state: visible(room, sid),
            hint: {
              cards: cards[0] === 'pass' ? [] : cards,
              message: cards[0] === 'pass' ? '建议过牌，保留手牌。' : '已选中建议出牌，确认后点击出牌。',
            },
          });
        }
        let changed = false;
        if (request.method === 'POST') {
          const key = sid + ':' + data.request_id;
          if (!(room.recent || []).includes(key)) {
            if (
              ['play_cards', 'pass_turn', 'start_game', 'bid', 'reset_match'].includes(data.event) &&
              data.expected_revision !== undefined &&
              data.expected_revision !== rev
            )
              fail('牌局已更新，请确认后重新操作。', 412);
            apply(room, sid, data.event, data.data ?? {});
            room.recent = [...(room.recent || []), key].slice(-64);
            changed = true;
          }
        }
        if (!changed && request.method === 'GET') {
          changed = tickBot(room);
          if (!changed && url.searchParams.get('since') === String(rev))
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
        }
        if (!changed || (await save(env.DB, room, rev))) return json({ state: visible(room, sid) });
      }
      fail('房间繁忙，请重试。', 409);
    } catch (error) {
      if (!error.status) console.error('Cloud request failed', error);
      return json(
        { message: error.status ? error.message : '服务暂时不可用，请稍后重试。' },
        error.status || 500,
      );
    }
  },
};
