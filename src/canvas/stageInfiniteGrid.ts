import * as THREE from "three";

export const STAGE_GRID_MINOR_SPACING = 1;
export const STAGE_GRID_MAJOR_SPACING = 5;
export const STAGE_GRID_FADE_START = 24;
export const STAGE_GRID_FADE_END = 72;

const STAGE_GRID_EXTENT = 180;

interface StageInfiniteGridState {
  readonly cameraPosition: { value: THREE.Vector3 };
}

export type StageInfiniteGrid = THREE.Mesh<
  THREE.PlaneGeometry,
  THREE.ShaderMaterial
>;

const gridStates = new WeakMap<StageInfiniteGrid, StageInfiniteGridState>();

const vertexShader = /* glsl */ `
  varying vec3 stageGridWorldPosition;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    stageGridWorldPosition = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 stageGridCameraPosition;
  uniform vec3 stageGridMinorColor;
  uniform vec3 stageGridMajorColor;
  uniform vec3 stageGridAxisColor;
  varying vec3 stageGridWorldPosition;

  float stageGridLine(vec2 worldCoordinate, float spacing, float width) {
    vec2 coordinate = worldCoordinate / spacing;
    vec2 derivative = max(fwidth(coordinate), vec2(0.0001));
    vec2 distanceToLine =
      abs(fract(coordinate - 0.5) - 0.5) / derivative;
    float nearestLine = min(distanceToLine.x, distanceToLine.y);
    return 1.0 - smoothstep(width, width + 1.0, nearestLine);
  }

  float stageGridAxis(float coordinate) {
    float derivative = max(fwidth(coordinate), 0.0001);
    return 1.0 - smoothstep(derivative, derivative * 2.5, abs(coordinate));
  }

  void main() {
    vec2 worldCoordinate = stageGridWorldPosition.xz;
    float minorLine = stageGridLine(
      worldCoordinate,
      ${STAGE_GRID_MINOR_SPACING.toFixed(1)},
      0.35
    );
    float majorLine = stageGridLine(
      worldCoordinate,
      ${STAGE_GRID_MAJOR_SPACING.toFixed(1)},
      0.65
    );

    // Suppress sub-pixel minor cells before they shimmer or form moire.
    vec2 minorDerivative = fwidth(
      worldCoordinate / ${STAGE_GRID_MINOR_SPACING.toFixed(1)}
    );
    float minorVisibility = 1.0 - smoothstep(
      0.35,
      0.8,
      max(minorDerivative.x, minorDerivative.y)
    );
    minorLine *= minorVisibility;

    float xAxis = stageGridAxis(stageGridWorldPosition.z);
    float zAxis = stageGridAxis(stageGridWorldPosition.x);
    float axisLine = max(xAxis, zAxis);
    float distanceFromCamera = distance(
      worldCoordinate,
      stageGridCameraPosition.xz
    );
    float distanceFade = 1.0 - smoothstep(
      ${STAGE_GRID_FADE_START.toFixed(1)},
      ${STAGE_GRID_FADE_END.toFixed(1)},
      distanceFromCamera
    );

    float minorAlpha = minorLine * 0.24;
    float majorAlpha = majorLine * 0.48;
    float axisAlpha = axisLine * 0.68;
    float alpha = max(max(minorAlpha, majorAlpha), axisAlpha) * distanceFade;
    if (alpha < 0.002) discard;

    vec3 color = mix(stageGridMinorColor, stageGridMajorColor, majorLine);
    color = mix(color, stageGridAxisColor, axisLine);
    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * Creates a viewport-only world-space grid. The plane is moved with each
 * rendering camera while the shader samples world coordinates, so cells and
 * axes remain fixed in the scene and the finite carrier plane is never seen.
 */
export function createStageInfiniteGrid(): StageInfiniteGrid {
  const state: StageInfiniteGridState = {
    cameraPosition: { value: new THREE.Vector3() },
  };
  const material = new THREE.ShaderMaterial({
    uniforms: {
      stageGridCameraPosition: state.cameraPosition,
      stageGridMinorColor: { value: new THREE.Color(0x3a3a3a) },
      stageGridMajorColor: { value: new THREE.Color(0x5a5a5a) },
      stageGridAxisColor: { value: new THREE.Color(0x7a7a7a) },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.toneMapped = false;
  const grid: StageInfiniteGrid = new THREE.Mesh(
    new THREE.PlaneGeometry(STAGE_GRID_EXTENT, STAGE_GRID_EXTENT),
    material,
  );
  grid.rotation.x = -Math.PI / 2;
  // Draw before other transparent scene content so transparent subjects can
  // still blend over the helper grid after the opaque depth pass.
  grid.renderOrder = -10;
  gridStates.set(grid, state);
  return grid;
}

/** Updates live uniforms and recenters the carrier plane without React work. */
export function updateStageInfiniteGrid(
  grid: StageInfiniteGrid,
  camera: THREE.Camera,
) {
  const state = gridStates.get(grid);
  if (!state) throw new Error("Unknown Director Stage infinite grid");
  camera.getWorldPosition(state.cameraPosition.value);
  grid.position.set(
    Math.round(state.cameraPosition.value.x / STAGE_GRID_MAJOR_SPACING) *
      STAGE_GRID_MAJOR_SPACING,
    0,
    Math.round(state.cameraPosition.value.z / STAGE_GRID_MAJOR_SPACING) *
      STAGE_GRID_MAJOR_SPACING,
  );
}
