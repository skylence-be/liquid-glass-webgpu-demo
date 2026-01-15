// Horizontal blur fragment shader

const MAX_BLUR_RADIUS: i32 = 200;

struct BlurUniforms {
    resolution: vec2f,
    blurRadius: i32,
    _pad0: i32,
}

// Storage buffer for blur weights (up to 201 floats)
@group(0) @binding(0) var<uniform> blur: BlurUniforms;
@group(0) @binding(1) var<storage, read> blurWeights: array<f32>;
@group(0) @binding(2) var prevPassTexture: texture_2d<f32>;
@group(0) @binding(3) var textureSampler: sampler;

@fragment
fn main(@builtin(position) fragCoord: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let texelSize = 1.0 / blur.resolution;
    var color = textureSampleLevel(prevPassTexture, textureSampler, uv, 0.0) * blurWeights[0];

    for (var i = 1; i <= blur.blurRadius; i = i + 1) {
        let w = blurWeights[i];
        let offset = vec2f(f32(i) * texelSize.x, 0.0);
        color = color + textureSampleLevel(prevPassTexture, textureSampler, uv + offset, 0.0) * w;
        color = color + textureSampleLevel(prevPassTexture, textureSampler, uv - offset, 0.0) * w;
    }

    return color;
}
