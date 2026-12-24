import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type GitFile = { path: string; status: string; conflict: boolean }
type Branch = { name: string; current: boolean; remote: boolean; when: number }
type Worktree = { path: string; branch: string; main: boolean; locked: boolean }
type Note = { author: string; body: string; date: string }
type Thread = { id: string; path: string; line: number; verdict: string; resolvable: boolean; resolved: boolean; outdated: boolean; notes: Note[] }
type Pull = {
  number: number; title: string; body: string; state: string; draft: boolean; url: string; head: string; base: string; sha: string
  author: string; mine: boolean; created: string; updated: string; comments: number; review: string; approved: boolean; checks: string; merge: string
}
type Commit = {
  id: string; short: string; author: string; date: string; title: string
  body: string; refs: string; parents: number; local: boolean
}
type Reply = {
  ok: boolean; error: string; text: string; root: string; head: string; branch: string
  upstream: string; remote: string; operation: string; ahead: number; behind: number
  files: GitFile[]; branches: Branch[]; stashes: { id: string; title: string }[]; commits: Commit[]
  provider: string; default_branch: string; fetched: number; recent: string[]; worktrees: Worktree[]
  pulls: Pull[]; threads: Thread[]; checks: { name: string; state: string; url: string }[]
}
type Args = { name?: string; body?: string; a?: string; b?: string; paths?: string[]; flag?: boolean; count?: number }

const PAGE = 100
const WIDE = 720
const LETTER: Record<string, [string, Color]> = {
  added: ["A", "status-success"],
  untracked: ["N", "status-success"],
  modified: ["M", "status-warning"],
  deleted: ["D", "status-danger"],
  conflict: ["!", "status-danger"],
}
const STATUS: Record<string, string> = {
  added: "adicionado", untracked: "novo", modified: "modificado", deleted: "excluído", conflict: "em conflito",
}
const OPERATION: Record<string, string> = {
  merge: "Merge", rebase: "Rebase", "cherry-pick": "Cópia de commit", revert: "Reversão",
}

const folder = (path: string) => path.split("/").filter(Boolean).pop() ?? path

function ago(when: string | number): string {
  const minutes = Math.floor((Date.now() - new Date(when).getTime()) / 60000)
  if (!Number.isFinite(minutes)) return ""
  if (minutes < 1) return "agora"
  const say = (n: number, one: string, many: string) => `há ${n} ${n === 1 ? one : many}`
  if (minutes < 60) return say(minutes, "minuto", "minutos")
  if (minutes < 1440) return say(Math.floor(minutes / 60), "hora", "horas")
  const days = Math.floor(minutes / 1440)
  if (days < 30) return say(days, "dia", "dias")
  return days < 365 ? say(Math.floor(days / 30), "mês", "meses") : say(Math.floor(days / 365), "ano", "anos")
}

export default plugin.defineWindow((ctx) => {
  const { Server, Dialog, Menu, Layout, Toast, Diff, Workspace, System, Sessions, Tabs, App, Popover } = ctx.services
  const changed = ctx.CreateSignal()
  const summary = ctx.CreateEditor()
  const details = ctx.CreateEditor()

  let dir = ""
  let session = ""
  let phase: "loading" | "ready" | "none" | "error" = "loading"
  let failure = ""
  let repo: Reply | null = null
  let commits: Commit[] = []
  let limit = PAGE
  let tab: "changes" | "history" | "pulls" = "changes"
  let skipped = new Set<string>() // arquivos desmarcados; os novos entram marcados
  let file = ""
  let commit = ""
  let commitFiles: GitFile[] = []
  let amend = false
  let busy = ""
  let doc: DiffDocument | null = null
  let patch = ""
  let detail = false // painel estreito: mostrando o diff no lugar da lista
  let ticket = 0
  let reading = 0
  let listWidth = 300
  let seen = "" // último estado lido, para não redesenhar à toa
  let focused = true

  // Pull requests
  let pulls: Pull[] = []
  let pullFilter: "open" | "closed" = "open"
  let pullsAt = "" // pasta e filtro da lista carregada
  let pullsBusy = false
  let pullsError = ""
  let pull: Reply | null = null
  let pullNo = 0
  let pullView: "talk" | "files" = "talk"
  let pullDoc: DiffDocument | null = null
  let pullPatch = ""
  let replyTo = "" // conversa com o campo de resposta aberto
  const comment = ctx.CreateEditor()
  const answer = ctx.CreateEditor()
  const filter = ctx.CreateEditor()
  const formTitle = ctx.CreateEditor()
  const formBody = ctx.CreateEditor()
  const formLine = ctx.CreateEditor()
  let form = { edit: 0, base: "", draft: false, file: "" }

  let home = "" // pasta da sessão; `dir` pode ser outro worktree dela
  const chosenDir = new Map<string, string>()

  const redraw = () => changed.Fire()
  const message = (e: string) => e.trim() || "O Git recusou a operação."

  const explain = (e: string) => {
    const [kind, tool] = e.split(" ")
    if (kind === "LOGIN") return `Rode "${tool} auth login" no terminal do servidor (WSL) e tente de novo.`
    if (kind === "INSTALL") return `O programa ${tool} não está instalado no servidor (WSL).`
    return message(e)
  }

  async function call(op: string, args: Args = {}, at = dir): Promise<Reply> {
    const send = () => Server.RpcAsync("blood-review", "git", { op, dir: at, ...args }, { directory: at, timeout: 300 })
    let res = await send()
    // O servidor pode responder antes de terminar de carregar o plugin; nada foi executado nesse caso.
    for (let i = 0; i < 8 && res.json?.type === "rpc.unavailable"; i++) {
      await task.wait(0.5)
      res = await send()
    }
    // O HTTP responde `{ output }`; o app pode entregar o conteúdo já aberto.
    const reply = (res.json?.output ?? res.json) as Reply | undefined
    if (res.ok && reply && typeof reply.ok === "boolean") return reply
    const why = res.json?.type === "rpc.unavailable" ? "O plugin blood-review não está ativo neste servidor." : res.json?.message || res.error || res.text
    return { ok: false, error: why || "O servidor não respondeu." } as Reply
  }

  function clearDiff() {
    ticket++
    doc?.Close()
    doc = null
    patch = ""
  }

  async function showDiff(op: string, args: Args) {
    const mine = ++ticket
    const r = await call(op, args)
    if (mine !== ticket) return
    const next = r.ok ? r.text : ""
    if (!r.ok) Toast.Error("Não foi possível ler as alterações", message(r.error))
    if (doc && next === patch) return
    doc?.Close()
    patch = next
    doc = next.includes("\n@@") ? Diff.FromPatch(next) : null
    redraw()
  }

  const selectFile = (path: string) => {
    file = path
    clearDiff()
    redraw()
    return showDiff("diff", { paths: [path] })
  }

  const selectCommitFile = (path: string) => {
    file = path
    clearDiff()
    redraw()
    return showDiff("commit-diff", { a: commit, paths: [path] })
  }

  async function selectCommit(id: string) {
    commit = id
    commitFiles = []
    file = ""
    clearDiff()
    redraw()
    const r = await call("commit-files", { a: id })
    if (commit !== id) return
    commitFiles = r.ok ? r.files : []
    if (commitFiles[0]) void selectCommitFile(commitFiles[0].path)
    else redraw()
  }

  async function refresh() {
    if (!dir) return
    const mine = ++reading
    const at = dir
    const [st, lg] = await Promise.all([call("status", {}, at), call("log", { count: limit }, at)])
    if (mine !== reading || at !== dir) return
    if (!st.ok || !lg.ok) {
      phase = "error"
      failure = message(st.ok ? lg.error : st.error)
      return redraw()
    }
    const now = JSON.stringify([st, lg.commits])
    if (now === seen && phase === "ready" && tab !== "changes") return
    seen = now
    phase = st.root ? "ready" : "none"
    repo = st
    commits = lg.commits ?? []
    const paths = new Set(st.files.map((f) => f.path))
    skipped = new Set([...skipped].filter((p) => paths.has(p)))
    if (tab === "changes") {
      if (paths.has(file)) void showDiff("diff", { paths: [file] })
      else if (st.files[0]) void selectFile(st.files[0].path)
      else { file = ""; clearDiff() }
    } else if (tab === "history" && !commits.some((c) => c.id === commit)) {
      if (commits[0]) void selectCommit(commits[0].id)
      else { commit = ""; commitFiles = []; clearDiff() }
    }
    redraw()
  }

  /** Executa uma alteração, avisa se falhar e relê o repositório. */
  async function act(label: string, op: string, args: Args = {}, done?: string): Promise<boolean> {
    if (busy) return false
    busy = label
    redraw()
    const at = dir
    const r = await call(op, args, at)
    busy = ""
    if (!r.ok) Toast.Error(`${label}: não deu certo`, explain(r.error))
    else if (done) Toast.Success(done)
    if (at === dir) await refresh()
    else redraw()
    return r.ok
  }

  function open(directory: string, sessionId: string) {
    session = sessionId
    home = directory
    const target = chosenDir.get(sessionId) ?? directory
    if (target && target !== dir) load(target)
  }

  function load(directory: string) {
    dir = directory
    pulls = []
    pullsAt = pullsError = ""
    closePull()
    phase = "loading"
    repo = null
    commits = []
    commitFiles = []
    limit = PAGE
    skipped = new Set()
    file = commit = ""
    amend = detail = false
    summary.SetText("")
    details.SetText("")
    clearDiff()
    redraw()
    void refresh().then(() => { if (tab === "pulls") void loadPulls() })
  }

  let pending = false
  function soon() {
    if (pending || busy || !dir) return
    pending = true
    task.delay(0.6, () => {
      pending = false
      if (!busy) void refresh()
    })
  }
  const visible = () => Layout.PanelState("main") !== "closed"
  Diff.Changed.Connect(() => { if (visible()) soon() })
  Workspace.FileChanged.Connect(() => { if (visible()) soon() })
  ctx.FocusChanged.Connect((on) => { focused = on; if (on && visible()) soon() })
  Server.Connected.Connect((up) => { if (up) soon() })

  // Commits feitos fora do painel (terminal, agente) não geram aviso do app: confere de tempos em tempos.
  task.spawn(async () => {
    while (true) {
      await task.wait(5)
      if (dir && focused && !busy && visible()) await refresh()
    }
  })

  // Ações -----------------------------------------------------------------------------------------

  const chosen = () => (repo?.files ?? []).filter((f) => !skipped.has(f.path)).map((f) => f.path)

  async function setAmend(on: boolean) {
    amend = on
    redraw()
    if (!on) { summary.SetText(""); details.SetText(""); return }
    const r = await call("message")
    if (!r.ok || !amend) return
    const [first, ...rest] = r.text.trim().split("\n")
    summary.SetText(first ?? "")
    details.SetText(rest.join("\n").trim())
  }

  async function doCommit() {
    const last = commits[0]
    if (amend && last && !last.local) {
      const ok = await Dialog.ConfirmAsync({
        title: "Alterar um commit já enviado?",
        body: "Será preciso forçar o envio depois, e quem já baixou esta branch vai precisar se ajustar.",
        confirmLabel: "Alterar mesmo assim", cancelLabel: "Cancelar", destructive: true,
      })
      if (!ok) return
    }
    const ok = await act("Commit", "commit", { name: summary.Text(), body: details.Text(), paths: chosen(), flag: amend })
    if (!ok) return
    amend = false
    summary.SetText("")
    details.SetText("")
    skipped = new Set()
    redraw()
  }

  async function discard(paths: string[]) {
    if (!paths.length) return
    const ok = await Dialog.ConfirmAsync({
      title: paths.length === 1 ? "Descartar as alterações deste arquivo?" : `Descartar as alterações de ${paths.length} arquivos?`,
      body: `${paths.slice(0, 8).join("\n")}${paths.length > 8 ? "\n…" : ""}\n\nNão dá para desfazer. Arquivos novos serão apagados.`,
      confirmLabel: "Descartar", cancelLabel: "Cancelar", destructive: true,
    })
    if (ok) await act("Descartar", "discard", { paths })
  }

  async function stash() {
    const name = await Dialog.PromptAsync({
      title: "Guardar no stash", body: `${chosen().length} arquivo(s) marcado(s) serão guardados.`,
      placeholder: "Descrição (opcional)", confirmLabel: "Guardar", cancelLabel: "Cancelar",
    })
    if (name != null) await act("Guardar no stash", "stash", { name, paths: chosen() }, "Alterações guardadas")
  }

  async function stashes() {
    const list = repo?.stashes ?? []
    const id = await Dialog.SelectAsync({ title: "Stashes", options: list.map((s) => ({ value: s.id, label: s.title })) })
    if (!id) return
    tab = "changes"
    file = ""
    detail = true
    clearDiff()
    void showDiff("stash-diff", { a: id })
    const what = await Dialog.SelectAsync({
      title: list.find((s) => s.id === id)?.title ?? "Stash",
      options: [
        { value: "pop", label: "Restaurar", description: "Traz as alterações de volta e remove o stash" },
        { value: "view", label: "Só ver as alterações" },
        { value: "drop", label: "Excluir", description: "Apaga o stash sem restaurar" },
      ],
    })
    if (what === "pop") await act("Restaurar stash", "stash-pop", { a: id }, "Alterações restauradas")
    if (what === "drop" && await Dialog.ConfirmAsync({
      title: "Excluir este stash?", body: "As alterações guardadas nele serão perdidas.",
      confirmLabel: "Excluir", cancelLabel: "Cancelar", destructive: true,
    })) await act("Excluir stash", "stash-drop", { a: id })
  }

  const locals = () => (repo?.branches ?? []).filter((b) => !b.remote)

  function pickBranch(title: string, list: Branch[]) {
    return Dialog.SelectAsync({
      title, placeholder: "Filtrar branches",
      options: list.map((b) => ({
        value: `${b.remote ? "r" : "l"}${b.name}`, label: b.name, description: ago(b.when * 1000),
        group: b.remote ? "Remotas" : "Locais",
      })),
    })
  }

  function closePull() {
    pull = null
    pullNo = 0
    pullDoc?.Close()
    pullDoc = null
    pullPatch = ""
    replyTo = ""
  }

  async function loadPulls(force = false) {
    const key = `${dir}:${pullFilter}`
    if (pullsBusy || (!force && key === pullsAt)) return
    pullsBusy = true
    pullsError = ""
    if (key !== pullsAt) pulls = []
    redraw()
    const at = dir
    const r = await call("pulls", { name: pullFilter })
    pullsBusy = false
    if (at !== dir || key !== `${dir}:${pullFilter}`) return void loadPulls(true)
    pullsAt = key
    pulls = r.ok ? r.pulls : []
    pullsError = r.ok ? "" : message(r.error)
    if (r.ok && !pullNo && pulls[0]) {
      const own = pulls.find((p) => p.head === repo?.branch) ?? pulls[0]
      void openPull(own.number)
    }
    redraw()
  }

  async function openPull(number: number) {
    if (number !== pullNo) {
      closePull()
      comment.SetText("")
      answer.SetText("")
      pullView = "talk"
    }
    pullNo = number
    redraw()
    const [r, diff] = await Promise.all([call("pull", { count: number }), call("pull-diff", { count: number })])
    if (number !== pullNo) return
    if (!r.ok) {
      Toast.Error("Não foi possível abrir o pull request", explain(r.error))
      if (!pull) pullNo = 0
      return redraw()
    }
    r.threads.sort((a, b) => (a.notes[0]?.date ?? "").localeCompare(b.notes[0]?.date ?? ""))
    pull = r
    if (diff.ok && diff.text !== pullPatch) {
      pullDoc?.Close()
      pullPatch = diff.text
      pullDoc = diff.text.includes("diff --git") ? Diff.FromPatch(diff.text) : null
    }
    redraw()
  }

  /** Ação em um pull request: executa e relê a conversa e a lista. */
  async function onPull(label: string, op: string, args: Args = {}, done?: string) {
    const number = pullNo
    const ok = await act(label, op, { count: number, ...args }, done)
    if (ok) {
      if (pullNo === number) void openPull(number)
      void loadPulls(true)
    }
    return ok
  }

  function pullForm(edit: boolean) {
    const p = pull?.pulls[0]
    if (edit && !p) return
    form = { edit: edit ? p!.number : 0, base: repo?.default_branch || "main", draft: false, file: "" }
    formTitle.SetText(edit ? p!.title : commits[0]?.title ?? "")
    formBody.SetText(edit ? p!.body : commits[0]?.body ?? "")
    Dialog.Open("pull-form")
  }

  async function savePull() {
    const args = { name: formTitle.Text().trim(), body: formBody.Text() }
    if (form.edit) {
      if (await onPull("Editar", "pull-edit", args)) Dialog.Close()
      return
    }
    if (busy) return
    busy = "Criar pull request"
    redraw()
    const r = await call("pull-create", { ...args, a: form.base, flag: form.draft })
    busy = ""
    if (!r.ok) {
      Toast.Error("Criar pull request: não deu certo", explain(r.error))
      return redraw()
    }
    Dialog.Close()
    Toast.Success("Pull request criado")
    pullFilter = "open"
    if (r.pulls[0]?.number) void openPull(r.pulls[0].number)
    void loadPulls(true)
    void refresh()
  }

  async function saveLine() {
    const line = formLine.Text().trim()
    if (await onPull("Comentar", "pull-line", { paths: [form.file], b: line, body: formBody.Text() }, "Comentário enviado")) Dialog.Close()
  }

  async function mergePull(p: Pull) {
    const hub = repo?.provider === "github"
    const how = await Dialog.SelectAsync({
      title: `Mesclar #${p.number} em ${p.base}`,
      body: p.checks === "failure" ? "Atenção: há verificações com falha." : p.checks === "pending" ? "As verificações ainda não terminaram." : undefined,
      options: [
        { value: "merge", label: "Mesclar com commit de merge" },
        { value: "squash", label: "Juntar tudo em um commit" },
        ...(hub ? [{ value: "rebase", label: "Rebase dos commits" }] : []),
      ],
    })
    if (!how) return
    if (await Dialog.ConfirmAsync({
      title: `Mesclar em ${p.base}?`, body: `“${p.title}” passa a fazer parte de ${p.base} no servidor.`,
      confirmLabel: "Mesclar", cancelLabel: "Cancelar",
    })) await onPull("Mesclar", "pull-merge", { name: how, a: p.sha }, "Pull request mesclado")
  }

  async function pullMenu(p: Pull) {
    const open = p.state === "open"
    const pick = await Menu.OpenAsync({
      anchorKey: "pull-more", label: "Ações do pull request",
      items: [
        { id: "browser", title: "Abrir no navegador", icon: "arrow-up-right" },
        { id: "copy", title: "Copiar link", icon: "link" },
        { id: "agent", title: "Pedir ao agente para resolver os comentários", icon: "comment", enabled: waiting().length > 0 },
        { id: "edit", title: "Editar título e descrição…", icon: "edit" },
        ...(p.draft && open ? [{ id: "ready", title: "Marcar como pronto", icon: "check" as IconName }] : []),
        ...(open && !p.mine && repo?.provider === "github" ? [{ id: "changes", title: "Pedir mudanças…", icon: "circle-exclamation" as IconName }] : []),
        open ? { id: "close", title: "Fechar sem mesclar…", icon: "circle-x", danger: true }
          : { id: "reopen", title: "Reabrir", icon: "refresh", enabled: p.state === "closed" },
      ],
    })
    if (pick === "browser") System.OpenExternal(p.url)
    if (pick === "copy") System.CopyText(p.url)
    if (pick === "edit") pullForm(true)
    if (pick === "agent") Layout.NewDraft(dir, agentPrompt(p))
    if (pick === "ready") await onPull("Marcar como pronto", "pull-state", { name: "ready" })
    if (pick === "reopen") await onPull("Reabrir", "pull-state", { name: "reopen" })
    if (pick === "changes") {
      const body = await Dialog.PromptAsync({ title: "Pedir mudanças", placeholder: "O que precisa mudar?", confirmLabel: "Enviar", cancelLabel: "Cancelar" })
      if (body?.trim()) await onPull("Pedir mudanças", "pull-changes", { body })
    }
    if (pick === "close" && await Dialog.ConfirmAsync({
      title: `Fechar #${p.number} sem mesclar?`, body: "Dá para reabrir depois.", confirmLabel: "Fechar", cancelLabel: "Cancelar", destructive: true,
    })) await onPull("Fechar", "pull-state", { name: "close" })
  }

  const waiting = () => (pull?.threads ?? []).filter((t) => t.path && !t.resolved)

  /** Os comentários vêm de outras pessoas: vão como citação, e o rascunho só é enviado pelo usuário. */
  function agentPrompt(p: Pull) {
    const list = waiting().map((t) => `- ${t.path}:${t.line}\n${t.notes.map((n) => `  > ${n.author}: ${n.body.replace(/\n/g, "\n  > ")}`).join("\n")}`)
    return `Resolva os comentários abertos do pull request #${p.number} (branch ${p.head}):\n\n${list.join("\n\n")}`
  }

  // Worktrees -------------------------------------------------------------------------------------

  function useWorktree(path: string) {
    Popover.Close()
    if (path === dir) return
    chosenDir.set(session, path)
    load(path)
  }

  async function newWorktree() {
    Popover.Close()
    const name = await Dialog.PromptAsync({
      title: "Novo worktree", body: "Uma segunda pasta do projeto, aberta em outra branch. Se a branch não existir, ela é criada a partir da atual.",
      placeholder: "Nome da branch", confirmLabel: "Continuar", cancelLabel: "Cancelar",
    })
    if (!name?.trim()) return
    const main = (repo?.worktrees[0]?.path ?? repo!.root).replace(/\/+$/, "")
    const to = await Dialog.PromptAsync({
      title: "Pasta do worktree", initial: `${main}-${name.trim().replace(/[^\w.-]+/g, "-")}`, confirmLabel: "Criar", cancelLabel: "Cancelar",
    })
    if (!to?.trim()) return
    const exists = locals().some((b) => b.name === name.trim())
    if (await act("Criar worktree", "worktree-add", { a: to.trim(), name: name.trim(), flag: !exists }, "Worktree criado")) useWorktree(to.trim())
  }

  async function worktreeMenu(w: Worktree, x: number, y: number) {
    const pick = await Menu.OpenAsync({
      x, y, label: w.path,
      items: [
        { id: "session", title: "Nova sessão nesta pasta", icon: "new-session" },
        { id: "copy", title: "Copiar caminho", icon: "copy" },
        { id: "remove", title: "Remover worktree…", icon: "trash", danger: true, enabled: !w.main && w.path !== dir && w.path !== home },
      ],
    })
    if (pick === "session") Layout.NewDraft(w.path)
    if (pick === "copy") System.CopyText(w.path)
    if (pick === "remove") {
      Popover.Close()
      if (await Dialog.ConfirmAsync({
        title: "Remover este worktree?", body: `${w.path}\n\nA pasta é apagada; a branch ${w.branch || ""} continua existindo. Se houver alterações sem commit, nada é removido.`,
        confirmLabel: "Remover", cancelLabel: "Cancelar", destructive: true,
      })) await act("Remover worktree", "worktree-remove", { a: w.path }, "Worktree removido")
    }
  }

  // Branches --------------------------------------------------------------------------------------

  type Row = { title: string } | Branch
  let merging = false

  function branchRows(): Row[] {
    const q = filter.Text().trim().toLowerCase()
    const own = new Set(locals().map((b) => b.name))
    const hit = (b: Branch) => (!q || b.name.toLowerCase().includes(q)) && !(merging && b.current)
    const mine = locals().filter(hit)
    const main = mine.filter((b) => b.name === repo?.default_branch)
    const order = repo?.recent ?? []
    const recent = order.map((n) => mine.find((b) => b.name === n)).filter((b): b is Branch => !!b && !main.includes(b)).slice(0, 5)
    const others = mine.filter((b) => !main.includes(b) && !recent.includes(b))
    const remote = (repo?.branches ?? []).filter((b) => b.remote && hit(b) && (merging || !own.has(b.name.slice(b.name.indexOf("/") + 1))))
    const group = (title: string, list: Branch[]): Row[] => (list.length ? [{ title }, ...list] : [])
    return [...group("Branch padrão", main), ...group("Recentes", recent), ...group("Outras branches", others), ...group("Só no remoto", remote)]
  }

  async function pickedBranch(b: Branch) {
    Popover.Close()
    if (merging) return void act("Mesclar", "merge", { name: b.name }, `${b.name} mesclada em ${repo?.branch}`)
    if (b.current) return
    // O Git não abre a mesma branch em duas pastas: vai para o worktree que já está nela.
    const at = b.remote ? undefined : repo?.worktrees.find((w) => w.branch === b.name)
    if (at) return useWorktree(at.path)
    await act("Mudar de branch", "branch-switch", { name: b.name, flag: b.remote }, `Agora em ${b.remote ? b.name.slice(b.name.indexOf("/") + 1) : b.name}`)
  }

  async function newBranch() {
    const typed = filter.Text().trim()
    Popover.Close()
    const name = await Dialog.PromptAsync({
      title: "Nova branch", body: `Criada a partir de ${repo?.branch}. As alterações pendentes vão junto.`, initial: typed,
      placeholder: "Nome da branch", confirmLabel: "Criar", cancelLabel: "Cancelar",
    })
    if (name?.trim()) await act("Criar branch", "branch-create", { name: name.trim() }, `Agora em ${name.trim()}`)
  }

  async function branchMenu(b: Branch, x: number, y: number) {
    const pick = await Menu.OpenAsync({
      x, y, label: b.name,
      items: [
        { id: "copy", title: "Copiar nome", icon: "copy" },
        { id: "rename", title: "Renomear…", icon: "edit", enabled: b.current },
        { id: "delete", title: "Excluir…", icon: "trash", danger: true, enabled: !b.current && !b.remote },
      ],
    })
    if (pick === "copy") System.CopyText(b.name)
    if (pick === "rename") {
      Popover.Close()
      const name = await Dialog.PromptAsync({ title: "Renomear branch", initial: b.name, confirmLabel: "Renomear", cancelLabel: "Cancelar" })
      if (name?.trim() && name.trim() !== b.name) await act("Renomear branch", "branch-rename", { name: name.trim() })
    }
    if (pick === "delete") {
      Popover.Close()
      if (await Dialog.ConfirmAsync({
        title: `Excluir ${b.name}?`, body: "Só a branch local. Commits que não estão em outra branch serão perdidos.",
        confirmLabel: "Excluir", cancelLabel: "Cancelar", destructive: true,
      })) await act("Excluir branch", "branch-delete", { name: b.name, flag: true })
    }
  }

  function openBranches(forMerge: boolean) {
    merging = forMerge
    filter.SetText("")
    Popover.Open({ id: "branches", anchorKey: "branch" })
    redraw()
  }
  function sync(): { label: string; icon: IconName; run: () => unknown } {
    const r = repo!
    if (!r.remote) return { label: "Sem remoto", icon: "cloud-upload", run: () => Toast.Info("Este repositório não tem um remoto chamado origin") }
    if (!r.upstream) return { label: "Publicar branch", icon: "cloud-upload", run: () => act("Publicar", "push", {}, "Branch publicada") }
    if (r.ahead && r.behind) return { label: `Baixar ${r.behind} · enviar ${r.ahead}`, icon: "arrow-down-to-line", run: diverged }
    if (r.behind) return { label: `Baixar ${r.behind}`, icon: "arrow-down-to-line", run: () => act("Baixar", "pull", {}, "Commits baixados") }
    if (r.ahead) return { label: `Enviar ${r.ahead}`, icon: "arrow-up", run: () => act("Enviar", "push", {}, "Commits enviados") }
    return { label: "Buscar origin", icon: "refresh", run: () => act("Buscar", "fetch") }
  }

  async function diverged() {
    const what = await Dialog.SelectAsync({
      title: "A branch local e a remota seguiram caminhos diferentes",
      options: [
        { value: "pull", label: "Baixar e mesclar", description: "Junta os commits remotos aos seus" },
        { value: "force", label: "Forçar o envio", description: "Use depois de reorganizar ou alterar commits já enviados" },
      ],
    })
    if (what === "pull") await act("Baixar", "pull", {}, "Commits baixados")
    if (what === "force" && await Dialog.ConfirmAsync({
      title: `Substituir ${repo?.upstream}?`, body: `${repo?.behind} commit(s) do remoto deixarão de fazer parte da branch.`,
      confirmLabel: "Forçar o envio", cancelLabel: "Cancelar", destructive: true,
    })) await act("Forçar envio", "push", { flag: true }, "Branch remota substituída")
  }

  async function moreMenu() {
    const marked = chosen()
    const pick = await Menu.OpenAsync({
      anchorKey: "more", label: "Mais ações",
      items: [
        { id: "fetch", title: "Buscar do remoto", icon: "refresh", enabled: !!repo?.remote },
        { id: "stash", title: "Guardar marcados no stash…", icon: "archive", enabled: !!repo?.head && marked.length > 0 },
        { id: "stashes", title: "Ver stashes…", icon: "archive", detail: String(repo?.stashes.length ?? 0), enabled: !!repo?.stashes.length },
        { id: "discard", title: "Descartar marcados…", icon: "trash", danger: true, enabled: marked.length > 0 },
      ],
    })
    if (pick === "fetch") await act("Buscar", "fetch")
    if (pick === "stash") await stash()
    if (pick === "stashes") await stashes()
    if (pick === "discard") await discard(marked)
  }

  async function fileMenu(path: string, x: number, y: number) {
    const pick = await Menu.OpenAsync({
      x, y, label: path,
      items: [
        { id: "open", title: "Abrir arquivo", icon: "open-file" },
        { id: "copy", title: "Copiar caminho", icon: "copy" },
        { id: "discard", title: "Descartar alterações…", icon: "trash", danger: true },
      ],
    })
    if (pick === "open") Workspace.OpenFile(session, `${repo!.root}/${path}`)
    if (pick === "copy") System.CopyText(path)
    if (pick === "discard") await discard([path])
  }

  /** Reescrever um trecho já enviado exige forçar o envio: avisa antes. */
  async function rewriteAllowed(a: string, b: string) {
    const range = commits.slice(0, Math.max(commits.findIndex((c) => c.id === a), commits.findIndex((c) => c.id === b)) + 1)
    if (range.every((c) => c.local)) return true
    return Dialog.ConfirmAsync({
      title: "Reescrever commits já enviados?",
      body: "Será preciso forçar o envio depois, e quem já baixou esta branch vai precisar se ajustar.",
      confirmLabel: "Reescrever", cancelLabel: "Cancelar", destructive: true,
    })
  }

  async function move(source: string, target: string, newer: boolean) {
    if (source !== target && await rewriteAllowed(source, target)) {
      await act("Reordenar", "reorder", { a: source, b: target, flag: newer }, "Commits reordenados")
    }
  }

  async function squash(source: string, target: string) {
    if (source === target) return
    const name = (id: string) => commits.find((c) => c.id === id)?.title ?? id.slice(0, 7)
    const ok = await Dialog.ConfirmAsync({
      title: "Juntar os dois commits?", body: `“${name(source)}” entra em “${name(target)}”. As mensagens são mantidas.`,
      confirmLabel: "Juntar", cancelLabel: "Cancelar",
    })
    if (ok && await rewriteAllowed(source, target)) await act("Juntar", "squash", { a: source, b: target }, "Commits unidos")
  }

  async function cherryPick(id: string) {
    const list = locals().filter((b) => !b.current)
    if (!list.length) return void Toast.Info("Crie outra branch para copiar o commit")
    const pick = await pickBranch("Copiar o commit para", list)
    if (pick) await act("Copiar commit", "cherry-pick", { a: id, name: pick.slice(1) }, `Commit copiado para ${pick.slice(1)}`)
  }

  async function commitMenu(c: Commit, spec: { x?: number; y?: number; anchorKey?: string }) {
    const i = commits.findIndex((x) => x.id === c.id)
    const above = commits[i - 1]
    const below = commits[i + 1]
    const pick = await Menu.OpenAsync({
      ...spec, label: c.title,
      items: [
        ...(i === 0 ? [{ id: "undo", title: "Desfazer commit", icon: "outline-undo" as IconName, detail: c.local ? undefined : "já enviado", enabled: c.local }] : []),
        { id: "revert", title: "Reverter em um novo commit", icon: "arrow-undo-down", enabled: c.parents < 2 },
        { id: "cherry", title: "Copiar para outra branch…", icon: "branch-out", enabled: c.parents < 2 },
        { id: "squash", title: "Juntar com o anterior…", icon: "collapse", enabled: !!below },
        { id: "up", title: "Mover para cima", icon: "arrow-up", enabled: !!above },
        { id: "down", title: "Mover para baixo", icon: "arrow-down-to-line", enabled: !!below },
        { id: "copy", title: "Copiar hash", icon: "copy" },
      ],
    })
    if (pick === "undo") {
      const kept = [c.title, c.body]
      if (await act("Desfazer", "undo", { a: c.id }, "Commit desfeito; os arquivos continuam alterados")) {
        summary.SetText(kept[0]!)
        details.SetText(kept[1]!)
        setTab("changes")
      }
    }
    if (pick === "revert") await act("Reverter", "revert", { a: c.id }, "Commit revertido")
    if (pick === "cherry") await cherryPick(c.id)
    if (pick === "squash") await squash(c.id, below!.id)
    if (pick === "up") await move(c.id, above!.id, true)
    if (pick === "down") await move(c.id, below!.id, false)
    if (pick === "copy") System.CopyText(c.id)
  }

  function setTab(next: string) {
    tab = next === "history" || next === "pulls" ? next : "changes"
    detail = false
    file = ""
    clearDiff()
    if (tab === "history") {
      const id = commits.some((c) => c.id === commit) ? commit : commits[0]?.id
      if (id) void selectCommit(id)
    } else if (tab === "pulls") void loadPulls()
    else if (repo?.files[0]) void selectFile(repo.files[0].path)
    redraw()
  }

  async function clone() {
    const url = await Dialog.PromptAsync({ title: "Clonar repositório", placeholder: "https://github.com/usuario/projeto.git", confirmLabel: "Continuar", cancelLabel: "Cancelar" })
    if (!url?.trim()) return
    const name = url.trim().replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop() || "projeto"
    const to = await Dialog.PromptAsync({ title: "Pasta de destino", initial: `${dir.replace(/\/+$/, "")}/${name}`, confirmLabel: "Clonar", cancelLabel: "Cancelar" })
    if (!to?.trim()) return
    if (await act("Clonar", "clone", { name: url.trim(), a: to.trim() }, "Repositório clonado")) Layout.NewDraft(to.trim())
  }

  // Tela ------------------------------------------------------------------------------------------

  const text = (s: string, props: UiTextProps = {}) => ui.text(s, props)

  function fileRow(f: GitFile, checks: boolean) {
    const cut = f.path.lastIndexOf("/") + 1
    const [letter, color] = LETTER[f.status] ?? ["M", "status-warning"]
    const pick = () => { detail = true; void (checks ? selectFile(f.path) : selectCommitFile(f.path)) }
    return ui.frame({
      direction: "row", key: f.path, w: "full", h: 30, px: 8, gap: 8, align: "center", radius: 4,
      hover: "surface-hover", selected: f.path === file, focusable: true, role: "listitem",
      label: `${f.path}, ${STATUS[f.status] ?? "modificado"}`, onPress: pick,
      onContextMenu: checks ? (ev) => fileMenu(f.path, ev.x ?? 0, ev.y ?? 0) : undefined,
    }, [
      checks && ui.checkbox({
        text: "", label: `Incluir ${f.path}`, checked: !skipped.has(f.path), disabled: !!busy,
        onChange: (ev) => {
          if (ev.checked) skipped.delete(f.path)
          else skipped.add(f.path)
          redraw()
        },
      }),
      ui.row({ grow: 1, minW: 0, shrink: true, align: "center", help: f.path }, [
        cut > 0 && text(f.path.slice(0, cut), { color: "text-weaker", truncate: true, shrink: true, minW: 0 }),
        text(f.path.slice(cut), { color: "text-strong", noWrap: true }),
      ]),
      text(letter, { size: 11, weight: "semibold", color, mono: true }),
    ])
  }

  function changesList() {
    const files = repo!.files
    const count = chosen().length
    const merging = repo!.operation === "merge"
    const blocked = !!repo!.operation && !merging
    const ready = !!summary.Text().trim() && (count > 0 || amend || merging) && !blocked
    return ui.col({ w: "full", grow: 1, minH: 0 }, [
      files.length > 0 && ui.row({ w: "full", px: 16, py: 8, align: "center" }, [
        ui.checkbox({
          text: `${count} de ${files.length} arquivo(s)`, checked: count === files.length,
          indeterminate: count > 0 && count < files.length, disabled: !!busy,
          onChange: () => { skipped = count === files.length ? new Set(files.map((f) => f.path)) : new Set(); redraw() },
        }),
      ]),
      files.length
        ? ui.virtualList({
            key: "files", w: "full", grow: 1, minH: 0, px: 8, count: files.length, estimatedRowHeight: 30,
            version: `${changed.Version()}`, rowKey: (i) => files[i]!.path, renderRow: (i) => fileRow(files[i]!, true),
          })
        : ui.col({ w: "full", grow: 1, center: true, gap: 4, pad: 24 }, [
            text("Nenhuma alteração", { color: "text-strong", weight: "medium" }),
            text("O que você ou o agente editar aparece aqui.", { color: "text-weak", textAlign: "center" }),
          ]),
      ui.divider({}),
      ui.col({ w: "full", pad: 12, gap: 8 }, [
        ui.field({ key: "summary", editor: summary, w: "full", label: "Resumo do commit", placeholder: "Resumo do commit", disabled: !!busy, onSubmit: () => { details.Focus(); redraw() } }),
        ui.field({ key: "details", editor: details, w: "full", minH: 56, maxH: 140, multiline: true, label: "Descrição", placeholder: "Descrição (opcional)", disabled: !!busy, onSubmit: () => { if (ready && !busy) void doCommit() } }),
        !!repo!.head && !repo!.operation && ui.checkbox({ text: "Alterar o último commit", checked: amend, disabled: !!busy, onChange: (ev) => setAmend(!!ev.checked) }),
        ui.button({
          key: "commit", w: "full", variant: "primary", disabled: !ready || !!busy, loading: busy === "Commit",
          text: amend ? "Alterar último commit" : `Fazer commit em ${repo!.branch}`, onPress: doCommit,
        }),
      ]),
    ])
  }

  function commitRow(c: Commit) {
    const row = ui.frame({
      direction: "col", w: "full", radius: 4, hover: "surface-hover", selected: c.id === commit,
      focusable: true, role: "listitem", label: `${c.title}, ${c.author}, ${c.date}`,
      keys: ["alt+ArrowUp", "alt+ArrowDown"],
      onKey: (ev) => {
        const i = commits.findIndex((x) => x.id === c.id)
        const up = ev.keyName === "alt+ArrowUp"
        const other = commits[up ? i - 1 : i + 1]
        if (other && !busy) void move(c.id, other.id, up)
      },
      onPress: () => { detail = true; void selectCommit(c.id) },
      onContextMenu: (ev) => commitMenu(c, { x: ev.x ?? 0, y: ev.y ?? 0 }),
    }, [ui.dragItem({ w: "full", group: "commit", data: c.id, label: c.title, disabled: !!busy }, [ui.col({ w: "full", px: 10, py: 7, gap: 2 }, [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        text(c.title || "(sem mensagem)", { color: "text-strong", truncate: true, grow: 1, minW: 0 }),
        c.local && ui.icon("arrow-up", { size: 12, help: "Ainda não enviado" }),
      ]),
      text(`${c.author} · ${c.date}${c.refs ? ` · ${c.refs}` : ""}`, { size: 11, color: "text-weak", truncate: true }),
    ])])])
    return ui.dropZone({
      key: c.id, w: "full", group: "commit", disabled: !!busy,
      onDrop: (ev) => {
        if (!ev.data || ev.data === c.id) return
        if (ev.placement === "inside") void squash(ev.data, c.id)
        else void move(ev.data, c.id, ev.placement === "before")
      },
    }, [row])
  }

  function historyList() {
    if (!commits.length) return ui.col({ w: "full", grow: 1, center: true, pad: 24 }, [text("Nenhum commit ainda", { color: "text-weak" })])
    const more = commits.length >= limit
    return ui.virtualList({
      key: "commits", w: "full", grow: 1, minH: 0, px: 8, pt: 8, count: commits.length + (more ? 1 : 0), estimatedRowHeight: 48,
      version: `${changed.Version()}`, rowKey: (i) => commits[i]?.id ?? "more",
      renderRow: (i) => commits[i]
        ? commitRow(commits[i]!)
        : ui.button({ text: "Carregar mais", variant: "ghost", w: "full", onPress: () => { limit += PAGE; void refresh() } }),
    })
  }

  function diffPane(narrow: boolean) {
    const c = tab === "history" ? commits.find((x) => x.id === commit) : undefined
    const back = narrow && ui.iconButton({ icon: "arrow-left", label: "Voltar", onPress: () => { detail = false; redraw() } })
    const body = doc
      ? ui.diffView({ key: "diff", w: "full", grow: 1, minH: 0, diff: doc, mode: Diff.Mode() })
      : ui.col({ w: "full", grow: 1, center: true, pad: 24 }, [
          text(patch ? "Este arquivo não tem texto para comparar" : file ? "Sem diferenças de texto" : "Selecione um arquivo", { color: "text-weak" }),
        ])
    return ui.col({ w: "full", h: "full", minH: 0, minW: 0, grow: 1 }, [
      ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
        back,
        c
          ? text(c.title, { color: "text-strong", weight: "medium", truncate: true, grow: 1, minW: 0 })
          : text(file && doc && !narrow ? "" : file || (doc ? "Stash" : ""), { color: "text-strong", truncate: true, grow: 1, minW: 0 }),
        ui.segmented({
          value: Diff.Mode(), label: "Formato do diff",
          items: [{ id: "unified", label: "Unificado", icon: "code-lines" }, { id: "split", label: "Lado a lado", icon: "layout-right" }],
          onChange: (ev) => { Diff.SetMode(ev.value as DiffMode); redraw() },
        }),
        c && ui.iconButton({ key: "commit-more", icon: "outline-dots", label: "Ações do commit", menuTrigger: true, disabled: !!busy, onPress: () => commitMenu(c, { anchorKey: "commit-more" }) }),
      ]),
      c && ui.col({ w: "full", px: 12, pb: 8, gap: 6 }, [
        text(`${c.short} · ${c.author} · ${c.date}`, { size: 11, color: "text-weak", selectable: true }),
        !!c.body && ui.col({ w: "full", maxH: 90, scrollY: true }, [text(c.body, { color: "text-base", wrap: true, selectable: true })]),
      ]),
      c && ui.virtualList({
        key: `cf-${c.id}`, w: "full", h: Math.min(commitFiles.length * 30, 150), px: 8, count: commitFiles.length, estimatedRowHeight: 30,
        version: `${changed.Version()}`, rowKey: (i) => commitFiles[i]!.path, renderRow: (i) => fileRow(commitFiles[i]!, false),
      }),
      ui.divider({}),
      body,
    ])
  }

  function banner() {
    const r = repo!
    if (!r.operation) return null
    const left = r.files.filter((f) => f.conflict).length
    return ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center", fill: "status-warning-bg" }, [
      text(`${OPERATION[r.operation]} em andamento${left ? `: ${left} arquivo(s) em conflito` : ""}`, { color: "text-strong", grow: 1, minW: 0, wrap: true }),
      ui.button({
        text: "Abortar", size: "small", disabled: !!busy,
        onPress: async () => {
          if (await Dialog.ConfirmAsync({ title: `Abortar: ${OPERATION[r.operation]}?`, body: "As resoluções de conflito feitas até aqui serão perdidas.", confirmLabel: "Abortar", cancelLabel: "Cancelar", destructive: true })) await act("Abortar", "abort")
        },
      }),
      ui.button({ text: "Continuar", size: "small", variant: "primary", disabled: !!busy, onPress: () => act("Continuar", "continue") }),
    ])
  }

  // Pull requests: tela ---------------------------------------------------------------------------

  const TONE: Record<string, Color> = { success: "status-success", failure: "status-danger", pending: "status-warning" }
  const CHECK: Record<string, string> = { success: "passou", failure: "falhou", pending: "em andamento" }

  function badge(p: Pull): [string, Color] {
    if (p.state === "merged") return ["Mesclado", "status-info"]
    if (p.state === "closed") return ["Fechado", "status-danger"]
    return p.draft ? ["Rascunho", "text-weak"] : ["Aberto", "status-success"]
  }

  const setup = (e: string) => {
    const [kind, tool] = e.split(" ")
    if (kind !== "LOGIN" && kind !== "INSTALL") return null
    const site = tool === "gh" ? "GitHub" : "GitLab"
    const command = kind === "LOGIN" ? `${tool} auth login` : tool === "gh" ? "https://cli.github.com" : "https://gitlab.com/gitlab-org/cli"
    return ui.col({ w: "full", grow: 1, center: true, gap: 10, pad: 24 }, [
      text(kind === "LOGIN" ? `Entre no ${site} uma vez` : `Falta o programa ${tool}`, { color: "text-strong", weight: "medium" }),
      text(kind === "LOGIN" ? "Rode no terminal do servidor (WSL) e siga as perguntas:" : "Instale no servidor (WSL) a partir de:", { color: "text-weak", textAlign: "center", wrap: true }),
      text(command, { mono: true, color: "text-strong", selectable: true }),
      ui.row({ gap: 8 }, [
        ui.button({ text: "Copiar", icon: "copy", size: "small", onPress: () => System.CopyText(command) }),
        ui.button({ text: "Já fiz, tentar de novo", size: "small", variant: "primary", onPress: () => loadPulls(true) }),
      ]),
    ])
  }

  function pullRow(p: Pull) {
    const [state, color] = badge(p)
    return ui.frame({
      direction: "col", w: "full", px: 10, py: 7, gap: 2, radius: 4, hover: "surface-hover", selected: p.number === pullNo,
      focusable: true, role: "listitem", label: `Pull request ${p.number}: ${p.title}, ${state}`,
      onPress: () => { detail = true; void openPull(p.number) },
    }, [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        text(p.title, { color: "text-strong", truncate: true, grow: 1, minW: 0 }),
        !!p.checks && ui.icon(p.checks === "success" ? "circle-check" : p.checks === "failure" ? "circle-x" : "clock", { size: 13, color: TONE[p.checks], help: `Verificações: ${CHECK[p.checks]}` }),
      ]),
      ui.row({ w: "full", gap: 5, align: "center" }, [
        text(`#${p.number}`, { size: 11, color: "text-weak" }),
        text(state, { size: 11, color }),
        text(`· ${p.author} · ${ago(p.updated)}`, { size: 11, color: "text-weak", truncate: true, grow: 1, minW: 0 }),
        p.comments > 0 && ui.icon("comment", { size: 11, color: "icon-weak" }),
        p.comments > 0 && text(String(p.comments), { size: 11, color: "text-weak" }),
      ]),
    ])
  }

  function pullsList() {
    if (!repo!.provider) return ui.col({ w: "full", grow: 1, center: true, pad: 24 }, [
      text("Pull requests aparecem quando o remoto origin é do GitHub ou do GitLab.", { color: "text-weak", textAlign: "center", wrap: true }),
    ])
    const blocked = setup(pullsError)
    if (blocked) return blocked
    return ui.col({ w: "full", grow: 1, minH: 0 }, [
      ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
        ui.segmented({
          value: pullFilter, showLabels: true, label: "Situação", items: [{ id: "open", label: "Abertos" }, { id: "closed", label: "Fechados" }],
          onChange: (ev) => { pullFilter = ev.value === "closed" ? "closed" : "open"; closePull(); void loadPulls() },
        }),
        ui.spacer({}),
        ui.iconButton({ icon: "refresh", label: "Atualizar", disabled: pullsBusy, onPress: () => { void loadPulls(true); if (pullNo) void openPull(pullNo) } }),
        ui.iconButton({ icon: "plus", label: "Novo pull request", disabled: !!busy || !repo!.head, onPress: () => pullForm(false) }),
      ]),
      pulls.length
        ? ui.virtualList({
            key: "pulls", w: "full", grow: 1, minH: 0, px: 8, count: pulls.length, estimatedRowHeight: 48, version: `${changed.Version()}`,
            rowKey: (i) => String(pulls[i]!.number), renderRow: (i) => pullRow(pulls[i]!),
          })
        : ui.col({ w: "full", grow: 1, center: true, gap: 10, pad: 24 }, [
            text(pullsBusy ? "Carregando…" : pullsError || (pullFilter === "open" ? "Nenhum pull request aberto" : "Nenhum pull request fechado"), { color: "text-weak", textAlign: "center", wrap: true, selectable: !!pullsError }),
            !pullsBusy && !pullsError && pullFilter === "open" && ui.button({ text: "Novo pull request", icon: "plus", size: "small", disabled: !!busy || !repo!.head, onPress: () => pullForm(false) }),
          ]),
    ])
  }

  const VERDICT: Record<string, [string, Color]> = {
    approved: ["aprovou", "status-success"], changes_requested: ["pediu mudanças", "status-danger"], dismissed: ["teve a revisão dispensada", "text-weak"],
  }

  function note(n: Note, verdict = "") {
    const v = VERDICT[verdict]
    return ui.col({ w: "full", gap: 4 }, [
      ui.row({ w: "full", gap: 6, align: "center" }, [
        text(n.author || "usuário removido", { color: "text-strong", weight: "medium" }),
        v && text(v[0], { color: v[1] }),
        text(ago(n.date), { size: 11, color: "text-weak" }),
      ]),
      !!n.body.trim() && ui.markdown({ source: n.body, size: "small", w: "full" }),
    ])
  }

  function threadCard(t: Thread, i: number) {
    const open = replyTo === t.id && !!t.id
    const send = () => { if (answer.Text().trim() && !busy) void onPull("Responder", "pull-reply", { a: t.id, body: answer.Text() }).then((ok) => { if (ok) { replyTo = ""; answer.SetText(""); redraw() } }) }
    return ui.col({ key: t.id || `c${i}`, w: "full", pad: 12, gap: 10, radius: 6, border: "border-weak", opacity: t.resolved ? 0.7 : 1 }, [
      !!t.path && ui.row({ w: "full", gap: 6, align: "center" }, [
        text(`${t.path}${t.line ? `:${t.line}` : ""}`, { size: 11, mono: true, color: "text-weak", truncate: true, grow: 1, minW: 0 }),
        t.outdated && text("desatualizado", { size: 11, color: "status-warning" }),
        t.resolved && text("resolvido", { size: 11, color: "status-success" }),
      ]),
      ...t.notes.map((n, k) => note(n, k ? "" : t.verdict)),
      open && ui.field({ key: "answer", editor: answer, w: "full", multiline: true, minH: 56, maxH: 180, label: "Resposta", placeholder: "Responder…", disabled: !!busy, onSubmit: send }),
      !!t.id && ui.row({ gap: 8 }, open
        ? [
            ui.button({ text: "Responder", size: "small", variant: "primary", disabled: !answer.Text().trim() || !!busy, loading: busy === "Responder", onPress: send }),
            ui.button({ text: "Cancelar", size: "small", variant: "ghost", onPress: () => { replyTo = ""; redraw() } }),
          ]
        : [
            ui.button({ text: "Responder", size: "small", variant: "ghost", disabled: !!busy, onPress: () => { replyTo = t.id; answer.SetText(""); answer.Focus(); redraw() } }),
            t.resolvable && ui.button({ text: t.resolved ? "Reabrir conversa" : "Marcar como resolvida", size: "small", variant: "ghost", disabled: !!busy, onPress: () => onPull("Conversa", "pull-resolve", { a: t.id, flag: !t.resolved }) }),
          ]),
    ])
  }

  function talk(p: Pull) {
    const r = pull!
    const send = () => { if (comment.Text().trim() && !busy) void onPull("Comentar", "pull-comment", { body: comment.Text() }).then((ok) => { if (ok) comment.SetText("") }) }
    const left = waiting().length
    return ui.col({ key: `talk-${p.number}`, w: "full", grow: 1, minH: 0, scrollY: true, pad: 12, gap: 12 }, [
      p.body.trim() ? ui.markdown({ source: p.body, w: "full" }) : text("Sem descrição.", { color: "text-weak" }),
      r.checks.length > 0 && ui.col({ w: "full", pad: 12, gap: 6, radius: 6, border: "border-weak" }, [
        text("Verificações", { color: "text-strong", weight: "medium" }),
        ...r.checks.map((c, i) => ui.row({ key: `k${i}`, w: "full", gap: 8, align: "center" }, [
          ui.icon(c.state === "success" ? "circle-check" : c.state === "failure" ? "circle-x" : "clock", { size: 14, color: TONE[c.state] ?? "icon-weak" }),
          text(c.name, { grow: 1, minW: 0, truncate: true }),
          text(CHECK[c.state] ?? "", { size: 11, color: "text-weak" }),
          /^https?:/.test(c.url) && ui.iconButton({ icon: "arrow-up-right", size: "small", label: `Abrir ${c.name}`, onPress: () => System.OpenExternal(c.url) }),
        ])),
      ]),
      left > 0 && text(left === 1 ? "1 conversa em aberto no código" : `${left} conversas em aberto no código`, { color: "status-warning" }),
      ...r.threads.map(threadCard),
      ui.col({ w: "full", gap: 8 }, [
        ui.field({ key: "comment", editor: comment, w: "full", multiline: true, minH: 72, maxH: 220, label: "Comentário", placeholder: "Deixe um comentário", disabled: !!busy, onSubmit: send }),
        ui.row({ w: "full", justify: "end" }, [ui.button({ text: "Comentar", variant: "primary", disabled: !comment.Text().trim() || !!busy, loading: busy === "Comentar", onPress: send })]),
      ]),
    ])
  }

  function pullPane(narrow: boolean) {
    const back = narrow && ui.iconButton({ icon: "arrow-left", label: "Voltar", onPress: () => { detail = false; redraw() } })
    const p = pull?.pulls[0]
    if (!p) return ui.col({ w: "full", h: "full", grow: 1 }, [
      back && ui.row({ w: "full", px: 12, py: 8 }, [back]),
      ui.col({ w: "full", grow: 1, center: true }, [text(pullNo ? "Carregando…" : "Selecione um pull request", { color: "text-weak" })]),
    ])
    const [state, color] = badge(p)
    const open = p.state === "open"
    const here = repo!.branch === p.head
    const lab = repo!.provider === "gitlab"
    return ui.col({ w: "full", h: "full", minH: 0, minW: 0, grow: 1 }, [
      ui.col({ w: "full", px: 12, pt: 10, pb: 8, gap: 8 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          back,
          text(p.title, { size: 15, color: "text-strong", weight: "medium", grow: 1, minW: 0, wrap: true, selectable: true }),
          ui.iconButton({ key: "pull-more", icon: "outline-dots", label: "Mais ações", menuTrigger: true, disabled: !!busy, onPress: () => pullMenu(p) }),
        ]),
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          text(state, { size: 12, color, weight: "medium" }),
          text(`#${p.number} · ${p.author} · ${p.head} para ${p.base}`, { size: 12, color: "text-weak", minW: 0, truncate: true }),
          p.review === "approved" && text("· aprovado", { size: 12, color: "status-success" }),
          p.review === "changes_requested" && text("· mudanças pedidas", { size: 12, color: "status-danger" }),
          open && p.merge === "conflicting" && text("· tem conflitos", { size: 12, color: "status-danger" }),
        ]),
        ui.row({ w: "full", gap: 8, wrap: true }, [
          ui.button({ text: here ? "Você está nesta branch" : "Baixar branch", icon: "branch", size: "small", disabled: here || !!busy, onPress: () => onPull("Baixar branch", "pull-checkout", {}, `Agora em ${p.head}`) }),
          open && !p.mine && (lab || !p.approved) && ui.button({ text: p.approved ? "Retirar aprovação" : "Aprovar", icon: "check", size: "small", disabled: !!busy, onPress: () => onPull("Aprovar", "pull-approve", { flag: p.approved }) }),
          open && !p.draft && ui.button({ text: "Mesclar…", icon: "branch-out", size: "small", variant: "primary", disabled: !!busy || p.merge === "conflicting", loading: busy === "Mesclar", onPress: () => mergePull(p) }),
        ]),
        ui.row({ w: "full", align: "center" }, [
          ui.tabs({
            value: pullView, variant: "underline", size: "small",
            items: [{ id: "talk", label: "Conversa", badge: pull!.threads.length ? String(pull!.threads.length) : undefined }, { id: "files", label: "Arquivos", badge: pullDoc ? String(pullDoc.Files().length) : undefined }],
            onChange: (ev) => { pullView = ev.value === "files" ? "files" : "talk"; redraw() },
          }),
          ui.spacer({}),
          pullView === "files" && !!pullDoc && ui.button({
            text: "Comentar em uma linha", icon: "comment", size: "small", disabled: !!busy,
            onPress: () => { form = { ...form, file: pullDoc!.Files()[0]?.path ?? "" }; formLine.SetText(""); formBody.SetText(""); Dialog.Open("line-form") },
          }),
        ]),
      ]),
      ui.divider({}),
      pullView === "talk" ? talk(p)
        : pullDoc ? ui.diffView({ key: "pull-diff", w: "full", grow: 1, minH: 0, diff: pullDoc, mode: narrow ? "unified" : Diff.Mode(), list: narrow })
        : ui.col({ w: "full", grow: 1, center: true }, [text("Sem alterações para mostrar", { color: "text-weak" })]),
    ])
  }

  const drawn = (...more: { Version(): number }[]) => [changed, ...more].map((v) => v.Version()).join(":")

  ctx.AddDialog({
    id: "pull-form", title: "Pull request", size: "normal",
    render: (view) => view.Memo("pull-form", drawn(formTitle, formBody), () => ui.col({ w: "full", pad: 16, gap: 12 }, [
      !form.edit && text(`${repo?.branch} vai para:`, { color: "text-weak" }),
      !form.edit && ui.select({
        w: "full", label: "Branch de destino", value: form.base,
        options: [...new Set([form.base, ...(repo?.branches ?? []).filter((b) => b.remote).map((b) => b.name.slice(b.name.indexOf("/") + 1))])].map((b) => ({ value: b, label: b })),
        onChange: (ev) => { form.base = ev.value ?? form.base; redraw() },
      }),
      ui.field({ key: "f-title", editor: formTitle, w: "full", label: "Título", placeholder: "Título", disabled: !!busy }),
      ui.field({ key: "f-body", editor: formBody, w: "full", multiline: true, minH: 140, maxH: 320, label: "Descrição", placeholder: "Descrição (aceita Markdown)", disabled: !!busy }),
      !form.edit && ui.checkbox({ text: "Criar como rascunho", checked: form.draft, onChange: (ev) => { form.draft = !!ev.checked; redraw() } }),
      !form.edit && text("Os commits desta branch são enviados antes de criar.", { size: 12, color: "text-weak" }),
      ui.row({ w: "full", gap: 8, justify: "end" }, [
        ui.button({ text: "Cancelar", variant: "ghost", onPress: () => Dialog.Close() }),
        ui.button({ text: form.edit ? "Salvar" : "Criar pull request", variant: "primary", disabled: !formTitle.Text().trim() || !!busy, loading: !!busy, onPress: savePull }),
      ]),
    ])),
  })

  ctx.AddDialog({
    id: "line-form", title: "Comentar em uma linha", size: "normal",
    render: (view) => view.Memo("line-form", drawn(formLine, formBody), () => ui.col({ w: "full", pad: 16, gap: 12 }, [
      ui.select({
        w: "full", label: "Arquivo", value: form.file, options: (pullDoc?.Files() ?? []).map((f) => ({ value: f.path, label: f.path })),
        onChange: (ev) => { form.file = ev.value ?? form.file; redraw() },
      }),
      ui.field({ key: "l-line", editor: formLine, w: "full", label: "Número da linha", placeholder: "Número da linha (coluna da direita do diff)", disabled: !!busy }),
      ui.field({ key: "l-body", editor: formBody, w: "full", multiline: true, minH: 96, maxH: 240, label: "Comentário", placeholder: "Comentário", disabled: !!busy }),
      ui.row({ w: "full", gap: 8, justify: "end" }, [
        ui.button({ text: "Cancelar", variant: "ghost", onPress: () => Dialog.Close() }),
        ui.button({ text: "Comentar", variant: "primary", disabled: !/^\d+$/.test(formLine.Text().trim()) || !formBody.Text().trim() || !!busy, loading: !!busy, onPress: saveLine }),
      ]),
    ])),
  })

  const CARD = Object.freeze({ w: 380, pad: 8, gap: 8, fill: "bg-base", radius: 8, border: "border-weak", shadow: "floating" } as const)

  ctx.AddPopover({
    id: "branches", width: 380,
    render: (view) => view.Memo("branches", drawn(filter), () => {
      const rows = branchRows()
      return ui.col(CARD, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.field({
            key: "b-filter", editor: filter, grow: 1, minW: 0, icon: "magnifying-glass", label: "Filtrar", placeholder: "Filtrar", clearable: !!filter.Text(),
            onSubmit: () => { const b = rows.find((r): r is Branch => "name" in r); if (b) void pickedBranch(b) },
          }),
          !merging && ui.button({ text: "Nova branch", onPress: newBranch }),
        ]),
        merging && text(`Escolha a branch para mesclar em ${repo?.branch}`, { color: "text-weak", px: 4 }),
        rows.length
          ? ui.virtualList({
              key: "b-list", w: "full", h: Math.min(rows.length * 30, 460), count: rows.length, estimatedRowHeight: 30, version: drawn(filter),
              rowKey: (i) => { const r = rows[i]!; return "title" in r ? `t:${r.title}` : `${r.remote}:${r.name}` },
              renderRow: (i) => {
                const r = rows[i]!
                if ("title" in r) return ui.row({ w: "full", h: 30, px: 8, align: "center" }, [text(r.title, { size: 12, weight: "semibold", color: "text-strong" })])
                const elsewhere = !r.current && !r.remote && repo?.worktrees.some((w) => w.branch === r.name)
                return ui.frame({
                  direction: "row", w: "full", h: 30, px: 8, gap: 8, align: "center", radius: 4, hover: "surface-hover", selected: r.current, focusable: true, role: "listitem",
                  label: r.name, onPress: () => pickedBranch(r), onContextMenu: (ev) => branchMenu(r, ev.x ?? 0, ev.y ?? 0),
                }, [
                  ui.icon(r.current ? "check" : "branch", { size: 14 }),
                  text(r.name, { color: "text-strong", truncate: true, grow: 1, minW: 0 }),
                  elsewhere && ui.icon("folder", { size: 12, color: "icon-weak", help: "Aberta em outro worktree" }),
                  text(ago(r.when * 1000), { size: 12, color: "text-weak" }),
                ])
              },
            })
          : text("Nenhuma branch encontrada", { color: "text-weak", px: 8, py: 12 }),
        !merging && ui.button({ w: "full", icon: "branch-out", text: `Escolher branch para mesclar em ${repo?.branch}`, disabled: !repo?.head, onPress: () => { merging = true; filter.SetText(""); redraw() } }),
      ])
    }),
  })

  ctx.AddPopover({
    id: "worktrees", width: 380,
    render: (view) => view.Memo("worktrees", drawn(), () => ui.col(CARD, [
      ui.col({ w: "full", maxH: 420, scrollY: true }, (repo?.worktrees ?? []).map((w) => ui.frame({
        key: w.path, direction: "row", w: "full", px: 8, py: 6, gap: 8, align: "center", radius: 4, hover: "surface-hover", selected: w.path === repo?.root, focusable: true,
        role: "listitem", label: `${folder(w.path)}, ${w.branch}`, onPress: () => useWorktree(w.path), onContextMenu: (ev) => worktreeMenu(w, ev.x ?? 0, ev.y ?? 0),
      }, [
        ui.icon(w.path === repo?.root ? "check" : "folder", { size: 14 }),
        ui.col({ grow: 1, minW: 0 }, [
          text(`${folder(w.path)}${w.main ? " (principal)" : ""}`, { color: "text-strong", truncate: true }),
          text(w.branch || "sem branch", { size: 11, color: "text-weak", truncate: true }),
        ]),
      ]))),
      ui.button({ w: "full", icon: "plus", text: "Novo worktree", disabled: !repo?.head, onPress: newWorktree }),
    ])),
  })

  /** Botão do topo com rótulo pequeno e valor, como no GitHub Desktop. */
  function segment(key: string, icon: IconName, label: string, value: string, help: string, onPress: () => unknown, spin = false) {
    return ui.row({
      key, h: 44, px: 12, gap: 10, align: "center", shrink: true, minW: 0, hover: "surface-hover", focusable: true, role: "button", label: `${label}: ${value}`, help,
      disabled: !!busy, onPress: () => { void onPress() },
    }, [
      ui.icon(icon, { size: 16, spin }),
      ui.col({ minW: 0, shrink: true }, [
        text(label, key === "sync" ? { color: "text-strong", weight: "medium", truncate: true } : { size: 11, color: "text-weak", truncate: true }),
        text(value, key === "sync" ? { size: 11, color: "text-weak", truncate: true } : { color: "text-strong", weight: "medium", truncate: true }),
      ]),
    ])
  }

  function header() {
    const s = sync()
    const r = repo!
    return ui.row({ w: "full", align: "center", pr: 8 }, [
      segment("worktree", "folder", "Worktree", folder(r.root), r.root, () => Popover.Toggle({ id: "worktrees", anchorKey: "worktree" })),
      ui.divider({ vertical: true, h: 44 }),
      ui.dropZone({ group: "commit", shrink: true, minW: 0, disabled: !!busy, onDrop: (ev) => { if (ev.data) void cherryPick(ev.data) } }, [
        segment("branch", "branch", "Branch atual", r.branch, "Mudar de branch. Solte um commit aqui para copiá-lo para outra.", () => Popover.IsOpen("branches") ? Popover.Close() : openBranches(false)),
      ]),
      ui.divider({ vertical: true, h: 44 }),
      segment("sync", busy ? "refresh" : s.icon, busy ? busy : s.label, busy ? "Aguarde…" : r.fetched ? `Última busca ${ago(r.fetched * 1000)}` : "Nunca buscado", "Sincronizar com o remoto", s.run, !!busy),
      ui.divider({ vertical: true, h: 44 }),
      ui.spacer({}),
      ui.iconButton({ key: "more", icon: "outline-dots", label: "Mais ações", menuTrigger: true, disabled: !!busy, onPress: moreMenu }),
    ])
  }
  function main(width: number) {
    if (phase === "loading") return ui.col({ w: "full", h: "full", center: true }, [text("Lendo o repositório…", { color: "text-weak" })])
    if (phase === "error") return ui.col({ w: "full", h: "full", center: true, gap: 12, pad: 24 }, [
      text("Não foi possível ler o repositório", { color: "text-strong", weight: "medium" }),
      text(failure, { color: "text-weak", wrap: true, selectable: true, textAlign: "center" }),
      ui.button({ text: "Tentar de novo", onPress: refresh }),
    ])
    if (phase === "none") return ui.col({ w: "full", h: "full", center: true, gap: 12, pad: 24 }, [
      text("Esta pasta não é um repositório Git", { color: "text-strong", weight: "medium" }),
      ui.row({ gap: 8 }, [
        ui.button({ text: "Criar repositório aqui", variant: "primary", disabled: !!busy, onPress: () => act("Criar repositório", "init") }),
        ui.button({ text: "Clonar…", disabled: !!busy, loading: busy === "Clonar", onPress: clone }),
      ]),
    ])
    const wide = width >= WIDE
    const list = ui.col({ w: "full", h: "full", minH: 0, grow: 1 }, [
      ui.row({ w: "full", px: 12, pt: 8, pb: 4 }, [ui.tabs({
        value: tab, variant: "underline", size: "small",
        items: [{ id: "changes", label: "Alterações", badge: repo!.files.length ? String(repo!.files.length) : undefined }, { id: "history", label: "Histórico" }, { id: "pulls", label: "Pull requests" }],
        onChange: (ev) => setTab(ev.value ?? "changes"),
      })]),
      tab === "changes" ? changesList() : tab === "history" ? historyList() : pullsList(),
    ])
    return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
      header(),
      banner(),
      ui.divider({}),
      wide
        ? ui.splitPane({ w: "full", grow: 1, minH: 0, size: listWidth, minSize: 240, maxSize: width - 320, onResize: (ev) => { listWidth = ev.size ?? listWidth; redraw() } }, [list, tab === "pulls" ? pullPane(false) : diffPane(false)])
        : detail ? (tab === "pulls" ? pullPane(true) : diffPane(true)) : list,
    ])
  }

  /** O painel vive dentro de uma sessão: fora de uma, volta para a última aberta. */
  async function toggle() {
    if (App.Route().kind === "session") return Layout.TogglePanel("main")
    const last = Sessions.List().filter((s) => !s.parentId).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0]
    if (!last) return void Toast.Info("Abra uma sessão para usar o Review")
    Tabs.Open({ sessionId: last.id })
    await task.wait(0.2)
    Layout.OpenPanel("main", { sessionId: last.id })
  }

  ctx.AddPanel({
    id: "main", title: "Review", description: "Commits, branches e histórico", icon: "blood-review:logo", wide: true,
    mobile: { title: "Review", order: 50, kind: "menu", icon: "blood-review:logo" },
    tabTitle: () => { changed.Version(); return repo?.files.length ? `Review (${repo.files.length})` : "Review" },
    onFocus: (props) => { if (props.directory === home && props.sessionId === session) soon(); else open(props.directory, props.sessionId) },
    render: (view, props) => {
      if (props.directory !== home || props.sessionId !== session) task.defer(() => open(props.directory, props.sessionId))
      return view.Memo("main", `${changed.Version()}:${props.width}:${summary.Version()}:${details.Version()}:${comment.Version()}:${answer.Version()}:${pullDoc?.Version() ?? 0}:${Diff.Mode()}:${doc?.Version() ?? 0}`, () => main(props.width))
    },
  })

  ctx.AddCommand({
    id: "open", title: "Review: abrir ou fechar", keywords: "git commit branch histórico diff github",
    bind: "mod+shift+g", slash: { name: "review" }, run: toggle,
  })

  ctx.AddSlot({
    id: "nav", at: "sidebar.section",
    render: () => {
      changed.Version()
      const on = App.Route().kind === "session" && Layout.PanelState("main") === "visible"
      return ui.row({
        key: "review-nav", w: "full", h: 31, px: 8, gap: 8, align: "center", radius: 6, hover: "surface-hover", selected: on,
        focusable: true, role: "button", label: "Review", onPress: toggle,
      }, [
        ui.icon("blood-review:logo", { size: 16, color: "icon-weak" }),
        text("Review", { color: "text-muted", grow: 1, noWrap: true }),
      ])
    },
  })
})
