import test from "node:test";
import assert from "node:assert/strict";
import {
  createLocalStage,
  sampleStageCamera,
  parseLocalStageValue,
} from "../src/canvas/stageDocument.ts";

test("a persisted push-in samples the complete path and holds its endpoint without changing lens animation", () => {
  const stage = createLocalStage();
  const camera = stage.cameras[0]!;
  camera.pose = {
    position: { x: 0, y: 0, z: 10 },
    target: { x: 0, y: 0, z: 0 },
    fov: 45,
  };
  camera.moveClips = [
    {
      id: "move-1",
      name: "",
      presetId: "push-in",
      algorithmVersion: 1,
      start: 1,
      duration: 2,
      startingPose: structuredClone(camera.pose),
      parameters: { distance: 4 },
      easing: { kind: "linear" },
    },
  ];
  const reopened = parseLocalStageValue(stage);
  assert.equal(reopened.cameras[0]!.moveClips?.[0]?.id, "move-1");
  assert.equal(sampleStageCamera(reopened, camera.id, 0).position.z, 10);
  assert.equal(sampleStageCamera(reopened, camera.id, 1).position.z, 10);
  assert.equal(sampleStageCamera(reopened, camera.id, 2).position.z, 8);
  assert.equal(sampleStageCamera(reopened, camera.id, 3).position.z, 6);
  assert.equal(sampleStageCamera(reopened, camera.id, 6).position.z, 6);
});

test("pull-out preserves independent lens keys and static baseline keys; ownership rejects direct position animation", async () => {
  const { editStageCameraAt } = await import("../src/canvas/stageDocument.ts");
  const stage = createLocalStage();
  const camera = stage.cameras[0]!;
  camera.pose = {
    position: { x: 0, y: 0, z: 10 },
    target: { x: 0, y: 0, z: 0 },
    fov: 45,
  };
  camera.channels!.position = [
    { id: "static", time: 0, value: { x: 0, y: 0, z: 10 } },
  ];
  camera.channels!.focalLength = [
    { id: "wide", time: 0, value: 45 },
    { id: "tight", time: 6, value: 30 },
  ];
  camera.moveClips = [
    {
      id: "pull-1",
      name: "",
      presetId: "pull-out",
      algorithmVersion: 1,
      start: 1,
      duration: 2,
      startingPose: camera.pose,
      parameters: { distance: 4 },
      easing: { kind: "linear" },
    },
  ];
  const parsed = parseLocalStageValue(stage);
  assert.equal(sampleStageCamera(parsed, camera.id, 2).position.z, 12);
  assert.equal(sampleStageCamera(parsed, camera.id, 6).position.z, 14);
  assert.equal(sampleStageCamera(parsed, camera.id, 2).fov, 40);
  const lensEdit = editStageCameraAt(parsed, camera.id, 2, { fov: 35 });
  assert.equal(sampleStageCamera(lensEdit, camera.id, 2).fov, 35);
  assert.throws(() =>
    editStageCameraAt(parsed, camera.id, 2, {
      position: { x: 1, y: 0, z: 12 },
    }),
  );
});

test("same-camera overlaps, crossing the target and unknown algorithms reject without dropping recipes", () => {
  const stage = createLocalStage();
  const camera = stage.cameras[0]!;
  camera.moveClips = [
    {
      id: "move-1",
      name: "",
      presetId: "push-in",
      algorithmVersion: 1,
      start: 1,
      duration: 2,
      startingPose: camera.pose,
      parameters: { distance: 1 },
      easing: { kind: "linear" },
    },
  ];
  const unsupported = structuredClone(stage);
  unsupported.cameras[0]!.moveClips![0]!.algorithmVersion = 2 as 1;
  assert.throws(() => parseLocalStageValue(unsupported));
  const crossing = structuredClone(stage);
  crossing.cameras[0]!.moveClips![0]!.parameters.distance = 100;
  assert.throws(() => parseLocalStageValue(crossing));
  camera.moveClips.push({
    ...structuredClone(camera.moveClips[0]!),
    id: "overlap",
    start: 2,
  });
  assert.throws(() => parseLocalStageValue(stage));
});

test("a constant channel is the effective baseline even when it differs from the stored base pose", () => {
  const stage = createLocalStage();
  const camera = stage.cameras[0]!;
  camera.channels!.position = [
    { id: "static", time: 0, value: { x: 0, y: 0, z: 10 } },
    { id: "same", time: 5, value: { x: 0, y: 0, z: 10 } },
  ];
  camera.channels!.target = [
    { id: "target", time: 0, value: { x: 0, y: 0, z: 0 } },
  ];
  camera.moveClips = [
    {
      id: "move",
      name: "",
      presetId: "push-in",
      algorithmVersion: 1,
      start: 1,
      duration: 2,
      startingPose: {
        position: { x: 0, y: 0, z: 10 },
        target: { x: 0, y: 0, z: 0 },
        fov: 45,
      },
      parameters: { distance: 4 },
      easing: { kind: "linear" },
    },
  ];
  const parsed = parseLocalStageValue(stage);
  assert.equal(sampleStageCamera(parsed, camera.id, 0).position.z, 10);
  assert.equal(sampleStageCamera(parsed, camera.id, 3).position.z, 6);
});

test("recipe-only changes create a single undoable history step and keep the same identity on redo", async () => {
  const { sameLocalStage } = await import("../src/canvas/stageDocument.ts");
  const { createStageHistory, commitStageHistory, navigateStageHistory } =
    await import("../src/canvas/stageHistory.ts");
  const initial = createLocalStage();
  const next = structuredClone(initial);
  const camera = next.cameras[0]!;
  camera.moveClips = [
    {
      id: "move",
      name: "",
      presetId: "push-in",
      algorithmVersion: 1,
      start: 1,
      duration: 2,
      startingPose: camera.pose,
      parameters: { distance: 1 },
      easing: { kind: "linear" },
    },
  ];
  assert.equal(sameLocalStage(initial, next), false);
  const applied = commitStageHistory(createStageHistory(initial), next);
  assert.equal(applied.past.length, 1);
  const changed = structuredClone(next);
  changed.cameras[0]!.moveClips![0]!.parameters.distance = 2;
  assert.equal(sameLocalStage(next, changed), false);
  const retimed = structuredClone(next);
  retimed.cameras[0]!.moveClips![0]!.start = 2;
  assert.equal(sameLocalStage(next, retimed), false);
  assert.equal(
    navigateStageHistory(navigateStageHistory(applied, "undo"), "redo").present
      .cameras[0]!.moveClips![0]!.id,
    "move",
  );
});

test("frontend recipe defaults match the shared write contract", () => {
  const stage = createLocalStage();
  const camera = stage.cameras[0]!;
  camera.moveClips = [
    {
      id: "defaults",
      presetId: "push-in",
      start: 0,
      duration: 2,
      startingPose: camera.pose,
    } as never,
  ];
  const clip = parseLocalStageValue(stage).cameras[0]!.moveClips![0]!;
  assert.equal(clip.algorithmVersion, 1);
  assert.equal(clip.name, "");
  assert.equal(clip.parameters.distance, 1);
  assert.deepEqual(clip.easing, { kind: "linear" });
});

test("retiming snaps only the edited endpoint and remaps the complete path", async () => {
  const { retimeCameraMove, sampleCameraMove } =
    await import("../src/canvas/stageCameraMoves.ts");
  const stage = createLocalStage();
  const clip = {
    id: "timing",
    name: "",
    presetId: "push-in" as const,
    algorithmVersion: 1 as const,
    start: 1.1,
    duration: 2,
    startingPose: stage.cameras[0]!.pose,
    parameters: { distance: 1 },
    easing: { kind: "linear" as const },
  };
  const moved = retimeCameraMove(clip, "move", 2.22, 30);
  assert.equal(moved.start, 2.233333333);
  assert.equal(moved.duration, 2);
  const left = retimeCameraMove(clip, "left", 0.75, 30, false);
  assert.deepEqual([left.start, left.duration], [0.75, 2.35]);
  const right = retimeCameraMove(clip, "right", 4.22, 30);
  assert.deepEqual([right.start, right.duration], [1.1, 3.133333333]);
  assert.deepEqual(sampleCameraMove(right, 1), sampleCameraMove(clip, 1));
  assert.deepEqual(sampleCameraMove(left, 0), sampleCameraMove(clip, 0));
  assert.equal(clip.duration, 2);
});
