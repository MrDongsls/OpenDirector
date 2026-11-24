import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  createStageInfiniteGrid,
  STAGE_GRID_FADE_END,
  STAGE_GRID_FADE_START,
  STAGE_GRID_MAJOR_SPACING,
  updateStageInfiniteGrid,
} from "../src/canvas/stageInfiniteGrid.ts";

test("infinite grid uses derivative anti-aliasing and distance fade", () => {
  const grid = createStageInfiniteGrid();

  assert.match(grid.material.fragmentShader, /fwidth\(coordinate\)/);
  assert.match(grid.material.fragmentShader, /minorVisibility/);
  assert.match(grid.material.fragmentShader, /stageGridWorldPosition\.xz/);
  assert.match(
    grid.material.fragmentShader,
    new RegExp(
      `${STAGE_GRID_FADE_START.toFixed(1)}[\\s\\S]*${STAGE_GRID_FADE_END.toFixed(1)}`,
    ),
  );
  assert.equal(grid.material.transparent, true);
  assert.equal(grid.material.depthWrite, false);
  assert.equal(grid.material.toneMapped, false);
  assert.equal(grid.rotation.x, -Math.PI / 2);
});

test("infinite grid follows each rendering camera on major-cell boundaries", () => {
  const grid = createStageInfiniteGrid();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(12.6, 8, -7.6);
  const cameraUniform = grid.material.uniforms.stageGridCameraPosition!.value;

  updateStageInfiniteGrid(grid, camera);

  assert.deepEqual(grid.position.toArray(), [15, 0, -10]);
  assert.deepEqual((cameraUniform as THREE.Vector3).toArray(), [12.6, 8, -7.6]);
  camera.position.set(-2.6, 4, 2.4);
  updateStageInfiniteGrid(grid, camera);
  assert.deepEqual(grid.position.toArray(), [-STAGE_GRID_MAJOR_SPACING, 0, 0]);
  assert.equal(
    grid.material.uniforms.stageGridCameraPosition!.value,
    cameraUniform,
    "camera updates reuse the live uniform vector",
  );
});
