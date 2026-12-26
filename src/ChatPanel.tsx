import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, MessageSquareText, Settings2 } from 'lucide-react'
import { chatNames, chatRoles, conflicting, targetName, threadKey } from './chat.ts'
import { labels, roles } from './project.ts'
import { canUse, loginPending, type Connections } from './api.ts'
import { invalidOptions, optionSummary } from './agentSettings.ts'
import { Modal } from './ui.tsx'
import { suggestedRange } from './reviewRange.ts'
import type { AgentReply, ChatChange, ChatTarget, Project, ProjectMessage } from './types.ts'
import './chat.css'

const hints = {
  script: '和编剧聊聊剧情，或提出改稿要求…',
  assets: '和美术讨论外形、服饰、场景或道具…',
  shots: '和导演讨论镜头、对白或节奏…',
  video: '描述画面问题，和导演商量怎么重拍…',
}
const disclosures = {
  script: '选定范围的标题、大纲、正文及创作构想',
  assets: '资产描述与相关分集大纲',
  shots: '本集剧本、分镜与相关资产描述',
  video: '本集剧本、分镜、视频提示词与相关资产描述',
}

type InputProps = {
  p: Project
  target: ChatTarget
  busy: boolean
  connections?: Connections
  instruction: string
  setInstruction: (text: string) => void
  settings: () => void
  configure: () => void
  send: (text: string, range?: { start: number; end: number }, resume?: boolean) => void
  choose: (value: string) => void
  videoMode: (on: boolean) => void
  showModes: boolean
}

export function ChatInput({
  p,
  target,
  busy,
  connections,
  instruction,
  setInstruction,
  settings,
  configure,
  send,
  choose,
  videoMode,
  showModes,
}: InputProps) {
  const [confirming, confirm] = useState(false)
  const [resuming, resume] = useState(false)
  const [range, setRange] = useState({ start: 1, end: 1 })
  const accepted = useRef(new Set<string>())
  const role = chatRoles[target.kind]
  const provider = p.agents[role]
  const options = p.agentOptions?.[role]
  const summary = optionSummary(provider, options, connections)
  const agent = chatNames[target.kind]
  const signature = JSON.stringify([threadKey(target), provider, options, connections?.models])
  const sequential = target.kind === 'script' && target.scope === 'all' && p.episodes.length > 1
  const checkpoint = sequential ? p.scriptReview : undefined
  const question = resuming && checkpoint ? p.messages[checkpoint.questionIndex].text : instruction.trim()
  const episode = 'episode' in target ? target.episode : undefined
  const shots = episode ? p.episodes[episode - 1].shots : undefined
  const shotOptions = useMemo(
    () =>
      shots?.map((s, i) => (
        <option key={s.id} value={s.id}>
          {episode} 集 · 镜头 {i + 1}
        </option>
      )),
    [shots, episode],
  )
  const needsModel = provider === 'demo' || invalidOptions(provider, options, connections)
  const offline = !canUse(provider, connections)
  function submit(continuing = false) {
    if (busy || (!continuing && !instruction.trim())) return
    resume(continuing)
    if (sequential) {
      setRange(
        continuing && checkpoint
          ? { start: checkpoint.next, end: checkpoint.end }
          : suggestedRange(instruction, p.episodes.length),
      )
      confirm(true)
    } else if (!accepted.current.has(signature) || needsModel || offline) confirm(true)
    else send(instruction.trim())
  }
  return (
    <div className="directions chat-input">
      {checkpoint && !busy && (
        <button
          className="btn resume-review"
          onClick={() => submit(true)}
          title={p.messages[checkpoint.questionIndex].text}
        >
          从第 {checkpoint.next} 集继续
        </button>
      )}
      {showModes && (
        <div className="chat-modes">
          <button disabled={busy} aria-pressed={target.kind === 'shots'} onClick={() => videoMode(false)}>
            分镜讨论
          </button>
          <button disabled={busy} aria-pressed={target.kind === 'video'} onClick={() => videoMode(true)}>
            视频返工
          </button>
        </div>
      )}
      <textarea
        disabled={busy}
        placeholder={hints[target.kind]}
        rows={3}
        aria-label="补充要求"
        title="Enter 发送，Shift + Enter 换行。也可以填写要求后直接选择上方制作操作。"
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
            return
          e.preventDefault()
          if (!e.repeat) submit()
        }}
      />
      <div className="row chat-row">
        <button
          className="soft chat-model"
          onClick={settings}
          disabled={busy}
          title={[roles[role], labels[provider], summary, p.memoryEnabled && p.memory && '项目记忆已启用']
            .filter(Boolean)
            .join(' · ')}
        >
          <Settings2 size={14} />
          <span>
            {agent} · {labels[provider]}
          </span>
        </button>
        <select
          disabled={busy}
          aria-label="对话范围"
          title={targetName(p, target)}
          value={
            target.kind === 'script'
              ? target.scope === 'all'
                ? 'all'
                : 'current'
              : target.kind === 'assets'
                ? (target.asset ?? 'all')
                : (target.shot ?? 'all')
          }
          onChange={(e) => choose(e.target.value)}
        >
          {target.kind === 'script' ? (
            <>
              <option value="all">
                {sequential ? '逐集' : '全剧'} · {p.episodes.length} 集
              </option>
              <option value="current">仅第 {target.focus} 集</option>
            </>
          ) : target.kind === 'assets' ? (
            <>
              <option value="all">全部资产</option>
              {p.assets.map((a, i) => (
                <option key={a.id} value={a.id}>
                  {i + 1} · {[a.name, a.variant].filter(Boolean).join(' · ')}
                </option>
              ))}
            </>
          ) : (
            <>
              <option value="all">第 {target.episode} 集全部</option>
              {shotOptions}
            </>
          )}
        </select>
        <button
          className="primary chat-send"
          disabled={busy || !instruction.trim()}
          title={'发送给' + agent + '（Enter）'}
          aria-label={'发送给' + agent}
          onClick={() => submit()}
        >
          <ArrowUp size={17} />
        </button>
      </div>
      {confirming && (
        <Modal title={sequential ? '编剧逐集审阅' : '与' + agent + '对话'} close={() => confirm(false)}>
          <div className="stack">
            <strong>
              {roles[role]} · {labels[provider]}
              {summary ? ' · ' + summary : ''}
            </strong>
            {needsModel || offline ? (
              <>
                <p>
                  {provider === 'demo'
                    ? '离线演示没有对话模型。请为「' + roles[role] + '」选择已接入的模型，输入的内容会保留。'
                    : needsModel
                      ? '请检查本项目的模型和思考强度。'
                      : '请先接入所选模型。'}
                </p>
                <button
                  className="primary"
                  onClick={() => {
                    confirm(false)
                    if (needsModel) settings()
                    else configure()
                  }}
                >
                  {needsModel ? '助手分工' : '模型接入'}
                </button>
              </>
            ) : (
              <>
                <div className="chat-request">
                  <small>{sequential ? '审阅要求' : targetName(p, target)}</small>
                  <p>{question}</p>
                </div>
                {sequential ? (
                  <>
                    <div className="review-range">
                      <label>
                        起始集
                        <select
                          aria-label="起始集"
                          disabled={resuming}
                          value={range.start}
                          onChange={(e) =>
                            setRange({ start: +e.target.value, end: Math.max(+e.target.value, range.end) })
                          }
                        >
                          {p.episodes.map((_, i) => (
                            <option key={i} value={i + 1}>
                              第 {i + 1} 集
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        结束集
                        <select
                          aria-label="结束集"
                          disabled={resuming}
                          value={range.end}
                          onChange={(e) => setRange({ ...range, end: +e.target.value })}
                        >
                          {p.episodes.map(
                            (_, i) =>
                              i + 1 >= range.start && (
                                <option key={i} value={i + 1}>
                                  第 {i + 1} 集
                                </option>
                              ),
                          )}
                        </select>
                      </label>
                    </div>
                    <p>
                      将按集号顺序调用编剧 <b>{range.end - range.start + 1} 次</b>
                      ，每次只发一集正文。每完成一集就保存结果，中途停止后可从断点继续。
                    </p>
                    <small>
                      只发送文字，包括当集标题和大纲、项目设定、已启用的记忆、前集要点和近期相关对话。修改须预览确认后才应用。
                    </small>
                    {checkpoint && !resuming && (
                      <small className="warn">新审阅将替换原来的续审进度，已收到的答复仍会保留。</small>
                    )}
                  </>
                ) : (
                  <p>
                    将发送{disclosures[target.kind]}、项目设定、已启用的记忆和本范围最近 6
                    轮对话。只发送文字，不上传图片、视频或音频。
                  </p>
                )}
                {(target.kind === 'video' || target.kind === 'assets') && (
                  <small>
                    请描述原画面的问题。对话只提出修改建议，生成{target.kind === 'video' ? '视频' : '图片'}
                    需要单独确认。
                  </small>
                )}
                <small className="warn">
                  {loginPending(provider, connections) && '登录状态待验证。'}
                  每次发送可能消耗额度或产生费用。
                  {!sequential && '本次打开项目期间，在相同范围继续与此模型对话将直接发送。'}
                </small>
                <button
                  className="primary"
                  onClick={() => {
                    accepted.current.add(signature)
                    confirm(false)
                    send(question, sequential ? range : undefined, resuming)
                  }}
                >
                  确认发送
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

const pageSize = 60
// Preserve the original message index: proposals and review checkpoints refer to it.
export const MessageHistory = memo(function MessageHistory({
  messages,
  thread,
  busy,
  review,
}: {
  messages: ProjectMessage[]
  thread: string
  busy: boolean
  review: (index: number) => void
}) {
  const [expanded, expand] = useState<{ thread: string; limit: number }>()
  const limit = expanded?.thread === thread ? expanded.limit : pageSize
  const anchor = useRef<{ feed: HTMLElement; bottom: number } | undefined>(undefined)
  const indexes: number[] = []
  for (let i = messages.length - 1; i >= 0 && indexes.length <= limit; i--) {
    if (!messages[i].thread || messages[i].thread === thread) indexes.push(i)
  }
  const more = indexes.length > limit
  if (more) indexes.pop()
  useLayoutEffect(() => {
    if (!anchor.current) return
    const { feed, bottom } = anchor.current
    feed.scrollTop = feed.scrollHeight - bottom
    anchor.current = undefined
  }, [limit])
  return (
    <>
      {more && (
        <button
          className="soft"
          onClick={(e) => {
            const feed = e.currentTarget.parentElement!
            anchor.current = { feed, bottom: feed.scrollHeight - feed.scrollTop }
            expand({ thread, limit: limit + pageSize })
          }}
        >
          查看更早的记录
        </button>
      )}
      {indexes.reverse().map((i) => (
        <Bubble key={i} item={messages[i]} busy={busy} review={() => review(i)} />
      ))}
    </>
  )
})

export function Bubble({ item, busy, review }: { item: ProjectMessage; busy: boolean; review: () => void }) {
  const { chat } = item
  if (!chat) return <p className={'bubble ' + item.role}>{item.text}</p>
  const pending = chat.changes.filter((c) => !c.decision).length
  const applied = chat.changes.filter((c) => c.decision === 'applied').length
  return (
    <div className="bubble assistant chat-answer">
      <small className="row">
        <MessageSquareText size={14} />
        {chatNames[chat.target.kind]} · {labels[chat.provider]} · {chat.label}
      </small>
      <p>{item.text}</p>
      {!!chat.changes.length && (
        <div className="row spread proposal">
          <small>{pending ? pending + ' 项待确认' : applied ? '已应用 ' + applied + ' 项' : '已忽略'}</small>
          <button disabled={busy} className={pending ? 'primary' : 'btn'} onClick={review}>
            {pending ? '预览修改' : '查看改动'}
          </button>
        </div>
      )}
    </div>
  )
}

function Compare({ change }: { change: ChatChange }) {
  const a = change.original,
    b = change.value
  let i = 0,
    j = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  while (j < a.length - i && j < b.length - i && a[a.length - j - 1] === b[b.length - j - 1]) j++
  function side(text: string, name: string) {
    const end = text.length - j
    return (
      <div>
        <small>{name}</small>
        <p>
          {text ? (
            <>
              {text.slice(0, i)}
              <mark>{text.slice(i, end)}</mark>
              {text.slice(end)}
            </>
          ) : (
            '（空）'
          )}
        </p>
      </div>
    )
  }
  return (
    <div className="compare">
      {side(a, '原稿')}
      {side(b, '建议稿')}
    </div>
  )
}

export function Review({
  p,
  chat,
  close,
  resolve,
}: {
  p: Project
  chat: AgentReply
  close: () => void
  resolve: (selected: number[], decision: 'applied' | 'discarded', render?: boolean) => void
}) {
  const pending = chat.changes.flatMap((c, i) => (c.decision ? [] : [i]))
  const [selected, select] = useState(() => pending.filter((i) => !conflicting(p, chat.changes[i])))
  const one = selected.length === 1 ? chat.changes[selected[0]] : undefined
  const blocked = selected.length === 0 || selected.some((i) => conflicting(p, chat.changes[i]))
  const note = {
    script: '应用后将保存剧本历史，保留已有素材和分镜。',
    assets: '应用只更新设计描述。需要新图时可选中一项，再确认生成。原图在生成成功前保留。',
    shots: '保留已有视频和配音，修改后请核对画面、配音与口型。改动运镜或画面会重置该镜头的自定义视频提示词。',
    video: '应用只更新视频提示词。原片在重新生成成功前保留，生成后需重新同步口型。',
  }[chat.target.kind]
  return (
    <Modal wide title={pending.length ? '预览修改' : '查看改动'} close={close}>
      <div className="stack">
        <small>
          {chat.label}　{pending.length > 0 && note}
        </small>
        <div className="changes">
          {chat.changes.map((c, i) => {
            const stale = !c.decision && conflicting(p, c)
            return (
              <section key={i}>
                <label className="row">
                  {!c.decision && (
                    <input
                      type="checkbox"
                      disabled={stale}
                      checked={selected.includes(i)}
                      onChange={(e) =>
                        select(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))
                      }
                    />
                  )}
                  <b>{c.label}</b>
                  {c.decision ? (
                    <small>{c.decision === 'applied' ? '已应用' : '已忽略'}</small>
                  ) : stale ? (
                    <small className="warn">原稿已变动，请重新提议</small>
                  ) : null}
                </label>
                <Compare change={c} />
              </section>
            )
          })}
        </div>
        {!!pending.length && (
          <div className="row wrap">
            <button className="soft" onClick={() => resolve(pending, 'discarded')}>
              忽略全部待选
            </button>
            <div className="spacer" />
            <button
              className={one?.kind === 'assets' || one?.kind === 'video' ? 'btn' : 'primary'}
              disabled={blocked}
              onClick={() => resolve(selected, 'applied')}
            >
              应用修改
            </button>
            {(one?.kind === 'assets' || one?.kind === 'video') && (
              <button
                className="primary"
                disabled={blocked}
                onClick={() => resolve(selected, 'applied', true)}
              >
                应用并生成{one.kind === 'assets' ? '图片' : '视频'}
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
