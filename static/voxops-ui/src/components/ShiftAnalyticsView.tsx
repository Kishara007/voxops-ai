import { useMemo } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  CircleDot,
  Timer,
  Users,
} from 'lucide-react';
import type { JiraTicket } from '../types';

interface ShiftAnalyticsViewProps {
  tickets: JiraTicket[];
  loading: boolean;
}

function isDoneTicket(ticket: JiraTicket): boolean {
  const cat = (ticket.statusCategory || '').toLowerCase();
  const name = (ticket.status || '').toLowerCase();
  return cat === 'done' || name.includes('done') || name.includes('closed') || name.includes('resolved');
}

function formatTotalDuration(totalSeconds: number): string {
  const mins = Math.round(Math.max(0, totalSeconds) / 60);
  if (mins === 0) {
    return '0m';
  }
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) {
    return `${h}h ${m}m`;
  }
  if (h > 0) {
    return `${h}h`;
  }
  return `${m}m`;
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = (text || '').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

export function ShiftAnalyticsView({ tickets, loading }: ShiftAnalyticsViewProps) {
  const metrics = useMemo(() => {
    let openCount = 0;
    let doneCount = 0;
    let totalLoggedSeconds = 0;
    let criticalOrOverdueCount = 0;

    const priorityCounts = {
      highest: 0,
      high: 0,
      medium: 0,
      low: 0,
    };

    const workloadMap = new Map<string, number>();

    for (const ticket of tickets) {
      const done = isDoneTicket(ticket);
      if (done) {
        doneCount += 1;
      } else {
        openCount += 1;
        const owner = ticket.assignee || 'Unassigned';
        workloadMap.set(owner, (workloadMap.get(owner) || 0) + 1);
      }

      totalLoggedSeconds += Number(ticket.timeSpentSeconds) || 0;

      const p = (ticket.priority || 'Medium').toLowerCase();
      if (p.includes('highest') || p.includes('crit') || p.includes('blocker')) {
        priorityCounts.highest += 1;
        if (!done) {
          criticalOrOverdueCount += 1;
        }
      } else if (p.includes('high') || p.includes('urgent')) {
        priorityCounts.high += 1;
        if (!done && ticket.isOverdue) {
          criticalOrOverdueCount += 1;
        }
      } else if (p.includes('low') || p.includes('minor')) {
        priorityCounts.low += 1;
        if (!done && ticket.isOverdue) {
          criticalOrOverdueCount += 1;
        }
      } else {
        priorityCounts.medium += 1;
        if (!done && ticket.isOverdue) {
          criticalOrOverdueCount += 1;
        }
      }
    }

    const total = tickets.length;
    const completionRate = total > 0 ? Math.round((doneCount / total) * 100) : 0;

    const priorityBars = [
      { label: 'Highest', count: priorityCounts.highest, barClass: 'vox-svg-bar-highest' },
      { label: 'High', count: priorityCounts.high, barClass: 'vox-svg-bar-high' },
      { label: 'Medium', count: priorityCounts.medium, barClass: 'vox-svg-bar-medium' },
      { label: 'Low', count: priorityCounts.low, barClass: 'vox-svg-bar-low' },
    ].map((row) => ({
      ...row,
      pct: total > 0 ? Math.round((row.count / total) * 100) : 0,
    }));

    const workloadRows = [...workloadMap.entries()]
      .map(([assignee, activeCount]) => ({
        assignee,
        activeCount,
        overloaded: activeCount >= 3,
      }))
      .sort((a, b) => b.activeCount - a.activeCount || a.assignee.localeCompare(b.assignee))
      .slice(0, 7);

    const maxWorkload = Math.max(1, ...workloadRows.map((r) => r.activeCount));

    return {
      total,
      openCount,
      doneCount,
      completionRate,
      totalLoggedLabel: formatTotalDuration(totalLoggedSeconds),
      criticalOrOverdueCount,
      priorityBars,
      workloadRows,
      maxWorkload,
    };
  }, [tickets]);

  const BAR_X = 112;
  const BAR_MAX_W = 290;

  return (
    <div className="vox-card-enter flex flex-1 flex-col gap-4 p-4 sm:p-5">
      {loading && tickets.length === 0 ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="vox-subtle-box h-20 animate-pulse rounded-lg" />
            ))}
          </div>
          <div className="vox-subtle-box h-48 animate-pulse rounded-xl" />
        </div>
      ) : (
        <>
          {/* Top Executive KPI Strip */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="vox-lozenge-brand rounded-xl px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase opacity-90">
                <CircleDot className="h-3.5 w-3.5" />
                Open Tickets
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold">{metrics.openCount}</p>
            </div>

            <div className="vox-lozenge-success rounded-xl px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase opacity-90">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Completion Rate
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold">{metrics.completionRate}%</p>
            </div>

            <div className="vox-lozenge-purple rounded-xl px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase opacity-90">
                <Timer className="h-3.5 w-3.5" />
                Logged Time
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold">{metrics.totalLoggedLabel}</p>
            </div>

            <div className="vox-lozenge-danger rounded-xl px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wider uppercase opacity-90">
                <AlertTriangle className="h-3.5 w-3.5" />
                Critical / Overdue
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold">
                {metrics.criticalOrOverdueCount}
              </p>
            </div>
          </div>

          {/* Two Pure-SVG Charts: Priority Breakdown & Assignee Workload Pulse */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {/* Chart 1: Priority Breakdown */}
            <div className="vox-subtle-box rounded-xl p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="vox-text flex items-center gap-1.5 text-xs font-bold tracking-wider uppercase">
                  <BarChart3 className="h-4 w-4 text-[#0C66E4]" />
                  Priority Breakdown
                </h3>
                <span className="vox-text-muted font-mono text-[11px]">
                  {metrics.total} total
                </span>
              </div>

              <svg
                viewBox="0 0 490 156"
                role="img"
                aria-label="Ticket priority breakdown bar chart"
                className="h-auto w-full"
              >
                {metrics.priorityBars.map((row, idx) => {
                  const y = 12 + idx * 36;
                  const barWidth =
                    metrics.total > 0 ? Math.max(row.count > 0 ? 8 : 0, Math.round((row.count / metrics.total) * BAR_MAX_W)) : 0;

                  return (
                    <g key={row.label}>
                      <text
                        x="6"
                        y={y + 15}
                        fontSize="12"
                        fontWeight="600"
                        className="vox-svg-text-primary"
                      >
                        {row.label}
                      </text>
                      <rect
                        x={BAR_X}
                        y={y}
                        width={BAR_MAX_W}
                        height="22"
                        rx="5"
                        className="vox-svg-bar-track"
                      />
                      {barWidth > 0 && (
                        <rect
                          x={BAR_X}
                          y={y}
                          width={barWidth}
                          height="22"
                          rx="5"
                          className={row.barClass}
                        />
                      )}
                      <text
                        x={BAR_X + BAR_MAX_W + 10}
                        y={y + 15}
                        fontSize="11"
                        fontWeight="700"
                        className="vox-svg-text-muted"
                      >
                        {row.count} ({row.pct}%)
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Chart 2: Assignee Workload Pulse */}
            <div className="vox-subtle-box rounded-xl p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="vox-text flex items-center gap-1.5 text-xs font-bold tracking-wider uppercase">
                  <Users className="h-4 w-4 text-[#0C66E4]" />
                  Assignee Workload Pulse
                </h3>
                <span className="vox-text-muted text-[11px]">Active open queue</span>
              </div>

              {metrics.workloadRows.length === 0 ? (
                <div className="vox-text-muted py-10 text-center text-xs">
                  All work items are currently completed — zero active workload.
                </div>
              ) : (
                <svg
                  viewBox={`0 0 490 ${Math.max(120, metrics.workloadRows.length * 34 + 16)}`}
                  role="img"
                  aria-label="Active Jira ticket workload by assignee"
                  className="h-auto w-full"
                >
                  {metrics.workloadRows.map((row, idx) => {
                    const y = 10 + idx * 34;
                    const barWidth = Math.max(
                      12,
                      Math.round((row.activeCount / metrics.maxWorkload) * (BAR_MAX_W - 24))
                    );

                    return (
                      <g key={row.assignee}>
                        <text
                          x="6"
                          y={y + 15}
                          fontSize="11"
                          fontWeight="600"
                          className="vox-svg-text-primary"
                        >
                          {truncateLabel(row.assignee, 15)}
                        </text>
                        <rect
                          x={BAR_X}
                          y={y}
                          width={BAR_MAX_W - 24}
                          height="20"
                          rx="5"
                          className="vox-svg-bar-track"
                        />
                        <rect
                          x={BAR_X}
                          y={y}
                          width={barWidth}
                          height="20"
                          rx="5"
                          className={row.overloaded ? 'vox-svg-bar-overloaded' : 'vox-svg-bar-brand'}
                        />
                        <text
                          x={BAR_X + BAR_MAX_W - 14}
                          y={y + 14}
                          fontSize="11"
                          fontWeight="700"
                          className={row.overloaded ? 'vox-svg-text-danger' : 'vox-svg-text-muted'}
                        >
                          {row.activeCount} {row.overloaded ? 'HIGH' : 'active'}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
