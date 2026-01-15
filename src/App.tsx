import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WebGPUContext,
  MultiPassRenderer,
  UniformBuffer,
  StorageBuffer,
  TextureLoader,
  createPlaceholderTexture,
} from './utils/GPUUtils';
import { computeGaussianKernelByRadius } from './utils';
import { Controller } from '@react-spring/web';
import { useControls, folder, Leva } from 'leva';

// Import shaders
import vertexShader from './shaders/vertex.wgsl?raw';
import backgroundShader from './shaders/background.wgsl?raw';
import blurHShader from './shaders/blur-h.wgsl?raw';
import blurVShader from './shaders/blur-v.wgsl?raw';
import mainShader from './shaders/main.wgsl?raw';

import './App.css';

// Uniform buffer layouts (must match WGSL struct layouts with proper alignment)
const GLOBAL_UNIFORMS_SIZE = 64; // Aligned size
const BG_UNIFORMS_SIZE = 32;
const BLUR_UNIFORMS_SIZE = 16;
const MAIN_UNIFORMS_SIZE = 80;
const MAX_BLUR_RADIUS = 200;

// Background options
const BACKGROUNDS = [
  { label: 'Chessboard', value: 0, url: null },
  { label: 'Bars', value: 1, url: null },
  { label: 'Half', value: 2, url: null },
  { label: 'Buildings', value: 3, url: '/backgrounds/bg-buildings.png' },
  { label: 'Tahoe Dark', value: 4, url: '/backgrounds/bg-tahoe-dark.webp' },
  { label: 'Tahoe Light', value: 5, url: '/backgrounds/bg-tahoe-light.webp' },
  { label: 'Text', value: 6, url: '/backgrounds/bg-text.jpg' },
  { label: 'Tim Cook', value: 7, url: '/backgrounds/bg-timcook.png' },
  { label: 'Grid', value: 8, url: '/backgrounds/bg-grid.png' },
];

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [gpuSupported, setGpuSupported] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [canvasInfo, setCanvasInfo] = useState({
    width: Math.max(Math.min(window.innerWidth, window.innerHeight) - 150, 600),
    height: Math.max(Math.min(window.innerWidth, window.innerHeight) - 150, 600),
    dpr: window.devicePixelRatio,
  });
  const canvasInfoRef = useRef(canvasInfo);
  canvasInfoRef.current = canvasInfo;

  // Leva controls
  const [controls] = useControls(() => ({
    bgType: {
      label: 'Background',
      value: 0,
      options: BACKGROUNDS.reduce((acc, bg) => ({ ...acc, [bg.label]: bg.value }), {}),
    },
    refThickness: { label: 'Ref Thickness', min: 1, max: 80, step: 0.01, value: 20 },
    refFactor: { label: 'Ref Factor', min: 1, max: 4, step: 0.01, value: 1.4 },
    refDispersion: { label: 'Dispersion', min: 0, max: 50, step: 0.01, value: 7 },
    refFresnelRange: { label: 'Fresnel Range', min: 0, max: 100, step: 0.01, value: 30 },
    refFresnelHardness: { label: 'Fresnel Hardness', min: 0, max: 100, step: 0.01, value: 20 },
    refFresnelFactor: { label: 'Fresnel Factor', min: 0, max: 100, step: 0.01, value: 20 },
    glareRange: { label: 'Glare Range', min: 0, max: 100, step: 0.01, value: 30 },
    glareHardness: { label: 'Glare Hardness', min: 0, max: 100, step: 0.01, value: 20 },
    glareFactor: { label: 'Glare Factor', min: 0, max: 120, step: 0.01, value: 90 },
    glareConvergence: { label: 'Glare Convergence', min: 0, max: 100, step: 0.01, value: 50 },
    glareOppositeFactor: { label: 'Glare Opposite', min: 0, max: 100, step: 0.01, value: 80 },
    glareAngle: { label: 'Glare Angle', min: -180, max: 180, step: 0.01, value: -45 },
    blurRadius: { label: 'Blur Radius', min: 1, max: 200, step: 1, value: 1 },
    blurEdge: { label: 'Blur Edge', value: true },
    tint: { label: 'Tint', value: { r: 255, g: 255, b: 255, a: 0 } },
    shadowExpand: { label: 'Shadow Expand', min: 2, max: 100, step: 0.01, value: 25 },
    shadowFactor: { label: 'Shadow Factor', min: 0, max: 100, step: 0.01, value: 15 },
    ['Shape']: folder({
      shapeWidth: { label: 'Width', min: 20, max: 800, step: 1, value: 200 },
      shapeHeight: { label: 'Height', min: 20, max: 800, step: 1, value: 200 },
      shapeRadius: { label: 'Radius', min: 1, max: 100, step: 0.1, value: 80 },
      shapeRoundness: { label: 'Roundness', min: 2, max: 7, step: 0.01, value: 5 },
      mergeRate: { label: 'Merge Rate', min: 0, max: 0.3, step: 0.01, value: 0.05 },
      showShape1: { label: 'Show Circle', value: true },
    }),
    ['Animation']: folder({
      springSizeFactor: { label: 'Spring Factor', min: 0, max: 50, step: 0.01, value: 10 },
    }, { collapsed: true }),
    ['Debug']: folder({
      step: { label: 'Step', value: 9, min: 0, max: 9, step: 1 },
    }, { collapsed: true }),
  }));

  const stateRef = useRef<{
    ctx: WebGPUContext | null;
    renderer: MultiPassRenderer | null;
    canvasPointerPos: { x: number; y: number };
    mouseSpring: Controller<{ x: number; y: number }>;
    mouseSpringSpeed: { x: number; y: number };
    lastMouseSpringValue: { x: number; y: number };
    lastMouseSpringTime: number | null;
    controls: typeof controls;
    blurWeights: number[];
    globalUniformBuffer: UniformBuffer | null;
    bgUniformBuffer: UniformBuffer | null;
    blurUniformBuffer: UniformBuffer | null;
    mainUniformBuffer: UniformBuffer | null;
    blurWeightsBuffer: StorageBuffer | null;
    placeholderTexture: GPUTexture | null;
    textureLoader: TextureLoader | null;
    bgTexture: GPUTexture | null;
    bgTextureRatio: number;
    bgTextureReady: boolean;
    currentBgType: number;
  }>({
    ctx: null,
    renderer: null,
    canvasPointerPos: { x: 0, y: 0 },
    mouseSpring: new Controller({
      x: 0,
      y: 0,
      onChange: (c) => {
        if (!stateRef.current.lastMouseSpringTime) {
          stateRef.current.lastMouseSpringTime = Date.now();
          stateRef.current.lastMouseSpringValue = c.value;
          return;
        }
        const now = Date.now();
        const lastValue = stateRef.current.lastMouseSpringValue;
        const dt = now - stateRef.current.lastMouseSpringTime;
        const dx = {
          x: c.value.x - lastValue.x,
          y: c.value.y - lastValue.y,
        };
        const speed = {
          x: dx.x / dt,
          y: dx.y / dt,
        };
        if (Math.abs(speed.x) > 1e10 || Math.abs(speed.y) > 1e10) {
          speed.x = 0;
          speed.y = 0;
        }
        stateRef.current.mouseSpringSpeed = speed;
        stateRef.current.lastMouseSpringValue = c.value;
        stateRef.current.lastMouseSpringTime = now;
      },
    }),
    mouseSpringSpeed: { x: 0, y: 0 },
    lastMouseSpringValue: { x: 0, y: 0 },
    lastMouseSpringTime: null,
    controls,
    blurWeights: computeGaussianKernelByRadius(1),
    globalUniformBuffer: null,
    bgUniformBuffer: null,
    blurUniformBuffer: null,
    mainUniformBuffer: null,
    blurWeightsBuffer: null,
    placeholderTexture: null,
    textureLoader: null,
    bgTexture: null,
    bgTextureRatio: 1,
    bgTextureReady: false,
    currentBgType: -1,
  });

  stateRef.current.controls = controls;

  // Load background texture when bgType changes
  useEffect(() => {
    const bgInfo = BACKGROUNDS.find(bg => bg.value === controls.bgType);
    if (!bgInfo || !bgInfo.url || !stateRef.current.textureLoader || !stateRef.current.ctx) {
      stateRef.current.bgTextureReady = false;
      stateRef.current.currentBgType = controls.bgType;
      return;
    }

    if (stateRef.current.currentBgType === controls.bgType && stateRef.current.bgTextureReady) {
      return; // Already loaded
    }

    stateRef.current.bgTextureReady = false;
    stateRef.current.currentBgType = controls.bgType;

    stateRef.current.textureLoader.loadFromURL(bgInfo.url).then(({ texture, ratio }) => {
      if (stateRef.current.bgTexture) {
        stateRef.current.bgTexture.destroy();
      }
      stateRef.current.bgTexture = texture;
      stateRef.current.bgTextureRatio = ratio;
      stateRef.current.bgTextureReady = true;
    }).catch(err => {
      console.error('Failed to load background texture:', err);
    });
  }, [controls.bgType]);
  stateRef.current.blurWeights = computeGaussianKernelByRadius(controls.blurRadius);

  const centerizeCanvas = useCallback(() => {
    // Center the canvas on the screen
    const canvas = canvasRef.current;
    if (!canvas) return;
    const info = canvasInfoRef.current;
    canvas.style.left = `${(window.innerWidth - info.width) / 2}px`;
    canvas.style.top = `${(window.innerHeight - info.height) / 2}px`;
  }, []);

  // Check WebGPU support
  useEffect(() => {
    if (navigator.gpu) {
      setGpuSupported(true);
    } else {
      setGpuSupported(false);
      setError('WebGPU is not supported in this browser. Please use Chrome 113+ or Edge 113+.');
    }
  }, []);

  // Resize handler
  useEffect(() => {
    const onResize = () => {
      setCanvasInfo((v) => ({
        ...v,
        dpr: window.devicePixelRatio,
      }));
      centerizeCanvas();
    };
    window.addEventListener('resize', onResize);
    onResize();
    return () => window.removeEventListener('resize', onResize);
  }, [centerizeCanvas]);

  // Initialize WebGPU and render loop
  useEffect(() => {
    if (!gpuSupported || !canvasRef.current) return;

    const canvas = canvasRef.current;
    let raf: number | null = null;
    let isDisposed = false;

    const init = async () => {
      try {
        // Initialize WebGPU context
        const ctx = await WebGPUContext.create(canvas);
        stateRef.current.ctx = ctx;

        // Create renderer
        const renderer = new MultiPassRenderer(ctx);
        stateRef.current.renderer = renderer;

        // Create uniform buffers
        const globalUniformBuffer = new UniformBuffer(ctx.device, GLOBAL_UNIFORMS_SIZE);
        const bgUniformBuffer = new UniformBuffer(ctx.device, BG_UNIFORMS_SIZE);
        const blurUniformBuffer = new UniformBuffer(ctx.device, BLUR_UNIFORMS_SIZE);
        const mainUniformBuffer = new UniformBuffer(ctx.device, MAIN_UNIFORMS_SIZE);

        stateRef.current.globalUniformBuffer = globalUniformBuffer;
        stateRef.current.bgUniformBuffer = bgUniformBuffer;
        stateRef.current.blurUniformBuffer = blurUniformBuffer;
        stateRef.current.mainUniformBuffer = mainUniformBuffer;

        // Create storage buffer for blur weights
        const blurWeightsBuffer = new StorageBuffer(ctx.device, (MAX_BLUR_RADIUS + 1) * 4);
        stateRef.current.blurWeightsBuffer = blurWeightsBuffer;

        // Create placeholder texture
        const placeholderTexture = createPlaceholderTexture(ctx.device);
        stateRef.current.placeholderTexture = placeholderTexture;

        // Create texture loader
        const textureLoader = new TextureLoader(ctx.device);
        stateRef.current.textureLoader = textureLoader;

        // Add render passes
        // Background pass
        renderer.addPass('bgPass', vertexShader, backgroundShader, [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ]);

        // Vertical blur pass
        renderer.addPass('vBlurPass', vertexShader, blurVShader, [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ]);

        // Horizontal blur pass
        renderer.addPass('hBlurPass', vertexShader, blurHShader, [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ]);

        // Main pass (output to screen)
        renderer.addPass('mainPass', vertexShader, mainShader, [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ], true);

        // Pointer move handler
        const onPointerMove = (e: PointerEvent) => {
          const rect = canvas.getBoundingClientRect();
          // Use Y-down coordinates (0 at top) to match WebGPU's fragCoord
          stateRef.current.canvasPointerPos = {
            x: (e.clientX - rect.left) * canvasInfo.dpr,
            y: (e.clientY - rect.top) * canvasInfo.dpr,
          };
          stateRef.current.mouseSpring.start(stateRef.current.canvasPointerPos);
        };
        canvas.addEventListener('pointermove', onPointerMove);

        // Render loop
        const render = () => {
          if (isDisposed) return;
          raf = requestAnimationFrame(render);

          const currentCanvasInfo = {
            width: canvasInfo.width * canvasInfo.dpr,
            height: canvasInfo.height * canvasInfo.dpr,
          };

          // Resize if needed
          if (canvas.width !== currentCanvasInfo.width || canvas.height !== currentCanvasInfo.height) {
            ctx.resize(currentCanvasInfo.width, currentCanvasInfo.height);
            renderer.resize(currentCanvasInfo.width, currentCanvasInfo.height);
          }

          const ctrls = stateRef.current.controls;
          const mouseSpring = stateRef.current.mouseSpring.get();
          const shapeSizeSpring = {
            x: ctrls.shapeWidth + (Math.abs(stateRef.current.mouseSpringSpeed.x) * ctrls.shapeWidth * ctrls.springSizeFactor) / 100,
            y: ctrls.shapeHeight + (Math.abs(stateRef.current.mouseSpringSpeed.y) * ctrls.shapeHeight * ctrls.springSizeFactor) / 100,
          };

          // Update global uniforms
          const globalData = new ArrayBuffer(GLOBAL_UNIFORMS_SIZE);
          const globalView = new DataView(globalData);
          globalView.setFloat32(0, currentCanvasInfo.width, true);
          globalView.setFloat32(4, currentCanvasInfo.height, true);
          globalView.setFloat32(8, canvasInfo.dpr, true);
          // padding at 12
          globalView.setFloat32(16, stateRef.current.canvasPointerPos.x, true);
          globalView.setFloat32(20, stateRef.current.canvasPointerPos.y, true);
          globalView.setFloat32(24, mouseSpring.x, true);
          globalView.setFloat32(28, mouseSpring.y, true);
          globalView.setFloat32(32, shapeSizeSpring.x, true);
          globalView.setFloat32(36, shapeSizeSpring.y, true);
          globalView.setFloat32(40, (Math.min(shapeSizeSpring.x, shapeSizeSpring.y) / 2) * ctrls.shapeRadius / 100, true);
          globalView.setFloat32(44, ctrls.shapeRoundness, true);
          globalView.setFloat32(48, ctrls.mergeRate, true);
          globalView.setInt32(52, ctrls.showShape1 ? 1 : 0, true);
          globalView.setFloat32(56, (ctrls.glareAngle * Math.PI) / 180, true);
          globalView.setInt32(60, ctrls.blurRadius, true);
          globalUniformBuffer.write(globalData);

          // Update background uniforms
          const bgData = new ArrayBuffer(BG_UNIFORMS_SIZE);
          const bgView = new DataView(bgData);
          bgView.setInt32(0, ctrls.bgType, true); // bgType
          bgView.setInt32(4, stateRef.current.bgTextureReady ? 1 : 0, true); // bgTextureReady
          bgView.setFloat32(8, stateRef.current.bgTextureRatio, true); // bgTextureRatio
          bgView.setFloat32(12, ctrls.shadowExpand, true);
          bgView.setFloat32(16, ctrls.shadowFactor / 100, true);
          // padding at 20
          bgView.setFloat32(24, 0, true); // shadowPosition.x
          bgView.setFloat32(28, 10, true); // shadowPosition.y
          bgUniformBuffer.write(bgData);

          // Update blur uniforms
          const blurData = new ArrayBuffer(BLUR_UNIFORMS_SIZE);
          const blurView = new DataView(blurData);
          blurView.setFloat32(0, currentCanvasInfo.width, true);
          blurView.setFloat32(4, currentCanvasInfo.height, true);
          blurView.setInt32(8, ctrls.blurRadius, true);
          blurUniformBuffer.write(blurData);

          // Update blur weights
          const weights = stateRef.current.blurWeights;
          const weightsArray = new Float32Array(MAX_BLUR_RADIUS + 1);
          for (let i = 0; i < weights.length; i++) {
            weightsArray[i] = weights[i];
          }
          blurWeightsBuffer.write(weightsArray);

          // Update main uniforms
          const mainData = new ArrayBuffer(MAIN_UNIFORMS_SIZE);
          const mainView = new DataView(mainData);
          mainView.setFloat32(0, ctrls.tint.r / 255, true);
          mainView.setFloat32(4, ctrls.tint.g / 255, true);
          mainView.setFloat32(8, ctrls.tint.b / 255, true);
          mainView.setFloat32(12, ctrls.tint.a, true);
          mainView.setFloat32(16, ctrls.refThickness, true);
          mainView.setFloat32(20, ctrls.refFactor, true);
          mainView.setFloat32(24, ctrls.refDispersion, true);
          mainView.setFloat32(28, ctrls.refFresnelRange, true);
          mainView.setFloat32(32, ctrls.refFresnelHardness / 100, true);
          mainView.setFloat32(36, ctrls.refFresnelFactor / 100, true);
          mainView.setFloat32(40, ctrls.glareRange, true);
          mainView.setFloat32(44, ctrls.glareHardness / 100, true);
          mainView.setFloat32(48, ctrls.glareConvergence / 100, true);
          mainView.setFloat32(52, ctrls.glareOppositeFactor / 100, true);
          mainView.setFloat32(56, ctrls.glareFactor / 100, true);
          mainView.setInt32(60, ctrls.blurEdge ? 1 : 0, true);
          mainView.setInt32(64, ctrls.step, true);
          mainUniformBuffer.write(mainData);

          // Create bind groups
          const sampler = renderer.getSampler();
          const bgPass = renderer.getPass('bgPass')!;
          const vBlurPass = renderer.getPass('vBlurPass')!;
          const hBlurPass = renderer.getPass('hBlurPass')!;
          const mainPass = renderer.getPass('mainPass')!;

          // Use loaded bg texture if available, otherwise use placeholder
          const bgTextureToUse = stateRef.current.bgTextureReady && stateRef.current.bgTexture
            ? stateRef.current.bgTexture
            : placeholderTexture;

          const bgBindGroup = ctx.device.createBindGroup({
            layout: bgPass.bindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: globalUniformBuffer.buffer } },
              { binding: 1, resource: { buffer: bgUniformBuffer.buffer } },
              { binding: 2, resource: bgTextureToUse.createView() },
              { binding: 3, resource: sampler },
            ],
          });

          const bgTexView = bgPass.getOutputView()!;
          const vBlurBindGroup = ctx.device.createBindGroup({
            layout: vBlurPass.bindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: blurUniformBuffer.buffer } },
              { binding: 1, resource: { buffer: blurWeightsBuffer.buffer } },
              { binding: 2, resource: bgTexView },
              { binding: 3, resource: sampler },
            ],
          });

          const vBlurTexView = vBlurPass.getOutputView()!;
          const hBlurBindGroup = ctx.device.createBindGroup({
            layout: hBlurPass.bindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: blurUniformBuffer.buffer } },
              { binding: 1, resource: { buffer: blurWeightsBuffer.buffer } },
              { binding: 2, resource: vBlurTexView },
              { binding: 3, resource: sampler },
            ],
          });

          const hBlurTexView = hBlurPass.getOutputView()!;
          const mainBindGroup = ctx.device.createBindGroup({
            layout: mainPass.bindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: globalUniformBuffer.buffer } },
              { binding: 1, resource: { buffer: mainUniformBuffer.buffer } },
              { binding: 2, resource: hBlurTexView },
              { binding: 3, resource: bgTexView },
              { binding: 4, resource: sampler },
            ],
          });

          const bindGroups = new Map([
            ['bgPass', bgBindGroup],
            ['vBlurPass', vBlurBindGroup],
            ['hBlurPass', hBlurBindGroup],
            ['mainPass', mainBindGroup],
          ]);

          // Render
          const screenView = ctx.context.getCurrentTexture().createView();
          renderer.render(bindGroups, screenView);
        };

        render();

        return () => {
          canvas.removeEventListener('pointermove', onPointerMove);
        };
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to initialize WebGPU');
      }
    };

    init();

    return () => {
      isDisposed = true;
      if (raf) cancelAnimationFrame(raf);
      stateRef.current.renderer?.dispose();
      stateRef.current.ctx?.dispose();
    };
  }, [gpuSupported, canvasInfo]);

  if (gpuSupported === false) {
    return (
      <div className="error-container">
        <h1>WebGPU Not Supported</h1>
        <p>{error}</p>
        <p>Try using Chrome 113+ or Edge 113+</p>
      </div>
    );
  }

  return (
    <>
      <Leva
        theme={{
          sizes: {
            rootWidth: '320px',
            numberInputMinWidth: '60px',
            controlWidth: '150px',
          },
        }}
      />
      <header className="header">
        <div className="logo-wrapper">
          <h1 className="title">Liquid Glass WebGPU</h1>
          <p className="subtitle">WebGPU port of Liquid Glass Studio</p>
        </div>
      </header>
      <div className="canvas-container">
        <canvas
          ref={canvasRef}
          width={canvasInfo.width * canvasInfo.dpr}
          height={canvasInfo.height * canvasInfo.dpr}
          style={{
            width: canvasInfo.width,
            height: canvasInfo.height,
            position: 'absolute',
            left: (window.innerWidth - canvasInfo.width) / 2,
            top: (window.innerHeight - canvasInfo.height) / 2,
          }}
        />
      </div>
    </>
  );
}

export default App;
