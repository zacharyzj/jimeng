export type VoiceInfo = {
  id: string
  label: string
  language: '中文' | '英文' | '日语' | '韩语'
  gender: '男声' | '女声'
  source: '千问' | 'Kokoro'
  preview: string
}
const presets: [string, string, VoiceInfo['language'], VoiceInfo['gender']][] = [
  ['Vivian', '芊悦 · 明亮女声', '中文', '女声'],
  ['Serena', '苏瑶 · 温柔女声', '中文', '女声'],
  ['Uncle_Fu', '傅叔 · 醇厚男声', '中文', '男声'],
  ['Dylan', 'Dylan · 清亮青年男声（北京话）', '中文', '男声'],
  ['Eric', 'Eric · 活泼男声（四川话）', '中文', '男声'],
  ['Ryan', 'Ryan · 明快男声（英语）', '英文', '男声'],
  ['Aiden', 'Aiden · 阳光男声（英语）', '英文', '男声'],
  ['Ono_Anna', 'Ono Anna · 轻快女声（日语）', '日语', '女声'],
  ['Sohee', 'Sohee · 温暖女声（韩语）', '韩语', '女声'],
]
// The IDs refer to the sherpa-onnx Kokoro v1.0 speaker table. The v1.1
// Chinese model reassigns these IDs and must not silently replace this pack.
function group(start: number, names: string, accent: string, gender: VoiceInfo['gender']): VoiceInfo[] {
  return names.split(' ').map((name, i) => {
    const sid = start + i
    return {
      id: 'kokoro:' + sid,
      label: name + ' · ' + accent + gender,
      language: start >= 45 ? '中文' : '英文',
      gender,
      source: 'Kokoro',
      preview: '/voices/kokoro-' + sid + '.wav',
    }
  })
}
export const voiceCatalog: VoiceInfo[] = [
  ...presets.map(([id, label, language, gender]): VoiceInfo => ({
    id,
    label,
    language,
    gender,
    source: '千问',
    preview: '/voices/' + id + '.wav',
  })),
  ...group(45, '晓贝 晓妮 晓晓 晓伊', '普通话', '女声'),
  ...group(49, '云健 云希 云夏 云扬', '普通话', '男声'),
  ...group(0, 'Alloy Aoede Bella Heart Jessica Kore Nicole Nova River Sarah Sky', '美式', '女声'),
  ...group(11, 'Adam Echo Eric Fenrir Liam Michael Onyx Puck Santa', '美式', '男声'),
  ...group(20, 'Alice Emma Isabella Lily', '英式', '女声'),
  ...group(24, 'Daniel Fable George Lewis', '英式', '男声'),
]
export const voiceLabels: Record<string, string> = Object.fromEntries(
  voiceCatalog.map((v) => [v.id, v.label]),
)
