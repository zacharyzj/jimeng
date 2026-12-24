import { wan14Model as a14b, wanModel } from '../src/media.ts'

// Native Wan 2.2 5B hybrid and two-stage A14B I2V. Only the 5B graph
// accepts a missing start_image to switch to text-to-video.
// https://docs.comfy.org/tutorials/video/wan/wan2_2
// https://comfyanonymous.github.io/ComfyUI_examples/wan22/
export const wanFiles = {
  unet: 'wan2.2_ti2v_5B_fp16.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan2.2_vae.safetensors',
} as const
export const wan14Model = a14b.id
export const wan14Files = {
  high: 'Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf',
  low: 'Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf',
  clip: wanFiles.clip,
  vae: 'wan_2.1_vae.safetensors',
} as const
export const lightx2vFiles = {
  high: 'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors',
  low: 'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
} as const
export const wanOutput = '90'

type Dimensions = readonly [number, number]
export const sizes: Record<string, Record<'480p' | '720p', Dimensions>> = {
  '21:9': { '480p': [1120, 480], '720p': [1680, 720] },
  '16:9': { '480p': [854, 480], '720p': [1280, 720] },
  '4:3': { '480p': [640, 480], '720p': [960, 720] },
  '1:1': { '480p': [480, 480], '720p': [720, 720] },
  '3:4': { '480p': [480, 640], '720p': [720, 960] },
  '9:16': { '480p': [480, 854], '720p': [720, 1280] },
}

type Brief = {
  model?: string
  lightx2v?: boolean
  prompt: string
  seed: number
  image?: string
  endImage?: string
  // Offline comparisons only. Never copied from an HTTP request.
  lowNoiseStrength?: number
  prefix?: string
}
type Shot = Brief & {
  ratio: string
  seconds: number
  resolution?: string
}
export type Graph = Record<
  string,
  { class_type: string; inputs: Record<string, string | number | [string, number]> }
>

// Keep even ultrawide shots within one landscape frame's pixel budget.
// WanImageToVideo needs multiples of 16, Wan22ImageToVideoLatent of 32.
export function samplingSize(width: number, height: number, large: boolean): Dimensions {
  const step = large ? 16 : 32
  const budget = large ? (Math.min(width, height) === 480 ? 832 * 480 : 1280 * 720) : 1280 * 704
  const scale = Math.min(1, Math.sqrt(budget / (width * height)))
  const align = (n: number) => Math.round((n * scale) / step) * step
  let w = align(width)
  let h = align(height)
  if (w * h > budget) {
    if (w >= h) w -= step
    else h -= step
  }
  return [w, h]
}

// Base (non-distilled) schedule from the ComfyUI example. Only the weight
// loaders change for GGUF. The second sampler continues the first trajectory.
// https://comfyanonymous.github.io/ComfyUI_examples/wan22/image_to_video_wan22_14B.json
function a14Sampling(seed: number, baseSteps: number, fast: boolean, lowNoiseStrength = 1): Graph {
  // Comfy-Org/templates/video_wan2_2_14B_i2v.json. Each adapter belongs
  // to exactly one expert. Distillation also changes CFG and the noise schedule.
  const steps = fast ? 4 : baseSteps
  const shift = fast ? 5 : 8
  const split = steps / 2
  const common: Graph[string]['inputs'] = {
    steps,
    cfg: fast ? 1 : 3.5,
    sampler_name: 'euler',
    scheduler: 'simple',
    positive: ['8', 0],
    negative: ['8', 1],
  }
  const graph: Graph = {
    '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: wan14Files.high } },
    '4': { class_type: 'ModelSamplingSD3', inputs: { model: [fast ? '18' : '1', 0], shift } },
    '9': {
      class_type: 'KSamplerAdvanced',
      inputs: {
        ...common,
        model: ['4', 0],
        latent_image: ['8', 2],
        add_noise: 'enable',
        noise_seed: seed,
        start_at_step: 0,
        end_at_step: split,
        return_with_leftover_noise: 'enable',
      },
    },
    '15': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: wan14Files.low } },
    '16': { class_type: 'ModelSamplingSD3', inputs: { model: [fast ? '19' : '15', 0], shift } },
    '17': {
      class_type: 'KSamplerAdvanced',
      inputs: {
        ...common,
        model: ['16', 0],
        latent_image: ['9', 0],
        add_noise: 'disable',
        noise_seed: 0,
        start_at_step: split,
        end_at_step: steps,
        return_with_leftover_noise: 'disable',
      },
    },
  }
  if (fast) {
    graph['18'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['1', 0], lora_name: lightx2vFiles.high, strength_model: 1 },
    }
    graph['19'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['15', 0], lora_name: lightx2vFiles.low, strength_model: lowNoiseStrength },
    }
  }
  return graph
}

function build(
  { model, prompt, seed, image, endImage, lowNoiseStrength, prefix = 'muxu/shot', lightx2v = false }: Brief,
  [width, height]: Dimensions,
  frames: number,
  steps: number,
) {
  const large = model === wan14Model
  if (lightx2v && !large) throw Error('LightX2V 仅适用于 Wan 2.2 I2V A14B。')
  if (
    lowNoiseStrength !== undefined &&
    (!lightx2v || !Number.isFinite(lowNoiseStrength) || lowNoiseStrength < 0.75 || lowNoiseStrength > 1)
  )
    throw Error('对照实验仅支持 LightX2V 低噪声权重 0.75–1。')
  if (model && !large && model !== wanModel.id) throw Error('不支持的 Wan 视频模型。')
  if (large && !image) throw Error('Wan 2.2 I2V A14B 需要一张首帧图片。')
  if (endImage !== undefined && !large) throw Error('仅 Wan 2.2 I2V A14B 支持指定尾帧。')
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('请提供镜头提示词。')
  if (!Number.isSafeInteger(seed) || seed < 0) throw Error('视频随机种子无效。')
  // Only server-generated upload names and output prefixes. Comfy accepts
  // paths and %-expressions here; none of those should come from a brief.
  if (
    image !== undefined &&
    (typeof image !== 'string' || !/^[\w-]{1,128}\.(?:jpe?g|png|webp)$/i.test(image))
  ) {
    throw Error('ComfyUI 首帧文件名无效。')
  }
  if (
    endImage !== undefined &&
    (typeof endImage !== 'string' || !/^[\w-]{1,128}\.(?:jpe?g|png|webp)$/i.test(endImage))
  ) {
    throw Error('ComfyUI 尾帧文件名无效。')
  }
  if (typeof prefix !== 'string' || !/^(?:[\w-]{1,64}\/)?[\w-]{1,128}$/.test(prefix)) {
    throw Error('ComfyUI 视频文件名前缀无效。')
  }

  const [sampleWidth, sampleHeight] = samplingSize(width, height, large)
  const files = large ? wan14Files : wanFiles
  const graph: Graph = {
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: files.clip, type: 'wan', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: files.vae } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['2', 0],
        text:
          '模糊，过曝，画面闪烁，镜头抖动，人物变形，面部扭曲，五官漂移，换脸，重复肢体，肢体穿模，手指异常，字幕，水印，压缩噪点' +
          (/\b(?:walk\w*|march\w*|strid\w*|gait|footsteps?|heel-to-toe|jogging|running)\b|迈步|行走|行来|前行|奔跑|步态|抬轿/i.test(
            prompt,
          )
            ? '，滑步，脚底悬浮，双腿僵直，静态人物平移，背景滑动，原地踏步，动作冻结'
            : ''),
      },
    },
    '8': {
      class_type: large ? 'WanImageToVideo' : 'Wan22ImageToVideoLatent',
      inputs: {
        vae: ['3', 0],
        width: sampleWidth,
        height: sampleHeight,
        batch_size: 1,
        // The temporal VAE reconstructs 4n+1 frames. Trim the final frame after
        // decoding to preserve the requested duration at 16 or 24 fps.
        length: frames + 1,
      },
    },
    '10': {
      class_type: 'VAEDecodeTiled',
      inputs: {
        samples: [large ? '17' : '9', 0],
        vae: ['3', 0],
        tile_size: large ? 320 : 384,
        overlap: 64,
        // Decode the entire time axis of each spatial tile. Restarting Wan's
        // causal VAE every second can cause a visible contrast pulse. The node
        // floors the requested size / 4, so include the extra first latent.
        temporal_size: Math.ceil((frames + 1) / 4) * 4,
        temporal_overlap: 8,
      },
    },
    '11': { class_type: 'ImageFromBatch', inputs: { image: ['10', 0], batch_index: 0, length: frames } },
    '12': {
      class_type: 'ImageScale',
      inputs: { image: ['11', 0], upscale_method: 'bilinear', width, height, crop: 'center' },
    },
    '13': { class_type: 'CreateVideo', inputs: { images: ['12', 0], fps: large ? 16 : 24 } },
    [wanOutput]: {
      class_type: 'SaveVideo',
      inputs: {
        video: ['13', 0],
        filename_prefix: prefix,
        format: 'mp4',
        // Both current dynamic combo and legacy flat SaveVideo inputs.
        'format.codec': 'h264',
        codec: 'h264',
      },
    },
  }
  if (large) {
    graph['8'].inputs.positive = ['5', 0]
    graph['8'].inputs.negative = ['6', 0]
    Object.assign(graph, a14Sampling(seed, steps, lightx2v, lowNoiseStrength))
  } else {
    graph['1'] = {
      class_type: 'UNETLoader',
      inputs: { unet_name: wanFiles.unet, weight_dtype: 'fp8_e4m3fn' },
    }
    graph['4'] = { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: image ? 5 : 8 } }
    graph['9'] = {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['5', 0],
        negative: ['6', 0],
        latent_image: ['8', 0],
        seed,
        steps,
        // Keep the supplied image as the dominant visual reference. Stronger
        // text guidance washed out skin and highlights late in dark I2V shots.
        cfg: image ? 4 : 5,
        sampler_name: 'uni_pc',
        scheduler: 'simple',
        denoise: 1,
      },
    }
  }
  if (image) {
    graph['7'] = { class_type: 'LoadImage', inputs: { image } }
    // Animated WebP and APNG can contain many frames. Only anchor the first.
    graph['14'] = {
      class_type: 'ImageFromBatch',
      inputs: { image: ['7', 0], batch_index: 0, length: 1 },
    }
    graph['8'].inputs.start_image = ['14', 0]
  }
  if (endImage) {
    graph['20'] = { class_type: 'LoadImage', inputs: { image: endImage } }
    graph['21'] = { class_type: 'ImageFromBatch', inputs: { image: ['20', 0], batch_index: 0, length: 1 } }
    graph['8'].class_type = 'WanFirstLastFrameToVideo'
    graph['8'].inputs.end_image = ['21', 0]
  }
  return graph
}

export function wanWorkflow(shot: Shot) {
  const { ratio, seconds, resolution = '480p' } = shot
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 5)
    throw Error('Wan 2.2 每个镜头支持 3 至 5 秒，请修改镜头时长。')
  if (resolution !== '480p' && resolution !== '720p') throw Error('Wan 2.2 支持 480p 或 720p。')
  if (typeof ratio !== 'string' || !Object.hasOwn(sizes, ratio)) throw Error('Wan 2.2 画面比例无效。')
  const large = shot.model === wan14Model
  return build(shot, sizes[ratio][resolution], seconds * (large ? 16 : 24), large ? 20 : 30)
}

// Separate entry point for local diagnostics. No HTTP field can select it.
export function wanSmokeWorkflow(brief: Brief) {
  return build(brief, [256, 160], 8, 2)
}

// Use the same graph to keep capability probes in sync with required nodes.
const complete = wanSmokeWorkflow({ prompt: 'probe', seed: 0, image: 'probe.png' })
export const wanNodes = [...new Set(Object.values(complete).map((node) => node.class_type))]
const complete14 = wanSmokeWorkflow({ model: wan14Model, prompt: 'probe', seed: 0, image: 'probe.png' })
export const wan14Nodes = [...new Set(Object.values(complete14).map((node) => node.class_type))]
