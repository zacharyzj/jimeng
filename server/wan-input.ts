export type SoundInput = {
  speech?: string
  pose?: string
  motion?: string
  speechStrength?: number
  poseStrength?: number
}
function bytes(value: unknown, format: 'png' | 'wav', model: 'S2V' | 'H3' = 'S2V') {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 16 * 1024 * 1024 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    throw Error(model + ' 控制文件超过限制或编码无效。')
  const data = Buffer.from(value, 'base64')
  if (format === 'png' && data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
    throw Error('骨骼和前镜参考需要 PNG 序列。')
  return data
}
function sequence(raw: string, pose: boolean, seconds: number) {
  const b = bytes(raw, 'png')
  const fail = () => {
    throw Error('S2V 骨骼或前镜参考帧数、尺寸不正确，请重新导入。')
  }
  let p = 8,
    frames = 0,
    expected = 0
  while (p <= b.length - 12) {
    const n = b.readUInt32BE(p),
      tag = b.toString('ascii', p + 4, p + 8)
    if (n > b.length - p - 12) fail()
    if (p === 8) {
      if (
        tag !== 'IHDR' ||
        n !== 13 ||
        b.readUInt32BE(16) > 1024 ||
        b.readUInt32BE(20) > 1024 ||
        b.readUInt32BE(16) * b.readUInt32BE(20) > 460800
      )
        fail()
    } else if (tag === 'acTL' && n === 8) {
      expected = b.readUInt32BE(p + 8)
    } else if (tag === 'fcTL') {
      if (
        n !== 26 ||
        b.readUInt32BE(p + 12) > b.readUInt32BE(16) ||
        b.readUInt32BE(p + 16) > b.readUInt32BE(20)
      )
        fail()
      frames++
    }
    p += 12 + n
    if (tag === 'IEND') break
  }
  if (
    p !== b.length ||
    frames !== expected ||
    (pose ? frames !== 16 * seconds + 1 : frames < 2 || frames > 17)
  )
    fail()
}
export function checkedSpeech(speech: unknown, seconds: number, model: 'S2V' | 'H3') {
  if (typeof speech !== 'string') throw Error(model + ' 配音需要 WAV 文件。')
  const b = bytes(speech, 'wav', model)
  const size = seconds * 16000 * 2
  if (
    b.length !== size + 44 ||
    b.toString('ascii', 0, 4) !== 'RIFF' ||
    b.readUInt32LE(4) !== size + 36 ||
    b.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    b.readUInt32LE(16) !== 16 ||
    b.readUInt16LE(20) !== 1 ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 16000 ||
    b.readUInt32LE(28) !== 32000 ||
    b.readUInt16LE(32) !== 2 ||
    b.readUInt16LE(34) !== 16 ||
    b.toString('ascii', 36, 40) !== 'data' ||
    b.readUInt32LE(40) !== size
  )
    throw Error(model + ' 对白需为与本镜等长的 16 kHz 单声道 PCM。')
  return speech
}
export function checkedSoundInput(value: unknown, seconds: number): SoundInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('S2V 需要本镜的画内对白音轨。')
  const { speech, pose, motion, speechStrength = 0, poseStrength = 0 } = value as SoundInput
  if (speech !== undefined) checkedSpeech(speech, seconds, 'S2V')
  if (pose !== undefined) sequence(pose, true, seconds)
  if (motion !== undefined) sequence(motion, false, seconds)
  if (
    ![speechStrength, poseStrength].every((v) => Number.isFinite(v) && Math.abs(v) <= 1) ||
    (!pose && poseStrength) ||
    (!speech && speechStrength)
  )
    throw Error('S2V 权重设置无效。')
  return { speech, pose, motion, speechStrength, poseStrength }
}
