import type { ComfyImageModel } from '../src/types.ts'
export type { ComfyImageModel }

// Native ComfyUI templates: image_z_image_turbo_int8,
// image_flux2_klein_text_to_image and image_flux2_klein_image_edit_4b_distilled.
const clip = 'qwen_3_4b_fp8_mixed.safetensors'
export const imageFiles = {
  'z-image-turbo': { unet: 'z_image_turbo_int8_convrot.safetensors', clip, vae: 'ae.safetensors' },
  'flux-2-klein-4b': { unet: 'flux-2-klein-4b-fp8.safetensors', clip, vae: 'flux2-vae.safetensors' },
} as const satisfies Record<ComfyImageModel, { unet: string; clip: string; vae: string }>
export const imageOutput = '90'

type Dimensions = readonly [number, number]
// Both latent nodes require 16-pixel increments. Keep exact aspect ratios at <= 1 MiPixel.
const sizes: Record<string, Dimensions> = {
  '21:9': [1456, 624],
  '16:9': [1280, 720],
  '4:3': [1152, 864],
  '1:1': [1024, 1024],
  '3:4': [864, 1152],
  '9:16': [720, 1280],
}
type Brief = {
  model: ComfyImageModel
  prompt: string
  seed: number
  images?: readonly string[]
  prefix?: string
}
type Link = [string, number]
type Graph = Record<string, { class_type: string; inputs: Record<string, string | number | Link> }>

function build(
  { model, prompt, seed, images = [], prefix = 'muxu/image' }: Brief,
  [width, height]: Dimensions,
  smoke: boolean,
) {
  if (typeof model !== 'string' || !Object.hasOwn(imageFiles, model)) throw Error('本机图片模型无效。')
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('请提供图片提示词。')
  if (!Number.isSafeInteger(seed) || seed < 0) throw Error('图片随机种子无效。')
  if (typeof prefix !== 'string' || !/^muxu\/[\w-]{1,128}$/.test(prefix))
    throw Error('ComfyUI 图片文件名前缀无效。')
  const klein = model === 'flux-2-klein-4b'
  if (!Array.isArray(images) || images.length > 2) throw Error('最多支持两张参考图。')
  if (!klein && images.length) throw Error('Z-Image Turbo 仅支持文生图，请选择 FLUX.2 Klein 使用参考图。')
  for (const image of images) {
    if (typeof image !== 'string' || !/^[\w-]{1,128}\.(?:jpe?g|png|webp)$/i.test(image))
      throw Error('ComfyUI 参考图文件名无效。')
  }

  const files = imageFiles[model]
  const graph: Graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: files.unet, weight_dtype: 'default' } },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: files.clip, type: klein ? 'flux2' : 'lumina2', device: 'default' },
    },
    '3': { class_type: 'VAELoader', inputs: { vae_name: files.vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    '6': {
      class_type: klein ? 'EmptyFlux2LatentImage' : 'EmptySD3LatentImage',
      inputs: { width, height, batch_size: 1 },
    },
    '80': { class_type: 'VAEDecode', inputs: { samples: ['70', 0], vae: ['3', 0] } },
    [imageOutput]: { class_type: 'SaveImage', inputs: { images: ['80', 0], filename_prefix: prefix } },
  }
  if (!klein) {
    graph['7'] = { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3 } }
    graph['70'] = {
      class_type: 'KSampler',
      inputs: {
        model: ['7', 0],
        positive: ['4', 0],
        negative: ['5', 0],
        latent_image: ['6', 0],
        seed,
        steps: smoke ? 2 : 8,
        cfg: 1,
        sampler_name: 'res_multistep',
        scheduler: 'simple',
        denoise: 1,
      },
    }
    return graph
  }

  // Preserve upload order on both conditioning branches. Keep the requested
  // canvas independent of the reference sizes, with <= 1 MP shared between them.
  let positive: Link = ['4', 0]
  let negative: Link = ['5', 0]
  for (const [index, image] of images.entries()) {
    const id = 10 + index * 10
    graph[id] = { class_type: 'LoadImage', inputs: { image } }
    graph[id + 1] = {
      class_type: 'ImageFromBatch',
      inputs: { image: [String(id), 0], batch_index: 0, length: 1 },
    }
    graph[id + 2] = {
      class_type: 'ImageScaleToTotalPixels',
      inputs: {
        image: [String(id + 1), 0],
        upscale_method: 'nearest-exact',
        megapixels: smoke ? 0.06 : 1 / images.length,
        resolution_steps: 16,
      },
    }
    graph[id + 3] = {
      class_type: 'VAEEncode',
      inputs: { pixels: [String(id + 2), 0], vae: ['3', 0] },
    }
    const latent: Link = [String(id + 3), 0]
    graph[id + 4] = { class_type: 'ReferenceLatent', inputs: { conditioning: positive, latent } }
    graph[id + 5] = { class_type: 'ReferenceLatent', inputs: { conditioning: negative, latent } }
    positive = [String(id + 4), 0]
    negative = [String(id + 5), 0]
  }
  graph['30'] = { class_type: 'RandomNoise', inputs: { noise_seed: seed } }
  graph['31'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } }
  graph['32'] = { class_type: 'Flux2Scheduler', inputs: { steps: smoke ? 2 : 4, width, height } }
  graph['33'] = { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive, negative, cfg: 1 } }
  graph['70'] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['30', 0],
      sampler: ['31', 0],
      sigmas: ['32', 0],
      guider: ['33', 0],
      latent_image: ['6', 0],
    },
  }
  return graph
}

export function imageWorkflow(input: Brief & { ratio: string }) {
  if (typeof input.ratio !== 'string' || !Object.hasOwn(sizes, input.ratio))
    throw Error('ComfyUI 图片画面比例无效。')
  return build(input, sizes[input.ratio], false)
}

// Diagnostics are a separate entry point, never selected by a request field.
export function imageSmokeWorkflow(input: Brief) {
  return build(input, [256, 256], true)
}

function requiredNodes(model: ComfyImageModel) {
  const images = model === 'flux-2-klein-4b' ? ['probe.png'] : []
  const graph = imageSmokeWorkflow({ model, prompt: 'probe', seed: 0, images })
  return [...new Set(Object.values(graph).map((node) => node.class_type))]
}
export const imageNodes = {
  'z-image-turbo': requiredNodes('z-image-turbo'),
  'flux-2-klein-4b': requiredNodes('flux-2-klein-4b'),
}
