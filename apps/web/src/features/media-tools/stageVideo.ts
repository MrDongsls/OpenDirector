import * as THREE from "three";
import { clone as cloneSkinnedObject } from "three/addons/utils/SkeletonUtils.js";
import type { AssetRef } from "../../contracts/generated.ts";
import type { StageObject } from "./stageDocument.ts";
import { applyTransform, type LoadedStageAsset } from "./stageThreeScene.ts";
import type { StageEnvironmentDescriptor } from "./stageEnvironment.ts";
export async function applyStageBackground(
  scene: THREE.Scene,
  descriptor: StageEnvironmentDescriptor,
  resolveAssetUrl: (asset: AssetRef) => Promise<string>,
  isCurrent: () => boolean = () => true,
) {
  scene.background = new THREE.Color(descriptor.backgroundColor);
  if (!descriptor.backgroundAsset) return false;
  try {
    const url = await resolveAssetUrl(descriptor.backgroundAsset);
    const texture = await new THREE.TextureLoader().loadAsync(url);
    if (!isCurrent()) {
      texture.dispose();
      return false;
    }
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.userData.stageBackgroundAssetId = descriptor.backgroundAsset.assetId;
    scene.background = texture;
    return true;
  } catch {
    return false;
  }
}

export function cloneImportedAsset(
  value: StageObject,
  loaded: LoadedStageAsset,
): THREE.Group {
  const group = new THREE.Group();
  group.userData.objectId = value.id;
  group.userData.objectKind = value.kind;
  group.userData.assetSource = value.source;
  group.add(cloneSkinnedObject(loaded.scene));
  applyTransform(group, value);
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return group;
}
