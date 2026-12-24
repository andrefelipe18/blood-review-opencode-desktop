import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { BloodReview } from "./rpc.ts"

const ENGINE = fileURLToPath(new URL("../bin/blood-review", import.meta.url))
// Leituras e chamadas só de rede não esperam a fila da pasta.
const FREE = new Set([
  "status", "repos", "log", "diff", "commit-files", "commit-diff", "stash-diff", "message", "pulls", "pull-diff",
  "pull-comment", "pull-reply", "pull-line", "pull-resolve", "pull-approve", "pull-changes", "pull-state", "pull-edit", "pull-merge",
])

function run(request: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const fail = (error: string) => resolve({ ok: false, error })
    const child = spawn(ENGINE, [], { stdio: ["pipe", "pipe", "pipe"] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk))
    child.stdin.on("error", () => {})
    child.on("error", (e) => fail(`Não foi possível iniciar o motor: ${e.message}`))
    child.on("close", (code) => {
      try {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8")))
      } catch {
        fail(Buffer.concat(err).toString("utf8").trim() || `O motor terminou com o código ${code}.`)
      }
    })
    child.stdin.end(JSON.stringify(request))
  })
}

// Uma alteração por vez em cada pasta: duas janelas não podem mexer no mesmo repositório juntas.
const queues = new Map<string, Promise<unknown>>()

function queued(dir: string, job: () => Promise<Record<string, unknown>>) {
  const next = (queues.get(dir) ?? Promise.resolve()).then(job)
  queues.set(dir, next)
  void next.finally(() => {
    if (queues.get(dir) === next) queues.delete(dir)
  })
  return next
}

export default Plugin.define({
  id: "blood-review",
  async setup(ctx) {
    await ctx.rpc.register(BloodReview, {
      git: async (input) => {
        const request = input as { op: string; dir: string; count?: number }
        return FREE.has(request.op) || (request.op === "pull" && request.count) ? run(request) : queued(request.dir, () => run(request))
      },
    })
  },
})
