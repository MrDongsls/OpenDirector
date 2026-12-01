"""Pure conservative admission for version-one camera movement recipes.

Ownership includes the endpoint hold. Until explicit replacement lands, animated
position/target channels are rejected, including curves spanning the entire clip.
Static baseline keys are harmless. Other channels are independent.
"""
from math import floor, hypot, isfinite, sin, cos, pi, atan2
from uuid import UUID
from opendirector.domain.camera_move_errors import CAMERA_MOVE_MESSAGES
from opendirector.domain.creation.validation import ContractError

PRESET_NAMES = {'push-in': ('推近', 'Push in'), 'pull-out': ('拉远', 'Pull out'), 'lateral': ('横移', 'Lateral'), 'rise': ('上升', 'Rise'), 'descend': ('下降', 'Descend'), 'orbit': ('环绕', 'Orbit'), 'half-arc': ('半弧', 'Half arc'), 'spiral-rise': ('螺旋上升', 'Spiral rise')}
ORBITS = {'orbit', 'half-arc', 'spiral-rise'}
TRANSLATIONS = {'lateral', 'rise', 'descend'}
CAMERA_MOVE_PRESETS = tuple(dict(id=preset, algorithmVersion=1,
    nameKey=f'cameraMove.{preset}', names=dict(zip(('zh-CN','en-US'), names)),
    controlledChannels=['position', 'target'],
    parameters=dict(
        **(dict(height=dict(type='number', required=True, min=.001, max=10000,
            default=1, unit='m', nameKey='cameraMove.height', descriptions={
                'en-US': 'Camera and captured target rise equally along world Y; center stays fixed. No subject tracking.',
                'zh-CN': '相机与捕获的目标沿世界 Y 轴等量升高，世界中心固定，不跟踪主体。',
            })) if preset == 'spiral-rise' else {}),
        **(dict(center=dict(type='vector3', required=True, unit='m', default='starting-target'), orbitDirection=dict(type='string', required=True, enum=['clockwise','counterclockwise'], default='clockwise'), sweep=dict(type='number', required=True, min=180 if preset=='half-arc' else .1, max=180 if preset=='half-arc' else 360, default=180 if preset=='half-arc' else 90, unit='deg')) if preset in ORBITS else {}), **(dict(distance=dict(type='number', default=1, min=.001, max=10000, unit='m', shortcuts=[.5,1,2])) if preset not in ORBITS else {}),
        **(dict(viewingPolicy=dict(type='string', enum=['fixed-target','parallel-sightline'], default='fixed-target', required=True)) if preset in TRANSLATIONS else {}),
        **(dict(direction=dict(type='string', enum=['left','right'], default='right', required=True)) if preset == 'lateral' else {})))
    for preset, names in PRESET_NAMES.items())


def controlled_channels(clip):
    return next((preset['controlledChannels'] for preset in CAMERA_MOVE_PRESETS
                 if preset['id'] == clip['presetId'] and preset['algorithmVersion'] == clip['algorithmVersion']), [])


def endpoint(clip):
    pose, parameters = clip['startingPose'], clip['parameters']
    if clip['presetId'] in ORBITS:
        center = parameters.get('center')
        if center is None or parameters.get('sweep') is None:
            return None
        angle=parameters['sweep']*pi/180*(1 if parameters.get('orbitDirection')=='clockwise' else -1)
        def rotate(point):
            x,z=point['x']-center['x'],point['z']-center['z']
            return dict(x=center['x']+x*cos(angle)+z*sin(angle),y=point['y']+(parameters.get('height') or 0) if clip['presetId']=='spiral-rise' else point['y'],z=center['z']-x*sin(angle)+z*cos(angle))
        return {**pose,'position':rotate(pose['position']),'target':rotate(pose['target'])}
    delta = {axis: pose['target'][axis]-pose['position'][axis] for axis in ('x','y','z')}
    if clip['presetId'] == 'lateral':
        length = hypot(delta['x'], delta['z'])
        if length <= 1e-6:
            return None
        sign = -1 if parameters.get('direction') == 'left' else 1
        direction = dict(x=-delta['z']/length*sign, y=0, z=delta['x']/length*sign)
    elif clip['presetId'] in {'rise', 'descend'}:
        direction = dict(x=0, y=1 if clip['presetId']=='rise' else -1, z=0)
    else:
        length = hypot(*delta.values())
        if length <= 1e-6:
            return None
        sign = 1 if clip['presetId']=='push-in' else -1
        direction = {axis: value/length*sign for axis,value in delta.items()}
    def translated(point):
        return {axis: point[axis]+direction[axis]*parameters['distance'] for axis in delta}
    return {**pose, 'position': translated(pose['position']),
            'target': translated(pose['target']) if clip['presetId'] in TRANSLATIONS and parameters.get('viewingPolicy') == 'parallel-sightline' else dict(pose['target'])}


def valid_geometry(clip):
    end = endpoint(clip)
    if end is None:
        return False
    if clip['presetId'] in ORBITS:
        if clip['presetId']=='spiral-rise' and (clip['parameters'].get('height') is None or not .001 <= clip['parameters']['height'] <= 10000):
            return False
        center=clip['parameters'].get('center')
        if not center:
            return False
        separation=hypot(*(clip["startingPose"]["target"][axis]-clip["startingPose"]["position"][axis] for axis in ("x","y","z")))
        # Bound the complete circle and leave enough precision to represent its sightline.
        for point in (clip['startingPose']['position'], clip['startingPose']['target']):
            radius=hypot(point['x']-center['x'],point['z']-center['z'])
            end_y=point['y']+(clip['parameters'].get('height') or 0) if clip['presetId']=='spiral-rise' else point['y']
            scale=max(1,abs(center['x'])+radius,abs(center['z'])+radius,abs(point['y']),abs(end_y))
            if separation <= 1e-6 + 64 * 2.220446049250313e-16 * scale:
                return False
            if not all(isfinite(value) for value in (end_y, radius, center['x']+radius, center['x']-radius, center['z']+radius, center['z']-radius)):
                return False
        return bool(clip['parameters'].get('orbitDirection') in {'clockwise','counterclockwise'} and
            clip['parameters'].get('sweep') is not None and (clip['presetId']!='half-arc' or clip['parameters']['sweep']==180) and
            hypot(clip['startingPose']['position']['x']-center['x'],clip['startingPose']['position']['z']-center['z'])>1e-6)
    if clip['presetId'] in TRANSLATIONS and clip['parameters'].get('viewingPolicy') == 'parallel-sightline':
        return True
    pose = clip['startingPose']
    delta = [end['position'][axis]-pose['position'][axis] for axis in ('x','y','z')]
    toward = [pose['target'][axis]-pose['position'][axis] for axis in ('x','y','z')]
    squared_distance = sum(v*v for v in delta)
    if squared_distance == 0:
        return False
    nearest = max(0,min(1,sum(a*b for a,b in zip(toward,delta))/squared_distance))
    return hypot(*(a-b*nearest for a,b in zip(toward,delta))) > 1e-6

def safe_spiral_orientation(camera, clip):
    # The complete up interpolation is in its key-value hull. A common vertical
    # sign and separated cones prove non-collinearity at every yaw angle.
    pose = clip['startingPose']
    horizontal = hypot(pose['target']['x']-pose['position']['x'], pose['target']['z']-pose['position']['z'])
    vertical = abs(pose['target']['y']-pose['position']['y'])
    up = [key['value'] for key in camera['channels']['up']] or [dict(x=0,y=1,z=0)]
    # For static up, extrema of dot(gaze(theta), up) find interior singularities.
    if all(value == up[0] for value in up):
        gaze_length = hypot(horizontal, vertical)
        up_length = hypot(up[0]['x'],up[0]['y'],up[0]['z'])
        if not isfinite(up_length) or up_length <= 1e-6:
            return False
        fx,fy,fz = ((pose['target'][axis]-pose['position'][axis])/gaze_length for axis in ('x','y','z'))
        ux,uy,uz = (up[0][axis]/up_length for axis in ('x','y','z'))
        a,b,c = fx*ux+fz*uz,fz*ux-fx*uz,fy*uy
        sweep = clip['parameters']['sweep']*pi/180*(1 if clip['parameters']['orbitDirection']=='clockwise' else -1)
        angles = [0,sweep]
        critical = atan2(b,a)
        angles.extend(critical+k*pi for k in range(-3,4) if min(0,sweep) <= critical+k*pi <= max(0,sweep))
        return all(abs(a*cos(angle)+b*sin(angle)+c) < 1-1e-12 for angle in angles)
    sign = 1 if up[0]['y'] > 0 else -1 if up[0]['y'] < 0 else 0
    minimum = min(value['y']*sign for value in up)
    maximum = max(hypot(value['x'], value['z']) for value in up)
    return minimum > 1e-6 and horizontal*minimum > vertical*maximum + 1e-6

def camera_move_issue(stage):
    identities = set()
    for camera in stage['cameras']:
        previous = None
        for clip in sorted(camera.get('moveClips', ()), key=lambda clip: clip['start']):
            if clip['id'] in identities or clip['presetId'] not in PRESET_NAMES or clip['algorithmVersion'] != 1:
                return 'camera_move_unsupported', clip['id']
            identities.add(clip['id'])
            start, duration = clip['start'], clip['duration']
            if not all(isfinite(t) for t in (start,duration)) or start < 0 or duration+1e-8 < 1/stage['fps'] or start+duration > stage['duration']+1e-8:
                return 'camera_move_timing', clip['id']
            if previous and previous['start']+previous['duration'] > start+1e-8:
                return 'camera_move_overlap', clip['id']
            pose = clip['startingPose']
            length = hypot(*(pose['target'][axis]-pose['position'][axis] for axis in ('x','y','z')))
            if (not isfinite(length) or length <= 1e-6 or
                (clip['presetId'] in TRANSLATIONS and clip['parameters'].get('viewingPolicy') not in {'fixed-target','parallel-sightline'}) or
                (clip['presetId']=='lateral' and clip['parameters'].get('direction') not in {'left','right'}) or not valid_geometry(clip) or
                (clip['presetId']=='spiral-rise' and not safe_spiral_orientation(camera,clip))):
                return 'camera_move_geometry', clip['id']
            baseline = dict(camera['pose'])
            for channel in controlled_channels(clip):
                keys = camera['channels'][channel]
                if any(any(abs(key['value'][axis]-keys[0]['value'][axis]) > 1e-6 for axis in ('x','y','z')) for key in keys):
                    return 'camera_move_animation', clip['id']
                if keys:
                    baseline[channel] = keys[0]['value']
            expected = endpoint(previous) if previous else baseline
            if any(abs(pose[channel][axis]-expected[channel][axis]) > 1e-6 for channel in controlled_channels(clip) for axis in ('x','y','z')):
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
