"""Use the same rank-counting engine as Sites, with a Python-only fallback."""
import json
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path

from game_logic import HandType

NODE = shutil.which('node')
ENGINE = Path(__file__).resolve().parent / 'scripts' / 'lan-bot.mjs'


class BotPlayer:
    def __init__(self, hand, game_state, game_logic_instance):
        self.hand = list(hand)
        self.view = game_state
        self.game = game_logic_instance

    def decide_move(self):
        if self.game._validate_play(self.hand)[0]:
            return self.hand.copy()
        if NODE:
            try:
                result = subprocess.run(
                    [NODE, str(ENGINE)], input=json.dumps(self.view),
                    capture_output=True, text=True, encoding='utf-8', timeout=2, check=True)
                return json.loads(result.stdout)
            except (OSError, subprocess.SubprocessError, ValueError):
                # Missing / incompatible Node or a timed out search.
                pass
        return self._fallback()

    def _candidates(self, groups):
        """Generate rank shapes, using cheap wings to bound work on large decks."""
        ranks = sorted(groups, key=lambda v: (len(groups[v]), v))

        def attach(core, size, plane=False):
            for width in (1, 2):
                wings = [groups[r][:width] for r in ranks if r not in core
                         and len(groups[r]) >= width and (not plane or r < 15)]
                if len(wings) >= size:
                    yield sum(wings[:size], [])
            if size == 2:
                for r in ranks:
                    if r not in core and len(groups[r]) >= 2 and (not plane or r < 15):
                        yield groups[r][:2]
                        break

        if 16 in groups and 17 in groups:
            yield ['小王', '大王']
        for rank, cards in groups.items():
            for n in range(1, min(4, len(cards)) + 1):
                yield cards[:n]
                if n in (3, 4):
                    for wings in attach([rank], n - 2):
                        yield cards[:n] + wings
            for width, minimum in [(1, 5), (2, 3), (3, 2)]:
                run = []
                for end in range(rank, 15):
                    if len(groups.get(end, [])) < width:
                        break
                    run.extend(groups[end][:width])
                    size = end - rank + 1
                    if size >= minimum:
                        yield run.copy()
                        if width == 3:
                            for wings in attach(range(rank, end + 1), size, True):
                                yield run + wings

    def _fallback(self):
        groups = defaultdict(list)
        for card in self.hand:
            groups[self.game._get_card_value(card)].append(card)
        threat = min((p['card_count'] for p in self.view['players']
                      if p['sid'] != self.view['my_sid']), default=99)
        best, score = ['pass'], float('inf')
        for cards in self._candidates(groups):
            if not self.game._validate_play(cards)[0]:
                continue
            info = self.game._get_play_info(cards)
            bomb = info.hand_type in (HandType.BOMB, HandType.ROCKET)
            cost = min(info.value, 18) - 7 * len(cards)
            if bomb:
                cost += 75 if threat > 3 else -30
            if info.length == threat and threat <= 2:
                cost += 160 - 9 * info.value
            if len(cards) <= 3 and len(groups[info.value]) > len(cards):
                cost += 20
            if cost < score:
                best, score = cards, cost
        return best
