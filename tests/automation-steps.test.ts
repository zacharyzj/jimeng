import test from 'node:test'
import assert from 'node:assert/strict'
import { makeProject, emptyEpisode, presets } from '../src/project.ts'
import { runSteps, stepUsesExternal } from '../src/automationSteps.ts'
import type { WorkflowAction, WorkflowContext, WorkflowRequest } from '../src/automationTypes.ts'
import type { Connections } from '../src/api.ts'
import type { Project, Shot } from '../src/types.ts'
import { h3Model, wan14Model } from '../src/media.ts'
import { wav } from '../src/voiceTurns.ts'

const png='data:image/png;base64,AAAA'
function shot(id:string):Shot {
  return {id,scene:'驿站',description:'门前落雪',characters:[],camera:'远景',seconds:4,dialogue:'', firstFrame:png}
}
function project(){
  const p=makeProject({
    title:'夜行',prompt:'',style:{...presets[0],image:png},audience:'',ratio:'9:16',references:[],
    agents:{director:'demo',writer:'demo',analyst:'demo'},
    episodes:[{...emptyEpisode(),title:'初雪',shots:[shot('a'),shot('b')]},emptyEpisode()],
  })
  p.mediaAgents={image:{provider:'comfyui',model:'z-image-turbo'},video:{provider:'comfyui',model:h3Model.id,resolution:'576p'}}
  return p
}
function context(p:Project,action:WorkflowAction,args:Partial<WorkflowRequest>={}){
  const keys=new Set<string>(),saved:Project[]=[],notes:string[]=[]
  const ctx:WorkflowContext={
    request:{projectId:p.id,episode:1,requestId:'test',action,...args},signal:new AbortController().signal,
    connections:{media:{comfyui:{ready:true,localRuns:true,detail:'',videos:{
      [h3Model.id]:{ready:true,detail:''},[wan14Model.id]:{ready:true,detail:''},
    },lightx2v:{ready:true,detail:''}}},providers:{}} as Connections,
    progress(){},note:s=>notes.push(s),done:key=>keys.has(key),
    save:async project=>{saved.push(project)},
    checkpoint:async(project,key)=>{saved.push(project);keys.add(key)},
    exportFile:async()=>{throw Error('unexpected export')},
  }
  return {ctx,keys,saved,notes}
}

test('offline planning checkpoints the outline and selected body, retaining named episodes and previous work',async()=>{
  const p=project()
  p.episodes[0].shots=[]
  const writing=context(p,'generate_script',{episode:2})
  const draft=await runSteps(p,writing.ctx)
  assert.equal(writing.saved.length,2)
  assert.equal(draft.title,'夜行')
  assert.equal(draft.episodes[0].title,'初雪')
  assert.equal(draft.episodes[0].body,'')
  assert.ok(draft.episodes[1].body)
  assert.ok(draft.episodes[0].outline)
  assert.equal(draft.versions.length,p.versions.length+2)
  assert.equal(await runSteps(draft,writing.ctx),draft)
  const board=context(draft,'generate_storyboard',{episode:2})
  const result=await runSteps(draft,board.ctx)
  assert.equal(result.episodes[0].shots.length,0)
  assert.ok(result.episodes[1].shots.length>0)
  assert.ok(result.episodes[1].shots.every(s=>s.audit?.provider==='demo'))
  assert.equal(await runSteps(result,board.ctx),result)
  await assert.rejects(runSteps(result,context(result,'generate_script',{shot:1}).ctx),/按集/)
  await assert.rejects(runSteps(result,context(result,'generate_video',{episode:8}).ctx),/指定集/)
  await assert.rejects(runSteps(result,context(result,'generate_video',{episode:2,shot:900}).ctx),/镜头/)
})

test('asset discovery merges appearances by identity, keeps existing IDs and excludes unrelated episodes from image jobs',async t=>{
  const p=project()
  p.episodes[1].body='场2-1 夜 外 驿站\n出场人物：林晚（白衬衫）\n△ 她从雨中走来。'
  p.assets=[
   {id:'other',kind:'scene',episodes:[1],description:'别处',name:'码头',variant:''},
   {id:'cast',kind:'character',episodes:[1],description:'已有设计',name:'林晚',variant:'白衬衫',image:'original'},
  ]
  let images=0
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,'/api/image')
    const req=JSON.parse(String(init.body))
    assert.equal(req.model,'z-image-turbo')
    assert.match(req.prompt,/驿站/)
    images++
    return Response.json({value:png})
  })
  const {ctx,keys}=context(p,'generate_assets',{episode:2})
  const out=await runSteps(p,ctx)
  assert.equal(keys.size,2)
  assert.equal(images,1)
  assert.equal(out.assets[0],p.assets[0])
  assert.deepEqual(out.assets[1],{...p.assets[1],episodes:[1,2]})
  assert.deepEqual(out.assets[2].episodes,[2])
  assert.equal(out.assets[2].image,png)
  await runSteps(out,ctx)
  assert.equal(images,1)
})

test('frame generation preserves a completed first frame on pause, resumes at the key frame, and leaves neighbours alone',async t=>{
  const p=project()
  p.episodes[0].shots[1].firstFrame=undefined
  const {ctx,saved}=context(p,'generate_frames',{shot:2,instruction:'雪更密'})
  const prompts:string[]=[]
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    assert.equal(url,'/api/image')
    prompts.push(JSON.parse(String(init.body)).prompt)
    return Response.json({value:png})
  })
  const pause=Error('pause')
  await assert.rejects(runSteps(p,{...ctx,checkpoint:async(...args)=>{await ctx.checkpoint(...args);throw pause}}),e=>e===pause)
  assert.equal(saved[0].episodes[0].shots[1].firstFrame,png)
  const out=await runSteps(saved[0],ctx)
  assert.equal(prompts.length,2)
  assert.match(prompts[1],/关键帧/)
  assert.match(prompts[0],/雪更密/)
  assert.equal(out.episodes[0].shots[1].keyFrame,png)
  assert.equal(out.episodes[0].shots[0],p.episodes[0].shots[0])
})

test('existing footage stays intact, including unlabelled legacy takes, and check-only execution never contacts the cloud',async t=>{
  const p=project()
  p.agents.director='codex'
  p.mediaAgents!.image.provider='custom'
  for(const s of p.episodes[0].shots){
    Object.assign(s,{video:new Blob(['legacy']),dialogue:'林晚：站住！',firstFrame:undefined})
  }
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected request')})
  for(const action of ['generate_frames','generate_voice','generate_video'] as const){
    const {ctx,saved}=context(p,action)
    assert.equal(stepUsesExternal(p,ctx.request),false)
    assert.equal(await runSteps(p,ctx),p)
    assert.equal(saved.length,0)
  }
  assert.equal(mock.mock.callCount(),0)
  const review=context(p,'review_shot',{shot:1})
  assert.equal(stepUsesExternal(p,review.ctx.request),true)
  p.agents.director='demo'
  const out=await runSteps(p,review.ctx)
  assert.equal(out.episodes[0].shots[0].video,p.episodes[0].shots[0].video)
  assert.equal(out.episodes[0].shots[0].takeState,'uncertain')
  assert.equal(out.episodes[0].shots[1],p.episodes[0].shots[1])
})

test('an external image service is not used for local video composition. CLI, tiered cloud and external reviews require permission',async t=>{
  const p=project()
  p.mediaAgents!.image={provider:'codex'}
  const external=(action:WorkflowAction,shot?:number)=>stepUsesExternal(p,context(p,action,{shot}).ctx.request)
  assert.equal(external('generate_frames'),true)
  assert.equal(external('generate_video'),false)
  p.agents.director='antigravity'
  assert.equal(external('generate_video'),true)
  p.agents.director='demo'
  p.mediaAgents!.premiumVideo={provider:'customVideo'}
  p.episodes[0].shots[1].directorTier='premium'
  assert.equal(external('generate_video',1),false)
  assert.equal(external('generate_video'),true)
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected request')})
  await assert.rejects(runSteps(p,context(p,'generate_video').ctx),/确认云视频/)
  assert.equal(mock.mock.callCount(),0)
})

test('a persisted local receipt recovers an interrupted render without resubmission; per-shot model selection reaches the provider',async t=>{
  const p=project()
  p.mediaAgents!.premiumVideo={provider:'comfyui',model:wan14Model.id,resolution:'720p'}
  p.episodes[0].shots[1].tierOverride='premium'
  p.episodes[0].shots[1].lightx2v=false
  const {ctx,saved}=context(p,'generate_video',{shot:2})
  const calls:string[]=[]
  const native=globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    if(url.startsWith('data:'))return native(url)
    const req=JSON.parse(String(init.body))
    const id=saved[0].episodes[0].shots[1].pendingRun!.id
    if(url==='/api/video'){
      assert.equal(req.model,wan14Model.id)
      assert.equal(req.resolution,'720p')
      assert.equal(req.lightx2v,false)
      assert.equal(req.localRun.id,id)
      calls.push('submit')
      throw Error('disconnect')
    }
    assert.equal(url,'/api/local-video-status')
    assert.equal(req.id,id)
    calls.push(req.action)
    return Response.json({value:{state:'done',video:'data:video/mp4;base64,AAAA'}})
  })
  await assert.rejects(runSteps(p,ctx),/disconnect/)
  assert.equal(saved.length,1)
  const out=await runSteps(saved[0],ctx)
  assert.equal(out.episodes[0].shots[0],p.episodes[0].shots[0])
  assert.equal(out.episodes[0].shots[1].pendingRun,undefined)
  assert.equal(out.episodes[0].shots[1].renderRun!.id,saved[0].episodes[0].shots[1].pendingRun!.id)
  assert.ok(out.episodes[0].shots[1].video?.size)
  assert.deepEqual(calls,['submit','fetch','ack'])
  await runSteps(out,ctx)
  assert.equal(calls.length,3)
})

test('本机视频在保存后暂停仍释放缓存，保存失败时保留缓存以便找回', async (t) => {
  const native = globalThis.fetch
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('data:')) return native(url)
    if (url === '/api/video') {
      calls.push('submit')
      return Response.json({ value: 'data:video/mp4;base64,AAAA' })
    }
    assert.equal(url, '/api/local-video-status')
    const { action } = JSON.parse(String(init.body))
    calls.push(action)
    return Response.json({ value: { state: 'done', video: 'data:video/mp4;base64,AAAA' } })
  })
  const p = project()
  const { ctx, saved } = context(p, 'generate_video', { shot: 1 })
  const failure = Error('write failed')
  await assert.rejects(
    runSteps(p, {
      ...ctx,
      async checkpoint() {
        throw failure
      },
    }),
    (e) => e === failure,
  )
  assert.deepEqual(calls, ['submit', 'status'])
  const paused = Error('pause')
  await assert.rejects(
    runSteps(saved[0], {
      ...ctx,
      async checkpoint(...args) {
        await ctx.checkpoint(...args)
        throw paused
      },
    }),
    (e) => e === paused,
  )
  await runSteps(saved.at(-1)!, ctx)
  assert.deepEqual(calls, ['submit', 'status', 'fetch', 'ack'])
})

test('repair requires a single target and explicit permission, never replaces an approved version with an unverified one',async t=>{
  const p=project()
  const prior=p.episodes[0].shots[0]
  prior.video=new Blob(['approved'])
  prior.takeState='approved'
  prior.videoSource='comfyui'
  const native=globalThis.fetch
  let submissions=0
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    if(url.startsWith('data:'))return native(url)
    if(url==='/api/video'){
      submissions++
      return Response.json({value:'data:video/mp4;base64,AAAA'})
    }
    assert.equal(url,'/api/local-video-status')
    return Response.json({value:{state:'done'}})
  })
  await assert.rejects(runSteps(p,context(p,'repair_shot',{shot:1}).ctx),/允许替换/)
  await assert.rejects(runSteps(p,context(p,'repair_shot',{overwrite:true}).ctx),/指定镜头/)
  const {ctx}=context(p,'repair_shot',{shot:1,overwrite:true,instruction:'加强风雪'})
  const out=await runSteps(p,ctx)
  const current=out.episodes[0].shots[0]
  assert.equal(current.video,prior.video)
  assert.equal(current.takeState,'approved')
  assert.equal(current.alternative?.takeState,'uncertain')
  assert.notEqual(current.alternative?.video,prior.video)
  assert.equal(out.episodes[0].shots[1],p.episodes[0].shots[1])
  await runSteps(out,ctx)
  assert.equal(submissions,1)
})

test('continuous recording saves a shot before advancing and propagates a checkpoint pause unchanged',async t=>{
  const p=project()
  p.assets=[{id:'cast',name:'林晚',description:'夜行人',kind:'character',variant:'',episodes:[1]}]
  p.characterVoices={林晚:{kind:'preset',voice:'Serena'}}
  for(const [i,s] of p.episodes[0].shots.entries()){
    s.characters=['林晚']
    s.dialogue='林晚：'+(i?'站住！':'下雪了！')
  }
  const calls:string[]=[]
  t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
    if(url==='/api/sound-status')return Response.json({value:{}})
    assert.equal(url,'/api/sound')
    calls.push(JSON.parse(String(init.body)).text)
    const pcm=new Int16Array(42000)
    pcm.fill(4000,0,18000)
    pcm.fill(4100,24000,42000)
    return Response.json({value:'data:audio/wav;base64,'+Buffer.from(await wav(pcm).arrayBuffer()).toString('base64')})
  })
  const {ctx,saved}=context(p,'generate_voice')
  const pause=Error('pause')
  await assert.rejects(runSteps(p,{...ctx,checkpoint:async(...args)=>{await ctx.checkpoint(...args);throw pause}}),e=>e===pause)
  assert.deepEqual(calls,['下雪了！\n站住！'])
  assert.equal(saved.length,1)
  assert.ok(saved[0].episodes[0].shots[0].dubbing?.audio.size)
  assert.equal(saved[0].episodes[0].shots[1].dubbing,undefined)
})
