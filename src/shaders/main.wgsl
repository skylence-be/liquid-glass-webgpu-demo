// Main glass effect fragment shader

const PI: f32 = 3.14159265359;
const N_R: f32 = 1.0 - 0.02;
const N_G: f32 = 1.0;
const N_B: f32 = 1.0 + 0.02;

// D65 white point
const D65_WHITE: vec3f = vec3f(0.95045592705, 1.0, 1.08905775076);

// RGB to XYZ matrix (row-major for WGSL)
const RGB_TO_XYZ_M_R0: vec3f = vec3f(0.4124, 0.2126, 0.0193);
const RGB_TO_XYZ_M_R1: vec3f = vec3f(0.3576, 0.7152, 0.1192);
const RGB_TO_XYZ_M_R2: vec3f = vec3f(0.1805, 0.0722, 0.9505);

const XYZ_TO_RGB_M_R0: vec3f = vec3f(3.2406255, -0.9689307, 0.0557101);
const XYZ_TO_RGB_M_R1: vec3f = vec3f(-1.537208, 1.8757561, -0.2040211);
const XYZ_TO_RGB_M_R2: vec3f = vec3f(-0.4986286, 0.0415175, 1.0569959);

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

struct MainUniforms {
    tint: vec4f,
    refThickness: f32,
    refFactor: f32,
    refDispersion: f32,
    refFresnelRange: f32,
    refFresnelHardness: f32,
    refFresnelFactor: f32,
    glareRange: f32,
    glareHardness: f32,
    glareConvergence: f32,
    glareOppositeFactor: f32,
    glareFactor: f32,
    blurEdge: i32,
    step: i32,
    _pad0: i32,
    _pad1: i32,
    _pad2: i32,
}

@group(0) @binding(0) var<uniform> globals: GlobalUniforms;
@group(0) @binding(1) var<uniform> main_uniforms: MainUniforms;
@group(0) @binding(2) var blurredBgTexture: texture_2d<f32>;
@group(0) @binding(3) var bgTexture: texture_2d<f32>;
@group(0) @binding(4) var textureSampler: sampler;

// SDF functions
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

// Normal calculation using gradient
fn getNormal(p1: vec2f, p2: vec2f, fragCoord: vec2f) -> vec2f {
    // Use fixed step size of 1 pixel (dpdx/dpdy would return ~1.0 for fragCoord)
    let h = vec2f(1.0, 1.0);

    let grad = vec2f(
        mainSDF(p1, p2, fragCoord + vec2f(h.x, 0.0)) - mainSDF(p1, p2, fragCoord - vec2f(h.x, 0.0)),
        mainSDF(p1, p2, fragCoord + vec2f(0.0, h.y)) - mainSDF(p1, p2, fragCoord - vec2f(0.0, h.y))
    ) / (2.0 * h);

    return grad * 1.414213562 * 1000.0;
}

// Color conversion functions
fn UNCOMPAND_SRGB(a: f32) -> f32 {
    if (a > 0.04045) {
        return pow((a + 0.055) / 1.055, 2.4);
    } else {
        return a / 12.92;
    }
}

fn COMPAND_RGB(a: f32) -> f32 {
    if (a <= 0.0031308) {
        return 12.92 * a;
    } else {
        return 1.055 * pow(a, 0.41666666666) - 0.055;
    }
}

fn SRGB_TO_RGB(srgb: vec3f) -> vec3f {
    return vec3f(UNCOMPAND_SRGB(srgb.x), UNCOMPAND_SRGB(srgb.y), UNCOMPAND_SRGB(srgb.z));
}

fn RGB_TO_SRGB(rgb: vec3f) -> vec3f {
    return vec3f(COMPAND_RGB(rgb.x), COMPAND_RGB(rgb.y), COMPAND_RGB(rgb.z));
}

fn RGB_TO_XYZ(rgb: vec3f) -> vec3f {
    return vec3f(
        dot(rgb, RGB_TO_XYZ_M_R0),
        dot(rgb, RGB_TO_XYZ_M_R1),
        dot(rgb, RGB_TO_XYZ_M_R2)
    );
}

fn XYZ_TO_RGB(xyz: vec3f) -> vec3f {
    return vec3f(
        dot(xyz, XYZ_TO_RGB_M_R0),
        dot(xyz, XYZ_TO_RGB_M_R1),
        dot(xyz, XYZ_TO_RGB_M_R2)
    );
}

fn SRGB_TO_XYZ(srgb: vec3f) -> vec3f {
    return RGB_TO_XYZ(SRGB_TO_RGB(srgb));
}

fn XYZ_TO_SRGB(xyz: vec3f) -> vec3f {
    return RGB_TO_SRGB(XYZ_TO_RGB(xyz));
}

fn XYZ_TO_LAB_F(x: f32) -> f32 {
    if (x > 0.00885645167) {
        return pow(x, 0.333333333);
    } else {
        return 7.78703703704 * x + 0.13793103448;
    }
}

fn XYZ_TO_LAB(xyz: vec3f) -> vec3f {
    let xyz_scaled = xyz / D65_WHITE;
    let xyz_f = vec3f(
        XYZ_TO_LAB_F(xyz_scaled.x),
        XYZ_TO_LAB_F(xyz_scaled.y),
        XYZ_TO_LAB_F(xyz_scaled.z)
    );
    return vec3f(
        116.0 * xyz_f.y - 16.0,
        500.0 * (xyz_f.x - xyz_f.y),
        200.0 * (xyz_f.y - xyz_f.z)
    );
}

fn SRGB_TO_LAB(srgb: vec3f) -> vec3f {
    return XYZ_TO_LAB(SRGB_TO_XYZ(srgb));
}

fn LAB_TO_LCH(Lab: vec3f) -> vec3f {
    return vec3f(Lab.x, sqrt(dot(Lab.yz, Lab.yz)), atan2(Lab.z, Lab.y) * 57.2957795131);
}

fn SRGB_TO_LCH(srgb: vec3f) -> vec3f {
    return LAB_TO_LCH(SRGB_TO_LAB(srgb));
}

fn LAB_TO_XYZ_F(x: f32) -> f32 {
    if (x > 0.206897) {
        return x * x * x;
    } else {
        return 0.12841854934 * (x - 0.137931034);
    }
}

fn LAB_TO_XYZ(Lab: vec3f) -> vec3f {
    let w = (Lab.x + 16.0) / 116.0;
    return D65_WHITE * vec3f(
        LAB_TO_XYZ_F(w + Lab.y / 500.0),
        LAB_TO_XYZ_F(w),
        LAB_TO_XYZ_F(w - Lab.z / 200.0)
    );
}

fn LAB_TO_SRGB(lab: vec3f) -> vec3f {
    return XYZ_TO_SRGB(LAB_TO_XYZ(lab));
}

fn LCH_TO_LAB(LCh: vec3f) -> vec3f {
    return vec3f(LCh.x, LCh.y * cos(LCh.z * 0.01745329251), LCh.y * sin(LCh.z * 0.01745329251));
}

fn LCH_TO_SRGB(lch: vec3f) -> vec3f {
    return LAB_TO_SRGB(LCH_TO_LAB(lch));
}

// Helper functions
fn hsv2rgb(c: vec3f) -> vec3f {
    let K = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    let p = abs(fract(vec3f(c.x) + K.xyz) * 6.0 - vec3f(K.w));
    return c.z * mix(vec3f(K.x), clamp(p - vec3f(K.x), vec3f(0.0), vec3f(1.0)), c.y);
}

fn vec2ToAngle(v: vec2f) -> f32 {
    var angle = atan2(v.y, v.x);
    if (angle < 0.0) {
        angle = angle + 2.0 * PI;
    }
    return angle;
}

fn vec2ToRgb(v: vec2f) -> vec3f {
    var angle = atan2(v.y, v.x);
    if (angle < 0.0) {
        angle = angle + 2.0 * PI;
    }
    let hue = angle / (2.0 * PI);
    let hsv = vec3f(hue, 1.0, 1.0);
    return hsv2rgb(hsv);
}

fn getTextureDispersion(
    blurredBg: texture_2d<f32>,
    bg: texture_2d<f32>,
    sampl: sampler,
    uv: vec2f,
    mixRate: f32,
    offset: vec2f,
    factor: f32
) -> vec4f {
    var pixel = vec4f(1.0);

    let bgR = textureSampleLevel(bg, sampl, uv + offset * (1.0 - (N_R - 1.0) * factor), 0.0).r;
    let bgG = textureSampleLevel(bg, sampl, uv + offset * (1.0 - (N_G - 1.0) * factor), 0.0).g;
    let bgB = textureSampleLevel(bg, sampl, uv + offset * (1.0 - (N_B - 1.0) * factor), 0.0).b;

    let blurR = textureSampleLevel(blurredBg, sampl, uv + offset * (1.0 - (N_R - 1.0) * factor), 0.0).r;
    let blurG = textureSampleLevel(blurredBg, sampl, uv + offset * (1.0 - (N_G - 1.0) * factor), 0.0).g;
    let blurB = textureSampleLevel(blurredBg, sampl, uv + offset * (1.0 - (N_B - 1.0) * factor), 0.0).b;

    pixel.r = mix(bgR, blurR, mixRate);
    pixel.g = mix(bgG, blurG, mixRate);
    pixel.b = mix(bgB, blurB, mixRate);

    return pixel;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
    let u_resolution1x = globals.resolution / globals.dpr;
    // Use fragCoord directly (Y-down coordinates, matching mouseSpring)
    let pixelCoord = fragCoord.xy;

    // center of shape 1
    let p1 = (vec2f(0.0) - globals.resolution * 0.5) / globals.resolution.y;
    // center of shape 2
    let p2 = (vec2f(0.0) - globals.mouseSpring) / globals.resolution.y;
    // merged shape
    let merged = mainSDF(p1, p2, pixelCoord);

    var outColor: vec4f;

    // Step 0-1: SDF visualization
    if (main_uniforms.step <= 0) {
        let px = 2.0 / globals.resolution.y;
        var col: vec3f;
        if (merged > 0.0) {
            col = vec3f(1.0) * merged;
        } else {
            col = vec3f(1.0) * -merged * 2.0;
        }
        col = col * 3.0;
        col = mix(col, vec3f(1.0), 1.0 - smoothstep(0.5 / u_resolution1x.y - px, 0.5 / u_resolution1x.y + px, abs(merged)));
        outColor = vec4f(col, 1.0);
    } else if (main_uniforms.step <= 1) {
        let px = 2.0 / globals.resolution.y;
        var col: vec3f;
        if (merged > 0.0) {
            col = vec3f(0.9, 0.6, 0.3);
        } else {
            col = vec3f(0.65, 0.85, 1.0);
        }
        col = col * (1.0 - exp(-0.03 * abs(merged) * u_resolution1x.y));
        col = col * (0.6 + 0.4 * smoothstep(-0.5, 0.5, cos(0.25 * abs(merged) * u_resolution1x.y * 2.0)));
        col = mix(col, vec3f(1.0), 1.0 - smoothstep(1.5 / u_resolution1x.y - px, 1.5 / u_resolution1x.y + px, abs(merged)));
        outColor = vec4f(col, 1.0);
    } else if (main_uniforms.step <= 2) {
        // Step 2: Normal visualization
        if (merged < 0.0) {
            let normal = getNormal(p1, p2, pixelCoord);
            let normalColor = vec2ToRgb(normal);
            let l = length(normal);
            outColor = vec4f(normalColor, l);
        } else {
            outColor = vec4f(vec3f(0.8), 0.0);
        }
    } else if (main_uniforms.step <= 3) {
        // Step 3: Edge factors
        if (merged < 0.0) {
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }
            if (nmerged < main_uniforms.refThickness) {
                outColor = vec4f(vec3f(edgeFactor), 1.0);
            } else {
                outColor = vec4f(vec3f(0.0), 1.0);
            }
        } else {
            outColor = vec4f(0.0);
        }
    } else if (main_uniforms.step <= 4) {
        // Step 4: Edge factor with normal
        if (merged < 0.0) {
            let normal = getNormal(p1, p2, pixelCoord);
            let normalColor = vec2ToRgb(normal);
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }
            outColor = vec4f(normalColor * edgeFactor * globals.dpr * length(normal), 1.0);
        } else {
            outColor = vec4f(0.0);
        }
    } else if (main_uniforms.step <= 5) {
        // Step 5: Blurred texture
        if (merged < 0.0) {
            outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv, 0.0);
        } else {
            outColor = textureSampleLevel(bgTexture, textureSampler, uv, 0.0);
        }
    } else if (main_uniforms.step <= 6) {
        // Step 6: Basic refraction
        if (merged < 0.0) {
            let normal = getNormal(p1, p2, pixelCoord);
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }
            if (edgeFactor <= 0.0) {
                outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv, 0.0);
            } else {
                let offset = -normal * edgeFactor * 0.05 * globals.dpr * vec2f(globals.resolution.y / u_resolution1x.x, 1.0);
                outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv + offset, 0.0);
            }
        } else {
            outColor = textureSampleLevel(bgTexture, textureSampler, uv, 0.0);
        }
    } else if (main_uniforms.step <= 7) {
        // Step 7: Refraction + Fresnel
        if (merged < 0.0) {
            let normal = getNormal(p1, p2, pixelCoord);
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }

            let fresnelFactor = clamp(
                pow(
                    1.0 + merged * u_resolution1x.y / 1500.0 * pow(500.0 / main_uniforms.refFresnelRange, 2.0) + main_uniforms.refFresnelHardness,
                    5.0
                ),
                0.0, 1.0
            );

            if (edgeFactor <= 0.0) {
                outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv, 0.0);
            } else {
                let offset = -normal * edgeFactor * 0.05 * globals.dpr * vec2f(globals.resolution.y / u_resolution1x.x, 1.0);
                let blurredPixel = textureSampleLevel(blurredBgTexture, textureSampler, uv + offset, 0.0);
                outColor = mix(blurredPixel, vec4f(1.0), fresnelFactor * main_uniforms.refFresnelFactor * 0.7);
            }
        } else {
            outColor = textureSampleLevel(bgTexture, textureSampler, uv, 0.0);
        }
    } else if (main_uniforms.step <= 8) {
        // Step 8: Refraction + Fresnel + Glare
        if (merged < 0.0) {
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }

            let fresnelFactor = clamp(
                pow(
                    1.0 + merged * u_resolution1x.y / 1500.0 * pow(500.0 / main_uniforms.refFresnelRange, 2.0) + main_uniforms.refFresnelHardness,
                    5.0
                ),
                0.0, 1.0
            );

            let glareGeoFactor = clamp(
                pow(
                    1.0 + merged * u_resolution1x.y / 1500.0 * pow(500.0 / main_uniforms.glareRange, 2.0) + main_uniforms.glareHardness,
                    5.0
                ),
                0.0, 1.0
            );

            if (edgeFactor <= 0.0) {
                outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv, 0.0);
            } else {
                let normal = getNormal(p1, p2, pixelCoord);
                let glareAngle = (vec2ToAngle(normalize(normal)) - PI / 4.0 + globals.glareAngle) * 2.0;
                var glareFarside = 0;
                if ((glareAngle > PI * (2.0 - 0.5) && glareAngle < PI * (4.0 - 0.5)) || glareAngle < PI * (0.0 - 0.5)) {
                    glareFarside = 1;
                }

                var glareAngleFactor = (0.5 + sin(glareAngle) * 0.5) * 1.0;
                if (glareFarside == 1) {
                    glareAngleFactor = glareAngleFactor * 0.8;
                } else {
                    glareAngleFactor = glareAngleFactor * 1.2;
                }
                glareAngleFactor = glareAngleFactor * main_uniforms.glareFactor;
                glareAngleFactor = clamp(pow(glareAngleFactor, 0.3 + main_uniforms.glareConvergence * 1.5), 0.0, 1.0);

                let offset = -normal * edgeFactor * 0.05 * globals.dpr * vec2f(globals.resolution.y / u_resolution1x.x, 1.0);
                let blurredPixel = textureSampleLevel(blurredBgTexture, textureSampler, uv + offset, 0.0);

                var tintLCH = SRGB_TO_LCH(mix(vec3f(1.0), main_uniforms.tint.rgb, main_uniforms.tint.a * 0.5));
                tintLCH.x = tintLCH.x + 20.0 * fresnelFactor * main_uniforms.refFresnelFactor;
                tintLCH.x = clamp(tintLCH.x, 0.0, 100.0);

                outColor = mix(blurredPixel, vec4f(1.0), fresnelFactor * main_uniforms.refFresnelFactor * 0.7);
                outColor = mix(outColor, vec4f(1.0), glareAngleFactor * glareGeoFactor);
            }
        } else {
            outColor = textureSampleLevel(bgTexture, textureSampler, uv, 0.0);
        }
    } else if (main_uniforms.step <= 9) {
        // Step 9: Full effect
        if (merged < 0.005) {
            let nmerged = -1.0 * (merged * u_resolution1x.y);
            let x_R_ratio = 1.0 - nmerged / main_uniforms.refThickness;
            let thetaI = asin(pow(x_R_ratio, 2.0));
            let thetaT = asin(1.0 / main_uniforms.refFactor * sin(thetaI));
            var edgeFactor = -1.0 * tan(thetaT - thetaI);
            if (nmerged >= main_uniforms.refThickness) {
                edgeFactor = 0.0;
            }

            if (edgeFactor <= 0.0) {
                outColor = textureSampleLevel(blurredBgTexture, textureSampler, uv, 0.0);
                outColor = mix(outColor, vec4f(main_uniforms.tint.rgb, 1.0), main_uniforms.tint.a * 0.8);
            } else {
                let edgeH = nmerged / main_uniforms.refThickness;
                let normal = getNormal(p1, p2, pixelCoord);

                var mixRate: f32;
                if (main_uniforms.blurEdge > 0) {
                    mixRate = 1.0;
                } else {
                    mixRate = edgeH;
                }

                let offset = -normal * edgeFactor * 0.05 * globals.dpr * vec2f(globals.resolution.y / (u_resolution1x.x * globals.dpr), 1.0);
                let blurredPixel = getTextureDispersion(blurredBgTexture, bgTexture, textureSampler, uv, mixRate, offset, main_uniforms.refDispersion);

                // basic tint
                outColor = mix(blurredPixel, vec4f(main_uniforms.tint.rgb, 1.0), main_uniforms.tint.a * 0.8);

                // add fresnel
                let fresnelFactor = clamp(
                    pow(
                        1.0 + merged * u_resolution1x.y / 1500.0 * pow(500.0 / main_uniforms.refFresnelRange, 2.0) + main_uniforms.refFresnelHardness,
                        5.0
                    ),
                    0.0, 1.0
                );

                var fresnelTintLCH = SRGB_TO_LCH(mix(vec3f(1.0), main_uniforms.tint.rgb, main_uniforms.tint.a * 0.5));
                fresnelTintLCH.x = fresnelTintLCH.x + 20.0 * fresnelFactor * main_uniforms.refFresnelFactor;
                fresnelTintLCH.x = clamp(fresnelTintLCH.x, 0.0, 100.0);

                outColor = mix(
                    outColor,
                    vec4f(LCH_TO_SRGB(fresnelTintLCH), 1.0),
                    fresnelFactor * main_uniforms.refFresnelFactor * 0.7 * length(normal)
                );

                // add glare
                let glareGeoFactor = clamp(
                    pow(
                        1.0 + merged * u_resolution1x.y / 1500.0 * pow(500.0 / main_uniforms.glareRange, 2.0) + main_uniforms.glareHardness,
                        5.0
                    ),
                    0.0, 1.0
                );

                let glareAngle = (vec2ToAngle(normalize(normal)) - PI / 4.0 + globals.glareAngle) * 2.0;
                var glareFarside = 0;
                if ((glareAngle > PI * (2.0 - 0.5) && glareAngle < PI * (4.0 - 0.5)) || glareAngle < PI * (0.0 - 0.5)) {
                    glareFarside = 1;
                }

                var glareAngleFactor: f32;
                if (glareFarside == 1) {
                    glareAngleFactor = (0.5 + sin(glareAngle) * 0.5) * 1.2 * main_uniforms.glareOppositeFactor * main_uniforms.glareFactor;
                } else {
                    glareAngleFactor = (0.5 + sin(glareAngle) * 0.5) * 1.2 * main_uniforms.glareFactor;
                }
                glareAngleFactor = clamp(pow(glareAngleFactor, 0.1 + main_uniforms.glareConvergence * 2.0), 0.0, 1.0);

                var glareTintLCH = SRGB_TO_LCH(mix(blurredPixel.rgb, main_uniforms.tint.rgb, main_uniforms.tint.a * 0.5));
                glareTintLCH.x = glareTintLCH.x + 150.0 * glareAngleFactor * glareGeoFactor;
                glareTintLCH.y = glareTintLCH.y + 30.0 * glareAngleFactor * glareGeoFactor;
                glareTintLCH.x = clamp(glareTintLCH.x, 0.0, 120.0);

                outColor = mix(
                    outColor,
                    vec4f(LCH_TO_SRGB(glareTintLCH), 1.0),
                    glareAngleFactor * glareGeoFactor * length(normal)
                );
            }
        } else {
            outColor = textureSampleLevel(bgTexture, textureSampler, uv, 0.0);
        }

        // smooth edge
        outColor = mix(outColor, textureSampleLevel(bgTexture, textureSampler, uv, 0.0), smoothstep(-0.001, 0.001, merged));
    }

    return outColor;
}
