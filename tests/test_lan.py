import unittest
from unittest.mock import patch

import app
from ai_logic import BotPlayer
from game_logic import Game


class LanTests(unittest.TestCase):
    def setUp(self):
        app.game = Game()
        app.host_sid = None
        self.host = self.client('A')
        self.guest = self.client('B')

    def client(self, name):
        client = app.socketio.test_client(app.app)
        self.addCleanup(lambda: client.disconnect() if client.is_connected() else None)
        client.emit('join_game', {'name': name})
        return client

    def test_lan_page_and_local_qr(self):
        client = app.app.test_client()
        self.assertIn(b'/static/js/main.js', client.get('/').data)
        self.assertIn(b'<svg', client.get('/invite.svg').data)

    def test_permissions_and_bad_input(self):
        self.guest.emit('add_bot')
        self.host.emit('update_room_settings', {'num_decks': [], 'preset': {}})
        self.assertEqual(len(app.game.players), 2)
        self.host.emit('add_bot')
        bot = app.game.player_order[-1]
        self.guest.emit('remove_bot', {'sid': bot})
        self.assertIn(bot, app.game.players)
        self.host.emit('remove_bot', {'sid': bot})
        self.assertNotIn(bot, app.game.players)
        self.host.emit('start_game')
        self.host.emit('play_cards', {'cards': [{}]})
        self.assertEqual(app.game.current_turn_sid, app.host_sid)

    def test_disconnect_resets_and_transfers(self):
        self.host.emit('start_game')
        self.host.disconnect()
        self.assertFalse(app.game.game_started)
        self.assertEqual(app.host_sid, app.game.player_order[0])
        self.guest.emit('add_bot')
        self.guest.emit('start_game')
        self.assertTrue(app.game.game_started)

    def test_hint_and_stale_bot_task(self):
        self.guest.disconnect()
        self.host.emit('add_bot')
        self.host.emit('start_game')
        before = app.game.get_game_state(app.host_sid)
        self.host.emit('request_hint')
        hint = self.host.get_received()[-1]['args'][0]['cards']
        self.assertEqual(before, app.game.get_game_state(app.host_sid))
        self.assertTrue(app.game._validate_play(hint)[0])
        with patch.object(app.socketio, 'start_background_task') as task:
            self.host.emit('play_cards', {'cards': hint})
            handler, sid, rev = task.call_args.args
            self.host.disconnect()
            with patch.object(app.socketio, 'sleep'):
                handler(sid, rev)
        self.assertFalse(app.game.players)

    def test_rocket_tie_and_multiplicity(self):
        self.host.emit('start_game')
        game = app.game
        game.last_played_cards = ['小王', '大王']
        game.last_player_sid = game.player_order[1]
        self.assertFalse(game._validate_play(['小王', '大王'])[0])
        self.assertIsNone(game.play_turn(app.host_sid, ['♠3']*2)[0])

    @patch('ai_logic.NODE', None)
    def test_python_only_can_finish(self):
        game = app.game
        game.update_room_settings({'num_decks': 2})
        game.start_game()
        for _ in range(220):
            sid = game.current_turn_sid
            state = game.get_game_state(sid)
            move = BotPlayer(state['my_hand'], state, game).decide_move()
            ok, msg = game.pass_turn(sid) if move == ['pass'] else game.play_turn(sid, move)
            self.assertTrue(ok, msg)
            if not game.game_started:
                return
        self.fail('game stalled')

    @unittest.skipUnless(app.NODE, 'Team rules require Node.js')
    def test_new_modes_share_the_table_engine(self):
        with patch.object(app.socketio, 'start_background_task') as task, patch.object(app.socketio, 'sleep'):
            for mode, capacity in [('ddz', 3), ('gd', 4)]:
                self.host.emit('update_room_settings', {'mode': mode})
                self.host.emit('fill_bots')
                self.assertEqual(len(app.game.players), capacity)
                self.host.emit('start_game')
                self.assertTrue(app.game.game_started)
                if mode == 'ddz':
                    self.assertEqual(app.game.get_game_state(app.host_sid)['round']['bottom'], [])
                for _ in range(8):
                    sid = app.game.current_turn_sid
                    if app.game.players[sid]['is_bot']:
                        handler, target, rev = task.call_args.args
                        handler(target, rev)
                        continue
                    human = self.host if sid == app.host_sid else self.guest
                    human.emit('request_hint')
                    msg = human.get_received()[-1]
                    self.assertEqual(msg['name'], 'hint')
                    hint = msg['args'][0]
                    human.emit('bid' if 'bid' in hint else 'play_cards' if hint['cards'] else 'pass_turn', hint)
                self.assertTrue(app.game.round['seen'])
                self.guest.disconnect()
                self.guest = self.client('B')
