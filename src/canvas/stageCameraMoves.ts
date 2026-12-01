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
): string | null {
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
