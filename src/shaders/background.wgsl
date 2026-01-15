// Background fragment shader

struct GlobalUniforms {
    resolution: vec2f,
    dpr: f32,
    _pad0: f32,
    mouse: vec2f,
    mouseSpring: vec2f,
    shapeWidth: f32,
    shapeHeight: f32,
    shapeRadius: f32,
    shapeRoundness: f32,
    mergeRate: f32,
    showShape1: i32,
    glareAngle: f32,
    blurRadius: i32,
}

struct BgUniforms {
    bgType: i32,
    bgTextureReady: i32,
    bgTextureRatio: f32,
    shadowExpand: f32,
    shadowFactor: f32,
    _pad0: f32,
    shadowPosition: vec2f,
}

@group(0) @binding(0) var<uniform> globals: GlobalUniforms;
@group(0) @binding(1) var<uniform> bg: BgUniforms;
@group(0) @binding(2) var bgTexture: texture_2d<f32>;
@group(0) @binding(3) var bgSampler: sampler;

fn chessboard(uv: vec2f, size: f32, mode: i32) -> f32 {
    let yBars = step(size * 2.0, uv.y % (size * 4.0));
    let xBars = step(size * 2.0, uv.x % (size * 4.0));

    if (mode == 0) {
        return yBars;
    } else if (mode == 1) {
        return xBars;
    } else {
        return abs(yBars - xBars);
    }
}

fn halfColor(uv: vec2f) -> f32 {
    if (uv.y > 0.5) {
        return 1.0;
    } else {
        return 0.0;
    }
}

fn sdCircle(p: vec2f, r: f32) -> f32 {
    return length(p) - r;
}

fn superellipseCornerSDF(p_in: vec2f, r: f32, n: f32) -> f32 {
    let p = abs(p_in);
    let v = pow(pow(p.x, n) + pow(p.y, n), 1.0 / n);
    return v - r;
}

fn roundedRectSDF(p_in: vec2f, center: vec2f, width: f32, height: f32, cornerRadius: f32, n: f32) -> f32 {
    var p = p_in - center;
    let cr = cornerRadius * globals.dpr;
    let d = abs(p) - vec2f(width * globals.dpr, height * globals.dpr) * 0.5;

    var dist: f32;
    if (d.x > -cr && d.y > -cr) {
        let cornerCenter = sign(p) * (vec2f(width * globals.dpr, height * globals.dpr) * 0.5 - vec2f(cr));
        let cornerP = p - cornerCenter;
        dist = superellipseCornerSDF(cornerP, cr, n);
    } else {
        dist = min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
    }

    return dist;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
    let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn mainSDF(p1: vec2f, p2: vec2f, fragCoord: vec2f) -> f32 {
    let p1n = p1 + fragCoord / globals.resolution.y;
    let p2n = p2 + fragCoord / globals.resolution.y;

    var d1: f32;
    if (globals.showShape1 == 1) {
        d1 = sdCircle(p1n, 100.0 * globals.dpr / globals.resolution.y);
    } else {
        d1 = 1.0;
    }

    let d2 = roundedRectSDF(
        p2n,
        vec2f(0.0),
        globals.shapeWidth / globals.resolution.y,
        globals.shapeHeight / globals.resolution.y,
        globals.shapeRadius / globals.resolution.y,
        globals.shapeRoundness
    );

    return smin(d1, d2, globals.mergeRate);
}

fn getCoverUV(uv_in: vec2f, canvasAspect: f32, textureAspect: f32) -> vec2f {
    var uv = uv_in;
    if (canvasAspect > textureAspect) {
        let scale = textureAspect / canvasAspect;
        uv.y = uv.y * scale + 0.5 - 0.5 * scale;
    } else {
        let scale = canvasAspect / textureAspect;
        uv.x = uv.x * scale + 0.5 - 0.5 * scale;
    }
    return uv;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let u_resolution1x = globals.resolution / globals.dpr;
    var bgColor = vec3f(1.0);

    // Use fragCoord directly (Y-down) - the texture will be sampled with matching UV coords
    let pixelCoord = fragCoord.xy;

    if (bg.bgType <= 0) {
        // chessboard
        bgColor = vec3f(1.0 - chessboard(pixelCoord / globals.dpr, 20.0, 2) / 4.0);
    } else if (bg.bgType <= 1) {
        if (uv.x < 0.5 && uv.y > 0.5) {
            bgColor = vec3f(chessboard(pixelCoord / globals.dpr, 10.0, 0));
        } else if (uv.x > 0.5 && uv.y < 0.5) {
            bgColor = vec3f(chessboard(pixelCoord / globals.dpr, 10.0, 1));
        } else if (uv.x < 0.5 && uv.y < 0.5) {
            bgColor = vec3f(0.0);
        }
    } else if (bg.bgType <= 2) {
        bgColor = vec3f(halfColor(pixelCoord / globals.resolution) * 0.6 + 0.3);
    } else if (bg.bgType <= 11) {
        if (bg.bgTextureReady != 1) {
            // chessboard fallback
            bgColor = vec3f(1.0 - chessboard(pixelCoord / globals.dpr, 20.0, 2) / 4.0);
        } else {
            let coverUV = getCoverUV(uv, globals.resolution.x / globals.resolution.y, bg.bgTextureRatio);
            bgColor = textureSampleLevel(bgTexture, bgSampler, coverUV, 0.0).rgb;
        }
    }

    // draw shadow
    // Shadow offset (positive Y = down in Y-down coordinates)
    let shadowOffset = vec2f(bg.shadowPosition.x * globals.dpr, bg.shadowPosition.y * globals.dpr);
    // center of shape 1
    let p1 = (vec2f(0.0) - globals.resolution * 0.5 + shadowOffset) / globals.resolution.y;
    // center of shape 2
    let p2 = (vec2f(0.0) - globals.mouseSpring + shadowOffset) / globals.resolution.y;
    // merged shape
    let merged = mainSDF(p1, p2, pixelCoord);

    let shadow = exp(-1.0 / bg.shadowExpand * abs(merged) * u_resolution1x.y) * 0.6 * bg.shadowFactor;

    return vec4f(bgColor - vec3f(shadow), 1.0);
}
