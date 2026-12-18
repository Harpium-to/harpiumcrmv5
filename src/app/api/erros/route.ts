import { NextResponse } from 'next/server'

import { createClient } from '@/lib/supabase/server'

/**
 * POST /api/erros — an error from someone's browser, into the server
 * log (Netlify › Logs, search "[erro-no-navegador]"). Only from a
 * signed-in person, so the log can't be filled from outside; the body
 * is cut short and nothing is stored.
 */
export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return new NextResponse(null, { status: 204 })

    const text = (await request.text()).slice(0, 4000)
    let report: Record<string, unknown> = {}
    try {
      report = JSON.parse(text) as Record<string, unknown>
    } catch {
      report = { raw: text.slice(0, 300) }
    }
    const pick = (k: string, n: number) => String(report[k] ?? '').slice(0, n)
    console.error(
      '[erro-no-navegador]',
      JSON.stringify({
        user: user.id,
        where: pick('where', 60),
        path: pick('path', 200),
        name: pick('name', 80),
        message: pick('message', 500),
        digest: pick('digest', 80) || null,
        stack: pick('stack', 2000),
        agent: (request.headers.get('user-agent') ?? '').slice(0, 160),
      }),
    )
  } catch {
    // Reporting must never fail loudly.
  }
  return new NextResponse(null, { status: 204 })
}
