import { h3Model } from '../src/media.ts'
import { sizes, wanOutput, type Graph } from './comfy-workflow.ts'

export const h3Files = {
  unet: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  clip: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  vae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  turbo: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
} as const

// Existing dialogue is a time-aligned condition. Keep the original dry
// track in the project for playback and export, never decode a second voice.
export const h3AudioVae = 'minimax_h3_audio_vae_fp32.safetensors'
export const h3AudioNodes = ['LoadAudio', 'MiniMaxH3AddGuide']

type Input = {
  audio?: string
  image: string
  prefix: string
  prompt: string
  seed: number
  ratio: string
  seconds: number
  resolution?: string
}

export function h3Dimensions({
  ratio,
  seconds,
  resolution = '480p',
}: Pick<Input, 'ratio' | 'seconds' | 'resolution'>) {
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 5)
    throw Error('MiniMax H3 仅支持 3 至 5 秒的镜头。')
  if (!h3Model.resolutions.includes(resolution)) throw Error('MiniMax H3 支持 480p、576p 或 720p。')
  if (!Object.hasOwn(sizes, ratio)) throw Error('MiniMax H3 画幅无效。')
  if (resolution === '480p') {
    // Preserve the original sampling grid and pixel budget for saved shots.
    const [w, h] = sizes[ratio]['480p']
    const scale = Math.min(1, Math.sqrt((0.4 * 1024 ** 2) / (w * h)))
    return { w, h, width: Math.round((w * scale) / 32) * 32, height: Math.round((h * scale) / 32) * 32 }
  }
  // Round the short edge up first, then match its aspect on the 32px grid.
  // Keep both edges at least as large as the delivery size, including portrait.
  const [baseWidth, baseHeight] = sizes[ratio]['720p']
  const edge = resolution === '576p' ? 576 : 720
  const w = (baseWidth * edge) / 720
  const h = (baseHeight * edge) / 720
  const units = Math.ceil(edge / 32)
  const align = (n: number) => Math.max(Math.ceil(n / 32), Math.round((n * units) / edge)) * 32
  return { w, h, width: align(w), height: align(h) }
}

// H3 stretches its first_frame internally. Cover-crop it on the sampling
// grid first, then restore the exact delivery dimensions after decoding.
export function h3Workflow({
  image,
  audio,
  prefix,
  prompt,
  seed,
  ratio,
  seconds,
  resolution = '480p',
}: Input): Graph {
  const { w, h, width, height } = h3Dimensions({ ratio, seconds, resolution })
  if (!Number.isSafeInteger(seed) || seed < 0 || !prompt.trim()) throw Error('MiniMax H3 种子或提示词无效。')
  if (!/^[\w-]{1,128}\.(png|jpe?g|webp)$/.test(image) || !/^muxu\/[\w-]{1,128}$/.test(prefix))
    throw Error('MiniMax H3 需要本机首帧和有效的输出编号。')
  if (audio !== undefined && (typeof audio !== 'string' || !/^[-\w]{1,128}\.wav$/.test(audio)))
    throw Error('H3 配音引导需要有效的本机 WAV 文件名。')
  const frames = seconds * 24
  // The native H3 temporal grid is 17k+5, not a whole number of seconds.
  const length = Math.ceil((frames - 5) / 17) * 17 + 5
  const crop = { upscale_method: 'lanczos', crop: 'center' }
  const graph: Graph = {
    '114': { class_type: 'LoadImage', inputs: { image } },
    '119': { class_type: 'ImageScale', inputs: { image: ['114', 0], width, height, ...crop } },
    '13': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: h3Files.clip, type: 'minimax', device: 'default' },
    },
    '11': { class_type: 'VAELoader', inputs: { vae_name: h3Files.vae } },
    '104': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: {
        prompt,
        width,
        height,
        length,
        clip: ['13', 0],
        vae: ['11', 0],
        first_frame: ['119', 0],
      },
    },
    '6': { class_type: 'UNETLoader', inputs: { unet_name: h3Files.unet, weight_dtype: 'default' } },
    '121': {
      class_type: 'LoraLoaderModelOnly',
      inputs: { lora_name: h3Files.turbo, strength_model: 1, model: ['6', 0] },
    },
    '9': {
      class_type: 'BasicScheduler',
      inputs: { scheduler: 'simple', steps: 8, denoise: 1, model: ['121', 0] },
    },
    '16': { class_type: 'BasicGuider', inputs: { model: ['121', 0], conditioning: ['104', 0] } },
    '17': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } },
    '15': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '14': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['15', 0],
        guider: ['16', 0],
        sampler: ['17', 0],
        sigmas: ['9', 0],
        latent_image: ['104', 1],
      },
    },
    '10': { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['11', 0] } },
    '123': { class_type: 'ImageFromBatch', inputs: { image: ['10', 0], batch_index: 0, length: frames } },
    '124': {
      class_type: 'ImageScale',
      inputs: { image: ['123', 0], width: w, height: h, ...crop, upscale_method: 'bilinear' },
    },
    '91': {
      class_type: 'CreateVideo',
      inputs: {
        fps: 24,
        bit_depth: 'auto',
        color_space: 'sRGB',
        chroma_subsampling: 'auto',
        codec: 'none',
        images: ['124', 0],
      },
    },
    [wanOutput]: {
      class_type: 'SaveVideo',
      inputs: {
        filename_prefix: prefix,
        format: 'mp4',
        'format.codec': 'h264',
        'format.codec.encoding': 'auto',
        video: ['91', 0],
      },
    },
  }
  if (audio) {
    graph['125'] = { class_type: 'LoadAudio', inputs: { audio } }
    graph['126'] = { class_type: 'VAELoader', inputs: { vae_name: h3AudioVae } }
    graph['127'] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['104', 0],
        latent: ['104', 1],
        audio: ['125', 0],
        audio_vae: ['126', 0],
        frame_idx: 0,
      },
    }
    graph['16'].inputs.conditioning = ['127', 0]
  }
  return graph
}
export const h3Nodes = [
  ...new Set(
    Object.values(
      h3Workflow({
        image: 'probe.png',
        prefix: 'muxu/probe',
        prompt: 'probe',
        seed: 0,
        ratio: '9:16',
        seconds: 3,
      }),
    ).map((node) => node.class_type),
  ),
]
