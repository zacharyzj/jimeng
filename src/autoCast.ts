import { voiceChange, voiceKey, voiceLabel, type CharacterVoice } from './characterVoice.ts'
import type { Project } from './types.ts'
import type { DialogueLine } from './voiceTurns.ts'

// Only use the project's written casting cues. No recording, model call or
// speaker identity is inferred from a face. Regional accents require a cue.
function preset(description:string, line:string,used:Set<string>) {
  const older=/嬷嬷|奶奶|婆婆|爷爷|祖母|祖父|老[年人妇者妪翁]|年[迈长]|苍老|[六七八九]十岁|\b(?:elderly|aged|grandmother|grandfather)\b/i.test(description)
  const soft=/温柔|温和|轻柔|沉静|柔和|\b(?:gentle|soft)\b/i.test(description)
  const female=/女|嬷嬷|奶奶|婆婆|祖母|母亲|姐姐|妹妹|姑娘|老妇|老妪|\b(?:female|woman|girl|grandmother)\b/i.test(description)
  const male=/男|爷爷|祖父|父亲|哥哥|弟弟|大叔|老翁|\b(?:male|man|boy|grandfather)\b/i.test(description)
  const english=/[a-z]{2}/i.test(line) && !/\p{Script=Han}/u.test(line)
  let choices:string[]
  let reason:string
  if(female&&!male){
    choices=older||soft?['Serena']:['Vivian','Serena']
    reason=older?'年长女声':soft?'温柔女声':'女声'
  }else if(male&&!female){
    choices=english?['Ryan','Aiden']:/四川话|川音/.test(description)?['Eric']:/北京话|京腔/.test(description)?['Dylan']:['Uncle_Fu']
    reason=english?'英文男声':older?'年长男声':'男声'
  }else{
    choices=['Vivian','Serena','Uncle_Fu']
    reason='声线线索不足，暂用通用预设'
  }
  const voice=choices.find(id=>!used.has(id))??choices[0]
  const profile:CharacterVoice={kind:'preset',voice}
  if(older)profile.acting='年长声线，音区稍低，带自然的年龄感，咬字清晰。'
  else if(soft)profile.acting='声线温柔，吐字自然。'
  return {profile,reason}
}

export function bindMissingVoices(p:Project, lines:DialogueLine[],note:(text:string)=>void) {
  const used=new Set(Object.values(p.characterVoices??{}).flatMap(v=>v.kind==='preset'?[v.voice]:[]))
  const notes:string[]=[]
  for(const {name,text} of lines){
    const key=voiceKey(name)
    if(!key || /^(旁白|画外音|narrator)$/i.test(key) || Object.hasOwn(p.characterVoices??{},key)) continue
    const assets=p.assets.filter(a=>a.kind==='character' && voiceKey(a.name)===key)
    if(!assets.length)throw Error('未找到「'+name+'」的角色资产，无法自动匹配音色。请先核对说话人和资产。')
    const description=[name,...assets.map(a=>a.variant+' '+a.description)].join(' ')
    const {profile,reason}=preset(description,text,used)
    p={...p,...voiceChange(p,name,profile)}
    used.add(profile.voice)
    notes.push('自动选角 · '+name+' · '+voiceLabel(profile)+'（'+reason+'），请在资产中复听。')
  }
  for(const n of notes) note(n)
  return p
}
