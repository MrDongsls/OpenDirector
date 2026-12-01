import type {
  StageCamera,
  StageCameraRig,
  StageTransition,
} from "./stageDocument.ts";

export interface CameraMoveClip {
  id: string;
  name: string;
  presetId: "push-in" | "pull-out";
  algorithmVersion: 1;
  start: number;
  duration: number;
  startingPose: StageCamera;
  parameters: { distance: number };
  easing: StageTransition;
}
export const CAMERA_MOVE_PRESETS = [
  {
    id: "push-in",
    algorithmVersion: 1,
    controlledChannels: ["position", "target"],
    distance: { default: 1, min: 0.001, max: 10000, unit: "m" },
  },
  {
    id: "pull-out",
    algorithmVersion: 1,
    controlledChannels: ["position", "target"],
    distance: { default: 1, min: 0.001, max: 10000, unit: "m" },
  },
] as const;

/** Positive separation is validated on admission; normalized progress never overshoots. */
export function sampleCameraMove(
  clip: CameraMoveClip,
  progress: number,
): StageCamera {
  const pose = clip.startingPose;
  const delta = {
    x: pose.target.x - pose.position.x,
    y: pose.target.y - pose.position.y,
    z: pose.target.z - pose.position.z,
  };
  const length = Math.hypot(delta.x, delta.y, delta.z);
  const amount =
    (Math.max(0, Math.min(1, progress)) *
      clip.parameters.distance *
      (clip.presetId === "push-in" ? 1 : -1)) /
    length;
  return {
    ...pose,
    position: {
      x: pose.position.x + delta.x * amount,
      y: pose.position.y + delta.y * amount,
      z: pose.position.z + delta.z * amount,
    },
    target: { ...pose.target },
  };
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
      !["push-in", "pull-out"].includes(clip.presetId) ||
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
      distance < 0.001 ||
      distance > 10000 ||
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
      (clip.presetId === "push-in" && separation - distance <= 1e-6)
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
    for (const name of ["position", "target"] as const) {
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
      ["position", "target"].some((name) =>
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
