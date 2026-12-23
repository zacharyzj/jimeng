import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import type { Shot, Project } from '../src/types.ts'
import { castVoices, initialVoice, voiceVersion, speechRequest } from '../src/dubbingVoice.ts'
import { voiceCatalog } from '../src/voiceCatalog.ts'
import type { ReferenceVoice } from '../src/characterVoice.ts'

test('每个中英文音色 ID 都对应自己的离线试听 WAV', async () => {
  const bank = voiceCatalog.filter((v) => v.source === 'Kokoro')
  assert.equal(bank.filter((v) => v.language === '中文').length, 8)
  assert.equal(bank.filter((v) => v.language === '英文').length, 28)
  assert.equal(new Set(voiceCatalog.map((v) => v.id)).size, 45)
  assert.equal(new Set(voiceCatalog.map((v) => v.preview)).size, 45)
  for (const item of voiceCatalog) {
    const file = await readFile(new URL('../public' + item.preview, import.meta.url))
    assert.equal(file.toString('ascii', 0, 4), 'RIFF', item.id)
    assert.equal(file.toString('ascii', 8, 12), 'WAVE', item.id)
    assert.ok(file.length > 32000, item.id)
  }
})

test('同名造型去重，优先使用对白中的说话人，未注明的旁白和多人对白不自动套用在场角色', () => {
  const cast = castVoices({
    assets: ['林夏', '林夏', 'Evan'].map((name) => ({ name, kind: 'character' })) as Project['assets'],
    characterVoices: {
      林夏: { kind: 'preset', voice: 'kokoro:45' },
      evan: { kind: 'preset', voice: 'kokoro:24' },
    },
  })
  assert.equal(cast.size, 2)
  const pick = (dialogue: string) => initialVoice({ dialogue, characters: ['林夏'] } as Shot, cast)
  assert.equal(pick('Evan (V.O.): It has been seven years.'), 'cast:evan')
  assert.equal(pick('林夏（低声）：再见。'), 'cast:林夏')
  assert.equal(pick('明天见。'), 'cast:林夏')
  assert.equal(pick('旁白：七年了。'), 'Vivian')
  assert.equal(pick('林夏：晚安。\nEvan: Good night.'), 'Vivian')
})

test('预设只发送音色 ID，绑定参考音变化后标记旧配音，撤掉授权则不能发送录音', async () => {
  const ref: ReferenceVoice = {
    kind: 'reference',
    id: 'a',
    authorized: true,
    audio: new Blob(['voice']),
    text: ' hello ',
  }
  const id = 'cast:evan'
  let encoded = 0
  const encode = async (blob: Blob) => {
    encoded++
    return blob.text()
  }
  assert.deepEqual(await speechRequest(id, { kind: 'preset', voice: 'kokoro:24' }, 'Hello', encode), {
    kind: 'speech',
    voice: 'kokoro:24',
    text: 'Hello',
  })
  await assert.rejects(
    speechRequest(id, { ...ref, authorized: false } as unknown as ReferenceVoice, 'Hi', encode),
  )
  assert.equal(encoded, 0)
  assert.deepEqual(await speechRequest(id, ref, 'Hi', encode), {
    kind: 'speech',
    text: 'Hi',
    reference: 'voice',
    referenceText: 'hello',
  })
  assert.notEqual(voiceVersion(id, ref), voiceVersion(id, { ...ref, id: 'b' }))
})
