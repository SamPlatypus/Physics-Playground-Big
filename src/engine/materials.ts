import * as THREE from 'three'

/**
 * Small shader patches on top of three's built-in materials. They keep the
 * stock lighting / shadow code paths (cheap and robust on mobile GPUs) and only
 * add the sci-fi touches: neon self-glow, fresnel rims, and anti-aliased grids.
 */

/** Uniforms shared by the opaque and the ice body materials (a theme retunes them live). */
export interface ShapeUniforms {
  uGlow: { value: number }
  uRim: { value: number }
  /** Per-element roughness, metalness and self-lit sheen, indexed by ELEMENT_INDEX. */
  uElemRough: { value: number[] }
  uElemMetal: { value: number[] }
  uElemSheen: { value: number[] }
  uGrain: { value: number }
  /** Emissive intensity of a fully hot metal body. */
  uGlowMax: { value: number }
  /** Fire looks, fixed warm colours in every theme: burning glow, a cooling ember's red, char tint. */
  uFire: { value: THREE.Color }
  uEmber: { value: THREE.Color }
  uChar: { value: THREE.Color }
  /** Emissive intensity of a burning body (an ember's glow scales it by T). */
  uFireMax: { value: number }
}

/**
 * Neon body material: instance colour feeds a faint self-glow plus a fresnel rim.
 *
 * Elements are per instance, through the `aMat` attribute (element index, glow
 * 0…1, wet sheen 0…1). Roughness, metalness and sheen are read from uniform
 * arrays indexed by the element, and the tint is already in the instance colour,
 * so one program serves every element and a theme switch only changes uniform
 * values. Wood adds a procedural grain; hot metal glows; melting ice turns glossy.
 *
 * Wood reuses the two value channels for fire: y is the fire glow (1 while burning,
 * T on an ember) and z the char amount (dark tint). Metal's y is its heat glow and
 * ice's z its wet sheen. The fire colours are uniforms too, fixed in every theme.
 */
export function createShapeMaterial(uniforms: ShapeUniforms, options: { transparent?: boolean } = {}): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    roughness: 0.36,
    metalness: 0.12,
    transparent: !!options.transparent,
    // Ice still writes depth: it is drawn after every opaque shape (so those show
    // through it), and its own instances occlude each other instead of blending
    // in an order that would flicker as the camera moves.
    depthWrite: true,
  })
  // Uniform objects are shared with the compiled shader, so themes can retune them live.
  material.userData.uniforms = uniforms
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aMat;\nvarying vec3 vMat;\nvarying vec3 vObjPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMat = aMat;\nvObjPos = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uGlow;
        uniform float uRim;
        uniform float uElemRough[4];
        uniform float uElemMetal[4];
        uniform float uElemSheen[4];
        uniform float uGrain;
        uniform float uGlowMax;
        uniform vec3 uFire;
        uniform vec3 uEmber;
        uniform vec3 uChar;
        uniform float uFireMax;
        varying vec3 vMat;
        varying vec3 vObjPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        int elem = int(vMat.x + 0.5);
        float wet = elem == 2 ? vMat.z : 0.0;
        if (elem == 1) {
          // Wood: soft growth rings, warped a little so they don't read as stripes.
          float ring = sin(vObjPos.y * 36.0 + sin(vObjPos.x * 5.0 + vObjPos.z * 3.0) * 2.4);
          diffuseColor.rgb *= 1.0 - uGrain * (0.5 + 0.5 * ring);
          // Char: burning wood darkens as it burns; charred wood and embers are near black.
          diffuseColor.rgb = mix(diffuseColor.rgb, uChar * (0.75 + 0.25 * ring), vMat.z * 0.92);
        }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(uElemRough[elem], 0.04, wet * 0.85);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = uElemMetal[elem];')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * (uGlow + rim * uRim + uElemSheen[elem] * (0.4 + rim));
        float glow = vMat.y;
        if (elem == 1) {
          // Fire: a burning body glows warm orange; an ember dims toward deep red as it cools.
          totalEmissiveRadiance += mix(uEmber, uFire, glow * glow) * glow * uFireMax;
        } else {
          // Hot metal: deep cherry red through orange to a bright yellow-orange as it heats.
          totalEmissiveRadiance += mix(vec3(1.0, 0.1, 0.02), vec3(1.0, 0.56, 0.16), glow * glow) * glow * uGlowMax;
        }
        // Melting ice: a thin water sheen along the silhouette.
        totalEmissiveRadiance += vec3(0.55, 0.8, 1.0) * wet * (0.08 + rim * 0.4);`,
      )
  }
  material.customProgramCacheKey = () => 'neon-shape-v3'
  return material
}

const GRID_GLSL = /* glsl */ `
float gridLine(vec2 p, float width) {
  vec2 d = fwidth(p);
  vec2 g = abs(fract(p - 0.5) - 0.5) / max(d, vec2(1e-4));
  return 1.0 - min(min(g.x, g.y) / width, 1.0);
}
`

/** Arena floor: lit + shadowed standard material with glowing 1 m grid and border. */
export function createFloorMaterial(halfX: number, halfZ: number): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1b2536'),
    roughness: 0.92,
    metalness: 0.0,
  })
  const uniforms = {
    uHalf: { value: new THREE.Vector2(halfX, halfZ) },
    uLine: { value: new THREE.Color('#38e1ff') },
    uLineStrength: { value: 1 },
  }
  material.userData.uniforms = uniforms
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGridPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGridPos = (modelMatrix * vec4(transformed, 1.0)).xz;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vGridPos;
        uniform vec2 uHalf;
        uniform vec3 uLine;
        uniform float uLineStrength;
        ${GRID_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float radial = length(vGridPos) / length(uHalf);
        diffuseColor.rgb *= 1.08 - 0.35 * radial;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // Lines on the half-metre offsets so the outermost lines sit on the glass.
        float minor = gridLine(vGridPos + 0.5, 1.0);
        float major = gridLine((vGridPos + 0.5) / 4.0, 1.4);
        vec2 edgeDist = uHalf - abs(vGridPos);
        float border = 1.0 - smoothstep(0.0, 0.18, min(edgeDist.x, edgeDist.y));
        float centre = 1.0 - smoothstep(0.0, 0.05, abs(length(vGridPos) - 1.2));
        totalEmissiveRadiance += uLine * uLineStrength * (minor * 0.11 + major * 0.08 + border * 0.9 + centre * 0.12);`,
      )
  }
  material.customProgramCacheKey = () => 'arena-floor-v2'
  return material
}

/** Unlit outer ground that fades into the void. */
export function createOuterGroundMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color('#060a12') })
  const uniforms = { uLine: { value: new THREE.Color('#1f6f8b') } }
  material.userData.uniforms = uniforms
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGridPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvGridPos = (modelMatrix * vec4(transformed, 1.0)).xz;',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vGridPos;
        uniform vec3 uLine;
        ${GRID_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float fade = 1.0 - smoothstep(6.0, 30.0, length(vGridPos));
        float line = gridLine((vGridPos + 0.5) / 2.0, 1.0);
        diffuseColor.rgb += uLine * line * 0.35 * fade;`,
      )
  }
  material.customProgramCacheKey = () => 'outer-ground-v1'
  return material
}

/** Semi-transparent containment glass with fresnel sheen and glowing panel borders. */
export function createGlassMaterial(options: { verticalGradient: boolean }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color('#4fd8ff') },
      uOpacity: { value: 0.035 },
      uVertical: { value: options.verticalGradient ? 1 : 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uVertical;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        float facing = abs(dot(normalize(vNormalW), normalize(vViewDir)));
        float fresnel = pow(1.0 - facing, 3.0);
        vec2 e = min(vUv, 1.0 - vUv);
        float edge = min(e.x, e.y);
        float border = 1.0 - smoothstep(0.0, 0.025, edge);
        float base = uVertical * (1.0 - smoothstep(0.0, 0.35, vUv.y)) * 0.06;
        float alpha = uOpacity + fresnel * 0.12 + border * 0.28 + base;
        vec3 col = uColor * (0.55 + fresnel * 0.8 + border * 0.9 + base * 4.0);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.6));
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}
