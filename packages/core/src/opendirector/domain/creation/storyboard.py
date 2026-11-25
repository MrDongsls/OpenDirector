"""The continuous Director Stage Storyboard rule: one implementation for every entry point.

A Storyboard is a single exclusive camera-cut track. It starts at 0, every block starts
where the previous one ends, durations are positive, and its end never passes the main
timeline. These functions are pure: the application write boundary calls them when a
Director Stage document enters or changes project state, and the read model calls them
to report a stored track. Nothing here sorts, compacts or repairs the blocks it is given.
"""
from decimal import Decimal
from math import floor
from uuid import UUID

from opendirector.domain.creation.validation import ContractError
from opendirector.domain.storyboard_errors import STORYBOARD_MESSAGES, StoryboardIssueCode

# The stored interval checks use this tolerance; the guard judges against the same line
# so a document it accepts is never rejected later by the model.
STORYBOARD_TIME_TOLERANCE = 1e-8


def normalize_storyboard_time(value: float) -> float:
    """Seconds rounded to milliseconds: half toward positive infinity, as JavaScript's Math.round.

    Both runtimes first form the same double ``value * 1000``. Rounding that exact value
    with decimals avoids Python's banker's ``round``, which sends 1000.5 down to 1000
    where JavaScript sends it up to 1001.
    """
    return floor(Decimal(value * 1000) + Decimal(0.5)) / 1000


def _rejection(code: StoryboardIssueCode, object_id: UUID | None, index: int | None) -> ContractError:
    """A rejection carrying the Chinese catalog copy; the presentation boundary selects the language by code."""
    return ContractError(code, STORYBOARD_MESSAGES[code][0], object_id,
                         field=None if index is None else f'data.shots.{index}')


def storyboard_issue(shots, duration, camera_ids, *, object_id: UUID | None = None) -> ContractError | None:
    """The first continuity violation of a shot list, or None when the list is continuous.

    ``shots`` is read in stored order and never changed. Times are judged after
    millisecond normalization, so float noise is neither a gap nor an overlap and a
    duration that rounds to nothing is not positive. The caller decides whether a
    returned issue rejects a write or is reported for a stored track.
    """
    camera_ids = set(camera_ids)
    identities: set[str] = set()
    previous_end = 0.0
    for index, shot in enumerate(shots):
        identity = shot['id']
        if identity in identities:
            return _rejection('storyboard_block_exists', object_id, index)
        identities.add(identity)
        if shot['cameraId'] not in camera_ids:
            return _rejection('storyboard_camera_unknown', object_id, index)
        start = normalize_storyboard_time(shot['start'])
        span = normalize_storyboard_time(shot['duration'])
        if span <= 0:
            return _rejection('storyboard_duration_invalid', object_id, index)
        if index == 0 and start != 0:
            return _rejection('storyboard_leading_gap', object_id, index)
        if start > previous_end:
            return _rejection('storyboard_internal_gap', object_id, index)
        if start < previous_end:
            return _rejection('storyboard_overlap', object_id, index)
        end = normalize_storyboard_time(start + span)
        if end - duration > STORYBOARD_TIME_TOLERANCE:
            return _rejection('storyboard_exceeds_duration', object_id, index)
        previous_end = end
    return None
