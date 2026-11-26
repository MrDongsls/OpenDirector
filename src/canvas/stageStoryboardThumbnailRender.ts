import * as THREE from "three";
import type { StageSample, Vector3Value } from "./stageDocument.ts";

/** The live viewport a thumbnail is pictured from. The pass borrows its canvas for
 * one frame and leaves everything as it found it. */
export interface StageStoryboardThumbnailViewport {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  /** Hide what only the viewport shows, and return how to put it back. */
  hideViewport: () => () => void;
  /** Pose the scene's objects as a sample has them at its time. */
  pose: (sample: StageSample) => void;
  /** Put the scene back as the viewport shows it now, and draw that frame. */
  show: () => void;
}

/** As far as the viewport's cameras see. */
const NEAR = 0.05;
const FAR = 1000;

/** Pose a camera as a sample has it, the way the viewport's preview cameras are
 * posed: the authored up vector first, then the look at its target, the roll on top. */
function poseCamera(
  camera: THREE.PerspectiveCamera,
  sample: StageSample,
  up: Vector3Value,
  aspect: number,
) {
  camera.aspect = aspect;
  camera.fov = sample.camera.fov;
  camera.position.set(
    sample.camera.position.x,
    sample.camera.position.y,
    sample.camera.position.z,
  );
  camera.up.set(up.x, up.y, up.z);
  camera.lookAt(
    sample.camera.target.x,
    sample.camera.target.y,
    sample.camera.target.z,
  );
  camera.rotateZ(sample.camera.roll ?? 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/**
 * Picture one frame of the live scene, through a camera of its own.
 *
 * The frame is drawn into a corner of the canvas the viewport owns, at exactly the
 * size it is read back at, and copied out from there. Drawing to that canvas is what
 * the viewport itself does, so the picture has the viewport's tone mapping and
 * colour; a render target would give it neither. The canvas is not resized, and
 * nothing of this frame stays on it: whatever happens, the viewport's own frame is
 * drawn again before this returns, in the same task, so no other frame is ever seen.
 */
export function captureStageStoryboardThumbnail(
  viewport: StageStoryboardThumbnailViewport,
  sample: StageSample,
  up: Vector3Value,
  size: { width: number; height: number },
): string {
  const { renderer, scene } = viewport;
  const camera = new THREE.PerspectiveCamera(
    sample.camera.fov,
    size.width / size.height,
    NEAR,
    FAR,
  );
  poseCamera(camera, sample, up, size.width / size.height);
  const previous = {
    viewport: renderer.getViewport(new THREE.Vector4()),
    scissor: renderer.getScissor(new THREE.Vector4()),
    scissorTest: renderer.getScissorTest(),
  };
  const restoreViewport = viewport.hideViewport();
  try {
    viewport.pose(sample);
    // The corner in the canvas's own units. The drawing buffer is that times the
    // pixel ratio, so the picture comes out at `size` device pixels exactly.
    const ratio = renderer.getPixelRatio();
    const height = Math.round(size.height * ratio);
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, size.width / ratio, size.height / ratio);
    renderer.setScissor(0, 0, size.width / ratio, size.height / ratio);
    renderer.render(scene, camera);
    const picture = document.createElement("canvas");
    picture.width = size.width;
    picture.height = size.height;
    const context = picture.getContext("2d");
    if (!context) throw new Error("Stage thumbnail canvas is unavailable");
    // WebGL counts from the bottom-left corner of the canvas, a 2D context from the top.
    const source = renderer.domElement;
    context.drawImage(
      source,
      0,
      source.height - height,
      Math.round(size.width * ratio),
      height,
      0,
      0,
      size.width,
      size.height,
    );
    return picture.toDataURL("image/png");
  } finally {
    renderer.setViewport(previous.viewport);
    renderer.setScissor(previous.scissor);
    renderer.setScissorTest(previous.scissorTest);
    restoreViewport();
    viewport.show();
  }
}
