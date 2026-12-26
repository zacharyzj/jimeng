import { createRoot } from 'react-dom/client'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Blocks,
  ChevronRight,
  Clapperboard,
  FileText,
  FolderOpen,
  FileVideo,
  House,
  LoaderCircle,
  ListVideo,
  PanelLeft,
  Plus,
  Search,
  Unplug,
  X,
} from 'lucide-react'
import './base.css'
import './studio.css'
import './canvas.css'
import { Studio, ProjectList } from './Studio.tsx'
import { Settings } from './Settings.tsx'
import { Canvas } from './Canvas.tsx'
import { Library } from './Library.tsx'
import { api, message } from './api.ts'
import { loadAgentDefaults, loadModelDefaults } from './agentSettings.ts'
import { presets } from './project.ts'
import { readCut } from './cutImport.ts'
import type { ApiSection, Connections } from './api.ts'
import { Conflict, loadLocal, removeProject, removeStyle, saveProject, saveStyle } from './store.ts'
import type { Project, Style } from './types.ts'
import { Modal } from './ui.tsx'
import { useAutomation } from './Automation.tsx'
import { background } from './background.ts'
import { TaskCenter, type VisitTask } from './TaskCenter.tsx'

const ProjectCanvas = memo(Canvas)
const activeCount = () => background.active

type DesktopMessages = {
  postMessage: (command: 'open-project-folder') => void
  addEventListener: (type: 'message', handler: (event: MessageEvent) => void) => void
  removeEventListener: (type: 'message', handler: (event: MessageEvent) => void) => void
}
const desktopMessages = (window as Window & { chrome?: { webview?: DesktopMessages } }).chrome?.webview

const menu = [
  ['projects', '创作', House],
  ['library', '资产与主题', Blocks],
  ['studio', '短剧工作室', Clapperboard],
] as const
function App() {
  const [projects, setProjects] = useState<Project[]>([])
  const [styles, setStyles] = useState<Style[]>([])
  const [chosen, setChosen] = useState<Style>()
  const [page, setPage] = useState('studio')
  const [opened, setOpened] = useState<string[]>([])
  const [initial, setInitial] = useState('')
  const active = useSyncExternalStore(background.subscribe, activeCount)
  const [tasks, showTasks] = useState(false)
  const [visit, setVisit] = useState<VisitTask>()
  const [saves, setSaves] = useState<Record<string, string>>({})
  const [connections, setConnections] = useState<Connections>()
  const connectionRevision = useRef(0)
  const [settings, setSettings] = useState<false | 'normal' | ApiSection>(false)
  const [deleting, setDeleting] = useState<Project>()
  const [ready, setReady] = useState(false)
  const [collapsed, collapse] = useState(false)
  const [query, setQuery] = useState('')
  const [hint, setHint] = useState('')
  const timer = useRef<number>(0)
  const waiters = useRef(new Map<string, Array<(ok: boolean) => void>>())
  function checkpoint(id: string) {
    if (!saving.current.has(id)) return Promise.resolve(true)
    return new Promise<boolean>((resolve) =>
      waiters.current.set(id, [...(waiters.current.get(id) ?? []), resolve]),
    )
  }
  const saving = useRef(new Map<string, Project>())
  // Draft text belongs to its editor. Track only which open panes would lose
  // it, including minimized panes and those in inactive projects.
  const draftPanes = useRef(new Map<string, Set<string>>())
  const [hasDeskDrafts, setHasDeskDrafts] = useState(false)
  const deskDirty = useCallback((projectId: string, paneId: string, dirty: boolean) => {
    const panes = draftPanes.current.get(projectId) ?? new Set<string>()
    if (dirty) panes.add(paneId)
    else panes.delete(paneId)
    if (panes.size) draftPanes.current.set(projectId, panes)
    else draftPanes.current.delete(projectId)
    setHasDeskDrafts(draftPanes.current.size > 0)
  }, [])
  function draftWarning(id: string) {
    const count = draftPanes.current.get(id)?.size
    return count ? '工作台有 ' + count + ' 个窗口的草稿尚未保存，未保存的编辑和制作要求会丢失。' : ''
  }
  const automation = useAutomation({
    projects,
    connections,
    refreshConnections: () => refresh(),
    ready,
    busy: (id) =>
      !!background.current(id) || saving.current.has(id) || saves[id] === '未保存' || initial === id,
    update: (p) => setProjects((ps) => [p, ...ps.filter((item) => item.id !== p.id)]),
  })
  const inCanvas = opened.includes(page)
  const taskCount =
    active +
    (automation.queue?.jobs.filter((j) => ['running', 'queued', 'pausing'].includes(j.state)).length ?? 0)
  background.blocked = automation.locked
  background.notify = notify
  const importInput = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const section = menu.find(([id]) => id === page)
  const SectionIcon = section?.[2] || House
  const sorted = useMemo(() => [...projects].sort((a, b) => b.updated - a.updated), [projects])
  const linked = inCanvas ? sorted.find((item) => item.sourceProjectId === page) : undefined
  function notify(text: string) {
    setHint(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setHint(''), 4800)
  }
  useEffect(() => {
    if (!desktopMessages || !connections?.desktop) return
    function onFolderResult({ data }: MessageEvent) {
      if (data === 'project-folder-opened') notify('所有项目共用此目录，请勿直接修改数据库文件。')
      if (data === 'project-folder-error') notify('无法打开项目目录，请检查本地存储和访问权限。')
    }
    desktopMessages.addEventListener('message', onFolderResult)
    return () => desktopMessages.removeEventListener('message', onFolderResult)
  }, [connections?.desktop])
  function refresh(next?: Connections): Promise<Connections | undefined> {
    const revision = ++connectionRevision.current
    if (next) {
      setConnections(next)
      return Promise.resolve(next)
    }
    const defaults = loadModelDefaults()
    return api<Connections>(Object.keys(defaults).length ? 'config' : 'status', defaults)
      .then((state) => {
        if (revision === connectionRevision.current) setConnections(state)
        return state
      })
      .catch(() => {
        if (revision === connectionRevision.current) notify('未能连接本地模型服务，请重新启动工作室。')
        return undefined
      })
  }
  useEffect(() => {
    refresh()
    loadLocal()
      .then(([ps, ss]) => {
        background.restore(new Set(ps.map((p) => p.id)))
        setProjects(ps)
        // Some desktop workspaces already have a bundled style saved as a custom one.
        setStyles(ss.filter((s) => !presets.some((p) => p.name === s.name && p.prompt === s.prompt)))
        const last = sessionStorage.getItem('lastProject')
        if (last && ps.some((p) => p.id === last)) {
          setOpened([last])
          setPage(last)
        }
      })
      .catch(() => notify('本地数据库不可用，请检查存储权限和可用空间。'))
      .finally(() => setReady(true))
  }, [])
  useEffect(() => {
    if (!ready) return
    if (inCanvas) sessionStorage.setItem('lastProject', page)
    else sessionStorage.removeItem('lastProject')
  }, [page, inCanvas, ready])
  useEffect(() => {
    // A native window close does not dispatch the browser's beforeunload event.
    document.documentElement.dataset.busy = String(
      !!automation.running ||
        active > 0 ||
        hasDeskDrafts ||
        saving.current.size > 0 ||
        Object.values(saves).includes('未保存'),
    )
    const warn = (e: BeforeUnloadEvent) => {
      if (
        automation.running ||
        background.active ||
        draftPanes.current.size ||
        saving.current.size ||
        Object.values(saves).includes('未保存')
      ) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [active, saves, automation.running, hasDeskDrafts])

  // Coalesce editor input during an in-flight IndexedDB transaction.
  async function persist(p: Project) {
    const queue = saving.current
    const exists = queue.has(p.id)
    queue.set(p.id, p)
    if (exists) return
    setSaves((last) => ({ ...last, [p.id]: '保存中…' }))
    try {
      while (queue.has(p.id)) {
        const current = queue.get(p.id)!
        await saveProject(current)
        if (queue.get(p.id) === current) queue.delete(p.id)
      }
      setSaves((last) => ({ ...last, [p.id]: '已保存' }))
      waiters.current.get(p.id)?.forEach((resolve) => resolve(true))
    } catch (error) {
      queue.delete(p.id)
      waiters.current.get(p.id)?.forEach((resolve) => resolve(false))
      setSaves((last) => ({ ...last, [p.id]: '未保存' }))
      notify(error instanceof Conflict ? error.message : '本地保存失败，请导出重要内容并检查可用空间。')
    } finally {
      waiters.current.delete(p.id)
    }
  }
  function commit(p: Project) {
    if (automation.locked(p.id)) return notify('Agent 正在制作，请先暂停再编辑。')
    const current = { ...p, updated: Math.max(Date.now(), p.updated + 1) }
    setProjects((ps) => [current, ...ps.filter((item) => item.id !== p.id)])
    void persist(current)
    return current
  }
  function open(id: string) {
    setOpened((ids) => (ids.includes(id) ? ids : [...ids, id]))
    setPage(id)
  }
  function detach(id: string) {
    setOpened((ids) => ids.filter((item) => item !== id))
    if (page === id) setPage('studio')
  }
  function close(id: string) {
    if (background.current(id)) return notify('请先在任务中心停止此项目中正在运行的任务。')
    if (saves[id] === '未保存') return notify('请先将未保存的内容另存为副本。')
    const warning = draftWarning(id)
    const title = projects.find((p) => p.id === id)?.title
    if (warning && !confirm(warning + '确认关闭《' + title + '》？')) return
    detach(id)
  }
  function create(p: Project, generate: boolean) {
    const imported = p.cutId && projects.find((item) => item.cutId === p.cutId)
    if (imported) {
      open(imported.id)
      notify('已打开导入过的成片工程，保留本地修改。')
      return
    }
    commit(p)
    if (p.cutId) {
      const missing = p.assets.filter((item) => !item.image).length
      if (missing) notify('已导入独立成片工程。文件中有 ' + missing + ' 项资产只有描述，可在资产页补图。')
    }
    if (generate) setInitial(p.id)
    open(p.id)
  }
  async function importCut(file?: File) {
    if (!file || reading) return
    setReading(true)
    try {
      create(await readCut(file, loadAgentDefaults()), false)
    } catch (error) {
      notify(message(error))
    } finally {
      setReading(false)
    }
  }
  async function duplicate(p: Project) {
    const warning = draftWarning(p.id)
    if (warning && !confirm(warning + '确认另存副本并关闭《' + p.title + '》？')) return
    const copy = { ...p, id: crypto.randomUUID(), title: p.title + '（副本）', updated: Date.now() }
    try {
      await saveProject(copy)
      setProjects((ps) => [copy, ...ps.filter((item) => item.id !== p.id)])
      setOpened((ids) => ids.map((id) => (id === p.id ? copy.id : id)))
      setSaves((last) => ({ ...last, [p.id]: '已另存' }))
      setPage(copy.id)
      notify('已另存副本。刷新页面可查看另一窗口的原项目。')
    } catch {
      notify('无法另存副本，请检查可用空间并导出重要内容。')
    }
  }
  async function remove(p: Project) {
    if (
      automation.locked(p.id) ||
      background.current(p.id) ||
      saving.current.has(p.id) ||
      saves[p.id] === '未保存'
    ) {
      setDeleting(undefined)
      return notify('请先完成任务并保存项目。')
    }
    try {
      await removeProject(p.id)
      for (const entry of background.records) if (entry.projectId === p.id) background.clear(entry.id)
      detach(p.id)
      setProjects((ps) => ps.filter((item) => item.id !== p.id))
      setDeleting(undefined)
    } catch (e) {
      setDeleting(undefined)
      notify(message(e))
    }
  }
  function configure(section?: ApiSection) {
    setSettings(section ?? 'normal')
  }
  const common = { projects: sorted, open, styles, notify, connections, configure }
  // Project commands use state setters and refs. Only the Agent lock depends on
  // the current queue. Keeping these stable lets unrelated canvases stay idle.
  const canvasCommands = useMemo(
    () => ({
      openTasks: () => showTasks(true),
      visited: () => setVisit(undefined),
      started: () => setInitial(''),
      commit,
      checkpoint,
      deskDirty,
      duplicate,
      configure,
      notify,
      refresh,
    }),
    [automation.queue, deskDirty],
  )
  const compact = collapsed || inCanvas
  return (
    <div className={'shell ' + (compact ? 'compact ' : '') + (inCanvas ? 'working' : '')}>
      <aside className="sidebar">
        <div className="brand">
          <button onClick={() => setPage('studio')} title="幕序">
            <img src="/mark.svg" alt="" />
            <b>幕序</b>
          </button>
          <button className="icon-btn" aria-label="折叠侧栏" onClick={() => collapse(true)}>
            <PanelLeft />
          </button>
        </div>
        <div className="side-body">
          {compact && (
            <button
              className="side-item"
              aria-label="展开侧栏"
              onClick={() => {
                collapse(false)
                if (inCanvas) setPage('studio')
              }}
            >
              <PanelLeft />
            </button>
          )}
          {menu.map(([id, label, Icon]) => (
            <button
              key={id}
              title={label}
              aria-label={label}
              onClick={() => setPage(id)}
              className={'side-item ' + (page === id ? 'active' : '')}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
          <div className="recents">
            <h4>最近打开</h4>
            {sorted.slice(0, 7).map((p) => (
              <button key={p.id} onClick={() => open(p.id)}>
                <FileText size={15} />
                <span>{p.title}</span>
              </button>
            ))}
            {!projects.length && <small>暂无项目</small>}
          </div>
          <div className="spacer" />
          <button
            className="side-item connect"
            title="模型接入"
            aria-label="模型接入"
            onClick={() => configure()}
          >
            <Unplug />
            <span>模型接入</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </aside>
      <div className="shell-main">
        <header className="tabbar">
          {inCanvas && (
            <button className="icon-btn" title="返回工作室" onClick={() => setPage('studio')}>
              <House />
            </button>
          )}
          <div className="tab-scroll">
            {section && (
              <button className="top-tab current">
                <SectionIcon size={16} />
                <span>{section[1]}</span>
              </button>
            )}
            {opened.map((id) => {
              const project = projects.find((p) => p.id === id)
              if (!project) return null
              return (
                <div key={id} className={'top-tab ' + (page === id ? 'current' : '')}>
                  <button className="row" onClick={() => setPage(id)}>
                    {background.current(id) || automation.locked(id) ? (
                      <LoaderCircle className="spin" size={15} />
                    ) : (
                      <FileText size={15} />
                    )}
                    <span>{project.title}</span>
                  </button>
                  <button
                    aria-label={'关闭 ' + project.title}
                    className="close-tab"
                    onClick={() => close(id)}
                  >
                    <X size={14} />
                  </button>
                </div>
              )
            })}
          </div>
          <button className="icon-btn" aria-label="新建短剧" onClick={() => setPage('studio')}>
            <Plus />
          </button>
          <div className="spacer" />
          {inCanvas && (
            <>
              {linked && (
                <button
                  type="button"
                  className="btn cut-entry"
                  aria-label="打开成片版"
                  title={'打开成片版 · ' + linked.title}
                  onClick={() => open(linked.id)}
                >
                  <Clapperboard size={16} />
                  <span>打开成片版</span>
                </button>
              )}
              <input
                ref={importInput}
                hidden
                type="file"
                accept=".muxucut"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  void importCut(file)
                }}
              />
              <button
                type="button"
                className="btn cut-entry"
                aria-label="导入成片工程"
                title="导入 .muxucut，单独打开剪辑，保留当前项目"
                disabled={reading}
                onClick={() => importInput.current?.click()}
              >
                <FileVideo size={16} />
                <span>{reading ? '导入中…' : '导入成片工程'}</span>
              </button>
            </>
          )}
          <button
            className="btn project-folder task-entry"
            aria-label="任务中心"
            title={taskCount ? '任务中心 · ' + taskCount + ' 项进行中' : '任务中心'}
            onClick={() => showTasks(true)}
          >
            <ListVideo size={16} />
            <span>任务中心</span>
            {taskCount > 0 && <b>{taskCount}</b>}
          </button>
          {automation.button}
          <button className="model-status" onClick={() => configure()} title="查看模型接入情况">
            <span className={connections ? 'dot' : 'dot wait'} />
            {connections ? '本地工作区' : '连接中'}
          </button>
          {connections?.desktop && desktopMessages && (
            <button
              className="btn project-folder"
              aria-label="打开本地路径"
              title="在资源管理器中打开所有项目共用的数据目录"
              disabled={!ready}
              onClick={() => desktopMessages.postMessage('open-project-folder')}
            >
              <FolderOpen size={16} />
              <span>打开本地路径</span>
            </button>
          )}
        </header>
        <div className="pages">
          {!ready ? (
            <LoaderCircle className="spin" />
          ) : (
            <>
              <div className="page" hidden={page !== 'studio'}>
                <Studio
                  {...common}
                  chosen={chosen}
                  create={create}
                  remove={setDeleting}
                  library={() => setPage('projects')}
                  addStyle={async (s) => {
                    await saveStyle(s)
                    setStyles((ss) => [s, ...ss])
                  }}
                />
              </div>
              {page === 'projects' && (
                <main className="all-projects page">
                  <div className="row spread wrap">
                    <h1>创作</h1>
                    <div className="row">
                      <label className="search">
                        <Search size={16} />
                        <input
                          aria-label="搜索项目"
                          placeholder="搜索项目"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      </label>
                      <button className="primary" onClick={() => setPage('studio')}>
                        <Plus size={16} />
                        新建短剧
                      </button>
                    </div>
                  </div>
                  <h2>我的项目</h2>
                  <ProjectList
                    projects={sorted.filter((p) =>
                      p.title.toLowerCase().includes(query.trim().toLowerCase()),
                    )}
                    open={open}
                    remove={setDeleting}
                  />
                  {!sorted.length && (
                    <div className="project-empty">
                      <Clapperboard />
                      在短剧工作室里创作或导入第一份剧本。
                    </div>
                  )}
                </main>
              )}
              {page === 'library' && (
                <Library
                  {...common}
                  choose={(s) => {
                    setChosen({ ...s })
                    setPage('studio')
                  }}
                  removeStyle={(name) => {
                    void removeStyle(name)
                      .then(() => setStyles((ss) => ss.filter((s) => s.name !== name)))
                      .catch(() => notify('删除风格失败。'))
                  }}
                />
              )}
              {opened.map((id) => {
                const p = projects.find((x) => x.id === id)
                return (
                  p && (
                    <div key={id} className="page" hidden={id !== page}>
                      <ProjectCanvas
                        {...canvasCommands}
                        p={p}
                        connections={connections}
                        visible={page === id}
                        agentBusy={automation.locked(id)}
                        visit={visit?.projectId === id ? visit : undefined}
                        initial={initial === id}
                        saved={saves[id] || '已保存'}
                      />
                    </div>
                  )
                )
              })}
            </>
          )}
        </div>
      </div>
      {tasks && (
        <TaskCenter
          projects={sorted}
          queue={automation.queue}
          close={() => showTasks(false)}
          visit={(target) => {
            showTasks(false)
            open(target.projectId)
            setVisit(target)
          }}
          configure={() => {
            showTasks(false)
            automation.open()
          }}
        />
      )}
      {settings && (
        <Settings
          {...{ connections, refresh }}
          section={settings === 'normal' ? undefined : settings}
          close={() => setSettings(false)}
        />
      )}
      {deleting && (
        <Modal title="删除项目" close={() => setDeleting(undefined)}>
          <div className="stack">
            <p>将从本机移除《{deleting.title}》的剧本、历史和全部素材。删除后无法恢复。</p>
            {draftWarning(deleting.id) && <p className="warn">{draftWarning(deleting.id)}</p>}
            <button className="btn warn" onClick={() => void remove(deleting)}>
              确认删除
            </button>
          </div>
        </Modal>
      )}
      {hint && (
        <button className="toast" role="status" onClick={() => setHint('')}>
          {hint}
          <X size={15} />
        </button>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
