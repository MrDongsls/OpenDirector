import * as THREE from "three";
import type { StageTransform, Vector3Value } from "./stageDocument.ts";
import {
  STAGE_GROUND_NAME,
  STAGE_LIGHT_NAMES,
  type StageEnvironmentDescriptor,
} from "./stageEnvironment.ts";
import { updateStageGroundFade } from "./stageGroundFade.ts";
export interface LoadedStageAsset {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
}

export function applyStageEnvironment(
  scene: THREE.Scene,
  descriptor: StageEnvironmentDescriptor,
  groundVisible = descriptor.ground.visible,
  renderer?: THREE.WebGLRenderer,
) {
  scene.background = new THREE.Color(descriptor.backgroundColor);
  if (renderer) {
    renderer.toneMapping = THREE.LinearToneMapping;
    renderer.toneMappingExposure = descriptor.exposure;
  }
  const ground = scene.getObjectByName(STAGE_GROUND_NAME);
  if (
    ground instanceof THREE.Mesh &&
    ground.material instanceof THREE.MeshStandardMaterial
  ) {
    ground.material.color.set(descriptor.ground.color);
    updateStageGroundFade(
      ground.material,
      descriptor.backgroundColor,
      descriptor.backgroundAsset === null,
    );
    ground.visible = groundVisible;
  }
  for (const light of Object.values(descriptor.lights)) {
    const object = scene.getObjectByName(STAGE_LIGHT_NAMES[light.id]);
    if (!(object instanceof THREE.Light)) continue;
    object.color.set(light.color);
    object.intensity = light.intensity;
    object.position.set(light.position.x, light.position.y, light.position.z);
    object.castShadow = light.castShadow;
  }
}

export const vector = (value: THREE.Vector3 | THREE.Euler): Vector3Value => ({
  x: value.x,
  y: value.y,
  z: value.z,
});

export function applyTransform(object: THREE.Object3D, value: StageTransform) {
  object.position.set(value.position.x, value.position.y, value.position.z);
  object.rotation.set(value.rotation.x, value.rotation.y, value.rotation.z);
  object.scale.set(value.scale.x, value.scale.y, value.scale.z);
}

export function disposeObject(object: THREE.Object3D) {
  const materials = new Set<THREE.Material>();
  object.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      (Array.isArray(child.material)
        ? child.material
        : [child.material]
      ).forEach((material) => materials.add(material));
    }
  });
  materials.forEach((material) => material.dispose());
}
