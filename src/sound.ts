export type SoundTool = 'speech' | 'sync' | 'music'
export type SoundStatus = Record<SoundTool, { ready: boolean; detail: string }>
export const voices = {
  Vivian: '芊悦 · 明亮女声',
  Serena: '苏瑶 · 温柔女声',
  Uncle_Fu: '傅叔 · 醇厚男声',
  Dylan: '北京男声',
  Eric: '四川男声',
  Ryan: 'Ryan',
  Aiden: 'Aiden',
  Ono_Anna: 'Ono Anna',
  Sohee: 'Sohee',
}
export type Dubbing = { text: string; voice: string; narration: boolean; audio: Blob }
export type Soundtrack = { prompt: string; volume: number; audio: Blob }
export function startAt(shots: { seconds: number }[], pos: number) {
  return shots.slice(0, pos).reduce((s, item) => s + item.seconds, 0)
}
