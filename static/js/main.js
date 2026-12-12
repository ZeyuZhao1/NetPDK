import {
  seatsFor,
  gameNames,
  exchangeOptions,
  declarations,
  cardRank,
  strength,
  wildCard,
  rankText,
} from './variants.js?v=6';
import { Game, CARD_VALUES } from './rules.js?v=6';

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
    restoring = false,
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
  const guide = $('table-guide');
  const modeSelect = $('room-mode');
  const invited = cloud && /^[a-f0-9]{8}$/i.test(new URL(location.href).searchParams.get('room') || '');
  let history = [],
    advice = '';
  const restoreSettings = () => {
    settingsDirty = false;
    submittedSettings = null;
    const saved = latestState?.room_settings;
    deckSelect.value = String(saved?.num_decks || 1);
    presetSelect.value = saved ? presetFor(saved) : 'full';
  };
  function modeUI(unavailable) {
    const special = mode !== 'pdk',
      host = isHost(),
      slots = seatsFor(mode),
      missing = slots - (latestState?.players.length || 0);
    const locked = !!(unavailable || joining || restoring || latestState?.game_started);
    $('entry').hidden = joined;
    $('room').hidden = !joined;
    $('room-title').textContent = gameNames[mode] + '房间';
    $('mode-caption').textContent = {
      pdk: '自由对战 · 可调牌副数',
      ddz: '经典叫分 · 地主对农民',
      gd: '双副升级 · 对家配合',
    }[mode];
    for (const button of modeButtons) {
      button.disabled = locked;
      button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
    }
    modeSelect.disabled = !host || locked;
    modeSelect.value = mode;
    for (const option of modeSelect.options) {
      option.disabled = (latestState?.players.length || 0) > seatsFor(option.value);
    }
    $('quick-btn').disabled = locked;
    if (cloud) joinBtn.textContent = restoring ? '恢复中' : '加入';
    document.querySelector('.settings-fields').hidden = special;
    $('save-area').hidden = !host || special || !settingsDirty;
    $('undo-settings').disabled = locked;
    $('variant-settings').hidden = !special;
    $('mode-title').textContent = mode === 'gd' ? '双副掼蛋 · 四人对家' : '经典斗地主 · 三人叫分';
    $('mode-note').textContent =
      mode === 'gd'
        ? '1、3 座为金队，2、4 座为蓝队。红心级牌可配牌。'
        : '每人 17 张牌，3 张底牌。叫分最高者当地主，两名农民合作。';
    addBotBtn.hidden = !host || missing <= 0;
    $('fill-bots').hidden = !host || !special || missing <= 1;
    $('fill-bots').disabled = locked;
    $('fill-bots').textContent = '补齐 ' + missing + ' 人';
    $('reset-match').hidden = !host || !latestState?.round || !special;
    $('reset-match').disabled = locked;
    $('capacity').textContent = special ? slots + ' 人开局' : '2–12 人';
    if (special) {
      startBtn.disabled ||= missing !== 0;
      if (host)
        startBtn.textContent =
          missing > 0
            ? '还差 ' + missing + ' 人'
            : latestState?.round && !latestState.round.champion
              ? '继续下一局'
              : '开始' + gameNames[mode];
      $('start-note').textContent = !host
        ? '已入座，等待房主开始游戏。'
        : missing > 0
          ? '邀请朋友入座，或用机器人补齐空位。'
          : latestState?.round
            ? '更换玩法或玩家将重置比赛进度。'
            : '玩家已到齐，可以开始游戏。';
    }
  }
  for (const button of modeButtons)
    button.onclick = () => {
      if (joined) return;
      mode = button.dataset.mode;
      updateControls();
    };
  modeSelect.onchange = () => {
    const pick = modeSelect.value;
    modeSelect.value = mode;
    if (pick === mode) return;
    if (
      (settingsDirty || latestState.round) &&
      !window.confirm('切换玩法将清除未保存的设置和比赛进度，确定继续？')
    )
      return;
    restoreSettings();
    socket.emit('update_room_settings', { mode: pick, num_decks: 1, preset: 'full' });
  };
  $('undo-settings').onclick = () => {
    restoreSettings();
    updateControls();
  };
  $('fill-bots').onclick = () => socket.emit('fill_bots');
  $('reset-match').onclick = () => {
    if (window.confirm('重置等级和积分，重新开始比赛？')) socket.emit('reset_match');
  };
  function openGuide() {
    const playing = !!latestState?.game_started;
    $('history').hidden = !playing;
    $('in-game-share').hidden = !playing || !cloud;
    $('game-link').hidden = true;
    $('game-copy-btn').textContent = '复制邀请链接';
    $('guide-title').textContent = gameNames[mode] + (playing ? ' · 牌局记录' : '玩法规则');
    $('round-rules').classList.toggle('standalone', !playing);
    for (const detail of guide.querySelectorAll('details')) {
      detail.hidden = detail.id !== mode + '-rules';
      detail.open = !playing && !detail.hidden;
    }
    guide.showModal();
    guide.scrollTop = 0;
  }
  document.querySelectorAll('.rules-btn, #guide-btn').forEach((btn) => (btn.onclick = openGuide));
  $('guide-close').onclick = () => guide.close();
  guide.onclick = (event) => {
    const rect = guide.getBoundingClientRect();
    if (
      event.target === guide &&
      (event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom)
    )
      guide.close();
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
    hintBtn.textContent = bidding ? '建议' : '提示';
    passBtn.hidden = exchange;
    if (!r || !latestState.game_started) return;
    const allowed = exchange ? new Set(exchangeOptions(currentHand, r)) : null;
    if (bidding || exchange || handEl.dataset.restricted) {
      for (const card of handEl.children) {
        const eligible = !!turn && !!allowed?.has(currentHand[card.dataset.handIndex]);
        card.disabled = bidding || (exchange && !eligible);
        card.classList.toggle('eligible', eligible);
      }
      handEl.dataset.restricted = bidding || exchange ? '1' : '';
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
      valid = cards.length === 1 && allowed.has(cards[0]);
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
    if (r) history = r.log;
    else if (state.message && state.message !== history.at(-1))
      history = [...history.slice(-7), state.message];
    $('recent-actions').replaceChildren(
      ...history
        .slice()
        .reverse()
        .map((text) => {
          const item = document.createElement('li');
          item.textContent = text;
          return item;
        }),
    );
    if (!r) return;
    $('round-role').textContent = '第 ' + r.deal + ' 局 · ' + role(mySid);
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
    joinBtn.disabled = createBtn.disabled = joined || joining || pending || restoring;
    nameInput.disabled = joined || joining || restoring;
    if (cloud) roomInput.disabled = joined || joining || restoring || !!latestState?.room;
    deckSelect.disabled = presetSelect.disabled = !host || active || unavailable;
    applyBtn.disabled = !host || active || unavailable;
    $('guide-btn').hidden = !active;
    $('header-room').hidden = !joined || !cloud || !active;
    const retrying = !connected && (joined || restoring || window.navigator.onLine === false);
    const status = $('connection-status');
    status.hidden = active && connected;
    status.dataset.offline = String(retrying);
    status.textContent = restoring
      ? '恢复中'
      : retrying
        ? '连接中断'
        : !cloud
          ? '局域网'
          : joining
            ? '连接中'
            : joined
              ? '在线'
              : '大厅';
    document.querySelector('.brand-name').textContent = active ? gameNames[mode] : '';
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
            ? '等待牌友入座'
            : '开始游戏';
    $('start-note').textContent =
      host && settingsDirty
        ? '房间规则尚未保存，应用设置后即可开始。'
        : host
          ? latestState.players.length > 1
            ? '已满足开局人数，还可以继续邀请牌友。'
            : '邀请朋友，或添加机器人即可开局。'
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
    $('selected-count').textContent = selected.size ? `已选 ${selected.size} 张` : '';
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
    if (!active) modeUI(unavailable);
    specialControls(turn, unavailable, cards);
    if (!unavailable && turn && advice) note.textContent = advice;
    $('rematch-btn').hidden = !host;
    $('rematch-btn').disabled = unavailable;
    document.querySelectorAll('.remove-bot').forEach((button) => {
      button.disabled = unavailable;
    });
  }
  try {
    nameInput.value = window.localStorage.getItem('netpdk:nickname') || '';
  } catch {}
  const join = (create, quick = false) => {
    if (joining || pending || joined || restoring) return;
    const name = nameInput.value.trim() || (quick ? '玩家' : '');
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
      ...(quick ? { quick } : {}),
      ...(cloud ? { room: create ? '' : roomInput.value.trim().toUpperCase() } : {}),
    });
  };
  joinBtn.onclick = () => join(false);
  createBtn.onclick = () => join(true);
  $('quick-btn').onclick = () => join(true, true);
  roomInput.oninput = () => {
    roomInput.value = roomInput.value.toUpperCase();
  };
  roomInput.onpaste = (event) => {
    const pasted = event.clipboardData?.getData('text')?.trim();
    const code = pasted?.match(/(?:^|[?&]room=)([0-9a-f]{8})(?:[&#]|$)/i);
    if (code) {
      event.preventDefault();
      roomInput.value = code[1].toUpperCase();
    }
  };
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !joined && !joining)
      join(cloud && !invited && !roomInput.value.trim());
  });
  roomInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !joined && !joining) join(false);
  });
  startBtn.onclick = () => socket.emit('start_game');
  addBotBtn.onclick = () => socket.emit('add_bot');
  deckSelect.onchange = presetSelect.onchange = () => {
    settingsDirty =
      Number(deckSelect.value) !== latestState.room_settings.num_decks ||
      presetSelect.value !== presetFor(latestState.room_settings);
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
    handEl.scrollTop = 0;
    updateHandLayout();
    selectCards(cards);
  };
  $('selection-preview').onclick = (event) => {
    if (!pending && event.target.matches('button')) {
      selected.delete(Number(event.target.dataset.index));
      syncSelection();
    }
  };
  // A horizontal drag selects (or deselects) the complete range. Rebuild
  // from the initial selection on each move so dragging back undoes overshoot.
  let drag = null,
    ignoreClick = false;
  handEl.addEventListener('pointerdown', (event) => {
    ignoreClick = false;
    const card = event.target.closest('button.card');
    if (
      !card ||
      card.disabled ||
      event.button !== 0 ||
      !event.isPrimary ||
      pending ||
      latestState?.round?.exchange
    )
      return;
    drag = {
      pointer: event.pointerId,
      start: Number(card.dataset.handIndex),
      x: event.clientX,
      y: event.clientY,
      before: new Set(selected),
    };
  });
  handEl.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointer !== event.pointerId || pending) return;
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest('#my-hand button.card');
    if (!card) return;
    const end = Number(card.dataset.handIndex);
    if (!drag.active) {
      const dx = Math.abs(event.clientX - drag.x);
      if (end === drag.start || dx < 7 || dx < Math.abs(event.clientY - drag.y)) return;
      handEl.setPointerCapture(event.pointerId);
      drag.active = true;
    }
    if (end === drag.end) return;
    drag.end = end;
    selected = new Set(drag.before);
    for (let n = Math.min(drag.start, end); n <= Math.max(drag.start, end); n++) {
      if (drag.before.has(drag.start)) selected.delete(n);
      else selected.add(n);
    }
    syncSelection();
  });
  window.addEventListener('pointerup', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    ignoreClick = !!drag.active;
    drag = null;
  });
  window.addEventListener('pointercancel', () => {
    if (drag?.active) {
      selected = drag.before;
      syncSelection();
    }
    drag = null;
  });
  handEl.addEventListener('click', (event) => {
    if (event.detail && ignoreClick) return;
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
      !guide.open &&
      !['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)
    )
      clearSelection();
  });
  function syncSelection() {
    advice = '';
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
  async function copyInvite(codeOnly = false) {
    const value = codeOnly ? $('room-code').textContent : location.href;
    try {
      await navigator.clipboard.writeText(value);
      if (guide.open) $('game-copy-btn').textContent = '已复制邀请链接';
      else toast(codeOnly ? '房间码已复制' : '邀请链接已复制，发给朋友就能加入。');
    } catch {
      if (guide.open) {
        $('game-link').textContent = value;
        $('game-link').hidden = false;
      } else if (latestState?.game_started) toast('房间码 ' + $('room-code').textContent);
      else {
        $('manual-share').hidden = false;
        toast('请长按房间码或链接复制');
      }
    }
  }
  const leave = () => {
    if (latestState?.game_started && !window.confirm('离开会结束当前局，所有玩家返回房间。确定离开？'))
      return;
    if (
      !latestState?.game_started &&
      latestState?.round &&
      !window.confirm('离开会重置本场进度，确定退出房间？')
    )
      return;
    if (cloud) socket.emit('leave_room');
    else location.reload();
  };
  $('copy-code').onclick = $('header-room').onclick = () => copyInvite(true);
  $('copy-link-btn').onclick = $('game-copy-btn').onclick = () => copyInvite();
  $('leave-room-btn').onclick = $('game-leave-btn').onclick = leave;
  $('result-close-btn').onclick = () => dialog.close();
  $('rematch-btn').onclick = () => {
    dialog.close();
    socket.emit('start_game');
  };
  if (cloud) {
    $('cloud-room-controls').hidden = false;
    $('create-actions').hidden = $('join-divider').hidden = invited;
    $('back-home').hidden = !invited;
    if (invited) {
      $('entry').classList.add('invited');
      $('modes').hidden = document.querySelector('.choice-note').hidden = true;
      $('invite-label').textContent = '朋友的房间码';
      document.querySelector('.lobby-intro h1').textContent = '好友邀约';
    }
    roomInput.value = new URL(location.href).searchParams.get('room') || '';
    joinBtn.textContent = '加入';
    $('connection-status').hidden = false;
    socket.on('connection_status', (data) => {
      connected = data.connected === true;
      restoring = !!data.restoring;
      $('connection-status').title = data.message;
      updateControls();
    });
    socket.on('action_pending', (data) => {
      pending = data.pending;
      updateControls();
    });
    socket.on('room_ready', (data) => {
      roomInput.value = data.room;
      $('room-code').textContent = $('header-room-code').textContent = data.room;
      $('room-url').textContent = location.href;
      $('copy-link-btn').hidden = $('leave-room-btn').hidden = false;
    });
    socket.on('session_expired', (data) => {
      joined = joining = restoring = pending = connected = settingsDirty = false;
      latestState = submittedSettings = null;
      mySid = null;
      roomInput.disabled = false;
      currentHand = [];
      selected.clear();
      if (dialog.open) dialog.close();
      $('entry-title').textContent = '创建 / 加入房间';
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
    $('entry-title').textContent = joinBtn.textContent = '加入局域网牌桌';
    $('join-divider').hidden = true;
    $('manual-share').hidden = $('leave-room-btn').hidden = false;
    $('copy-code').disabled = true;
    $('connection-status').textContent = '局域网';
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
        top: Math.max(0, first.offsetTop - (handEl.clientHeight - first.offsetHeight) / 2),
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    if (data.bid !== undefined)
      for (const b of bidButtons) b.classList.toggle('suggested', Number(b.dataset.bid) === data.bid);
    if (!data.cards?.length) advice = data.message;
    updateControls();
  });
  socket.on('error', (data) => {
    joining = false;
    updateControls();
    toast(data.message, 'error');
  });
  socket.on('game_update', (state) => {
    advice = '';
    const previous = latestState;
    if (!previous?.game_started && state.game_started) history = [];
    for (const b of bidButtons) b.classList.remove('suggested');
    latestState = state;
    mySid = state.my_sid;
    mode = state.room_settings?.mode || 'pdk';
    if (!state.winner_name && !state.round?.winner) $('last-result').hidden = true;
    if (previous?.round?.phase !== state.round?.phase || previous?.round?.deal !== state.round?.deal) {
      currentHand = [];
      selected.clear();
      declared = '';
    }
    joined = state.players.some((player) => player.sid === mySid);
    joining = false;
    if (joined) {
      restoring = false;
      nameInput.value = state.players.find((player) => player.sid === mySid).name;
      if (!previous && nameInput.value !== '玩家') {
        try {
          window.localStorage.setItem('netpdk:nickname', nameInput.value);
        } catch {}
      }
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
      if (previous?.game_started && state.message?.includes('离开')) toast('有玩家离开，已返回房间。');
    }
    updateControls();
  });
  socket.on('game_over', (data) => {
    const r = latestState.round;
    const ids = latestState.player_order;
    const won =
      mode === 'gd'
        ? ids.indexOf(mySid) % 2 === ids.indexOf(r.out[0]) % 2
        : mode === 'ddz'
          ? r.change[ids.indexOf(mySid)] > 0
          : latestState.players.find((p) => p.sid === mySid)?.card_count === 0;
    $('result-title').textContent = won ? (r?.champion ? '整场获胜' : '本局获胜') : '本局结束';
    $('result-dialog').classList.toggle('won', won);
    const results = $('results');
    results.replaceChildren();
    function row(texts, className = '') {
      const line = document.createElement('div');
      line.className = className;
      for (const text of texts) {
        const col = document.createElement('span');
        col.textContent = text;
        line.append(col);
      }
      results.append(line);
    }
    row(
      mode === 'ddz'
        ? ['玩家', '身份', '本局', '累计']
        : mode === 'gd'
          ? ['玩家', '座次 · 队伍', '名次']
          : ['玩家', '剩余手牌'],
      'columns',
    );
    const order =
      mode === 'gd'
        ? r.out
        : mode === 'pdk'
          ? [...latestState.players].sort((a, b) => a.card_count - b.card_count).map((p) => p.sid)
          : ids;
    for (const [i, s] of order.entries()) {
      const n = ids.indexOf(s),
        me = mySid === s;
      const parts = [seatName(s) + (me ? '（你）' : '')];
      if (mode === 'gd') {
        const double = ids.indexOf(order[0]) % 2 === ids.indexOf(order[1]) % 2;
        parts.push(role(s), double && i >= 2 ? '双下' : ['头游', '二游', '三游', '末游'][i]);
      } else if (mode === 'ddz')
        parts.push(role(s), (r.change[n] > 0 ? '+' : '') + r.change[n], String(r.scores[n]));
      else parts.push(latestState.players.find((p) => p.sid === s).card_count + ' 张');
      row(parts, me ? 'me' : '');
    }
    $('rematch-btn').textContent = r?.champion ? '新比赛' : mode === 'gd' ? '继续下一局' : '再来一局';
    $('winner-message').textContent = r?.summary || `${data.winner_name} 率先出完手牌，赢得本局！`;
    $('last-result').textContent = r?.summary || `上一局 · ${data.winner_name} 获胜。准备好，再来一局。`;
    $('last-result').hidden = false;
    setGameView(false);
    updateControls();
    if (guide.open) guide.close();
    if (!dialog.open) dialog.showModal();
  });
  function setGameView(active) {
    const screen = active ? 'game' : joined ? 'room' : 'entry';
    if (document.body.dataset.screen !== screen) {
      if (guide.open) guide.close();
      document.body.dataset.screen = screen;
      document.documentElement.scrollTop = 0;
      $('toast').hidden = true;
      if (active) handEl.scrollTop = 0;
    }
    document.body.classList.toggle('in-game', !!active);
    $('lobby-view').hidden = !!active;
    $('game-view').hidden = !active;
    $('game-leave-btn').hidden = !active;
    $('game-copy-btn').hidden = !cloud || !active;
  }
  function avatar(player, self = false) {
    const el = document.createElement('span');
    el.className = 'avatar' + (player.is_bot ? ' bot-avatar' : self ? ' self-avatar' : '');
    if (player.is_bot) el.append(addBotBtn.querySelector('svg').cloneNode(true));
    else el.textContent = initial(player.name);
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
      if (player.sid === state.host_sid) {
        const badge = document.createElement('small');
        badge.className = 'host-badge';
        badge.textContent = '房主';
        li.append(badge);
      }
      const info = document.createElement('div');
      info.className = 'seat-info';
      const name = document.createElement('span');
      name.className = 'seat-name';
      name.textContent = player.name + (player.sid === mySid ? '（你）' : '');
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
          player.is_bot && mode !== 'gd' ? '机器人' : '',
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
        remove.onclick = () => {
          if (!latestState.round || window.confirm('移除机器人会重置本场进度，确定继续？'))
            socket.emit('remove_bot', { sid: player.sid });
        };
        li.append(remove);
      }
      list.append(li);
    }
    list.style.setProperty(
      '--seats',
      Math.min(4, state.players.length + (cloud && state.players.length < seatsFor(mode) ? 1 : 0)),
    );
    if (cloud && state.players.length < seatsFor(mode)) {
      const li = document.createElement('li');
      const invite = document.createElement('button');
      invite.className = 'invite-seat';
      invite.onclick = () => copyInvite();
      invite.innerHTML = '<span class="avatar empty-avatar" aria-hidden="true">＋</span>邀请朋友';
      li.append(invite);
      list.append(li);
    }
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
    $('my-name').textContent = me ? me.name : '我的手牌';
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
      count.append(number, ' 张');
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
      opponents.append(el);
    }
    opponents.scrollLeft = opponentsScroll;
    const acting = opponents.querySelector('.active-turn');
    if (
      acting &&
      (acting.offsetLeft < opponents.scrollLeft ||
        acting.offsetLeft + acting.offsetWidth > opponents.scrollLeft + opponents.clientWidth)
    )
      opponents.scrollLeft = acting.offsetLeft - (opponents.clientWidth - acting.offsetWidth) / 2;
    const current = state.players.find((player) => player.sid === state.current_turn_sid);
    $('game-message').textContent = state.message || '';
    $('game-message').hidden =
      !state.message || (state.last_played_cards.length > 0 && !state.message.includes('过牌'));
    $('turn-hint').textContent = myTurn() ? '轮到你出牌' : `等待 ${current?.name || '其他玩家'} 出牌`;
    if (state.round) {
      const phase = { bid: '叫分', tribute: '进贡', return: '还贡', play: '出牌' }[state.round.phase];
      $('turn-hint').textContent = myTurn() ? '轮到你' + phase : '等待 ' + current.name + ' ' + phase;
    }
    $('my-area').classList.toggle('active-turn', !!myTurn());
    updateHandLayout();
  }
  function renderCards(container, cards, interactive = false) {
    if (interactive) {
      drag = null;
      handEl.scrollTop = 0;
    }
    container.replaceChildren();
    cards.forEach((card, index) => {
      const joker = card === '小王' || card === '大王';
      const red = card === '大王' || ['♥', '♦'].includes(card[0]);
      const el = document.createElement(interactive ? 'button' : 'div');
      el.className = 'card' + (red ? ' red' : '') + (joker ? ' joker' : '');
      const level = mode === 'gd' && latestState?.round?.level;
      const promoted = level && cardRank(card) === level;
      const wild = promoted && card === wildCard(level);
      if (promoted) el.classList.add('level-card');
      if (wild) el.classList.add('wild');
      const rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = joker ? card : card.slice(1);
      const suit = document.createElement('span');
      suit.className = 'suit';
      suit.textContent = joker ? '' : card[0] + '\uFE0E';
      const center = document.createElement('span');
      center.className = 'center-suit';
      center.textContent = joker ? '♛' : card[0] + '\uFE0E';
      el.append(rank, suit, center);
      el.setAttribute('aria-label', card + (wild ? ' 配牌' : promoted ? ' 级牌' : ''));
      if (interactive) {
        el.type = 'button';
        el.dataset.handIndex = String(index);
        el.setAttribute('aria-pressed', 'false');
      }
      container.append(el);
    });
  }
  // Size by the actual container, including split-screen and landscape.
  // The exposed part of every overlapping card must fit a two-digit rank.
  function layoutCards(container, interactive) {
    const count = container.children.length,
      width = container.clientWidth - 10;
    if (!count || width <= 0) return;
    const compact = window.innerHeight <= 690,
      narrow = width < 600;
    const cardWidth = compact ? 48 : narrow ? 56 : 70;
    const height = Math.round(cardWidth * 1.42);
    const minStep = width < 345 ? 23 : narrow ? 24 : 30;
    const capacity = Math.max(1, 1 + Math.floor((width - cardWidth) / minStep));
    const rows = Math.ceil(count / capacity);
    const perRow = Math.ceil(count / rows);
    const pitch = Math.round(height * (compact ? 0.72 : 0.78));
    const top = interactive ? 15 : 6;
    container.style.setProperty('--card-width', cardWidth + 'px');
    container.style.setProperty('--card-height', height + 'px');
    container.style.height = top + height + (rows - 1) * pitch + 5 + 'px';
    [...container.children].forEach((card, index) => {
      const row = Math.floor(index / perRow),
        size = Math.min(perRow, count - row * perRow);
      const step = Math.min(cardWidth + 3, (width - cardWidth) / Math.max(1, size - 1));
      card.classList.toggle('overlap', row < rows - 1 || (index % perRow < size - 1 && step < cardWidth - 5));
      card.style.left = 5 + (width - cardWidth - step * (size - 1)) / 2 + (index % perRow) * step + 'px';
      card.style.top = top + row * pitch + 'px';
    });
  }
  function updateHandLayout() {
    layoutCards(handEl, true);
    layoutCards($('last-played-cards'), false);
  }
  window.addEventListener('resize', updateHandLayout);
  if ('ResizeObserver' in window) new ResizeObserver(updateHandLayout).observe(handEl);
  updateControls();
});
