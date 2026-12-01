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

test("lateral translation preserves a captured fixed target and parallel sightlines translate both endpoints", () => {
  for (const viewingPolicy of ["fixed-target", "parallel-sightline"] as const) {
    const stage = createLocalStage();
    const camera = stage.cameras[0]!;
    camera.pose = { position: {x: 0,y: 2,z: 10}, target: {x: 0,y: 2,z: 0}, fov: 45 };
    camera.moveClips = [{id: "truck",name: "",presetId: "lateral",algorithmVersion: 1,start: 1,duration: 2,
      startingPose: structuredClone(camera.pose),parameters: {distance: 4,direction: "right",viewingPolicy},easing: {kind: "linear"}}];
    const reopened = parseLocalStageValue(stage);
    for (const [time,x] of [[1,0],[2,2],[3,4],[6,4]]) {
      const pose = sampleStageCamera(reopened,camera.id,time!);
      assert.deepEqual(pose.position, {x,y: 2,z: 10});
      assert.deepEqual(pose.target, {x: viewingPolicy === "fixed-target" ? 0 : x,y: 2,z: 0});
    }
  }
});

test("elevation reaches measured endpoints, duration scales speed, easing changes progress, and unowned channels remain editable", async () => {
  const {editStageCameraAt, sampleStageCameraUp} = await import("../src/canvas/stageDocument.ts");
  for (const presetId of ["rise", "descend"] as const) {
    for (const viewingPolicy of ["fixed-target","parallel-sightline"] as const) {
      const stage=createLocalStage(), camera=stage.cameras[0]!;
      camera.pose={position:{x:0,y:2,z:10},target:{x:0,y:2,z:0},fov:45};
      camera.channels!.up=[{id:"up",time:0,value:{x:0,y:1,z:0}},{id:"bank",time:6,value:{x:.6,y:1,z:0}}];
      camera.moveClips=[{id:"elevate",name:"",presetId,algorithmVersion:1,start:1,duration:4,startingPose:structuredClone(camera.pose),parameters:{distance:4,viewingPolicy},easing:{kind:"linear"}}];
      const parsed=parseLocalStageValue(stage), sign=presetId === "rise" ? 1 : -1;
      assert.deepEqual(sampleStageCamera(parsed,camera.id,1).position,{x:0,y:2,z:10});
      assert.deepEqual(sampleStageCamera(parsed,camera.id,3).position,{x:0,y:2+sign*2,z:10});
      assert.deepEqual(sampleStageCamera(parsed,camera.id,5).position,{x:0,y:2+sign*4,z:10});
      assert.equal(sampleStageCamera(parsed,camera.id,3).target.y,viewingPolicy === "fixed-target" ? 2 : 2+sign*2);
      assert.deepEqual(sampleStageCameraUp(parsed,camera.id,3),{x:.3,y:1,z:0});
      const lens=editStageCameraAt(parsed,camera.id,3,{fov:35});
      assert.equal(sampleStageCamera(lens,camera.id,3).fov,35);
      const faster=structuredClone(parsed); faster.cameras[0]!.moveClips![0]!.duration=2;
      assert.equal(sampleStageCamera(faster,camera.id,2).position.y,2+sign*2);
      assert.equal(sampleStageCamera(faster,camera.id,3).position.y,2+sign*4);
      const eased=structuredClone(parsed); eased.cameras[0]!.moveClips![0]!.easing={kind:"bezier",controlPoints:[0.42,0,0.58,1]};
      const quarter=Math.abs(sampleStageCamera(eased,camera.id,2).position.y-2);
      assert.ok(quarter>.51 && quarter<.53,"independent cubic ease-in/out quarter sample is approximately 0.129162 × 4 m");
    }
  }
});

test("translation admission rejects ambiguous lateral axes, missing policies and target crossings inside the path", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:0,z:0},target:{x:0,y:1,z:0},fov:45};
  camera.moveClips=[{id:"cross",name:"",presetId:"rise",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:2,viewingPolicy:"fixed-target"},easing:{kind:"linear"}}];
  assert.throws(()=>parseLocalStageValue(stage));
  camera.moveClips[0]!.parameters.viewingPolicy="parallel-sightline";
  assert.equal(sampleStageCamera(parseLocalStageValue(stage),camera.id,3).target.y,3);
  camera.moveClips[0]!.presetId="lateral";camera.moveClips[0]!.parameters.direction="right";
  assert.throws(()=>parseLocalStageValue(stage));
  camera.moveClips[0]!.presetId="rise";delete camera.moveClips[0]!.parameters.viewingPolicy;
  assert.throws(()=>parseLocalStageValue(stage));
});

test("lateral direction uses the opening horizontal sightline, including diagonal and elevated compositions", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:3,y:7,z:4},target:{x:0,y:2,z:0},fov:45};
  camera.moveClips=[{id:"diagonal",name:"",presetId:"lateral",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:5,direction:"left",viewingPolicy:"parallel-sightline"},easing:{kind:"linear"}}];
  const parsed=parseLocalStageValue(stage);
  assert.deepEqual(sampleStageCamera(parsed,camera.id,2).position,{x:1,y:7,z:5.5});
  assert.deepEqual(sampleStageCamera(parsed,camera.id,3).position,{x:-1,y:7,z:7});
  assert.deepEqual(sampleStageCamera(parsed,camera.id,3).target,{x:-4,y:2,z:3});
});

test("orbit and half arc follow a world Y circle with a rotating sightline, preserving the opening pose", () => {
  for (const presetId of ["orbit", "half-arc"] as const) {
    const stage=createLocalStage(), camera=stage.cameras[0]!;
    camera.pose={position:{x:2,y:3,z:12},target:{x:3,y:1,z:2},fov:45};
    camera.moveClips=[{id:"arc",name:"",presetId,algorithmVersion:1,start:1,duration:2,startingPose:structuredClone(camera.pose),parameters:{distance:1,center:{x:2,y:0,z:2},orbitDirection:"clockwise",sweep:180},easing:{kind:"linear"}}];
    const parsed=parseLocalStageValue(stage);
    const start=sampleStageCamera(parsed,camera.id,1),mid=sampleStageCamera(parsed,camera.id,2),end=sampleStageCamera(parsed,camera.id,3);
    assert.deepEqual(start,camera.pose);
    assert.ok(Math.abs(mid.position.x-12)<1e-10 && Math.abs(mid.position.z-2)<1e-10);
    assert.ok(Math.abs(mid.target.x-2)<1e-10 && Math.abs(mid.target.z-1)<1e-10);
    assert.ok(Math.abs(end.position.x-2)<1e-10 && Math.abs(end.position.z+8)<1e-10);
    assert.equal(mid.position.y,3);assert.equal(mid.target.y,1);
    assert.deepEqual(sampleStageCamera(parsed,camera.id,6),end);
  }
});

test("orbit recipes validate radius and angles, reverse direction and preserve independent channels and history", async () => {
  const {sameLocalStage,sampleStageCameraUp,editStageCameraAt}=await import("../src/canvas/stageDocument.ts");
  const {prepareStageStoryboardThumbnailKeys}=await import("../src/canvas/stageStoryboardThumbnail.ts");
  const {createStageHistory,commitStageHistory,navigateStageHistory}=await import("../src/canvas/stageHistory.ts");
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:2,z:10},target:{x:0,y:1,z:0},fov:45};
  camera.channels!.up=[{id:"up",time:0,value:{x:0,y:1,z:0}},{id:"bank",time:6,value:{x:.6,y:1,z:0}}];
  camera.channels!.focalLength=[{id:"wide",time:0,value:45},{id:"tight",time:6,value:30}];
  camera.moveClips=[{id:"arc",name:"",presetId:"orbit",algorithmVersion:1,start:1,duration:2,startingPose:structuredClone(camera.pose),parameters:{distance:1,center:{x:0,y:1,z:0},orbitDirection:"counterclockwise",sweep:180},easing:{kind:"linear"}}];
  const parsed=parseLocalStageValue(stage),mid=sampleStageCamera(parsed,camera.id,2);
  assert.ok(Math.abs(mid.position.x+10)<1e-10 && Math.abs(mid.position.z)<1e-10);
  assert.deepEqual(mid.target,camera.pose.target);assert.equal(mid.fov,40);
  assert.ok(Math.abs(sampleStageCameraUp(parsed,camera.id,2).x-.2)<1e-10);
  assert.equal(sampleStageCamera(editStageCameraAt(parsed,camera.id,2,{fov:35}),camera.id,2).fov,35);
  assert.throws(()=>editStageCameraAt(parsed,camera.id,2,{target:{x:1,y:1,z:0}}));
  const block={id:"shot",cameraId:camera.id,start:2,duration:1};
  for (const change of [{sweep:90},{center:{x:1,y:1,z:0}},{orbitDirection:"clockwise" as const}]) {
    const edited=structuredClone(parsed);Object.assign(edited.cameras[0]!.moveClips![0]!.parameters,change);
    assert.equal(sameLocalStage(parsed,edited),false);
    assert.notEqual(prepareStageStoryboardThumbnailKeys(parsed,0)(block),prepareStageStoryboardThumbnailKeys(edited,0)(block));
    const history=commitStageHistory(createStageHistory(parsed),edited);
    assert.ok(sameLocalStage(navigateStageHistory(history,"undo").present,parsed));
    assert.ok(sameLocalStage(navigateStageHistory(navigateStageHistory(history,"undo"),"redo").present,edited));
  }
  for (const change of [{sweep:0},{sweep:361},{sweep:NaN},{center:{x:0,y:0,z:10}},{center:undefined},{orbitDirection:undefined}]) {
    const invalid=structuredClone(parsed);Object.assign(invalid.cameras[0]!.moveClips![0]!.parameters,change);
    assert.throws(()=>parseLocalStageValue(invalid));
  }
  const half=structuredClone(parsed);half.cameras[0]!.moveClips![0]!.presetId="half-arc";half.cameras[0]!.moveClips![0]!.parameters.sweep=90;
  assert.throws(()=>parseLocalStageValue(half));
  const full=structuredClone(parsed);full.cameras[0]!.moveClips![0]!.parameters.sweep=360;
  assert.ok(Math.abs(sampleStageCamera(parseLocalStageValue(full),camera.id,2).position.z+10)<1e-10,"full-circle midpoint cannot be an endpoint interpolation");
});

test("orbit admission rejects finite centers whose derived circular bounds overflow", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.moveClips=[{id:"overflow",name:"",presetId:"orbit",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:1,center:{x:-1e308,y:0,z:-1e308},orbitDirection:"clockwise",sweep:360},easing:{kind:"linear"}}];
  assert.throws(()=>parseLocalStageValue(stage));
});

test("orbit rejects a finite center that collapses camera and target together at its midpoint", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:0,z:10},target:{x:0,y:0,z:0},fov:45};
  camera.moveClips=[{id:"collapse",name:"",presetId:"orbit",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:1,center:{x:1e18,y:0,z:0},orbitDirection:"clockwise",sweep:180},easing:{kind:"linear"}}];
  // At90°, both coordinates round to(1e18,0,1e18), losing the10m viewing vector.
  const midpoint=sampleStageCamera(stage,camera.id,2);
  assert.deepEqual(midpoint.position,midpoint.target);
  assert.throws(()=>parseLocalStageValue(stage));
});

test("spiral rise rotates and elevates the captured camera and target with independent measured height", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:2,y:3,z:12},target:{x:3,y:1,z:2},fov:45};
  camera.moveClips=[{id:"spiral",name:"",presetId:"spiral-rise",algorithmVersion:1,start:1,duration:2,startingPose:structuredClone(camera.pose),parameters:{distance:1,center:{x:2,y:0,z:2},orbitDirection:"clockwise",sweep:180,height:4},easing:{kind:"linear"}}];
  const parsed=parseLocalStageValue(stage);
  assert.deepEqual(sampleStageCamera(parsed,camera.id,1),camera.pose);
  const mid=sampleStageCamera(parsed,camera.id,2),end=sampleStageCamera(parsed,camera.id,3);
  assert.ok(Math.abs(mid.position.x-12)<1e-10 && Math.abs(mid.position.z-2)<1e-10);
  assert.ok(Math.abs(mid.target.x-2)<1e-10 && Math.abs(mid.target.z-1)<1e-10);
  assert.equal(mid.position.y,5);assert.equal(mid.target.y,3);
  assert.equal(end.position.y,7);assert.equal(end.target.y,5);
  assert.deepEqual(sampleStageCamera(parsed,camera.id,6),end);
});

test("spiral height edits invalidate history and thumbnails; easing and either stretch retain the complete path", async () => {
  const {sameLocalStage}=await import("../src/canvas/stageDocument.ts");
  const {retimeCameraMove}=await import("../src/canvas/stageCameraMoves.ts");
  const {prepareStageStoryboardThumbnailKeys}=await import("../src/canvas/stageStoryboardThumbnail.ts");
  const {createStageHistory,commitStageHistory,navigateStageHistory}=await import("../src/canvas/stageHistory.ts");
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:3,z:10},target:{x:0,y:1,z:0},fov:45};
  camera.channels!.focalLength=[{id:"a",time:0,value:45},{id:"b",time:6,value:30}];
  camera.channels!.up=[{id:"u",time:0,value:{x:0,y:1,z:0}},{id:"v",time:6,value:{x:.6,y:1,z:0}}];
  camera.moveClips=[{id:"s",name:"",presetId:"spiral-rise",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:1,center:{x:0,y:0,z:0},orbitDirection:"counterclockwise",sweep:180,height:4},easing:{kind:"bezier",controlPoints:[1/3,0,2/3,0]}}];
  const parsed=parseLocalStageValue(stage),mid=sampleStageCamera(parsed,camera.id,2);
  // x(t)=t, y(t)=t^3: halfway in time is 1/8 path progress (22.5 degrees and .5m).
  assert.ok(Math.abs(mid.position.x+3.82683432365)<1e-4);assert.ok(Math.abs(mid.position.y-3.5)<1e-4);
  assert.equal(mid.fov,40);
  for(const [edge,time] of [["left",0],["right",5]] as const){
    const stretched=structuredClone(parsed);stretched.cameras[0]!.moveClips![0]=retimeCameraMove(camera.moveClips[0]!,edge,time,24,false);
    const clip=stretched.cameras[0]!.moveClips![0]!;
    const sample=sampleStageCamera(parseLocalStageValue(stretched),camera.id,clip.start+clip.duration/2);
    assert.deepEqual(sample.position,mid.position);assert.deepEqual(sample.target,mid.target);
    assert.ok(Math.abs(sampleStageCamera(stretched,camera.id,clip.start+clip.duration).position.y-7)<1e-4);
  }
  const edited=structuredClone(parsed);edited.cameras[0]!.moveClips![0]!.parameters.height=6;
  assert.equal(sameLocalStage(parsed,edited),false);
  const shot={id:"shot",cameraId:camera.id,start:2,duration:1};
  assert.notEqual(prepareStageStoryboardThumbnailKeys(parsed,0)(shot),prepareStageStoryboardThumbnailKeys(edited,0)(shot));
  const history=commitStageHistory(createStageHistory(parsed),edited);
  assert.ok(sameLocalStage(navigateStageHistory(history,"undo").present,parsed));
  assert.ok(sameLocalStage(navigateStageHistory(navigateStageHistory(history,"undo"),"redo").present,edited));
  for(const height of [undefined,0,-1,10001,NaN,Infinity]){
    const invalid=structuredClone(parsed);invalid.cameras[0]!.moveClips![0]!.parameters.height=height;
    assert.throws(()=>parseLocalStageValue(invalid));
  }
  for(const y of [-1e308,1e308]){
    const invalid=structuredClone(parsed);invalid.cameras[0]!.pose.position.y=y;invalid.cameras[0]!.pose.target.y=y;invalid.cameras[0]!.moveClips![0]!.startingPose=structuredClone(invalid.cameras[0]!.pose);
    assert.throws(()=>parseLocalStageValue(invalid));
  }
});


test("spiral admission proves orientation over the entire yaw and independent up animation", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:2,z:10},target:{x:0,y:1,z:0},fov:45};
  camera.moveClips=[{id:"s",name:"",presetId:"spiral-rise",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:1,center:{x:0,y:0,z:0},orbitDirection:"clockwise",sweep:360,height:4},easing:{kind:"linear"}}];
  camera.channels!.up=[{id:"u",time:0,value:{x:0,y:1,z:0}},{id:"v",time:6,value:{x:.6,y:1,z:0}}];
  assert.doesNotThrow(()=>parseLocalStageValue(stage));
  for(const up of [{x:0,y:0,z:0},{x:0,y:.1,z:1}]){
    const invalid=structuredClone(stage);invalid.cameras[0]!.channels!.up=[{id:"bad",time:0,value:up}];
    assert.throws(()=>parseLocalStageValue(invalid));
  }
  camera.channels!.up[1]!.value={x:0,y:-1,z:0};
  assert.throws(()=>parseLocalStageValue(stage));
});


test("spiral accepts safe horizontal static up and rejects an interior collinearity with valid endpoints", () => {
  const stage=createLocalStage(),camera=stage.cameras[0]!;
  camera.pose={position:{x:0,y:2,z:10},target:{x:0,y:1,z:0},fov:45};
  camera.channels!.up=[{id:"horizontal",time:0,value:{x:1,y:0,z:0}}];
  camera.moveClips=[{id:"s",name:"",presetId:"spiral-rise",algorithmVersion:1,start:1,duration:2,startingPose:camera.pose,parameters:{distance:1,center:{x:0,y:0,z:0},orbitDirection:"clockwise",sweep:180,height:4},easing:{kind:"linear"}}];
  assert.doesNotThrow(()=>parseLocalStageValue(stage));
  // A horizontal sightline meets horizontal X up at90 degrees, while endpoints face +/-Z.
  camera.pose.target.y=2;camera.moveClips[0]!.startingPose=structuredClone(camera.pose);
  assert.throws(()=>parseLocalStageValue(stage));
});
