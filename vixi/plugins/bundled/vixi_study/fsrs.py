"""FSRS-5 spaced-repetition scheduler (Free Spaced Repetition Scheduler, open-spaced-repetition).

Ratings: 1 Again, 2 Hard, 3 Good, 4 Easy. A card carries stability (days until recall falls to 90%),
difficulty (1-10), its last review and its state. New and forgotten cards come back after a short
step (1 min / 10 min) on the same day; everything else is scheduled for the day its predicted recall
reaches the desired retention. Intervals get a small deterministic fuzz (seeded by the card id) so
cards added together don't all fall due on the same day.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, replace
from typing import Optional

W = (0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925,
     1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621)
DECAY = -0.5
FACTOR = 19 / 81
RETENTION = 0.9
MAX_DAYS = 36500
DAY = 86400.0
LEARNING_STEPS = (60.0, 600.0)     # seconds: Again → 1 min, Hard/Good on a new card → 10 min
RELEARNING_STEP = 600.0

NEW, LEARNING, REVIEW, RELEARNING = "new", "learning", "review", "relearning"


@dataclass(frozen=True)
class CardState:
    state: str = NEW
    stability: float = 0.0
    difficulty: float = 0.0
    due: float = 0.0
    last_review: Optional[float] = None
    reps: int = 0
    lapses: int = 0


def _clamp_d(d: float) -> float:
    return min(10.0, max(1.0, d))


def initial_stability(rating: int) -> float:
    return max(W[rating - 1], 0.1)


def initial_difficulty(rating: int) -> float:
    return _clamp_d(W[4] - math.exp(W[5] * (rating - 1)) + 1)


def retrievability(elapsed_days: float, stability: float) -> float:
    return (1 + FACTOR * elapsed_days / stability) ** DECAY


def next_interval_days(stability: float, card_id: str = "", retention: float = RETENTION) -> int:
    days = stability / FACTOR * (retention ** (1 / DECAY) - 1)
    days = max(1, min(round(days), MAX_DAYS))
    if days >= 3 and card_id:  # fuzz ±~5%, reproducible per card and interval
        seed = int(hashlib.sha256(f"{card_id}:{days}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF
        spread = max(1, round(days * 0.05))
        days = max(2, days + round((seed * 2 - 1) * spread))
    return min(days, MAX_DAYS)


def _next_difficulty(d: float, rating: int) -> float:
    delta = -W[6] * (rating - 3)
    damped = d + delta * (10 - d) / 9
    return _clamp_d(W[7] * initial_difficulty(4) + (1 - W[7]) * damped)


def _recall_stability(d: float, s: float, r: float, rating: int) -> float:
    hard = W[15] if rating == 2 else 1.0
    easy = W[16] if rating == 4 else 1.0
    return s * (math.exp(W[8]) * (11 - d) * s ** -W[9] * (math.exp(W[10] * (1 - r)) - 1) * hard * easy + 1)


def _forget_stability(d: float, s: float, r: float) -> float:
    return min(s, W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * math.exp(W[14] * (1 - r)))


def _short_term_stability(s: float, rating: int) -> float:
    return s * math.exp(W[17] * (rating - 3 + W[18]))


def review(card: CardState, rating: int, now: float, card_id: str = "") -> CardState:
    """The card's state after a review with *rating* at *now* (unix seconds)."""
    if rating not in (1, 2, 3, 4):
        raise ValueError("rating must be 1 (again), 2 (hard), 3 (good) or 4 (easy)")
    reps = card.reps + 1
    if card.state == NEW:
        s, d = initial_stability(rating), initial_difficulty(rating)
        if rating == 1:
            return replace(card, state=LEARNING, stability=s, difficulty=d, due=now + LEARNING_STEPS[0],
                           last_review=now, reps=reps)
        if rating in (2, 3):
            return replace(card, state=LEARNING, stability=s, difficulty=d, due=now + LEARNING_STEPS[1],
                           last_review=now, reps=reps)
        return replace(card, state=REVIEW, stability=s, difficulty=d, last_review=now, reps=reps,
                       due=now + next_interval_days(s, card_id) * DAY)

    elapsed = max(0.0, (now - (card.last_review or now)) / DAY)
    d = _next_difficulty(card.difficulty, rating)
    if elapsed < 1:  # same-day (learning step or early) review
        s = max(0.1, _short_term_stability(card.stability, rating))
    elif rating == 1:
        s = max(0.1, _forget_stability(card.difficulty, card.stability, retrievability(elapsed, card.stability)))
    else:
        s = _recall_stability(card.difficulty, card.stability, retrievability(elapsed, card.stability), rating)

    if rating == 1:
        lapses = card.lapses + (1 if card.state == REVIEW else 0)
        state = RELEARNING if card.state in (REVIEW, RELEARNING) else LEARNING
        return replace(card, state=state, stability=s, difficulty=d, due=now + RELEARNING_STEP,
                       last_review=now, reps=reps, lapses=lapses)
    if card.state in (LEARNING, RELEARNING) and rating == 2:
        return replace(card, stability=s, difficulty=d, due=now + LEARNING_STEPS[1], last_review=now, reps=reps)
    return replace(card, state=REVIEW, stability=s, difficulty=d, last_review=now, reps=reps,
                   due=now + next_interval_days(s, card_id) * DAY)
