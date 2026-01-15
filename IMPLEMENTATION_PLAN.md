# Liquid Glass WebGPU - Implementation Plan

## Overview

This project ports the Liquid Glass Studio rendering from WebGL2 to WebGPU. The original implementation uses a multi-pass rendering pipeline to create a realistic glass/refraction effect.

## Architecture

### Original WebGL2 Pipeline

```
bgPass (background) → vBlurPass (vertical blur) → hBlurPass (horizontal blur) → mainPass (glass effect)
```

### WebGPU Migration Strategy

| WebGL2 Component | WebGPU Equivalent |
|-----------------|-------------------|
| `WebGL2RenderingContext` | `GPUDevice` + `GPUQueue` |
| `WebGLProgram` | `GPURenderPipeline` |
| `WebGLFramebuffer` | `GPUTexture` + `GPUTextureView` |
| `WebGLTexture` | `GPUTexture` + `GPUSampler` |
| `WebGLBuffer` (uniforms) | `GPUBuffer` with bind groups |
| `WebGLVertexArrayObject` | Vertex buffer layouts in pipeline |
| GLSL ES 3.0 shaders | WGSL shaders |

## Implementation Steps

### Phase 1: Project Setup
- [x] Create Vite + React + TypeScript project
- [x] Install dependencies (leva, @react-spring/web, @webgpu/types)
- [ ] Configure TypeScript for WebGPU types
- [ ] Set up project structure

### Phase 2: Shader Conversion (GLSL → WGSL)

#### 2.1 Vertex Shader
Convert the simple fullscreen quad vertex shader:
- Input: `a_position` (vec4)
- Output: `v_uv` (vec2), `gl_Position`

#### 2.2 Background Shader (fragment-bg.glsl)
Key features to port:
- Chessboard/bars/half patterns
- SDF functions (circle, rounded rect, superellipse)
- Shadow calculation
- Texture sampling with aspect ratio correction

#### 2.3 Blur Shaders (vblur + hblur)
- Separable Gaussian blur
- Dynamic kernel weights via uniform array
- Max radius: 200 pixels

#### 2.4 Main Glass Shader (fragment-main.glsl)
Complex shader with:
- SDF merging with smooth minimum
- Normal calculation (gradient-based)
- Refraction with Snell's law
- Chromatic dispersion (R/G/B offset)
- Fresnel reflection
- Glare effect (angle-based)
- Color space conversions (sRGB ↔ XYZ ↔ LAB ↔ LCH)

### Phase 3: WebGPU Infrastructure (GPUUtils.ts)

Create utility classes:

```typescript
// Core classes to implement:
class WebGPUContext        // Device, queue, canvas context management
class ShaderModule         // WGSL shader compilation
class RenderPipeline       // Pipeline creation and caching
class UniformBuffer        // Uniform data management with bind groups
class RenderTexture        // Framebuffer equivalent
class TextureLoader        // Image/video texture handling
class MultiPassRenderer    // Orchestrates render passes
```

### Phase 4: React Integration (App.tsx)

- Initialize WebGPU device and canvas
- Create render passes and pipelines
- Set up uniform buffers and bind groups
- Port render loop (requestAnimationFrame)
- Handle texture loading (images/videos)
- Integrate with Leva controls

### Phase 5: UI Components

Copy and adapt:
- `Controls.tsx` - Leva control definitions
- `components/` - UI components
- `assets/` - Background images/videos
- `App.module.scss` - Styles

## Key Technical Challenges

### 1. Uniform Management
**WebGL2**: Individual `glUniform*()` calls
**WebGPU**: Structured uniform buffers with bind groups

```wgsl
// Example uniform block structure
struct GlobalUniforms {
    resolution: vec2f,
    dpr: f32,
    mouse: vec2f,
    mouseSpring: vec2f,
    // ... more uniforms
}

@group(0) @binding(0) var<uniform> globals: GlobalUniforms;
```

### 2. Texture Sampling
**WebGL2**: `sampler2D` with implicit sampler state
**WebGPU**: Explicit `texture_2d` + `sampler` bindings

```wgsl
@group(0) @binding(1) var bgTexture: texture_2d<f32>;
@group(0) @binding(2) var bgSampler: sampler;

// Usage:
let color = textureSample(bgTexture, bgSampler, uv);
```

### 3. Blur Kernel Array
**WebGL2**: `uniform float u_blurWeights[201]`
**WebGPU**: Storage buffer or split into multiple uniform buffers (16KB limit)

### 4. Fragment Position
**WebGL2**: `gl_FragCoord`
**WebGPU**: `@builtin(position)` in fragment input

### 5. Derivatives (dFdx/dFdy)
**WebGL2**: `dFdx()`, `dFdy()`
**WebGPU**: `dpdx()`, `dpdy()` (require `derivative_uniformity`)

## File Structure

```
liquid-glass-webgpu/
├── src/
│   ├── App.tsx                    # Main component with WebGPU render loop
│   ├── Controls.tsx               # Leva controls (copy from original)
│   ├── utils/
│   │   ├── GPUUtils.ts           # WebGPU utility classes
│   │   └── index.ts              # Helper functions
│   ├── shaders/
│   │   ├── vertex.wgsl           # Vertex shader
│   │   ├── background.wgsl       # Background pass
│   │   ├── blur-h.wgsl           # Horizontal blur
│   │   ├── blur-v.wgsl           # Vertical blur
│   │   └── main.wgsl             # Main glass effect
│   ├── components/               # UI components (copy from original)
│   └── assets/                   # Images/videos (copy from original)
├── package.json
└── tsconfig.json
```

## Uniform Buffer Layout

### Global Uniforms (all passes)
```
offset 0:   resolution (vec2f)      - 8 bytes
offset 8:   dpr (f32)               - 4 bytes
offset 12:  padding                 - 4 bytes
offset 16:  mouse (vec2f)           - 8 bytes
offset 24:  mouseSpring (vec2f)     - 8 bytes
offset 32:  shapeWidth (f32)        - 4 bytes
offset 36:  shapeHeight (f32)       - 4 bytes
offset 40:  shapeRadius (f32)       - 4 bytes
offset 44:  shapeRoundness (f32)    - 4 bytes
offset 48:  mergeRate (f32)         - 4 bytes
offset 52:  showShape1 (i32)        - 4 bytes
offset 56:  glareAngle (f32)        - 4 bytes
offset 60:  blurRadius (i32)        - 4 bytes
```

### Background Pass Uniforms
```
offset 0:   bgType (i32)            - 4 bytes
offset 4:   bgTextureReady (i32)    - 4 bytes
offset 8:   bgTextureRatio (f32)    - 4 bytes
offset 12:  shadowExpand (f32)      - 4 bytes
offset 16:  shadowFactor (f32)      - 4 bytes
offset 20:  padding                 - 4 bytes
offset 24:  shadowPosition (vec2f)  - 8 bytes
```

### Main Pass Uniforms
```
offset 0:   tint (vec4f)            - 16 bytes
offset 16:  refThickness (f32)      - 4 bytes
offset 20:  refFactor (f32)         - 4 bytes
offset 24:  refDispersion (f32)     - 4 bytes
offset 28:  refFresnelRange (f32)   - 4 bytes
offset 32:  refFresnelHardness (f32)- 4 bytes
offset 36:  refFresnelFactor (f32)  - 4 bytes
offset 40:  glareRange (f32)        - 4 bytes
offset 44:  glareHardness (f32)     - 4 bytes
offset 48:  glareConvergence (f32)  - 4 bytes
offset 52:  glareOppositeFactor (f32)- 4 bytes
offset 56:  glareFactor (f32)       - 4 bytes
offset 60:  blurEdge (i32)          - 4 bytes
offset 64:  step (i32)              - 4 bytes
```

## Testing Strategy

1. **Incremental Testing**: Test each shader independently
2. **Visual Comparison**: Compare output with WebGL2 version
3. **Debug Steps**: Use the STEP uniform to visualize intermediate results
4. **Performance**: Compare frame times between WebGL2 and WebGPU

## Browser Support

WebGPU is supported in:
- Chrome 113+ (desktop)
- Edge 113+
- Firefox (behind flag)
- Safari 17+ (macOS Sonoma+)

Add fallback message for unsupported browsers.
