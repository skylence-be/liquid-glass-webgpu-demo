// WebGPU utility classes for multi-pass rendering

export interface RenderPassConfig {
  name: string;
  vertexShader: string;
  fragmentShader: string;
  bindGroupLayoutEntries: GPUBindGroupLayoutEntry[];
  outputToScreen?: boolean;
}

export class WebGPUContext {
  device: GPUDevice;
  queue: GPUQueue;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  canvas: HTMLCanvasElement;

  private constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
    canvas: HTMLCanvasElement
  ) {
    this.device = device;
    this.queue = device.queue;
    this.context = context;
    this.format = format;
    this.canvas = canvas;
  }

  static async create(canvas: HTMLCanvasElement): Promise<WebGPUContext> {
    if (!navigator.gpu) {
      throw new Error('WebGPU not supported in this browser');
    }

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('No WebGPU adapter found');
    }

    const device = await adapter.requestDevice();

    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Failed to get WebGPU context');
    }

    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({
      device,
      format,
      alphaMode: 'premultiplied',
    });

    return new WebGPUContext(device, context, format, canvas);
  }

  resize(width: number, height: number): void {
    this.canvas.width = width;
    this.canvas.height = height;
  }

  dispose(): void {
    this.device.destroy();
  }
}

export class RenderTexture {
  texture: GPUTexture;
  view: GPUTextureView;
  private device: GPUDevice;
  private width: number;
  private height: number;

  constructor(device: GPUDevice, width: number, height: number, format: GPUTextureFormat = 'rgba16float') {
    this.device = device;
    this.width = width;
    this.height = height;
    this.texture = this.createTexture(format);
    this.view = this.texture.createView();
  }

  private createTexture(format: GPUTextureFormat): GPUTexture {
    return this.device.createTexture({
      size: { width: this.width, height: this.height },
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.texture.destroy();
    this.texture = this.createTexture('rgba16float');
    this.view = this.texture.createView();
  }

  dispose(): void {
    this.texture.destroy();
  }
}

export class UniformBuffer {
  buffer: GPUBuffer;
  private device: GPUDevice;
  private size: number;

  constructor(device: GPUDevice, size: number) {
    this.device = device;
    this.size = Math.ceil(size / 16) * 16; // Align to 16 bytes
    this.buffer = device.createBuffer({
      size: this.size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  write(data: ArrayBuffer | Float32Array | Uint8Array | Int32Array): void {
    this.device.queue.writeBuffer(this.buffer, 0, data as ArrayBuffer);
  }

  dispose(): void {
    this.buffer.destroy();
  }
}

export class StorageBuffer {
  buffer: GPUBuffer;
  private device: GPUDevice;

  constructor(device: GPUDevice, size: number, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST) {
    this.device = device;
    this.buffer = device.createBuffer({
      size: Math.ceil(size / 4) * 4, // Align to 4 bytes
      usage,
    });
  }

  write(data: ArrayBuffer | Float32Array | Uint8Array | Int32Array): void {
    this.device.queue.writeBuffer(this.buffer, 0, data as ArrayBuffer);
  }

  dispose(): void {
    this.buffer.destroy();
  }
}

export class TextureLoader {
  private device: GPUDevice;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  async loadFromURL(url: string): Promise<{ texture: GPUTexture; ratio: number }> {
    const response = await fetch(url);
    const blob = await response.blob();
    const imageBitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });

    const texture = this.device.createTexture({
      size: { width: imageBitmap.width, height: imageBitmap.height },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });

    this.device.queue.copyExternalImageToTexture(
      { source: imageBitmap, flipY: true },
      { texture },
      { width: imageBitmap.width, height: imageBitmap.height }
    );

    return {
      texture,
      ratio: imageBitmap.width / imageBitmap.height,
    };
  }

  createEmptyTexture(width: number, height: number): GPUTexture {
    return this.device.createTexture({
      size: { width, height },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  updateFromVideo(texture: GPUTexture, video: HTMLVideoElement): number | null {
    if (video.readyState < video.HAVE_CURRENT_DATA) return null;

    const ratio = video.videoWidth / video.videoHeight || 1;

    this.device.queue.copyExternalImageToTexture(
      { source: video, flipY: true },
      { texture },
      { width: video.videoWidth, height: video.videoHeight }
    );

    return ratio;
  }
}

export class RenderPass {
  pipeline: GPURenderPipeline;
  bindGroupLayout: GPUBindGroupLayout;
  renderTexture: RenderTexture | null;
  private device: GPUDevice;

  constructor(
    ctx: WebGPUContext,
    vertexShader: string,
    fragmentShader: string,
    bindGroupLayoutEntries: GPUBindGroupLayoutEntry[],
    outputToScreen: boolean = false
  ) {
    this.device = ctx.device;

    // Create bind group layout
    this.bindGroupLayout = this.device.createBindGroupLayout({
      entries: bindGroupLayoutEntries,
    });

    // Create pipeline layout
    const pipelineLayout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.bindGroupLayout],
    });

    // Create shaders
    const vertexModule = this.device.createShaderModule({ code: vertexShader });
    const fragmentModule = this.device.createShaderModule({ code: fragmentShader });

    // Create pipeline
    this.pipeline = this.device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: vertexModule,
        entryPoint: 'main',
        buffers: [
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        module: fragmentModule,
        entryPoint: 'main',
        targets: [{ format: outputToScreen ? ctx.format : 'rgba16float' }],
      },
      primitive: {
        topology: 'triangle-strip',
      },
    });

    // Create render texture if not outputting to screen
    if (!outputToScreen) {
      this.renderTexture = new RenderTexture(
        this.device,
        ctx.canvas.width,
        ctx.canvas.height
      );
    } else {
      this.renderTexture = null;
    }
  }

  resize(width: number, height: number): void {
    this.renderTexture?.resize(width, height);
  }

  getOutputView(): GPUTextureView | null {
    return this.renderTexture?.view ?? null;
  }

  dispose(): void {
    this.renderTexture?.dispose();
  }
}

export class MultiPassRenderer {
  private ctx: WebGPUContext;
  private passes: Map<string, RenderPass> = new Map();
  private passOrder: string[] = [];
  private vertexBuffer: GPUBuffer;
  private sampler: GPUSampler;

  constructor(ctx: WebGPUContext) {
    this.ctx = ctx;

    // Create fullscreen quad vertex buffer
    const vertices = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.vertexBuffer = ctx.device.createBuffer({
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    ctx.queue.writeBuffer(this.vertexBuffer, 0, vertices);

    // Create default sampler
    this.sampler = ctx.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
  }

  addPass(
    name: string,
    vertexShader: string,
    fragmentShader: string,
    bindGroupLayoutEntries: GPUBindGroupLayoutEntry[],
    outputToScreen: boolean = false
  ): void {
    const pass = new RenderPass(
      this.ctx,
      vertexShader,
      fragmentShader,
      bindGroupLayoutEntries,
      outputToScreen
    );
    this.passes.set(name, pass);
    this.passOrder.push(name);
  }

  getPass(name: string): RenderPass | undefined {
    return this.passes.get(name);
  }

  getSampler(): GPUSampler {
    return this.sampler;
  }

  resize(width: number, height: number): void {
    this.passes.forEach((pass) => pass.resize(width, height));
  }

  render(
    passBindGroups: Map<string, GPUBindGroup>,
    screenView?: GPUTextureView
  ): void {
    const commandEncoder = this.ctx.device.createCommandEncoder();

    for (const passName of this.passOrder) {
      const pass = this.passes.get(passName);
      if (!pass) continue;

      const bindGroup = passBindGroups.get(passName);
      if (!bindGroup) continue;

      const targetView = pass.renderTexture?.view ?? screenView;
      if (!targetView) continue;

      const renderPassDescriptor: GPURenderPassDescriptor = {
        colorAttachments: [
          {
            view: targetView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      };

      const passEncoder = commandEncoder.beginRenderPass(renderPassDescriptor);
      passEncoder.setPipeline(pass.pipeline);
      passEncoder.setBindGroup(0, bindGroup);
      passEncoder.setVertexBuffer(0, this.vertexBuffer);
      passEncoder.draw(4);
      passEncoder.end();
    }

    this.ctx.queue.submit([commandEncoder.finish()]);
  }

  dispose(): void {
    this.passes.forEach((pass) => pass.dispose());
    this.vertexBuffer.destroy();
  }
}

// Helper to create a placeholder texture for when no texture is loaded
export function createPlaceholderTexture(device: GPUDevice): GPUTexture {
  const texture = device.createTexture({
    size: { width: 1, height: 1 },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  device.queue.writeTexture(
    { texture },
    new Uint8Array([255, 255, 255, 255]),
    { bytesPerRow: 4 },
    { width: 1, height: 1 }
  );

  return texture;
}
