// Native Wan 2.2 5B hybrid graph. The two official examples share a latent
// node; omitting its start_image input switches to text-to-video.
// https://docs.comfy.org/tutorials/video/wan/wan2_2
// https://comfyanonymous.github.io/ComfyUI_examples/wan22/
export const wanFiles = {
  unet: 'wan2.2_ti2v_5B_fp16.safetensors',
  clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae: 'wan2.2_vae.safetensors',
} as const
export const wanOutput = '90'

const fps = 24
type Dimensions = readonly [number, number]
const sizes: Record<string, Record<'480p' | '720p', Dimensions>> = {
  '21:9': { '480p': [1120, 480], '720p': [1680, 720] },
  '16:9': { '480p': [854, 480], '720p': [1280, 720] },
  '4:3': { '480p': [640, 480], '720p': [960, 720] },
  '1:1': { '480p': [480, 480], '720p': [720, 720] },
  '3:4': { '480p': [480, 640], '720p': [720, 960] },
  '9:16': { '480p': [480, 854], '720p': [720, 1280] },
}

type Brief = {
  prompt: string
  seed: number
  image?: string
  prefix?: string
}
type Shot = Brief & {
  ratio: string
  seconds: number
  resolution?: string
}
type Graph = Record<
  string,
  { class_type: string; inputs: Record<string, string | number | [string, number]> }
>

function build(
  { prompt, seed, image, prefix = 'muxu/shot' }: Brief,
  [width, height]: Dimensions,
  frames: number,
  steps: number,
) {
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
  if (typeof prefix !== 'string' || !/^(?:[\w-]{1,64}\/)?[\w-]{1,128}$/.test(prefix)) {
    throw Error('ComfyUI 视频文件名前缀无效。')
  }

  // Wan needs multiples of 32. Bound even ultrawide latent sizes to the
  // reference 1280x704 pixel budget; restore exact output dimensions below.
  const scale = Math.min(1, Math.sqrt((1280 * 704) / (width * height)))
  const align = (n: number) => Math.floor((n * scale) / 32 + 0.5) * 32
  const graph: Graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: wanFiles.unet, weight_dtype: 'fp8_e4m3fn' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: wanFiles.clip, type: 'wan', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: wanFiles.vae } },
    '4': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8 } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['2', 0],
        text: '模糊，过曝，画面闪烁，镜头抖动，人物变形，重复肢体，手指异常，字幕，水印，压缩噪点',
      },
    },
    '8': {
      class_type: 'Wan22ImageToVideoLatent',
      inputs: {
        vae: ['3', 0],
        width: align(width),
        height: align(height),
        batch_size: 1,
        // The temporal VAE reconstructs 4n+1 frames. Trim the final frame after
        // decoding to preserve the requested shot duration at 24 fps.
        length: frames + 1,
      },
    },
    '9': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['5', 0],
        negative: ['6', 0],
        latent_image: ['8', 0],
        seed,
        steps,
        cfg: 5,
        sampler_name: 'uni_pc',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    '10': {
      class_type: 'VAEDecodeTiled',
      inputs: {
        samples: ['9', 0],
        vae: ['3', 0],
        tile_size: 384,
        overlap: 64,
        temporal_size: 32,
        temporal_overlap: 8,
      },
    },
    '11': { class_type: 'ImageFromBatch', inputs: { image: ['10', 0], batch_index: 0, length: frames } },
    '12': {
      class_type: 'ImageScale',
      inputs: { image: ['11', 0], upscale_method: 'bilinear', width, height, crop: 'center' },
    },
    '13': { class_type: 'CreateVideo', inputs: { images: ['12', 0], fps } },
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
  if (image) {
    graph['7'] = { class_type: 'LoadImage', inputs: { image } }
    // Animated WebP and APNG can contain many frames. Only anchor the first.
    graph['14'] = {
      class_type: 'ImageFromBatch',
      inputs: { image: ['7', 0], batch_index: 0, length: 1 },
    }
    graph['8'].inputs.start_image = ['14', 0]
  }
  return graph
}

export function wanWorkflow(shot: Shot) {
  const { ratio, seconds, resolution = '480p' } = shot
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 5)
    throw Error('Wan 2.2 每个镜头支持 3 至 5 秒，请修改镜头时长。')
  if (resolution !== '480p' && resolution !== '720p') throw Error('Wan 2.2 支持 480p 或 720p。')
  if (typeof ratio !== 'string' || !Object.hasOwn(sizes, ratio)) throw Error('Wan 2.2 画面比例无效。')
  return build(shot, sizes[ratio][resolution], seconds * fps, 30)
}

// Separate entry point for local diagnostics. No HTTP field can select it.
export function wanSmokeWorkflow(brief: Brief) {
  return build(brief, [256, 160], 8, 2)
}

// Use the same graph to keep capability probes in sync with required nodes.
const complete = wanSmokeWorkflow({ prompt: 'probe', seed: 0, image: 'probe.png' })
export const wanNodes = [...new Set(Object.values(complete).map((node) => node.class_type))]
