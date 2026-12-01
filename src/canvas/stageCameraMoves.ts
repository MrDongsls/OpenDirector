import type {
  StageCamera,
  StageCameraRig,
  StageTransition,
} from "./stageDocument.ts";

export interface CameraMoveClip {
  id: string;
  name: string;
  presetId:
    | "push-in"
    | "pull-out"
    | "lateral"
    | "rise"
    | "descend"
    | "orbit"
    | "half-arc"
    | "spiral-rise";
  algorithmVersion: 1;
  start: number;
  duration: number;
  startingPose: StageCamera;
  parameters: {
    distance: number;
    center?: { x: number; y: number; z: number };
    orbitDirection?: "clockwise" | "counterclockwise";
    sweep?: number;
    height?: number;
    direction?: "left" | "right";
    viewingPolicy?: "fixed-target" | "parallel-sightline";
  };
  easing: StageTransition;
}
export const CAMERA_MOVE_PRESETS = (
  [
    "push-in",
    "pull-out",
    "lateral",
    "rise",
    "descend",
    "orbit",
    "half-arc",
    "spiral-rise",
  ] as const
).map((id) => ({
  id,
  algorithmVersion: 1 as const,
  controlledChannels: ["position", "target"] as const,
  parameters: {
    ...(isOrbitMove(id)
      ? {
          center: {
            type: "vector3",
            required: true,
            unit: "m",
            default: "starting-target",
          },
          orbitDirection: {
            type: "string",
            required: true,
            enum: ["clockwise", "counterclockwise"],
            default: "clockwise",
          },
          sweep: {
            type: "number",
            required: true,
            min: id === "half-arc" ? 180 : 0.1,
            max: id === "half-arc" ? 180 : 360,
            default: id === "half-arc" ? 180 : 90,
            unit: "deg",
          },
        }
      : {}),
    ...(id === "spiral-rise"
      ? {
          height: {
            type: "number",
            required: true,
            min: 0.001,
            max: 10000,
            default: 1,
            unit: "m",
          },
        }
      : {}),
    ...(!isOrbitMove(id)
      ? {
          distance: {
            type: "number",
            default: 1,
            min: 0.001,
            max: 10000,
            unit: "m",
            shortcuts: [0.5, 1, 2],
          },
        }
      : {}),
    ...(isTranslationMove(id)
      ? {
          viewingPolicy: {
            type: "string",
            enum: ["fixed-target", "parallel-sightline"],
            default: "fixed-target",
            required: true,
          },
        }
      : {}),
    ...(id === "lateral"
      ? {
          direction: {
            type: "string",
            enum: ["left", "right"],
            default: "right",
            required: true,
          },
        }
      : {}),
  },
}));
export function cameraMoveControlledChannels(
  clip: CameraMoveClip,
): readonly ("position" | "target")[] {
  return (
    CAMERA_MOVE_PRESETS.find(
      (preset) =>
        preset.id === clip.presetId &&
        preset.algorithmVersion === clip.algorithmVersion,
    )?.controlledChannels ?? []
  );
}
export function isTranslationMove(presetId: CameraMoveClip["presetId"]) {
  return ["lateral", "rise", "descend"].includes(presetId);
}

export function isOrbitMove(presetId: CameraMoveClip["presetId"]) {
  return (
    presetId === "orbit" ||
    presetId === "half-arc" ||
    presetId === "spiral-rise"
  );
}

/** Metres in world space. Lateral right is the horizontal right of the opening sightline; elevation follows world Y. */
export function sampleCameraMove(
  clip: CameraMoveClip,
  progress: number,
): StageCamera {
  const pose = clip.startingPose;
  if (isOrbitMove(clip.presetId)) {
    if (progress <= 0)
      return {
        ...pose,
        position: { ...pose.position },
        target: { ...pose.target },
      };
    const center = clip.parameters.center!;
    const angle =
      ((Math.max(0, Math.min(1, progress)) * clip.parameters.sweep! * Math.PI) /
        180) *
      (clip.parameters.orbitDirection === "clockwise" ? 1 : -1);
    const rotate = (point: typeof pose.position) => ({
      x:
        center.x +
        (point.x - center.x) * Math.cos(angle) +
        (point.z - center.z) * Math.sin(angle),
      y:
        point.y +
        (clip.presetId === "spiral-rise"
          ? clip.parameters.height! * Math.max(0, Math.min(1, progress))
          : 0),
      z:
        center.z -
        (point.x - center.x) * Math.sin(angle) +
        (point.z - center.z) * Math.cos(angle),
    });
    return {
      ...pose,
      position: rotate(pose.position),
      target: rotate(pose.target),
    };
  }
  const forward = {
    x: pose.target.x - pose.position.x,
    y: pose.target.y - pose.position.y,
    z: pose.target.z - pose.position.z,
  };
  let direction: typeof forward;
  if (clip.presetId === "lateral") {
    const horizontal = Math.hypot(forward.x, forward.z);
    const length = horizontal > 1e-6 ? horizontal : NaN;
    const sign = clip.parameters.direction === "left" ? -1 : 1;
    direction = {
      x: (-forward.z / length) * sign,
      y: 0,
      z: (forward.x / length) * sign,
    };
  } else if (clip.presetId === "rise" || clip.presetId === "descend") {
    direction = { x: 0, y: clip.presetId === "rise" ? 1 : -1, z: 0 };
  } else {
    const length = Math.hypot(forward.x, forward.y, forward.z);
    const sign = clip.presetId === "push-in" ? 1 : -1;
    direction = {
      x: (forward.x / length) * sign,
      y: (forward.y / length) * sign,
      z: (forward.z / length) * sign,
    };
  }
  const distance =
    Math.max(0, Math.min(1, progress)) * clip.parameters.distance;
  const translated = (point: typeof forward) => ({
    x: point.x + direction.x * distance,
    y: point.y + direction.y * distance,
    z: point.z + direction.z * distance,
  });
  return {
    ...pose,
    position: translated(pose.position),
    target:
      isTranslationMove(clip.presetId) &&
      clip.parameters.viewingPolicy === "parallel-sightline"
        ? translated(pose.target)
        : { ...pose.target },
  };
}

/** Minimum segment separation catches a target crossing even when both endpoints are valid. */
function validMoveGeometry(clip: CameraMoveClip) {
  const pose = clip.startingPose;
  if (isOrbitMove(clip.presetId)) {
    const center = clip.parameters.center;
    if (!center) return false;
    const separation = Math.hypot(
      pose.target.x - pose.position.x,
      pose.target.y - pose.position.y,
      pose.target.z - pose.position.z,
    );
    const boundsFinite = [pose.position, pose.target].every((point) => {
      const radius = Math.hypot(point.x - center.x, point.z - center.z);
      const scale = Math.max(
        1,
        Math.abs(center.x) + radius,
        Math.abs(center.z) + radius,
        Math.abs(point.y),
        Math.abs(
          point.y +
            (clip.presetId === "spiral-rise" ? clip.parameters.height! : 0),
        ),
      );
      return (
        separation > 1e-6 + 64 * Number.EPSILON * scale &&
        Number.isFinite(radius) &&
        [
          center.x + radius,
          center.x - radius,
          center.z + radius,
          center.z - radius,
          point.y +
            (clip.presetId === "spiral-rise" ? clip.parameters.height! : 0),
        ].every(Number.isFinite)
      );
    });
    return (
      boundsFinite &&
      Math.hypot(pose.position.x - center.x, pose.position.z - center.z) > 1e-6
    );
  }
  const end = sampleCameraMove(clip, 1);
  if (![end.position.x, end.position.y, end.position.z].every(Number.isFinite))
    return false;
  if (
    isTranslationMove(clip.presetId) &&
    clip.parameters.viewingPolicy === "parallel-sightline"
  )
    return true;
  const delta = {
    x: end.position.x - pose.position.x,
    y: end.position.y - pose.position.y,
    z: end.position.z - pose.position.z,
  };
  const toward = {
    x: pose.target.x - pose.position.x,
    y: pose.target.y - pose.position.y,
    z: pose.target.z - pose.position.z,
  };
  const nearest = Math.max(
    0,
    Math.min(
      1,
      (toward.x * delta.x + toward.y * delta.y + toward.z * delta.z) /
        (delta.x ** 2 + delta.y ** 2 + delta.z ** 2),
    ),
  );
  return (
    Math.hypot(
      toward.x - delta.x * nearest,
      toward.y - delta.y * nearest,
      toward.z - delta.z * nearest,
    ) > 1e-6
  );
}

/** Conservative full-yaw proof. Up interpolation stays in the key-value hull;
 * common vertical sign and this strict cone separation exclude zero/collinear
 * vectors for every angle, easing value, and held endpoint, without sampling. */
function safeSpiralOrientation(camera: StageCameraRig, clip: CameraMoveClip) {
  const p = clip.startingPose;
  const horizontal = Math.hypot(
    p.target.x - p.position.x,
    p.target.z - p.position.z,
  );
  const vertical = Math.abs(p.target.y - p.position.y);
  const up = camera.channels?.up?.length
    ? camera.channels.up.map((key) => key.value)
    : [{ x: 0, y: 1, z: 0 }];
  if (
    up.every(
      (value) =>
        value.x === up[0]!.x && value.y === up[0]!.y && value.z === up[0]!.z,
    )
  ) {
    const gazeLength = Math.hypot(horizontal, vertical),
      u = up[0]!;
    const upLength = Math.hypot(u.x, u.y, u.z);
    if (!Number.isFinite(upLength) || upLength <= 1e-6) return false;
    const fx = (p.target.x - p.position.x) / gazeLength,
      fy = (p.target.y - p.position.y) / gazeLength,
      fz = (p.target.z - p.position.z) / gazeLength;
    const ux = u.x / upLength,
      uy = u.y / upLength,
      uz = u.z / upLength;
    const a = fx * ux + fz * uz,
      b = fz * ux - fx * uz,
      c = fy * uy;
    const sweep =
      ((clip.parameters.sweep! * Math.PI) / 180) *
      (clip.parameters.orbitDirection === "clockwise" ? 1 : -1);
    const angles = [0, sweep],
      critical = Math.atan2(b, a);
    for (let k = -3; k <= 3; k++) {
      const angle = critical + k * Math.PI;
      if (angle >= Math.min(0, sweep) && angle <= Math.max(0, sweep))
        angles.push(angle);
    }
    return angles.every(
      (angle) =>
        Math.abs(a * Math.cos(angle) + b * Math.sin(angle) + c) < 1 - 1e-12,
    );
  }
  const sign = Math.sign(up[0]!.y);
  const minY = Math.min(...up.map((value) => value.y * sign));
  const maxHorizontal = Math.max(
    ...up.map((value) => Math.hypot(value.x, value.z)),
  );
  return minY > 1e-6 && horizontal * minY > vertical * maxHorizontal + 1e-6;
}

export function cameraMoveIssue(
  camera: StageCameraRig,
  duration: number,
  fps: number,
) {
  const clips = [...(camera.moveClips ?? [])].sort((a, b) => a.start - b.start);
  const ids = new Set<string>();
  let previous: CameraMoveClip | undefined;
  for (const clip of clips) {
    if (
      !clip ||
      !clip.id?.trim() ||
      ids.has(clip.id) ||
      !CAMERA_MOVE_PRESETS.some((preset) => preset.id === clip.presetId) ||
      clip.algorithmVersion !== 1
    )
      return "cameraMove.unsupported";
    ids.add(clip.id);
    if (
      ![clip.start, clip.duration].every(Number.isFinite) ||
      clip.start < 0 ||
      clip.duration + 1e-8 < 1 / fps ||
      clip.start + clip.duration > duration + 1e-8
    )
      return "cameraMove.timing";
    if (previous && previous.start + previous.duration > clip.start + 1e-8)
      return "cameraMove.overlap";
    const distance = clip.parameters?.distance;
    const p = clip.startingPose;
    if (
      !p ||
      ![
        p.position?.x,
        p.position?.y,
        p.position?.z,
        p.target?.x,
        p.target?.y,
        p.target?.z,
        p.fov,
        distance,
      ].every(Number.isFinite) ||
      (isOrbitMove(clip.presetId) &&
        (!clip.parameters.center ||
          ![
            clip.parameters.center.x,
            clip.parameters.center.y,
            clip.parameters.center.z,
            clip.parameters.sweep,
          ].every(Number.isFinite) ||
          !["clockwise", "counterclockwise"].includes(
            clip.parameters.orbitDirection ?? "",
          ) ||
          clip.parameters.sweep! < 0.1 ||
          clip.parameters.sweep! > 360 ||
          (clip.presetId === "half-arc" && clip.parameters.sweep !== 180))) ||
      (clip.presetId === "spiral-rise" &&
        (!Number.isFinite(clip.parameters.height) ||
          clip.parameters.height! < 0.001 ||
          clip.parameters.height! > 10000)) ||
      distance < 0.001 ||
      distance > 10000 ||
      (isTranslationMove(clip.presetId) &&
        !["fixed-target", "parallel-sightline"].includes(
          clip.parameters.viewingPolicy ?? "",
        )) ||
      (clip.presetId === "lateral" &&
        !["left", "right"].includes(clip.parameters.direction ?? "")) ||
      (clip.parameters.direction !== undefined &&
        !["left", "right"].includes(clip.parameters.direction)) ||
      (clip.parameters.viewingPolicy !== undefined &&
        !["fixed-target", "parallel-sightline"].includes(
          clip.parameters.viewingPolicy,
        )) ||
      p.fov <= 0 ||
      p.fov >= 180
    )
      return "cameraMove.geometry";
    const separation = Math.hypot(
      p.target.x - p.position.x,
      p.target.y - p.position.y,
      p.target.z - p.position.z,
    );
    if (
      !Number.isFinite(separation) ||
      separation <= 1e-6 ||
      !validMoveGeometry(clip) ||
      (clip.presetId === "spiral-rise" && !safeSpiralOrientation(camera, clip))
    )
      return "cameraMove.geometry";
    if (
      !clip.easing ||
      !["linear", "bezier"].includes(clip.easing.kind) ||
      (clip.easing.kind === "bezier" &&
        (clip.easing.controlPoints?.length !== 4 ||
          !clip.easing.controlPoints.every(
            (v) => Number.isFinite(v) && v >= 0 && v <= 1,
          )))
    )
      return "cameraMove.geometry";
    // Conservative ownership includes interpolation crossing the interval and the held endpoint.
    const channels = camera.channels;
    const baseline = structuredClone(camera.pose);
    for (const name of cameraMoveControlledChannels(clip)) {
      const keys =
        channels?.[name] ??
        camera.keyframes.map((k) => ({ ...k, value: k.value[name] }));
      if (
        keys.some((key) =>
          ["x", "y", "z"].some(
            (axis) =>
              Math.abs(key.value[axis as "x"] - keys[0]!.value[axis as "x"]) >
              1e-6,
          ),
        )
      )
        return "cameraMove.animation";
      if (keys[0]) baseline[name] = { ...keys[0].value };
    }
    const expected = previous ? sampleCameraMove(previous, 1) : baseline;
    if (
      cameraMoveControlledChannels(clip).some((name) =>
        ["x", "y", "z"].some(
          (axis) =>
            Math.abs(
              p[name as "position"][axis as "x"] -
                expected[name as "position"][axis as "x"],
            ) > 1e-6,
        ),
      )
    )
      return "cameraMove.seam";
    previous = clip;
  }
  return null;
}

/** Explicit first-composition edit, shared by temporary previews and the UI save
 * adapter. Admission still checks animated channels and subsequent joins. */
export function stageWithCameraMove(
  stage: import("./stageDocument.ts").LocalStageDocument,
  cameraId: string,
  clip: CameraMoveClip,
  applyStartingComposition = false,
): import("./stageDocument.ts").LocalStageDocument {
  const next = structuredClone(stage);
  const camera = next.cameras.find((camera) => camera.id === cameraId)!;
  if (
    applyStartingComposition &&
    !(camera.moveClips ?? []).some(
      (other) => other.id !== clip.id && other.start <= clip.start,
    )
  ) {
    for (const [channel, field] of [
      ["position", "position"],
      ["target", "target"],
      ["focalLength", "fov"],
    ] as const) {
      const keys = camera.channels?.[channel] ?? [];
      const baseline = keys[0]?.value ?? camera.pose[field];
      const old = camera.moveClips?.find((old) => old.id === clip.id);
      if (
        field === "fov" &&
        old &&
        Math.abs(old.startingPose.fov - clip.startingPose.fov) <= 1e-6
      )
        continue;
      const same = (a: unknown, b: unknown) => {
        if (typeof a === "number" && typeof b === "number")
          return Math.abs(a - b) <= 1e-6;
        const left = a as { x: number; y: number; z: number };
        const right = b as typeof left;
        return (["x", "y", "z"] as const).every(
          (axis) => Math.abs(left[axis] - right[axis]) <= 1e-6,
        );
      };
      if (keys.some((key) => !same(key.value, baseline))) continue;
      const value = structuredClone(clip.startingPose[field]);
      // Channels have distinct value types, paired explicitly above.
      (camera.pose as unknown as Record<string, unknown>)[field] = value;
      for (const key of keys)
        (key as { value: unknown }).value = structuredClone(value);
      for (const key of camera.keyframes)
        (key.value as unknown as Record<string, unknown>)[field] =
          structuredClone(value);
    }
  }
  camera.moveClips = [
    ...(camera.moveClips ?? []).filter((old) => old.id !== clip.id),
    structuredClone(clip),
  ];
  return next;
}

export type CameraMoveEdge = "move" | "left" | "right";

/** Snap only the edited endpoint; fixed endpoint, normalized path and identity stay intact.
 * Matches director.cameraMove.retime. Shared admission rejects invalid intervals. */
export function retimeCameraMove(
  clip: CameraMoveClip,
  edge: CameraMoveEdge,
  time: number,
  fps: number,
  snap = true,
): CameraMoveClip {
  const normalize = (value: number) => Math.floor(value * 1e9 + 0.5) / 1e9;
  const value = normalize(snap ? Math.floor(time * fps + 0.5) / fps : time);
  return {
    ...clip,
    start: edge === "right" ? clip.start : value,
    duration: normalize(
      edge === "move"
        ? clip.duration
        : edge === "right"
          ? value - clip.start
          : clip.start + clip.duration - value,
    ),
  };
}
