"""Pure conservative admission for version-one push/pull recipes.

Ownership includes the endpoint hold. Until explicit replacement lands, animated
position/target channels are rejected, including curves spanning the entire clip.
Static baseline keys are harmless. Other channels are independent.
"""
from math import floor, hypot, isfinite
from uuid import UUID
from opendirector.domain.camera_move_errors import CAMERA_MOVE_MESSAGES
from opendirector.domain.creation.validation import ContractError

CAMERA_MOVE_PRESETS = tuple(dict(id=preset, algorithmVersion=1,
    nameKey=f'cameraMove.{preset}', names={'zh-CN': '推近' if preset == 'push-in' else '拉远', 'en-US': 'Push in' if preset == 'push-in' else 'Pull out'}, controlledChannels=['position', 'target'], parameters=dict(distance=dict(type='number', default=1, min=.001, max=10000, unit='m')))
    for preset in ('push-in', 'pull-out'))

def endpoint(clip):
    pose = clip['startingPose']
    delta = {axis: pose['target'][axis]-pose['position'][axis] for axis in ('x','y','z')}
    length = hypot(*delta.values())
    amount = clip['parameters']['distance'] * (1 if clip['presetId'] == 'push-in' else -1) / length
    return {**pose, 'position': {axis: pose['position'][axis]+delta[axis]*amount for axis in delta}}

def camera_move_issue(stage):
    identities = set()
    for camera in stage['cameras']:
        previous = None
        for clip in sorted(camera.get('moveClips', ()), key=lambda clip: clip['start']):
            if clip['id'] in identities or clip['presetId'] not in {'push-in','pull-out'} or clip['algorithmVersion'] != 1:
                return 'camera_move_unsupported', clip['id']
            identities.add(clip['id'])
            start, duration = clip['start'], clip['duration']
            if not all(isfinite(t) for t in (start,duration)) or start < 0 or duration+1e-8 < 1/stage['fps'] or start+duration > stage['duration']+1e-8:
                return 'camera_move_timing', clip['id']
            if previous and previous['start']+previous['duration'] > start+1e-8:
                return 'camera_move_overlap', clip['id']
            pose = clip['startingPose']
            length = hypot(*(pose['target'][axis]-pose['position'][axis] for axis in ('x','y','z')))
            if not isfinite(length) or length <= 1e-6 or (clip['presetId'] == 'push-in' and length-clip['parameters']['distance'] <= 1e-6):
                return 'camera_move_geometry', clip['id']
            baseline = dict(camera['pose'])
            for channel in ('position','target'):
                keys = camera['channels'][channel]
                if any(any(abs(key['value'][axis]-keys[0]['value'][axis]) > 1e-6 for axis in ('x','y','z')) for key in keys):
                    return 'camera_move_animation', clip['id']
                if keys:
                    baseline[channel] = keys[0]['value']
            expected = endpoint(previous) if previous else baseline
            if any(abs(pose[channel][axis]-expected[channel][axis]) > 1e-6 for channel in ('position','target') for axis in ('x','y','z')):
                return 'camera_move_seam', clip['id']
            previous = clip
    return None

def normalize_camera_moves(stage):
    # Nanosecond precision retains fractional frame durations while removing float noise.
    for camera in stage['cameras']:
        for clip in camera.get('moveClips', ()):
            for field in ('start', 'duration'):
                value = clip[field]
                if isfinite(value) and value >= 0 and isfinite(value * 1_000_000_000):
                    clip[field] = floor(value * 1_000_000_000 + .5) / 1_000_000_000
    return stage

def validate_camera_moves(stage, document_id):
    issue = camera_move_issue(stage)
    if issue:
        code, identity = issue
        raise ContractError(code, CAMERA_MOVE_MESSAGES[code][0], UUID(str(document_id)), field=f'data.cameras.moveClips.{identity}')


def sample_lens(camera, time):
    """FOV degrees at absolute stage time; matches the public stage sampler."""
    keys = camera['channels']['focalLength']
    if not keys:
        return camera['pose']['fov']
    left = next((key for key in reversed(keys) if key['time'] <= time), keys[0])
    right = next((key for key in keys if key['time'] >= time), keys[-1])
    progress = 0 if left['time'] == right['time'] else (time-left['time'])/(right['time']-left['time'])
    transition = left.get('transition')
    if transition and transition['kind'] == 'bezier':
        x1, y1, x2, y2 = transition['controlPoints']
        def cubic(a, b, t):
            return 3*(1-t)*(1-t)*t*a + 3*(1-t)*t*t*b + t*t*t
        low, high = 0, 1
        for _ in range(20):
            midpoint = (low+high)/2
            if cubic(x1, x2, midpoint) < progress:
                low = midpoint
            else:
                high = midpoint
        progress = cubic(y1, y2, (low+high)/2)
    return left['value']+(right['value']-left['value'])*progress


def apply_starting_composition(camera, clip):
    """Explicit static composition edit; never erase animated/manual evidence."""
    if any(other['id'] != clip['id'] and other['start'] <= clip['start']
           for other in camera.get('moveClips', ())):
        return 'camera_move_seam', clip['id']
    changes = {}
    old = next((old for old in camera.get('moveClips', ()) if old['id'] == clip['id']), None)
    for channel, field in (('position', 'position'), ('target', 'target'), ('focalLength', 'fov')):
        keys = camera['channels'][channel]
        value = clip['startingPose'][field]
        baseline = keys[0]['value'] if keys else camera['pose'][field]
        equal = (lambda a, b: all(abs(a[axis]-b[axis]) <= 1e-6 for axis in ('x','y','z'))) if channel != 'focalLength' else (lambda a, b: abs(a-b) <= 1e-6)
        if channel == 'focalLength' and old and equal(value, old['startingPose']['fov']):
            continue
        # Lens keys are an independent channel: composing a positional recipe
        # never changes them. The wizard disables lens edits in this case.
        if channel == 'focalLength' and keys and any(not equal(key['value'], baseline) for key in keys):
            if not equal(value, sample_lens(camera, clip['start'])):
                return 'camera_move_lens_animation', clip['id']
            continue
        if any(not equal(key['value'], baseline) for key in keys):
            return 'camera_move_animation', clip['id']
        if not equal(value, baseline):
            changes[channel] = (field, value)
    for channel, (field, value) in changes.items():
        camera['pose'][field] = value
        for key in camera['channels'][channel]:
            key['value'] = value
        for key in camera.get('keyframes', ()):
            key['value'][field] = value
    return None


def retime_camera_move(clip, edge, time, fps, snap=True):
    """Endpoint arithmetic shared by body moves and either stretch operation.

    Only the edited endpoint snaps. The fixed endpoint and path remain intact.
    Admission rejects invalid intervals after this pure calculation.
    """
    def normalized(value):
        return floor(value * 1_000_000_000 + .5) / 1_000_000_000 if isfinite(value * 1_000_000_000) else value
    value = normalized(floor(time * fps + .5) / fps if snap and isfinite(time * fps) else time)
    start = clip['start'] if edge == 'right' else value
    duration = clip['duration'] if edge == 'move' else (
        value - clip['start'] if edge == 'right' else clip['start'] + clip['duration'] - value)
    return {**clip, 'start': start, 'duration': normalized(duration)}
