import { sizes, samplingSize, wan14Files, wanOutput, type Graph } from './comfy-workflow.ts'
export const soundFiles = {
  unet: 'wan2.2_s2v_14B_fp8_scaled.safetensors',
  clip: wan14Files.clip,
  vae: wan14Files.vae,
  audio: 'wav2vec2_large_english_fp16.safetensors',
  fast: 'wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors',
  speechDelta: 'muxu_s2v_speech_v1.safetensors',
  poseDelta: 'muxu_s2v_pose_v1.safetensors',
}
type SoundBrief = {
  image: string
  audio?: string
  pose?: string
  motion?: string
  prompt: string
  ratio: string
  seconds: number
  seed: number
  prefix: string
  speechStrength?: number
  poseStrength?: number
}
// https://github.com/Comfy-Org/workflow_templates/blob/main/templates/video_wan2_2_14B_s2v.json
// The native S2V conditioning runs at 16 fps. A pose is a complete sequence,
// whereas ref_motion contains only the preceding shot's temporal context.
export function wanSoundWorkflow(b: SoundBrief) {
  if (!Number.isInteger(b.seconds) || b.seconds < 3 || b.seconds > 5 || !Object.hasOwn(sizes, b.ratio))
    throw Error('S2V 仅支持 3 至 5 秒和项目画幅。')
  if (
    !Number.isSafeInteger(b.seed) ||
    b.seed < 0 ||
    !b.prompt.trim() ||
    !/^muxu\/[\w-]{1,128}$/.test(b.prefix)
  )
    throw Error('S2V 参数无效。')
  if (
    (b.audio !== undefined && !/^[\w-]{1,128}\.wav$/.test(b.audio)) ||
    !b.image ||
    ![b.image, b.pose, b.motion].every((n) => n === undefined || /^[\w-]{1,128}\.(?:png|jpe?g|webp)$/.test(n))
  )
    throw Error('S2V 需要本机参考图和对白音轨。')
  const { speechStrength = 0, poseStrength = 0 } = b
  if (
    ![speechStrength, poseStrength].every((v) => Number.isFinite(v) && v >= -1 && v <= 1) ||
    (!b.pose && poseStrength) ||
    (!b.audio && speechStrength)
  )
    throw Error('S2V 权重设置无效。')
  const [w, h] = sizes[b.ratio]['480p']
  const [width, height] = samplingSize(w, h, true)
  const frames = b.seconds * 16
  const graph: Graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: soundFiles.unet, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: soundFiles.clip, type: 'wan', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: soundFiles.vae } },
    '4': { class_type: 'ModelSamplingSD3', inputs: { model: ['18', 0], shift: 8 } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: b.prompt } },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['2', 0], text: '静止，口部遮挡，多余肢体，画面跳变，水印，字幕' },
    },
    '7': { class_type: 'LoadImage', inputs: { image: b.image } },
    '8': {
      class_type: 'WanSoundImageToVideo',
      inputs: {
        positive: ['5', 0],
        negative: ['6', 0],
        vae: ['3', 0],
        width,
        height,
        length: frames + 1,
        batch_size: 1,
        ref_image: ['7', 0],
        audio_encoder_output: ['17', 0],
      },
    },
    '9': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0],
        positive: ['8', 0],
        negative: ['8', 1],
        latent_image: ['8', 2],
        seed: b.seed,
        steps: 4,
        cfg: 1,
        sampler_name: 'uni_pc',
        scheduler: 'simple',
        denoise: 1,
      },
    },
    // Warm up the temporal VAE with one copy of the initial latent, then
    // trim the three lead-in frames as in the native S2V template.
    '24': { class_type: 'LatentCut', inputs: { samples: ['9', 0], dim: 't', index: 0, amount: 1 } },
    '25': { class_type: 'LatentConcat', inputs: { samples1: ['24', 0], samples2: ['9', 0], dim: 't' } },
    '10': {
      class_type: 'VAEDecodeTiled',
      inputs: {
        samples: ['25', 0],
        vae: ['3', 0],
        tile_size: 320,
        overlap: 64,
        temporal_size: frames + 8,
        temporal_overlap: 8,
      },
    },
    '11': { class_type: 'ImageFromBatch', inputs: { image: ['10', 0], batch_index: 3, length: frames } },
    '12': {
      class_type: 'ImageScale',
      inputs: { image: ['11', 0], upscale_method: 'bilinear', width: w, height: h, crop: 'center' },
    },
    '13': { class_type: 'CreateVideo', inputs: { images: ['12', 0], fps: 16, audio: ['15', 0] } },
    '15': { class_type: 'LoadAudio', inputs: { audio: b.audio ?? '' } },
    '16': { class_type: 'AudioEncoderLoader', inputs: { audio_encoder_name: soundFiles.audio } },
    '17': { class_type: 'AudioEncoderEncode', inputs: { audio_encoder: ['16', 0], audio: ['15', 0] } },
    '18': {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['1', 0], lora_name: soundFiles.fast, strength_model: 1 },
    },
    [wanOutput]: {
      class_type: 'SaveVideo',
      inputs: {
        video: ['13', 0],
        filename_prefix: b.prefix,
        format: 'mp4',
        codec: 'h264',
        'format.codec': 'h264',
      },
    },
  }
  if (!b.audio) {
    delete graph['8'].inputs.audio_encoder_output
    delete graph['13'].inputs.audio
    delete graph['15']
    delete graph['16']
    delete graph['17']
  }
  if (b.pose) {
    graph['20'] = { class_type: 'LoadImage', inputs: { image: b.pose } }
    graph['8'].inputs.control_video = ['20', 0]
  }
  if (b.motion) {
    graph['21'] = { class_type: 'LoadImage', inputs: { image: b.motion } }
    graph['8'].inputs.ref_motion = ['21', 0]
  }
  for (const [id, file, value] of [
    ['22', soundFiles.speechDelta, speechStrength],
    ['23', soundFiles.poseDelta, poseStrength],
  ] as const) {
    if (!value) continue
    graph[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: graph['4'].inputs.model, lora_name: file, strength_model: value },
    }
    graph['4'].inputs.model = [id, 0]
  }
  return graph
}
export const soundNodes = [
  ...new Set(
    Object.values(
      wanSoundWorkflow({
        image: 'a.png',
        audio: 'a.wav',
        prompt: 'probe',
        seconds: 3,
        ratio: '9:16',
        seed: 1,
        prefix: 'muxu/probe',
      }),
    ).map((n) => n.class_type),
  ),
]
