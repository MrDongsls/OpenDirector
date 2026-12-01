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
