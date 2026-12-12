"""Single-table LAN server. The cloud Worker is independent of this process."""
from functools import wraps
from io import BytesIO
import os
import secrets
import json
import subprocess
from pathlib import Path
import socket
from threading import RLock
import uuid

import segno
from flask import Flask, Response, render_template, request
from flask_socketio import SocketIO, emit

from game_logic import Game
from ai_logic import BotPlayer, NODE

app = Flask(__name__)
app.config['SECRET_KEY'] = os.environ.get('SECRET_KEY') or secrets.token_hex(32)
socketio = SocketIO(app, async_mode='threading', max_http_buffer_size=16384)
game = Game()
host_sid = None
lock = RLock()
revision = 0
presets = {
    'classic': (False, False, True, False),
    'full': (True, True, True, True),
    'strict': (False, False, False, True),
}


@app.route('/')
def index():
    return render_template('index.html', lan_ip=_get_lan_ip())


@app.route('/invite.svg')
def invite():
    # Generate locally so LAN addresses aren't sent to a third party.
    target = request.host_url
    if request.host.split(':')[0] in ('localhost', '127.0.0.1'):
        target = target.replace(request.host.split(':')[0], _get_lan_ip() or '127.0.0.1', 1)
    image = BytesIO()
    segno.make_qr(target).save(image, kind='svg', scale=4, light='white')
    return Response(image.getvalue(), mimetype='image/svg+xml')


def _get_lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(('8.8.8.8', 80))
            return s.getsockname()[0]
    except OSError:
        return None


def error(message):
    emit('error', {'message': message})



def capacity(mode=None):
    return {'ddz': 3, 'gd': 4}.get(mode or game.room_settings['mode'], 12)


def reset_match():
    game.round = None
    game.current_turn_sid = game.last_player_sid = None
    game.last_played_cards = []
    for player in game.players.values():
        player['hand'] = []


def team_action(sid, event, data):
    if event != 'start_game' and (not game.game_started or game.current_turn_sid != sid):
        return error('还没轮到你。')
    script = Path(__file__).resolve().parent / 'scripts' / 'lan-table.mjs'
    fields = ('players', 'player_order', 'game_started', 'current_turn_sid', 'last_player_sid',
              'last_played_cards', 'room_settings', 'round')
    payload = {'state': {k: getattr(game, k) for k in fields}, 'sid': sid, 'event': event, 'data': data}
    try:
        proc = subprocess.run([NODE, str(script)], input=json.dumps(payload), capture_output=True,
                              text=True, encoding='utf-8', timeout=4, check=True)
        result = json.loads(proc.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        app.logger.exception('Team game engine unavailable')
        message = '请确认服务端已安装 Node.js 24，重新开局。'
        if event == 'bot':
            game.game_started = False
            reset_match()
            return broadcast_game_state(message)
        return error(message)
    if 'error' in result:
        if event == 'bot':
            app.logger.error('Bot decision rejected: %s', result['error'])
            game.game_started = False
            reset_match()
            return broadcast_game_state('机器人异常，对局已重置。')
        return error(result['error'])
    if 'hint' in result:
        return emit('hint', result['hint'])
    for key in fields:
        setattr(game, key, result['state'][key])
    broadcast_game_state(result['message'], game.round.get('winner'))


def action(event, host_only=False):
    def register(handler):
        @socketio.on(event)
        @wraps(handler)
        def wrapped(data=None, *extra):
            with lock:
                if extra or (data is not None and not isinstance(data, dict)):
                    return error('无效的操作数据。')
                if host_only and request.sid != host_sid:
                    return error('只有房主可以操作。')
                if host_only and game.game_started:
                    return error('对局已经开始。')
                if game.room_settings['mode'] != 'pdk' and event in (
                        'start_game', 'request_hint', 'bid', 'play_cards', 'pass_turn'):
                    return team_action(request.sid, event, data or {})
                return handler(data or {})
        return wrapped
    return register


def broadcast_game_state(message='', winner=None):
    """Called under lock after a committed change, never on an idle connect."""
    global revision
    revision += 1
    for sid, player in game.players.items():
        if not player['is_bot']:
            state = game.get_game_state(sid)
            state.update(host_sid=host_sid, message=message)
            socketio.emit('game_update', state, to=sid)
            if winner:
                socketio.emit('game_over', {'winner_name': winner}, to=sid)
    sid = game.current_turn_sid
    if game.game_started and game.players[sid]['is_bot']:
        socketio.start_background_task(handle_bot_turn, sid, revision)


def handle_bot_turn(sid, expected):
    socketio.sleep(0.85)
    with lock:
        if revision != expected or not game.game_started or game.current_turn_sid != sid:
            return
        if game.room_settings['mode'] != 'pdk':
            return team_action(sid, 'bot', {})
        name = game.players[sid]['name']
        view = game.get_game_state(sid)
        try:
            move = BotPlayer(view['my_hand'], view, game).decide_move()
            if move != ['pass']:
                result, _ = game.play_turn(sid, move)
                if result:
                    broadcast_game_state(f"{name} 打出了 {' '.join(move)}", name if result == 'WIN' else None)
                    return
        except Exception:
            app.logger.exception('Bot decision failed')
        if game.pass_turn(sid)[0]:
            broadcast_game_state(f'{name} 过牌')
        else:
            # A lead must always advance, even if the strategy failed.
            card = view['my_hand'][0]
            result, _ = game.play_turn(sid, [card])
            broadcast_game_state(f'{name} 打出了 {card}', name if result == 'WIN' else None)


@socketio.on('disconnect')
def handle_disconnect(*_):
    global host_sid
    with lock:
        if request.sid not in game.players:
            return
        name = game.players[request.sid]['name']
        game.remove_player(request.sid)
        reset_match()
        host_sid = next((s for s in game.player_order if not game.players[s]['is_bot']), None)
        if not host_sid:
            for sid in game.player_order.copy():
                game.remove_player(sid)
        broadcast_game_state(f'{name} 已离开，返回大厅。')


@action('join_game')
def handle_join_game(data):
    global host_sid
    name = data.get('name')
    if not isinstance(name, str) or not name.strip():
        return error('请输入昵称。')
    name = name.strip()[:24]
    mode = data.get('mode', 'pdk') if host_sid is None else game.room_settings['mode']
    if mode not in ('pdk', 'ddz', 'gd') or (mode != 'pdk' and not NODE):
        return error('该玩法需要服务端安装 Node.js 24。')
    if len(game.players) >= capacity(mode) or not game.add_player(request.sid, name):
        return error('无法加入，请确认房间未满、游戏还未开始且没有重复加入。')
    if not host_sid:
        game.update_room_settings({'mode': mode, 'num_decks': 2 if mode == 'gd' else 1})
    host_sid = host_sid or request.sid
    reset_match()
    broadcast_game_state(f'{name} 加入了游戏！')


def insert_bot():
    names = {p['name'] for p in game.players.values()}
    number = 1
    while f'机器人 {number}' in names:
        number += 1
    return game.add_player('bot_' + uuid.uuid4().hex, f'机器人 {number}', True)


@action('bid')
def handle_bid(_):
    return error('当前不是叫分阶段。')


@action('reset_match', host_only=True)
def handle_reset(_):
    reset_match()
    broadcast_game_state('比赛进度已重置。')


@action('fill_bots', host_only=True)
def handle_fill(_):
    if capacity() == 12 or len(game.players) >= capacity():
        return error('当前无需补位。')
    for _ in range(capacity() - len(game.players)):
        insert_bot()
    reset_match()
    broadcast_game_state('已补齐机器人。')


@action('add_bot', host_only=True)
def handle_add_bot(_):
    if len(game.players) >= capacity() or not insert_bot():
        return error('房间已满。')
    reset_match()
    broadcast_game_state('机器人已加入。')


@action('remove_bot', host_only=True)
def handle_remove_bot(data):
    sid = data.get('sid')
    if not isinstance(sid, str) or not game.players.get(sid, {}).get('is_bot'):
        return error('只能移除机器人。')
    game.remove_player(sid)
    reset_match()
    broadcast_game_state('机器人已移出房间。')


@action('request_hint')
def handle_hint(_):
    sid = request.sid
    if not game.game_started or sid != game.current_turn_sid:
        return error('轮到你时才能获取提示。')
    view = game.get_game_state(sid)
    move = BotPlayer(view['my_hand'], view, game).decide_move()
    if move == ['pass']:
        emit('hint', {'cards': [], 'message': '建议过牌。'})
    else:
        emit('hint', {'cards': move, 'message': '已选中建议出牌，请确认。'})


@action('update_room_settings', host_only=True)
def handle_update_room_settings(data):
    mode = data.get('mode', 'pdk')
    if mode not in ('pdk', 'gd', 'ddz') or (mode != 'pdk' and not NODE):
        return error('该玩法需要服务端安装 Node.js 24。')
    if len(game.players) > capacity(mode):
        return error('请先移除多余的座位。')
    if mode != 'pdk':
        if game.room_settings['mode'] != mode:
            reset_match()
        game.update_room_settings({'mode': mode, 'num_decks': 2 if mode == 'gd' else 1})
        return broadcast_game_state('玩法已切换。')
    decks, preset = data.get('num_decks'), data.get('preset')
    if type(decks) is not int or not 1 <= decks <= 6 or not isinstance(preset, str) or preset not in presets:
        return error('无效的房间设置。')
    flags = ('include_jokers', 'allow_rocket', 'allow_airplane_wings', 'allow_four_with_two')
    if game.room_settings['mode'] != mode:
        reset_match()
    game.update_room_settings({'mode': mode, 'num_decks': decks, **dict(zip(flags, presets[preset]))})
    broadcast_game_state('房间设置已更新。')


@action('start_game', host_only=True)
def handle_start_game(_):
    if not game.start_game():
        return error('至少需要两名玩家。')
    broadcast_game_state('游戏开始！')


@action('play_cards')
def handle_play_cards(data):
    cards = data.get('cards')
    result, reason = game.play_turn(request.sid, cards)
    if not result:
        return error(reason)
    name = game.players[request.sid]['name']
    broadcast_game_state(f"{name} 打出了 {' '.join(cards)}", name if result == 'WIN' else None)


@action('pass_turn')
def handle_pass_turn(_):
    ok, reason = game.pass_turn(request.sid)
    if not ok:
        return error(reason)
    broadcast_game_state(f"{game.players[request.sid]['name']} 过牌")


if __name__ == '__main__':
    socketio.run(app, host='0.0.0.0', port=5000, debug=False, allow_unsafe_werkzeug=True)
