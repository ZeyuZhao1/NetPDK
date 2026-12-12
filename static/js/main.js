import {
  seatsFor,
  gameNames,
  exchangeOptions,
  declarations,
  cardRank,
  strength,
  wildCard,
  rankText,
} from './variants.js';
import { Game, CARD_VALUES } from './rules.js';

const labels = [
  '无效牌型',
  '单张',
  '对子',
  '三张',
  '三带一',
  '三带二',
  '顺子',
  '连对',
  '飞机',
  '飞机带单',
  '飞机带对',
  '炸弹',
  '四带二',
  '王炸',
];
const ranks = Object.fromEntries(Object.entries(CARD_VALUES).map(([rank, value]) => [value, rank]));
const describe = (info) =>
  info.value === 99
    ? '王炸'
    : info.hand_type
      ? `${labels[info.hand_type]} · ${ranks[info.value]}`
      : labels[0];

document.addEventListener('DOMContentLoaded', () => {
  const socket = io();
  const cloud = document.body.dataset.cloud === 'true';
  const $ = (id) => document.getElementById(id);
  const roomInput = $('room-input'),
    nameInput = $('name-input');
  const joinBtn = $('join-btn'),
    createBtn = $('create-room-btn');
  const startBtn = $('start-btn'),
    addBotBtn = $('add-bot-btn'),
    applyBtn = $('apply-settings-btn');
  const deckSelect = $('deck-count'),
    presetSelect = $('rule-preset');
  const handEl = $('my-hand'),
    playBtn = $('play-btn'),
    passBtn = $('pass-btn'),
    clearBtn = $('clear-btn'),
    hintBtn = $('hint-btn');
  const dialog = $('result-dialog');
  let joined = false,
    joining = false,
    pending = false,
    latestState = null,
    mySid = null;
  let connected = !cloud,
    settingsDirty = false,
    submittedSettings = null;
  let currentHand = [],
    selected = new Set(),
    toastTimer;
  let grouped = false;
  const rules = new Game();
  const suits = { '♣': 1, '♦': 2, '♥': 3, '♠': 4 };
  const cardValue = (card) =>
    mode === 'gd' ? strength(cardRank(card), mode, latestState?.round?.level) : rules._get_card_value(card);
  function sortCards(cards) {
    const counts = Array(18).fill(0);
    for (const card of cards) counts[cardValue(card)]++;
    return [...cards].sort(
      (a, b) =>
        (grouped && counts[cardValue(b)] - counts[cardValue(a)]) ||
        cardValue(a) - cardValue(b) ||
        (suits[a[0]] || 99) - (suits[b[0]] || 99),
    );
  }
  function selectedCards() {
    return [...selected].sort((a, b) => a - b).map((i) => currentHand[i]);
  }
  function selectCards(cards) {
    selected.clear();
    for (const card of cards) {
      const index = currentHand.findIndex((c, i) => c === card && !selected.has(i));
      if (index >= 0) selected.add(index);
    }
    syncSelection();
  }
  const initial = (name) => Array.from(name || '牌')[0];
  const isHost = () => joined && latestState?.host_sid === mySid;
  const myTurn = () => joined && latestState?.game_started && latestState.current_turn_sid === mySid;
  const presetFor = (settings) =>
    settings.include_jokers ? 'full' : settings.allow_airplane_wings ? 'classic' : 'strict';

  let mode = 'pdk',
    declared = '';
  const modeButtons = [...document.querySelectorAll('[data-mode]')];
  const bidButtons = [...document.querySelectorAll('[data-bid]')];
  const seatName = (s) => latestState.players.find((p) => p.sid === s)?.name || '';
  function role(s) {
    if (mode === 'pdk') return '';
    const r = latestState?.round,
      seat = latestState.player_order.indexOf(s);
    if (mode === 'gd') return seat + 1 + ' 座 · ' + (seat % 2 ? '蓝队' : '金队');
    return r?.landlord ? (s === r.landlord ? '地主' : '农民') : seat + 1 + ' 座';
  }
  function modeUI(unavailable) {
    const special = mode !== 'pdk',
      slots = seatsFor(mode);
    const missing = slots - (latestState?.players.length || 0);
    for (const button of modeButtons) {
      button.disabled = !!(unavailable || joining || (joined && !isHost()) || latestState?.game_started);
      button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
    }
    document.querySelector('.settings-fields').hidden = applyBtn.hidden = special;
    $('variant-settings').hidden = !special;
    $('mode-title').textContent = mode === 'gd' ? '双副掼蛋 · 四人对家' : '经典斗地主 · 三人叫分';
    $('mode-note').textContent =
      mode === 'gd'
        ? '1、3 座为金队，2、4 座为蓝队。从 2 打到 A，红心级牌可配牌。'
        : '17 张手牌，3 张底牌。叫分最高者当地主，两名农民合作。';
    $('fill-bots').disabled = !isHost() || unavailable || missing <= 0;
    $('fill-bots').textContent = missing > 0 ? '补齐 ' + missing + ' 名机器人' : '座位已满';
    $('reset-match').hidden = !isHost() || !latestState?.round || !special;
    $('reset-match').disabled = unavailable;
    $('capacity').textContent = special ? slots + ' 人开局 · 按入座顺序轮转' : '至少 2 人即可开局';
    if (special) {
      addBotBtn.disabled ||= missing <= 0;
      startBtn.disabled ||= missing !== 0;
      if (isHost())
        startBtn.textContent =
          missing > 0
            ? '还差 ' + missing + ' 人'
            : latestState?.round && !latestState.round.champion
              ? '继续下一局'
              : '开始' + gameNames[mode];
      $('start-note').textContent = isHost()
        ? '邀请朋友或点击「补齐机器人」即可开局。更换阵容将重置比赛。'
        : '由房主选择玩法并开始对局。';
    }
  }
  for (const button of modeButtons)
    button.onclick = () => {
      const pick = button.dataset.mode;
      if (pick === mode) return;
      if (!joined) {
        mode = pick;
        updateControls();
        return;
      }
      if (latestState.round && !confirm('切换玩法将重置本场进度，确定继续？')) return;
      settingsDirty = false;
      submittedSettings = null;
      socket.emit('update_room_settings', { mode: pick, num_decks: 1, preset: 'full' });
    };
  $('fill-bots').onclick = () => socket.emit('fill_bots');
  $('reset-match').onclick = () => {
    if (confirm('重置等级和积分，重新开始比赛？')) socket.emit('reset_match');
  };
  for (const b of bidButtons) b.onclick = () => socket.emit('bid', { bid: Number(b.dataset.bid) });
  $('shape').onchange = () => {
    declared = $('shape').value;
    updateControls();
  };
  function specialControls(turn, unavailable, cards) {
    const r = latestState?.round;
    const bidding = r?.phase === 'bid',
      exchange = ['tribute', 'return'].includes(r?.phase);
    $('bids').hidden = !bidding;
    $('controls').hidden = bidding;
    $('declare').hidden = true;
    hintBtn.textContent = bidding ? '叫分建议' : exchange ? '选牌提示' : '出牌提示';
    if (!r || !latestState.game_started) return;
    if (exchange) {
      const allowed = exchangeOptions(currentHand, r);
      for (const el of handEl.querySelectorAll('.card')) {
        el.classList.toggle('eligible', !!turn && allowed.includes(currentHand[el.dataset.handIndex]));
      }
    } else {
      for (const el of handEl.querySelectorAll('.eligible')) el.classList.remove('eligible');
    }
    const note = $('action-note');
    if (bidding) {
      for (const b of bidButtons)
        b.disabled = !turn || unavailable || (Number(b.dataset.bid) > 0 && Number(b.dataset.bid) <= r.bid);
      note.classList.remove('invalid');
      if (!unavailable) note.textContent = turn ? '叫更高的分数，或选择不叫' : '等待其他玩家叫分';
      return;
    }
    let valid, reason;
    if (exchange) {
      const offer = r.phase === 'tribute';
      const legal = exchangeOptions(currentHand, r);
      valid = cards.length === 1 && legal.includes(cards[0]);
      reason = offer ? '进贡一张最大的非红心级牌' : '还一张 10 及以下非级牌，若无则还最小牌';
      playBtn.textContent = offer ? '进贡' : '还贡';
      passBtn.disabled = true;
    } else {
      const options = declarations(cards, mode, r);
      const choice = options.find((o) => o.key === declared) || options[0];
      valid = !!choice;
      declared = choice?.key || '';
      if (options.length > 1) {
        $('declare').hidden = false;
        $('shape').replaceChildren(
          ...options.map((o) => {
            const item = document.createElement('option');
            item.value = o.key;
            item.textContent = o.label;
            return item;
          }),
        );
        $('shape').value = declared;
      }
      reason =
        choice?.label || (r.last ? '需要压过 ' + r.last.label + '，或选择过牌' : '所选牌无法组成合法牌型');
    }
    playBtn.disabled = !turn || unavailable || !valid;
    note.classList.toggle('invalid', !!turn && !!cards.length && !valid);
    if (!unavailable && turn && (cards.length || exchange)) note.textContent = reason;
    if (!unavailable && !turn && cards.length)
      note.textContent = '已预选 ' + cards.length + ' 张，等待轮到你';
    if (!unavailable && r.out.includes(mySid)) note.textContent = '你已出完，等待本局结算。';
  }
  function roundUI(state) {
    const r = state.round;
    $('round-info').hidden = !r;
    $('table-guide').hidden = !r;
    if (!r) return;
    $('recent-actions').replaceChildren(
      ...r.log.map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }),
    );
    if ($('round-rules').dataset.mode !== mode) {
      $('round-rules').dataset.mode = mode;
      $('round-rules').replaceChildren(
        ...[...$(mode + '-rules').querySelectorAll('p')].map((p) => p.cloneNode(true)),
      );
    }
    $('round-role').textContent = gameNames[mode] + ' · 第 ' + r.deal + ' 局 · ' + role(mySid);
    $('round-score').textContent =
      mode === 'gd'
        ? '打 ' + rankText(r.level) + ' · 金队 ' + rankText(r.levels[0]) + ' / 蓝队 ' + rankText(r.levels[1])
        : r.phase === 'bid'
          ? '当前最高 ' + r.bid + ' 分'
          : r.bid + ' 分 × ' + r.multiplier + ' 倍';
    $('bottom').textContent =
      mode === 'gd'
        ? '配牌 ♥' + rankText(r.level)
        : '底牌 ' + (r.bottom.length ? r.bottom.join(' ') : '▧ ▧ ▧');
    if (r.phase === 'bid') {
      $('last-play-info').textContent = '叫分阶段';
      $('table-empty').textContent =
        r.bids.map((b) => seatName(b.sid) + ' ' + (b.bid ? b.bid + ' 分' : '不叫')).join(' · ') || '等待首叫';
    } else if (r.exchange) {
      $('last-play-info').textContent =
        r.phase === 'tribute' ? '进贡' : '还贡给 ' + seatName(r.exchange.offers[r.exchange.index].sid);
      $('table-empty').textContent =
        r.exchange.offers.map((o) => seatName(o.sid) + ' 进贡 ' + o.card).join(' · ') || '等待进贡';
    }
  }
  function toast(message, kind = 'info') {
    clearTimeout(toastTimer);
    const el = $('toast');
    el.textContent = message;
    el.dataset.kind = kind;
    el.hidden = false;
    toastTimer = setTimeout(
      () => {
        el.hidden = true;
      },
      kind === 'error' ? 6000 : 3800,
    );
  }
  function updateControls() {
    const host = isHost(),
      active = !!latestState?.game_started,
      turn = myTurn();
    const unavailable = pending || (joined && !connected);
    for (const id of ['leave-room-btn', 'game-leave-btn']) $(id).disabled = pending;
    joinBtn.disabled = createBtn.disabled = joined || joining || pending;
    nameInput.disabled = joined || joining;
    if (cloud) roomInput.disabled = joined || joining || !!latestState?.room;
    deckSelect.disabled = presetSelect.disabled = !host || active || unavailable;
    applyBtn.disabled = !host || active || unavailable;
    applyBtn.textContent = settingsDirty ? '应用设置 · 未保存' : '应用设置';
    addBotBtn.disabled =
      !joined || !host || active || unavailable || (latestState?.players.length || 0) >= 12;
    startBtn.disabled =
      !host || unavailable || active || settingsDirty || (latestState?.players.length || 0) < 2;
    startBtn.textContent = !joined
      ? '入座后即可开始'
      : !host
        ? '等待房主开始'
        : settingsDirty
          ? '请先应用房间设置'
          : (latestState?.players.length || 0) < 2
            ? '邀请朋友，或添加机器人'
            : '开始游戏';
    $('start-note').textContent =
      host && settingsDirty
        ? '房间规则尚未保存，应用设置后即可开始。'
        : host
          ? '你是房主，可以调整规则、添加机器人，然后开始。'
          : joined
            ? '已入座。房主准备好后即可开始游戏。'
            : '房主负责开始游戏，朋友可以随时加入大厅。';
    $('host-note').textContent = host ? '你是房主' : '房主可在开局前修改';
    const cards = selectedCards();
    const [valid, reason] = rules._validate_play(cards);
    playBtn.disabled = !turn || unavailable || !valid;
    $('sort-btn').disabled = pending;
    passBtn.disabled =
      !turn || unavailable || !latestState?.last_played_cards.length || latestState.last_player_sid === mySid;
    clearBtn.disabled = !selected.size || pending;
    hintBtn.disabled = !turn || unavailable;
    playBtn.textContent = selected.size ? `出牌 · ${selected.size}` : '出牌';
    $('selected-count').textContent = `已选 ${selected.size} 张`;
    const note = $('action-note');
    note.classList.toggle('invalid', !!turn && !!cards.length && !valid);
    note.textContent =
      joined && !connected
        ? '连接已中断，恢复后可继续出牌'
        : pending
          ? '正在同步…'
          : cards.length
            ? turn && !valid
              ? reason
              : describe(rules._get_play_info(cards)) + (turn ? ' · 可以出牌' : ' · 已预选，等待轮到你')
            : !turn
              ? '等待其他玩家出牌 · 可以提前选牌'
              : passBtn.disabled
                ? '新一轮由你先出，不能过牌'
                : '选择更大的同型牌或炸弹，也可以过牌';
    modeUI(unavailable);
    specialControls(turn, unavailable, cards);
    $('rematch-btn').hidden = !host;
    $('rematch-btn').disabled = unavailable;
    document.querySelectorAll('.remove-bot').forEach((button) => {
      button.disabled = unavailable;
    });
  }
  const join = (create) => {
    const name = nameInput.value.trim();
    if (!name) {
      toast('先取一个昵称吧。');
      nameInput.focus();
      return;
    }
    if (cloud && !create && !/^[A-Fa-f0-9]{8}$/.test(roomInput.value.trim())) {
      toast('请输入 8 位房间码，或直接新建房间。', 'error');
      roomInput.focus();
      return;
    }
    joining = true;
    updateControls();
    socket.emit('join_game', {
      name,
      mode,
      ...(cloud ? { room: create ? '' : roomInput.value.trim().toUpperCase() } : {}),
    });
  };
  joinBtn.onclick = () => join(false);
  createBtn.onclick = () => join(true);
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !joined && !joining) join(cloud && !roomInput.value.trim());
  });
  roomInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !joined && !joining) join(false);
  });
  startBtn.onclick = () => socket.emit('start_game');
  addBotBtn.onclick = () => socket.emit('add_bot');
  deckSelect.onchange = presetSelect.onchange = () => {
    settingsDirty = true;
    submittedSettings = null;
    updateControls();
  };
  applyBtn.onclick = () => {
    submittedSettings = { num_decks: Number(deckSelect.value), preset: presetSelect.value };
    socket.emit('update_room_settings', submittedSettings);
  };
  playBtn.onclick = () => {
    if (!playBtn.disabled)
      socket.emit('play_cards', {
        cards: selectedCards(),
        ...(declared && mode !== 'pdk' ? { key: declared } : {}),
      });
  };
  passBtn.onclick = () => {
    if (!passBtn.disabled) socket.emit('pass_turn');
  };
  hintBtn.onclick = () => {
    if (!hintBtn.disabled) socket.emit('request_hint');
  };
  function clearSelection() {
    selected.clear();
    syncSelection();
  }
  clearBtn.onclick = clearSelection;
  $('sort-btn').onclick = () => {
    const cards = selectedCards();
    grouped = !grouped;
    $('sort-btn').textContent = grouped ? '按点数排' : '按组排列';
    currentHand = sortCards(currentHand);
    renderCards(handEl, currentHand, true);
    handEl.scrollLeft = 0;
    updateHandLayout();
    selectCards(cards);
  };
  $('selection-preview').onclick = (event) => {
    if (!pending && event.target.matches('button')) {
      selected.delete(Number(event.target.dataset.index));
      syncSelection();
    }
  };
  handEl.addEventListener('click', (event) => {
    const button = event.target.closest('button.card');
    if (!button || pending || latestState?.round?.phase === 'bid') return;
    const index = Number(button.dataset.handIndex);
    if (selected.has(index)) selected.delete(index);
    else {
      if (latestState?.round?.exchange) selected.clear();
      selected.add(index);
    }
    syncSelection();
  });
  document.addEventListener('keydown', (event) => {
    if (
      event.key === 'Escape' &&
      !dialog.open &&
      !['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)
    )
      clearSelection();
  });
  function syncSelection() {
    const preview = $('selection-preview');
    preview.hidden = !selected.size;
    preview.replaceChildren();
    for (const index of [...selected].sort((a, b) => a - b)) {
      const chip = document.createElement('button');
      chip.textContent = currentHand[index];
      chip.dataset.index = String(index);
      chip.setAttribute('aria-label', '取消选择 ' + chip.textContent);
      chip.classList.toggle('red', /[♥♦]|大王/.test(chip.textContent));
      preview.append(chip);
    }
    for (const button of handEl.querySelectorAll('.card')) {
      const active = selected.has(Number(button.dataset.handIndex));
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    }
    updateControls();
  }
  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('邀请链接已复制，发给朋友就能加入。');
    } catch {
      toast('请复制大厅中显示的邀请链接。');
    }
  }
  const leave = () => {
    if (latestState?.game_started && !confirm('离开会结束当前局，所有玩家返回大厅。确定离开？')) return;
    socket.emit('leave_room');
  };
  $('copy-link-btn').onclick = $('game-copy-btn').onclick = copyInvite;
  $('leave-room-btn').onclick = $('game-leave-btn').onclick = leave;
  $('result-close-btn').onclick = () => dialog.close();
  $('rematch-btn').onclick = () => {
    dialog.close();
    socket.emit('start_game');
  };
  if (cloud) {
    $('cloud-room-controls').hidden = createBtn.hidden = false;
    roomInput.value = new URL(location.href).searchParams.get('room') || '';
    joinBtn.textContent = '加入房间';
    $('connection-status').hidden = false;
    socket.on('connection_status', (data) => {
      connected = data.connected === true;
      $('connection-status').textContent = data.message;
      $('connection-status').dataset.offline = String(!connected);
      updateControls();
    });
    socket.on('action_pending', (data) => {
      pending = data.pending;
      updateControls();
    });
    socket.on('room_ready', (data) => {
      roomInput.value = data.room;
      $('room-code').textContent = $('header-room-code').textContent = data.room;
      $('header-room').hidden = false;
      $('room-url').textContent = location.href;
      $('copy-link-btn').hidden = $('leave-room-btn').hidden = false;
      $('entry-note').textContent = '房间已创建，邀请朋友或添加机器人即可开局。';
    });
    socket.on('session_expired', (data) => {
      joined = joining = pending = connected = settingsDirty = false;
      latestState = submittedSettings = null;
      mySid = null;
      roomInput.disabled = false;
      currentHand = [];
      selected.clear();
      if (dialog.open) dialog.close();
      $('entry-title').textContent = '创建 / 加入房间';
      $('entry-note').textContent = '输入昵称，重新加入房间或新建一局。';
      $('room-code').textContent = '— — — —';
      $('header-room').hidden =
        $('copy-link-btn').hidden =
        $('leave-room-btn').hidden =
        $('last-result').hidden =
          true;
      $('room-url').textContent = '新建房间后，将邀请链接发给朋友。';
      renderLobby({ players: [], host_sid: null });
      setGameView(false);
      updateControls();
      toast(data.message, 'error');
    });
  } else {
    socket.on('disconnect', () => {
      joined = joining = connected = settingsDirty = false;
      submittedSettings = null;
      latestState = null;
      currentHand = [];
      selected.clear();
      if (dialog.open) dialog.close();
      setGameView(false);
      renderLobby({ players: [] });
      updateControls();
      toast('连接中断，请在恢复后重新入座。', 'error');
    });
    socket.on('connect', () => {
      connected = true;
      updateControls();
    });
    $('entry-title').textContent = '加入局域网牌桌';
    const share = new URL(location.href);
    if (['localhost', '127.0.0.1'].includes(share.hostname) && document.body.dataset.lanIp)
      share.hostname = document.body.dataset.lanIp;
    $('room-url').textContent = share.href;
    $('room-qr').src = '/invite.svg';
    $('room-qr').hidden = false;
    $('room-code').textContent = '局域网';
    $('share-panel').querySelector('h3').textContent = '同一网络，打开同一个地址';
  }
  hintBtn.hidden = false;
  socket.on('hint', (data) => {
    declared = data.key || '';
    selectCards(data.cards || []);
    const first = handEl.querySelector('.selected');
    if (first)
      handEl.scrollTo({
        left: Math.max(0, first.offsetLeft - (handEl.clientWidth - first.offsetWidth) / 2),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    toast(data.message);
  });
  socket.on('error', (data) => {
    joining = false;
    updateControls();
    toast(data.message, 'error');
  });
  socket.on('game_update', (state) => {
    const previous = latestState;
    latestState = state;
    mySid = state.my_sid;
    mode = state.room_settings?.mode || 'pdk';
    if (!state.winner_name && !state.round?.winner) $('last-result').hidden = true;
    if (previous?.round?.phase !== state.round?.phase || previous?.round?.deal !== state.round?.deal) {
      currentHand = [];
      selected.clear();
      declared = '';
    }
    document.querySelector('.brand-name').textContent = gameNames[mode];
    joined = state.players.some((player) => player.sid === mySid);
    joining = false;
    if (joined) {
      nameInput.value = state.players.find((player) => player.sid === mySid).name;
      $('entry-title').textContent = '已加入房间';
    }
    if (state.room_settings) {
      if (
        !isHost() ||
        state.game_started ||
        (submittedSettings &&
          submittedSettings.num_decks === state.room_settings.num_decks &&
          submittedSettings.preset === presetFor(state.room_settings))
      ) {
        settingsDirty = false;
        submittedSettings = null;
      }
      if (!settingsDirty) {
        deckSelect.value = String(state.room_settings.num_decks || 1);
        presetSelect.value = presetFor(state.room_settings);
      }
    }
    setGameView(state.game_started);
    if (state.game_started) {
      if (dialog.open) dialog.close();
      renderGame(state);
    } else {
      currentHand = [];
      selected.clear();
      renderLobby(state);
    }
    updateControls();
  });
  socket.on('game_over', (data) => {
    const r = latestState.round;
    $('results').replaceChildren();
    if (r) {
      const ids = latestState.player_order;
      for (const [index, s] of (mode === 'gd' ? r.out : ids).entries()) {
        const line = document.createElement('p');
        const n = ids.indexOf(s);
        const double = mode === 'gd' && ids.indexOf(r.out[0]) % 2 === ids.indexOf(r.out[1]) % 2;
        line.textContent =
          mode === 'gd'
            ? (double && index >= 2 ? '双下' : ['头游', '二游', '三游', '末游'][index]) +
              ' · ' +
              role(s) +
              ' · ' +
              seatName(s)
            : role(s) +
              ' · ' +
              seatName(s) +
              '　' +
              (r.change[n] > 0 ? '+' : '') +
              r.change[n] +
              '　累计 ' +
              r.scores[n];
        $('results').append(line);
      }
    }
    $('rematch-btn').textContent = r?.champion ? '新比赛' : mode === 'gd' ? '继续下一局' : '再来一局';
    $('winner-message').textContent = r?.summary || `${data.winner_name} 率先出完手牌，赢得本局！`;
    $('last-result').textContent = r?.summary || `上一局 · ${data.winner_name} 获胜。准备好，再来一局。`;
    $('last-result').hidden = false;
    setGameView(false);
    updateControls();
    if (!dialog.open) dialog.showModal();
  });
  function setGameView(active) {
    document.body.classList.toggle('in-game', !!active);
    $('lobby-view').style.display = active ? 'none' : 'block';
    $('game-view').style.display = active ? 'flex' : 'none';
    $('game-copy-btn').hidden = $('game-leave-btn').hidden = !cloud || !active;
  }
  function avatar(player, self = false) {
    const el = document.createElement('span');
    el.className = 'avatar' + (player.is_bot ? ' bot-avatar' : self ? ' self-avatar' : '');
    el.textContent = player.is_bot ? '机' : initial(player.name);
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
  function renderLobby(state) {
    const list = $('lobby-players');
    list.replaceChildren();
    $('player-count').textContent = `${state.players.length} 人`;
    for (const player of state.players) {
      const li = document.createElement('li');
      li.append(avatar(player, player.sid === mySid));
      const info = document.createElement('div');
      info.className = 'seat-info';
      const name = document.createElement('span');
      name.className = 'seat-name';
      name.textContent = player.name;
      name.title = player.name;
      const role = document.createElement('span');
      role.className = 'seat-role';
      role.textContent =
        [
          mode === 'gd'
            ? state.player_order.indexOf(player.sid) +
              1 +
              ' 座 · ' +
              (state.player_order.indexOf(player.sid) % 2 ? '蓝队' : '金队')
            : '',
          player.sid === state.host_sid ? '房主' : '',
          player.sid === mySid ? '你' : '',
          player.is_bot ? '策略机器人' : '',
        ]
          .filter(Boolean)
          .join(' · ') || '牌友';
      info.append(name, role);
      li.append(info);
      if (isHost() && player.is_bot) {
        const remove = document.createElement('button');
        remove.className = 'remove-bot';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `移除 ${player.name}`);
        remove.onclick = () => socket.emit('remove_bot', { sid: player.sid });
        li.append(remove);
      }
      list.append(li);
    }
    if (state.players.length < seatsFor(mode)) {
      const li = document.createElement('li');
      li.className = 'empty-seat';
      const icon = document.createElement('span');
      icon.className = 'avatar empty-avatar';
      icon.textContent = '＋';
      icon.setAttribute('aria-hidden', 'true');
      const note = document.createElement('span');
      note.textContent = joined ? '等待玩家加入…' : '等你入座';
      li.append(icon, note);
      list.append(li);
    }
    if (state.message && joined) $('entry-note').textContent = state.message;
  }
  function renderGame(state) {
    rules.update_room_settings(state.room_settings);
    rules.current_turn_sid = state.current_turn_sid;
    rules.last_player_sid = state.last_player_sid;
    rules.last_played_cards = state.last_played_cards;
    const hand = sortCards(state.my_hand);
    if (JSON.stringify(hand) !== JSON.stringify(currentHand)) {
      currentHand = hand;
      selected.clear();
      renderCards(handEl, currentHand, true);
      syncSelection();
    }
    const me = state.players.find((player) => player.sid === mySid);
    $('my-name').textContent = me ? `${me.name}的手牌` : '我的手牌';
    $('hand-count').textContent = `${currentHand.length} 张`;
    const last = state.players.find((player) => player.sid === state.last_player_sid);
    $('last-play-info').textContent = state.last_played_cards.length
      ? `${last?.name || '上家'} · ${state.round?.last?.label || describe(rules._get_play_info(state.last_played_cards))} · ${state.last_played_cards.length} 张`
      : myTurn()
        ? '由你先出牌'
        : '等待出牌';
    renderCards($('last-played-cards'), state.last_played_cards);
    $('table-empty').hidden = !!state.last_played_cards.length;
    $('table-empty').textContent = '♠ ♥ ♦ ♣';
    $('table-empty').classList.toggle('phase-message', !!state.round && state.round.phase !== 'play');
    roundUI(state);
    const opponents = $('opponents-area'),
      opponentsScroll = opponents.scrollLeft;
    opponents.replaceChildren();
    for (const sid of state.player_order) {
      if (sid === mySid) continue;
      const player = state.players.find((item) => item.sid === sid);
      if (!player) continue;
      const el = document.createElement('article');
      el.className =
        'opponent' +
        (sid === state.current_turn_sid ? ' active-turn' : '') +
        (player.card_count <= 2 ? ' urgent' : '');
      const head = document.createElement('div');
      head.className = 'opponent-head';
      head.append(avatar(player));
      const info = document.createElement('div'),
        name = document.createElement('h3'),
        count = document.createElement('p'),
        number = document.createElement('strong');
      name.textContent = player.name;
      name.title = player.name;
      number.textContent = String(player.card_count);
      count.append(
        '剩 ',
        number,
        ` 张${sid === state.current_turn_sid ? ' · 出牌中' : player.card_count <= 2 ? ' · 即将出完' : ''}`,
      );
      info.append(name, count);
      head.append(info);
      el.append(head);
      if (state.round) {
        const tag = document.createElement('span');
        tag.className = 'role-tag';
        tag.textContent = role(sid);
        info.prepend(tag);
        if (state.round.phase === 'bid') {
          const bid = state.round.bids.find((b) => b.sid === sid);
          if (bid) count.textContent = bid.bid ? '叫 ' + bid.bid + ' 分' : '不叫';
          else if (sid === state.current_turn_sid) count.textContent = '叫分中';
        }
        if (state.round.exchange && sid === state.current_turn_sid)
          count.textContent = state.round.phase === 'tribute' ? '进贡中' : '还贡中';
        if (!player.card_count)
          count.textContent = ['头游', '二游', '三游'][state.round.out.indexOf(sid)] || '已出完';
      }
      const backs = document.createElement('div');
      backs.className = 'card-backs';
      backs.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < Math.min(player.card_count, 7); i++) {
        const back = document.createElement('span');
        back.className = 'card-back';
        backs.append(back);
      }
      el.append(backs);
      opponents.append(el);
    }
    opponents.scrollLeft = opponentsScroll;
    const current = state.players.find((player) => player.sid === state.current_turn_sid);
    $('game-message').textContent = state.message || '游戏开始！';
    $('turn-hint').textContent = myTurn()
      ? '轮到你了，选好手牌后出牌。'
      : `等待 ${current?.name || '其他玩家'} 出牌`;
    if (state.round) {
      const phase = { bid: '叫分', tribute: '进贡', return: '还贡', play: '出牌' }[state.round.phase];
      $('turn-hint').textContent = myTurn() ? '轮到你' + phase : '等待 ' + current.name + ' ' + phase;
    }
    $('my-area').classList.toggle('active-turn', !!myTurn());
    updateHandLayout();
  }
  function renderCards(container, cards, interactive = false) {
    container.replaceChildren();
    cards.forEach((card, index) => {
      const joker = card === '小王' || card === '大王';
      const red = card === '大王' || ['♥', '♦'].includes(card[0]);
      const el = document.createElement(interactive ? 'button' : 'div');
      el.className = 'card' + (red ? ' red' : '') + (joker ? ' joker' : '');
      if (mode === 'gd' && latestState?.round) {
        el.classList.toggle('level-card', cardRank(card) === latestState.round.level);
        el.classList.toggle('wild', card === wildCard(latestState.round.level));
      }
      const rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = joker ? card : card.slice(1);
      const suit = document.createElement('span');
      suit.className = 'suit';
      suit.textContent = joker ? '' : card[0];
      const center = document.createElement('span');
      center.className = 'center-suit';
      center.textContent = joker ? '♛' : card[0];
      el.append(rank, suit, center);
      el.setAttribute('aria-label', card);
      if (interactive) {
        el.type = 'button';
        el.dataset.handIndex = String(index);
        el.setAttribute('aria-pressed', 'false');
      }
      container.append(el);
    });
  }
  function updateHandLayout() {
    if (!currentHand.length) return;
    const narrow = window.innerWidth <= 760,
      cardWidth = narrow ? 60 : 70,
      minStep = narrow ? 28 : 30;
    const available = handEl.clientWidth - (narrow ? 14 : 24);
    const step = Math.max(
      minStep,
      Math.min(cardWidth + 5, (available - cardWidth) / Math.max(1, currentHand.length - 1)),
    );
    handEl.style.setProperty('--card-step', step + 'px');
    handEl.classList.toggle('is-scroll-layout', cardWidth + step * (currentHand.length - 1) > available + 1);
  }
  window.addEventListener('resize', updateHandLayout);
  if ('ResizeObserver' in window) new ResizeObserver(updateHandLayout).observe(handEl);
  updateControls();
});
