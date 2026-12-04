"use client"

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/use-auth'
import { defaultSectionFor } from '@/lib/nav'
import { MeuDia } from '@/components/meu-dia/meu-dia'
import { TasksPanel } from '@/components/tasks/tasks-panel'
import { formatCurrency } from '@/lib/currency'
import {
  MessageSquare,
  UserPlus,
  DollarSign,
  Send,
} from 'lucide-react'

import {
  loadActivity,
  loadConversationsSeries,
  loadMetrics,
  loadPipelineDonut,
  loadResponseTime,
} from '@/lib/dashboard/queries'
import type {
  ActivityItem,
  ConversationsSeriesPoint,
  MetricsBundle,
  PipelineDonutData,
  ResponseTimeSummary,
} from '@/lib/dashboard/types'

import { Reveal } from '@/components/ui/reveal'
import { DisplayHeading } from '@/components/ui/display-heading'
import { MetricCard } from '@/components/dashboard/metric-card'
import { SkeletonStat } from '@/components/dashboard/skeleton'
import { QuickActions } from '@/components/dashboard/quick-actions'
import { ConversationsChart } from '@/components/dashboard/conversations-chart'
import { PipelineDonut } from '@/components/dashboard/pipeline-donut'
import { ResponseTimeChart } from '@/components/dashboard/response-time-chart'
import { ActivityFeed } from '@/components/dashboard/activity-feed'
import { OperationTimeline } from '@/components/dashboard/operation-timeline'
import { RadarCard } from '@/components/radar/radar-card'
import { SetupCard } from '@/components/setup/setup-card'

import { useTranslations } from 'next-intl'

type RangeDays = 7 | 30 | 90

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardTabs />
    </Suspense>
  )
}

/**
 * The Painel's three tabs (C1): "Meu dia" (the person's day), Tarefas
 * (every task) and Visão geral (the company's numbers, below). With no
 * `?tab=`, owner and admin land on the numbers and everyone else on
 * their day — the same rule the top bar lights (`defaultSectionFor`).
 */
function DashboardTabs() {
  const params = useSearchParams()
  const { accountRole, profileLoading } = useAuth()
  const tab = params.get('tab') ?? defaultSectionFor('/dashboard', accountRole)
  // Until the role is known the default isn't either: wait a beat
  // rather than flash the wrong screen.
  if (!params.get('tab') && profileLoading) return null
  if (tab === 'meu-dia') return <MeuDia />
  if (tab === 'tarefas') return <TasksPanel />
  return <OverviewPage />
}

function OverviewPage() {
  const t = useTranslations('Dashboard.page')
  const { defaultCurrency } = useAuth()
  const [metrics, setMetrics] = useState<MetricsBundle | null>(null)
  const [metricsLoading, setMetricsLoading] = useState(true)

  const [range, setRange] = useState<RangeDays>(30)
  // Keep a cache per range so switching tabs doesn't re-fetch what we
  // already have. Ranges the user hasn't opened yet stay null and
  // trigger a fetch on first view.
  const [series, setSeries] = useState<Record<RangeDays, ConversationsSeriesPoint[] | null>>({
    7: null,
    30: null,
    90: null,
  })
  const [seriesLoading, setSeriesLoading] = useState(true)

  const [pipeline, setPipeline] = useState<PipelineDonutData | null>(null)
  const [pipelineLoading, setPipelineLoading] = useState(true)

  const [responseTime, setResponseTime] = useState<ResponseTimeSummary | null>(null)
  const [responseTimeLoading, setResponseTimeLoading] = useState(true)

  const [activity, setActivity] = useState<ActivityItem[] | null>(null)
  const [activityLoading, setActivityLoading] = useState(true)

  const loadAll = useCallback(() => {
    const db = createClient()

    // Kick everything off in parallel. Each block has its own
    // setState + finally so a slow query doesn't hold up faster
    // sections — each widget shows its own skeleton independently.
    void loadMetrics(db)
      .then((m) => setMetrics(m))
      .catch((err) => console.error('[dashboard] metrics failed:', err))
      .finally(() => setMetricsLoading(false))

    void loadConversationsSeries(db, 30)
      .then((s) => setSeries((prev) => ({ ...prev, 30: s })))
      .catch((err) => console.error('[dashboard] series failed:', err))
      .finally(() => setSeriesLoading(false))

    void loadPipelineDonut(db)
      .then((p) => setPipeline(p))
      .catch((err) => console.error('[dashboard] pipeline failed:', err))
      .finally(() => setPipelineLoading(false))

    void loadResponseTime(db)
      .then((r) => setResponseTime(r))
      .catch((err) => console.error('[dashboard] response time failed:', err))
      .finally(() => setResponseTimeLoading(false))

    // Fetch up to 50 so the biggest page-size option in the feed
    // (50 rows) is already in memory — switching sizes then becomes
    // a pure client-side slice with no extra round trip.
    void loadActivity(db, 50)
      .then((a) => setActivity(a))
      .catch((err) => console.error('[dashboard] activity failed:', err))
      .finally(() => setActivityLoading(false))
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // Range switch handler — kept in an event callback (not an effect)
  // so the setState calls stay out of the react-hooks/set-state-in-effect
  // rule's way. The cached bucket check means switching back to a
  // previously-viewed range is instant and doesn't re-fetch.
  const handleRangeChange = useCallback(
    (r: RangeDays) => {
      setRange(r)
      if (series[r] !== null) return
      setSeriesLoading(true)
      const db = createClient()
      loadConversationsSeries(db, r)
        .then((s) => setSeries((prev) => ({ ...prev, [r]: s })))
        .catch((err) => console.error('[dashboard] series failed:', err))
        .finally(() => setSeriesLoading(false))
    },
    [series],
  )

  return (
    <div className="space-y-8">
      {/* First steps (083): what is left for a new CRM to work. Above
          everything else because, until it is done, the numbers below
          are zeros. Renders nothing once the CRM is set up. */}
      <SetupCard />

      {/* The screen opens as one statement: the oversized heading and
          the figures that qualify it share a baseline, so the top of
          the page reads left-to-right instead of as a title stacked
          on a row of boxes. */}
      {/* The Radar's headline: alerts and who is cooling down (079/080). */}
      <RadarCard />

      <DisplayHeading title={t('title')} subtitle={t('titleLine2')}>
        {metricsLoading || !metrics ? (
          Array.from({ length: 4 }).map((_, i) => <SkeletonStat key={i} />)
        ) : (
          <>
            {/* `index` staggers the figures into a cascade rather than
                having them all land at once. Values are passed raw so
                each one can count up to its number. */}
            <Reveal index={0}>
              <MetricCard
                title={t('activeConversations')}
                value={metrics.activeConversations.current}
                icon={MessageSquare}
                delta={{
                  sign: metrics.activeConversations.previous,
                  label: deltaLabel(
                    metrics.activeConversations.previous,
                    t('newTodayVsYesterday'),
                    t('noChange', { suffix: t('newTodayVsYesterday') })
                  ),
                }}
              />
            </Reveal>
            <Reveal index={1}>
              <MetricCard
                title={t('newContactsToday')}
                value={metrics.newContactsToday.current}
                icon={UserPlus}
                delta={{
                  sign:
                    metrics.newContactsToday.current - metrics.newContactsToday.previous,
                  label: deltaLabel(
                    metrics.newContactsToday.current - metrics.newContactsToday.previous,
                    t('vsYesterday'),
                    t('noChange', { suffix: t('vsYesterday') })
                  ),
                }}
              />
            </Reveal>
            <Reveal index={2}>
              <MetricCard
                title={t('openDealsValue')}
                value={metrics.openDealsValue}
                format={(n) => formatCurrency(n, defaultCurrency)}
                icon={DollarSign}
                subtitle={t('openDeals', { count: metrics.openDealsCount })}
              />
            </Reveal>
            <Reveal index={3}>
              <MetricCard
                title={t('messagesSentToday')}
                value={metrics.messagesSentToday.current}
                icon={Send}
                delta={{
                  sign:
                    metrics.messagesSentToday.current - metrics.messagesSentToday.previous,
                  label: deltaLabel(
                    metrics.messagesSentToday.current - metrics.messagesSentToday.previous,
                    t('vsYesterday'),
                    t('noChange', { suffix: t('vsYesterday') })
                  ),
                }}
              />
            </Reveal>
          </>
        )}
      </DisplayHeading>

      {/* Quick actions */}
      <Reveal>
        <QuickActions />
      </Reveal>

      {/* What the agents are doing right now. Sits above the charts
          because it is the only thing on this page that changes while
          you are looking at it. */}
      <Reveal>
        <OperationTimeline />
      </Reveal>

      {/* Charts row */}
      {/* items-stretch (the grid default) stretches the two columns to
          match the tallest sibling; adding h-full on each wrapper and
          on the inner panels makes both cards actually fill that
          stretched height so their rounded borders line up. Without
          this, the pipeline card rendered at its natural (shorter)
          height while the line chart drove the row height. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Reveal index={0} className="h-full lg:col-span-3">
          <ConversationsChart
            series={series}
            loading={seriesLoading}
            range={range}
            onRangeChange={handleRangeChange}
          />
        </Reveal>
        <Reveal index={1} className="h-full lg:col-span-2">
          <PipelineDonut
            data={pipeline}
            loading={pipelineLoading}
            currency={defaultCurrency}
          />
        </Reveal>
      </div>

      {/* Response time */}
      <Reveal>
        <ResponseTimeChart data={responseTime} loading={responseTimeLoading} />
      </Reveal>

      {/* Activity feed */}
      <Reveal>
        <ActivityFeed items={activity} loading={activityLoading} />
      </Reveal>
    </div>
  )
}

// ------------------------------------------------------------

function deltaLabel(delta: number, suffix: string, noChangeLabel: string): string {
  if (delta === 0) return noChangeLabel
  const sign = delta > 0 ? '+' : ''
  return `${sign}${delta.toLocaleString()} ${suffix}`
}
