const VERTEX = `
attribute vec2 position;
uniform float flipY;
varying highp vec2 uv;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
  uv = vec2(position.x, position.y * flipY) * 0.5 + 0.5;
}`;

const BLIT = `
precision highp float;
varying highp vec2 uv;
uniform sampler2D source;
uniform bool straightAlpha;
void main() {
  vec4 color = texture2D(source, uv);
  if (straightAlpha && color.a > 0.0) color.rgb /= color.a;
  gl_FragColor = color;
}`;

const MASKED_BLIT = `
precision highp float;
varying highp vec2 uv;
uniform sampler2D source;
uniform sampler2D mask;
uniform int maskChannel;
void main() {
  vec4 color = texture2D(source, uv);
  vec3 effectMask = texture2D(mask, uv).rgb;
  float clip = maskChannel == 0 ? max(effectMask.r, max(effectMask.g, effectMask.b)) : texture2D(mask, uv).a;
  color.rgb *= clip;
  color.a *= clip;
  if (color.a <= 0.0) discard;
  gl_FragColor = color;
}`;

// Canvas 2D still draws the chart. Only the layers on either side of the
// disabled effect are uploaded; shader passes stay on the noise renderer's GL.
export class BlockAreaCompositor {
  constructor(gl, program, quad) {
    this.gl = gl;
    this.program = program;
    this.quad = quad;
    this.position = gl.getAttribLocation(program, 'position');
    this.flipY = gl.getUniformLocation(program, 'flipY');
    this.straightAlpha = gl.getUniformLocation(program, 'straightAlpha');
    this.layer = gl.createTexture();
    this.scene = this.createTarget();
    this.snapshot = this.createTarget();
    this.effect = this.createTarget();
    this.compositeProgram = null;
    this.compositePosition = -1;
    this.compositeSource = null;
    this.compositeMask = null;
    this.compositeMaskChannel = null;
    this.width = 0;
    this.height = 0;
    this.effectScale = 1;
    this.ready = false;
    this.split = false;
    this.configureTexture(this.layer);
  }

  static create(gl, compile, quad) {
    const program = compile(VERTEX, BLIT);
    if (!program) return null;
    const compositor = new BlockAreaCompositor(gl, program, quad);
    compositor.compositeProgram = compile(VERTEX, MASKED_BLIT);
    if (compositor.compositeProgram) {
      compositor.compositePosition = gl.getAttribLocation(compositor.compositeProgram, 'position');
      compositor.compositeSource = gl.getUniformLocation(compositor.compositeProgram, 'source');
      compositor.compositeMask = gl.getUniformLocation(compositor.compositeProgram, 'mask');
      compositor.compositeMaskChannel = gl.getUniformLocation(compositor.compositeProgram, 'maskChannel');
    }
    return compositor;
  }

  createTarget() {
    const { gl } = this;
    const texture = gl.createTexture();
    this.configureTexture(texture);
    return { texture, framebuffer: gl.createFramebuffer(), width: 0, height: 0 };
  }

  configureTexture(texture) {
    if (!texture) return;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  resizeTarget(target, width, height) {
    const { gl } = this;
    if (!target.texture || !target.framebuffer) return false;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    target.width = width;
    target.height = height;
    return complete;
  }

  begin(width, height, effectScale = 1) {
    const { gl } = this;
    this.split = false;
    if (!this.layer || gl.isContextLost() || gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) return false;
    effectScale = effectScale < 1 ? 0.5 : 1;
    if (width !== this.width || height !== this.height || effectScale !== this.effectScale) {
      this.width = width;
      this.height = height;
      this.effectScale = effectScale;
      const effectWidth = Math.max(1, Math.floor(width * effectScale));
      const effectHeight = Math.max(1, Math.floor(height * effectScale));
      this.ready = this.resizeTarget(this.scene, width, height) &&
        this.resizeTarget(this.snapshot, Math.max(1, Math.floor(width / 6)), Math.max(1, Math.floor(height / 6))) &&
        this.resizeTarget(this.effect, effectWidth, effectHeight);
    }
    return this.ready;
  }

  blit(texture, target, { over = false, flipY = false, straightAlpha = false } = {}) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    gl.viewport(0, 0, target?.width ?? this.width, target?.height ?? this.height);
    gl.useProgram(this.program);
    gl.uniform1f(this.flipY, flipY ? -1 : 1);
    gl.uniform1i(this.straightAlpha, straightAlpha ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (over) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(this.position);
    gl.vertexAttribPointer(this.position, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(this.position);
    gl.disable(gl.BLEND);
  }

  pushLayer(canvas) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.layer);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    } finally {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }
    this.blit(this.layer, this.scene, { over: this.split });
  }

  separateForeground(ctx) {
    this.split = true;
    ctx.clearRect(0, 0, this.width, this.height);
  }

  drawMasked(masks, disabled, target = this.scene) {
    const { gl, width, height } = this;
    const { width: maskWidth, height: maskHeight, rgba, auxRgba } = masks;
    const targetWidth = target.width || width;
    const targetHeight = target.height || height;
    const scaleX = targetWidth / width;
    const scaleY = targetHeight / height;
    const bands = 8;
    const regions = [];
    let area = 0;
    for (let band = 0; band < bands; band++) {
      const startY = Math.floor(band * height / bands);
      const endY = Math.floor((band + 1) * height / bands);
      if (endY === startY) continue;
      // Allow for the linear glow lookup and the coarser, 2-texel hover grid.
      const firstRow = Math.max(0, Math.floor(startY * maskHeight / height) - 2);
      const lastRow = Math.min(maskHeight, Math.ceil(endY * maskHeight / height) + 2);
      let first = maskWidth;
      let last = -1;
      for (let row = firstRow; row < lastRow; row++) {
        for (let x = 0, pixel = 4 * row * maskWidth; x < maskWidth; x++, pixel += 4) {
          const visible = disabled ? rgba[pixel + 3] :
            rgba[pixel] || rgba[pixel + 1] || rgba[pixel + 2] || auxRgba[pixel + 3] ||
            (auxRgba[pixel + 2] && auxRgba[pixel] !== auxRgba[pixel + 1]);
          if (!visible) continue;
          first = Math.min(first, x);
          last = Math.max(last, x);
        }
      }
      if (last < first) continue;
      const left = Math.max(0, Math.floor((first - 2) * width / maskWidth));
      const right = Math.min(width, Math.ceil((last + 3) * width / maskWidth));
      const previous = regions.at(-1);
      if (previous?.endY === startY && previous.left === left && previous.right === right) previous.endY = endY;
      else regions.push({ left, right, startY, endY });
      area += (endY - startY) * (right - left);
    }
    // Use one submission when the mask already covers most of the viewport.
    if (area >= width * height * 0.75) {
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    } else if (regions.length) {
      gl.enable(gl.SCISSOR_TEST);
      for (const { left, right, startY, endY } of regions) {
        gl.scissor(Math.floor(left * scaleX), Math.floor(startY * scaleY),
          Math.ceil((right - left) * scaleX), Math.ceil((endY - startY) * scaleY));
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.disable(gl.SCISSOR_TEST);
    }
  }

  prepareActive() {
    const { scene, snapshot } = this;
    // Refraction samples the completed scene (including the HUD), at 1/6 size.
    // Sample this copy while blending the active effect back onto the scene.
    this.blit(scene.texture, snapshot, { straightAlpha: true });
    return snapshot.texture;
  }

  preparePostProcessing() {
    this.postTarget ??= this.createTarget();
    if (this.postTarget.width !== this.width || this.postTarget.height !== this.height) {
      this.postReady = this.resizeTarget(this.postTarget, this.width, this.height);
    }
    return this.postReady;
  }

  preparePostInput() {
    // Chart shaders use top-origin UVs for both sampling and procedural effects.
    this.blit(this.scene.texture, this.postTarget, { flipY: true, straightAlpha: true });
  }

  beginEffect() {
    const { gl, effect } = this;
    if (this.effectScale >= 1 || !this.compositeProgram || !effect?.framebuffer) return this.scene;
    gl.bindFramebuffer(gl.FRAMEBUFFER, effect.framebuffer);
    gl.viewport(0, 0, effect.width, effect.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return effect;
  }

  compositeEffect(maskTexture, maskChannel = 0) {
    const { gl, effect } = this;
    if (this.effectScale >= 1 || !this.compositeProgram || !effect?.framebuffer || !maskTexture) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.compositeProgram);
    gl.uniform1i(this.compositeSource, 0);
    gl.uniform1i(this.compositeMask, 1);
    gl.uniform1i(this.compositeMaskChannel, maskChannel);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, effect.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, maskTexture);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, maskChannel === 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(this.compositePosition);
    gl.vertexAttribPointer(this.compositePosition, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(this.compositePosition);
    gl.disable(gl.BLEND);
  }

  present() {
    this.blit(this.scene.texture, null);
  }
}
