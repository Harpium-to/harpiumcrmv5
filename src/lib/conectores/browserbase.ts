// ============================================================
// The cloud browser behind system connectors (Fase 5): Browserbase.
//
// One session per lookup, connected with playwright-core over CDP.
// Each connector has its own Browserbase *context* (persisted cookies
// and storage), so a login done once is reused and the steps can skip
// it ("se_existir" on the login form).
//
// Locks, whatever the steps say:
//   - the page never navigates off the connector's domain;
//   - PUT, PATCH and DELETE requests are blocked: a lookup only reads.
//
// Inert without BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID.
// ============================================================

import { noDominio, type Pagina } from './motor'

const API = 'https://api.browserbase.com/v1'
const MAX_LINHAS = 50
const MAX_COLUNAS = 12

export interface BrowserbaseEnv {
  apiKey: string
  projectId: string
}

export function browserbaseEnv(env: Record<string, string | undefined> = process.env): BrowserbaseEnv | null {
  const apiKey = env.BROWSERBASE_API_KEY?.trim()
  const projectId = env.BROWSERBASE_PROJECT_ID?.trim()
  return apiKey && projectId ? { apiKey, projectId } : null
}

async function call<T>(bb: BrowserbaseEnv, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-BB-API-Key': bb.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Browserbase ${path}: HTTP ${res.status} ${text.slice(0, 200)}`)
  }
  return (await res.json()) as T
}

/** A new context (the saved login of one connector). */
export async function criarContexto(bb: BrowserbaseEnv): Promise<string> {
  const j = await call<{ id?: string }>(bb, '/contexts', { projectId: bb.projectId })
  if (!j.id) throw new Error('Browserbase não devolveu o contexto.')
  return j.id
}

export interface Navegador {
  pagina: Pagina
  fechar(): Promise<void>
}

/**
 * Open a browser for one lookup, locked to `dominio`. Always `fechar()`
 * it (in a finally): a session left open is billed until it times out.
 */
export async function abrirNavegador(
  bb: BrowserbaseEnv,
  opts: { contextoId: string; dominio: string; timeoutSeconds?: number },
): Promise<Navegador> {
  const session = await call<{ id?: string; connectUrl?: string }>(bb, '/sessions', {
    projectId: bb.projectId,
    timeout: opts.timeoutSeconds ?? 120,
    browserSettings: {
      context: { id: opts.contextoId, persist: true },
      blockAds: true,
    },
  })
  if (!session.id || !session.connectUrl) throw new Error('Browserbase não abriu a sessão.')
  const sessionId = session.id

  const release = () =>
    call(bb, `/sessions/${sessionId}`, { projectId: bb.projectId, status: 'REQUEST_RELEASE' }).catch(() => {})

  // Loaded here only: the CRM's pages never pull Playwright in.
  const { chromium } = await import('playwright-core')
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>>
  try {
    browser = await chromium.connectOverCDP(session.connectUrl, { timeout: 15_000 })
  } catch (err) {
    await release()
    throw err
  }
  const context = browser.contexts()[0] ?? (await browser.newContext())
  const page = context.pages()[0] ?? (await context.newPage())

  await context.route('**/*', (route) => {
    const req = route.request()
    if (['PUT', 'PATCH', 'DELETE'].includes(req.method())) return route.abort('blockedbyclient')
    if (req.isNavigationRequest() && !noDominio(req.url(), opts.dominio)) return route.abort('blockedbyclient')
    return route.continue()
  })

  const settle = () => page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {})

  const pagina: Pagina = {
    async abrir(url) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    },
    async preencher(seletor, valor) {
      await page.fill(seletor, valor, { timeout: 10_000 })
    },
    async clicar(seletor) {
      await page.click(seletor, { timeout: 10_000 })
      await settle()
    },
    async esperar(seletor, ms) {
      return page
        .waitForSelector(seletor, { timeout: Math.max(1, ms), state: 'visible' })
        .then(
          () => true,
          () => false,
        )
    },
    async existe(seletor) {
      return (await page.locator(seletor).count()) > 0
    },
    async ler(seletor) {
      const loc = page.locator(seletor).first()
      if ((await page.locator(seletor).count()) === 0) return null
      const text = (await loc.innerText({ timeout: 5_000 })).trim()
      return text || null
    },
    async lerTodos(seletor) {
      const all = await page.locator(seletor).allInnerTexts()
      return all.map((t) => t.trim()).filter(Boolean).slice(0, MAX_LINHAS)
    },
    async lerTabela(seletor) {
      if ((await page.locator(seletor).count()) === 0) return []
      return page
        .locator(seletor)
        .first()
        .evaluate(
          (el, lim) =>
            Array.from(el.querySelectorAll('tr'))
              .slice(0, lim.linhas)
              .map((tr) =>
                Array.from(tr.querySelectorAll('th,td'))
                  .slice(0, lim.colunas)
                  .map((c) => (c as HTMLElement).innerText.trim()),
              )
              .filter((row) => row.some(Boolean)),
          { linhas: MAX_LINHAS, colunas: MAX_COLUNAS },
        )
    },
  }

  return {
    pagina,
    async fechar() {
      await browser.close().catch(() => {})
      await release()
    },
  }
}
