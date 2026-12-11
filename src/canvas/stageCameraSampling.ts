/** Manual channels and effective camera sampling; no parser or admission dependency. */
import {
  sampleCameraMove, cameraMoveControlledChannels, cameraMoveResumeTime, sampleCameraMoveUp,
} from "./stageCameraMoveSampling.ts";
import type { CameraMoveClip } from "./stageCameraMoveSampling.ts";
import type {
  StageCamera, StageCameraRig, StageCameraChannels, StageBezierTransition,
  StageTransition, Vector3Value,
} from "./stageDocument.ts";

export const LINEAR_TRANSITION: StageTransition = { kind: "linear" };

export const defaultCameraUp = (): Vector3Value => ({ x: 0, y: 1, z: 0 });

const cameraFocalLength = (camera: StageCamera) => camera.fov;

export function cameraChannelsFromKeyframes(
  keyframes: { id: string; time: number; value: StageCamera }[],
): StageCameraChannels {
  return {
    position: keyframes.map(({ id, time, value }) => ({ id, time, value: { ...value.position } })),
    target: keyframes.map(({ id, time, value }) => ({ id, time, value: { ...value.target } })),
    up: keyframes.map(({ id, time }) => ({ id, time, value: defaultCameraUp() })),
    focalLength: keyframes.map(({ id, time, value }) => ({ id, time, value: cameraFocalLength(value) })),
  };
}

export function cameraChannelsOf(camera: StageCameraRig): StageCameraChannels {
  return camera.channels ?? cameraChannelsFromKeyframes(camera.keyframes);
}

export function channelAt<T>(base: T, frames: { time: number; value: T; transition?: StageBezierTransition; manualBoundary?: boolean; holdIncoming?: boolean }[], time: number, mix: (a: T, b: T, amount: number) => T): T {
  if (!frames.length) return base;
  const left = [...frames].reverse().find((f) => f.time <= time) ?? frames[0]!;
  const right = frames.find((f) => f.time >= time) ?? frames.at(-1)!;
  return mix(left.value, right.value, left.time === right.time || right.holdIncoming && time < right.time ? 0 : transitionProgress(left.transition ?? LINEAR_TRANSITION, (time - left.time) / (right.time - left.time)));
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const fovToFocal = (fov: number) => 12 / Math.tan((fov * Math.PI) / 360);

export const focalToFov = (focal: number) => (2 * Math.atan(12 / focal) * 180) / Math.PI;

export const mixFov = (a: number, b: number, amount: number) =>
  amount <= 0
    ? a
    : amount >= 1
      ? b
      : focalToFov(lerp(fovToFocal(a), fovToFocal(b), amount));

const cubic = (a: number, b: number, t: number) => {
  const inverse = 1 - t;
  return 3 * inverse * inverse * t * a + 3 * inverse * t * t * b + t * t * t;
};

export function transitionProgress(transition: StageTransition, progress: number): number {
  const target = Math.max(0, Math.min(1, progress));
  if (transition.kind === "linear" || target === 0 || target === 1) return target;
  const [x1, y1, x2, y2] = transition.controlPoints;
  let low = 0;
  let high = 1;
  for (let index = 0; index < 40; index += 1) {
    const midpoint = (low + high) / 2;
    if (cubic(x1, x2, midpoint) < target) low = midpoint;
    else high = midpoint;
  }
  return cubic(y1, y2, (low + high) / 2);
}

export const mixVector = (
  a: Vector3Value,
  b: Vector3Value,
  t: number,
): Vector3Value => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
  z: lerp(a.z, b.z, t),
});

export function sampleStageCameraRigPose(c: StageCameraRig,time: number): StageCamera {
  const channels = cameraChannelsOf(c);
  // Resolve each channel's latest owner independently; target-only moves do not
  // erase a preceding position hold. Rotation targets follow this effective position.
  const clips = [...(c.moveClips ?? [])]
    .sort((a, b) => b.start - a.start)
    .filter((clip) => clip.start <= time);
  const evaluate = (clip: CameraMoveClip, position?: StageCamera["position"]) =>
    sampleCameraMove(clip, Math.max(0, Math.min(1, (time - clip.start) / clip.duration)), position);
  const positionOwner = clips.find((clip) => cameraMoveControlledChannels(clip).includes("position") && time < cameraMoveResumeTime(c,clip,"position"));
  const position = positionOwner
    ? evaluate(positionOwner).position
    : channelAt(c.pose.position, channels.position, time, mixVector);
  const targetOwner = clips.find((clip) => cameraMoveControlledChannels(clip).includes("target") && time < cameraMoveResumeTime(c,clip,"target"));
  const lensOwner = clips.find((clip) => cameraMoveControlledChannels(clip).includes("focalLength") && time < cameraMoveResumeTime(c,clip,"focalLength"));
  return {
    position,
    target: targetOwner
      ? evaluate(targetOwner, position).target
      : channelAt(c.pose.target, channels.target, time, mixVector),
    fov: lensOwner ? evaluate(lensOwner).fov : channelAt(c.pose.fov, channels.focalLength, time, mixFov),
    ...(c.pose.roll ? { roll: c.pose.roll } : {}),
  };
}

export function sampleStageCameraRigUp(c: StageCameraRig,time: number): Vector3Value {
  const owner = [...(c.moveClips??[])].sort((a,b)=>b.start-a.start).find(clip=>clip.start<=time && time < cameraMoveResumeTime(c,clip,"up") && cameraMoveControlledChannels(clip).includes("up"));
  if(owner) return sampleCameraMoveUp(owner,Math.max(0,Math.min(1,(time-owner.start)/owner.duration)),sampleStageCameraRigPose(c,time));
  return channelAt(defaultCameraUp(),cameraChannelsOf(c).up,time,mixVector);
}
