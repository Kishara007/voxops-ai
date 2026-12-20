import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  Calendar,
  CheckCircle2,
  CircleDot,
  Flame,
  Layers,
  MessageSquarePlus,
  Paperclip,
  PlayCircle,
  ShieldAlert,
  Sparkles,
  Timer,
  X,
} from 'lucide-react';
import type { GitHubGridFilter, JiraTicket } from '../types';

interface GitHubGridViewProps {
  tickets: JiraTicket[];
  loading: boolean;
  activeFilter: GitHubGridFilter;
  highlightedIssueKey: string;
  highlightedBadges: string[];
  updatingIssueKey: string;
  onChangeFilter: (next: GitHubGridFilter) => void;
  onSelectForComment: (ticket: JiraTicket) => void;
  onQuickTransition: (issueKey: string, targetStatus: string) => void;
}

interface HeatmapDayCell {
  dateKey: string;
  formattedDate: string;
  monthShort: string;
  dayOfWeek: number;
  doneCount: number;
  activeCount: number;
  criticalOpenCount: number;
  totalCount: number;
  ticketKeys: Set<string>;
}

const HEATMAP_WEEKS = 12;
const HEATMAP_DAYS = HEATMAP_WEEKS * 7;

function toLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isoToLocalDateKey(isoStr: string): string {
  if (!isoStr) {
    return '';
  }
  const parsed = new Date(isoStr);
  if (Number.isNaN(parsed.getTime())) {
    return isoStr.slice(0, 10);
  }
  return toLocalDateKey(parsed);
}

function isTicketDone(ticket: JiraTicket): boolean {
  const cat = (ticket.statusCategory || '').toLowerCase();
  const name = (ticket.status || '').toLowerCase();
  return cat === 'done' || name.includes('done') || name.includes('closed') || name.includes('resolved');
}

function isTicketInProgress(ticket: JiraTicket): boolean {
  if (isTicketDone(ticket)) {
    return false;
  }
  const cat = (ticket.statusCategory || '').toLowerCase();
  const name = (ticket.status || '').toLowerCase();
  return cat === 'indeterminate' || name.includes('progress');
}

function isTicketHighPriority(ticket: JiraTicket): boolean {
  return /highest|high|urgent|crit/i.test(ticket.priority || '');
}

function getBentoAccentClass(ticket: JiraTicket): string {
  if (isTicketDone(ticket)) {
    return 'vox-bento-accent-done';
  }
  const p = (ticket.priority || '').toLowerCase();
  if (p.includes('highest') || p.includes('high') || p.includes('urgent') || p.includes('crit')) {
    return 'vox-bento-accent-critical';
  }
  if (p.includes('low') || p.includes('minor')) {
    return 'vox-bento-accent-low';
  }
  return 'vox-bento-accent-medium';
}

function priorityLozengeClass(priority: string): string {
  const lower = (priority || '').toLowerCase();
  if (lower.includes('highest') || lower.includes('high') || lower.includes('urgent') || lower.includes('crit')) {
    return 'vox-lozenge-danger';
  }
  if (lower.includes('low') || lower.includes('minor')) {
    return 'vox-lozenge-success';
  }
  return 'vox-lozenge-warning';
}

function statusLozengeClass(ticket: JiraTicket): string {
  if (isTicketDone(ticket)) {
    return 'vox-lozenge-success';
  }
  if (isTicketInProgress(ticket)) {
    return 'vox-lozenge-brand';
  }
  return 'vox-lozenge-neutral';
}

function getInitials(name: string): string {
  const clean = (name || '').trim();
  if (!clean || clean.toLowerCase() === 'unassigned') {
    return '?';
  }
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function getHeatmapCellColorClass(cell: HeatmapDayCell): string {
  if (cell.totalCount === 0) {
    return 'vox-heat-empty';
  }
  if (cell.criticalOpenCount > 0) {
    return 'vox-heat-critical';
  }
  if (cell.doneCount > 0 && cell.doneCount >= cell.activeCount) {
    if (cell.doneCount >= 3) {
      return 'vox-heat-done-3';
    }
    if (cell.doneCount === 2) {
      return 'vox-heat-done-2';
    }
    return 'vox-heat-done-1';
  }
  if (cell.activeCount >= 2) {
    return 'vox-heat-active-2';
  }
  return 'vox-heat-active-1';
}

function renderIssueTypeIcon(issueType: string) {
  const lower = (issueType || '').toLowerCase();
  if (lower.includes('bug')) {
    return <Bug className="h-3 w-3 shrink-0" />;
  }
  if (lower.includes('incident') || lower.includes('alert') || lower.includes('problem')) {
    return <ShieldAlert className="h-3 w-3 shrink-0" />;
  }
  return <Layers className="h-3 w-3 shrink-0" />;
}

export function GitHubGridView({
  tickets,
  loading,
  activeFilter,
  highlightedIssueKey,
  highlightedBadges,
  updatingIssueKey,
  onChangeFilter,
  onSelectForComment,
  onQuickTransition,
}: GitHubGridViewProps) {
  const [selectedDateKey, setSelectedDateKey] = useState<string>('');

  // Build 12-week (84-day) calendar heatmap aligned to full Sun–Sat columns
  const { heatmapCells, weekLabels, totalActivityEvents } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // End the grid on the Saturday of the current week so rows stay cleanly aligned Sun (0) -> Sat (6)
    const endSaturday = new Date(today);
    endSaturday.setDate(today.getDate() + (6 - today.getDay()));

    const startSunday = new Date(endSaturday);
    startSunday.setDate(endSaturday.getDate() - (HEATMAP_DAYS - 1));

    const cellMap = new Map<string, HeatmapDayCell>();
    const orderedCells: HeatmapDayCell[] = [];

    for (let i = 0; i < HEATMAP_DAYS; i += 1) {
      const d = new Date(startSunday);
      d.setDate(startSunday.getDate() + i);
      const key = toLocalDateKey(d);
      const cell: HeatmapDayCell = {
        dateKey: key,
        formattedDate: d.toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        }),
        monthShort: d.toLocaleDateString(undefined, { month: 'short' }),
        dayOfWeek: d.getDay(),
        doneCount: 0,
        activeCount: 0,
        criticalOpenCount: 0,
        totalCount: 0,
        ticketKeys: new Set<string>(),
      };
      cellMap.set(key, cell);
      orderedCells.push(cell);
    }

    let eventsCount = 0;

    for (const ticket of tickets) {
      const updatedKey = isoToLocalDateKey(ticket.updated);
      const createdKey = isoToLocalDateKey(ticket.created);
      const candidateDates = new Set<string>();
      if (updatedKey) {
        candidateDates.add(updatedKey);
      }
      if (createdKey) {
        candidateDates.add(createdKey);
      }

      const done = isTicketDone(ticket);
      const highCriticalOpen = !done && isTicketHighPriority(ticket);

      for (const dateKey of candidateDates) {
        const cell = cellMap.get(dateKey);
        if (!cell || cell.ticketKeys.has(ticket.key)) {
          continue;
        }
        cell.ticketKeys.add(ticket.key);
        cell.totalCount += 1;
        eventsCount += 1;

        if (done) {
          cell.doneCount += 1;
        } else {
          cell.activeCount += 1;
          if (highCriticalOpen) {
            cell.criticalOpenCount += 1;
          }
        }
      }
    }

    // Derive compact month headers for each of the 12 week columns
    const labels: string[] = [];
    let prevMonth = '';
    for (let col = 0; col < HEATMAP_WEEKS; col += 1) {
      const firstDayOfCol = orderedCells[col * 7];
      const month = firstDayOfCol?.monthShort || '';
      if (month && month !== prevMonth) {
        labels.push(month);
        prevMonth = month;
      } else {
        labels.push('');
      }
    }

    return {
      heatmapCells: orderedCells,
      weekLabels: labels,
      totalActivityEvents: eventsCount,
    };
  }, [tickets]);

  // Executive GitHub Issues summary counts
  const counts = useMemo(() => {
    let open = 0;
    let inProgress = 0;
    let done = 0;
    let highPriority = 0;

    for (const ticket of tickets) {
      if (isTicketDone(ticket)) {
        done += 1;
      } else {
        open += 1;
        if (isTicketInProgress(ticket)) {
          inProgress += 1;
        }
      }
      if (isTicketHighPriority(ticket)) {
        highPriority += 1;
      }
    }

    return {
      all: tickets.length,
      open,
      inProgress,
      done,
      highPriority,
    };
  }, [tickets]);

  const selectedCell = useMemo(
    () => (selectedDateKey ? heatmapCells.find((c) => c.dateKey === selectedDateKey) || null : null),
    [heatmapCells, selectedDateKey]
  );

  // Apply both status/priority filter pill AND optional clicked heatmap day
  const visibleTickets = useMemo(() => {
    return tickets.filter((ticket) => {
      if (selectedCell && !selectedCell.ticketKeys.has(ticket.key)) {
        return false;
      }
      if (activeFilter === 'open') {
        return !isTicketDone(ticket);
      }
      if (activeFilter === 'in_progress') {
        return isTicketInProgress(ticket);
      }
      if (activeFilter === 'done') {
        return isTicketDone(ticket);
      }
      if (activeFilter === 'high_priority') {
        return isTicketHighPriority(ticket);
      }
      return true;
    });
  }, [activeFilter, selectedCell, tickets]);

  return (
    <div className="vox-card-enter flex flex-1 flex-col">
      {/* SECTION 1: 12-Week GitHub Activity Contribution Heatmap */}
      <div className="vox-divider border-b px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="vox-text text-xs font-bold tracking-wider uppercase">
              12-Week Jira Activity Heatmap
            </h3>
            <p className="vox-text-muted mt-0.5 text-[11px]">
              {totalActivityEvents} tracked ticket event{totalActivityEvents === 1 ? '' : 's'} across
              the last 12 weeks · Click any square to filter by date
            </p>
          </div>

          {/* Compact Legend: Less -> More + Semantic Status Dots */}
          <div className="vox-text-muted flex flex-wrap items-center gap-3 text-[11px]">
            <div className="flex items-center gap-1">
              <span>Less</span>
              <span className="vox-heat-legend-dot vox-heat-empty" title="0 activity" />
              <span className="vox-heat-legend-dot vox-heat-done-1" title="1 completed" />
              <span className="vox-heat-legend-dot vox-heat-done-2" title="2 completed" />
              <span className="vox-heat-legend-dot vox-heat-done-3" title="3+ completed" />
              <span>More</span>
            </div>

            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1">
                <span className="vox-heat-legend-dot vox-heat-done-2" />
                Done
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="vox-heat-legend-dot vox-heat-active-1" />
                Active
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="vox-heat-legend-dot vox-heat-critical" />
                High
              </span>
            </div>
          </div>
        </div>

        {/* Scrollable 7x12 Heatmap Grid with Weekday & Month Labels */}
        <div className="vox-subtle-box mt-3 overflow-x-auto rounded-lg p-3">
          <div className="min-w-[320px]">
            {/* Month Tick Row */}
            <div className="mb-1.5 grid grid-cols-12 gap-1 pl-8 text-[10px] font-semibold">
              {weekLabels.map((lbl, idx) => (
                <span key={`wk-${idx}`} className="vox-text-muted truncate">
                  {lbl}
                </span>
              ))}
            </div>

            <div className="flex items-stretch gap-2">
              {/* Day-of-week Labels */}
              <div className="vox-text-muted grid w-6 shrink-0 grid-rows-7 gap-1 text-[9px] font-semibold leading-none">
                <span />
                <span className="flex items-center">Mon</span>
                <span />
                <span className="flex items-center">Wed</span>
                <span />
                <span className="flex items-center">Fri</span>
                <span />
              </div>

              {/* 84 Daily Squares (7 rows x 12 columns) */}
              <div
                role="grid"
                aria-label="12-week Jira ticket activity heatmap"
                className="vox-heatmap-grid flex-1"
              >
                {heatmapCells.map((cell) => {
                  const isSelected = cell.dateKey === selectedDateKey;
                  const summaryTitle =
                    cell.totalCount === 0
                      ? `${cell.formattedDate}: No ticket activity`
                      : `${cell.formattedDate}: ${cell.totalCount} ticket${cell.totalCount === 1 ? '' : 's'} (${cell.doneCount} done, ${cell.activeCount} active${cell.criticalOpenCount > 0 ? `, ${cell.criticalOpenCount} high/critical` : ''})`;

                  return (
                    <button
                      key={cell.dateKey}
                      type="button"
                      onClick={() =>
                        setSelectedDateKey((prev) => (prev === cell.dateKey ? '' : cell.dateKey))
                      }
                      aria-label={summaryTitle}
                      aria-pressed={isSelected}
                      title={summaryTitle}
                      className={`vox-heat-cell cursor-pointer ${getHeatmapCellColorClass(cell)} ${
                        isSelected ? 'vox-heat-selected' : ''
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Interactive Selected-Day Filter Banner */}
        {selectedCell && (
          <div className="vox-lozenge-brand vox-card-enter mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Calendar className="h-3.5 w-3.5 shrink-0" />
              <span className="font-bold">{selectedCell.formattedDate}</span>
              <span className="opacity-90">
                {selectedCell.totalCount === 0
                  ? 'No Jira ticket activity logged on this date'
                  : `${selectedCell.totalCount} ticket${selectedCell.totalCount === 1 ? '' : 's'} · ${selectedCell.doneCount} Done · ${selectedCell.activeCount} Active${selectedCell.criticalOpenCount > 0 ? ` · ${selectedCell.criticalOpenCount} High/Critical` : ''}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDateKey('')}
              className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold transition"
            >
              <X className="h-3 w-3" />
              Clear Date
            </button>
          </div>
        )}
      </div>

      {/* SECTION 2: GitHub Issues Executive Summary Filter Bar */}
      <div className="vox-divider vox-hide-scrollbar flex items-center gap-1.5 overflow-x-auto border-b px-4 py-2.5 text-xs sm:px-5">
        <button
          type="button"
          onClick={() => onChangeFilter('all')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
            activeFilter === 'all' ? 'vox-btn-brand-soft' : 'vox-btn-subtle'
          }`}
        >
          <span>All ({counts.all})</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeFilter('open')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
            activeFilter === 'open' ? 'vox-lozenge-warning' : 'vox-btn-subtle'
          }`}
        >
          <CircleDot className="h-3.5 w-3.5" />
          <span>Open ({counts.open})</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeFilter('in_progress')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
            activeFilter === 'in_progress' ? 'vox-btn-brand-soft' : 'vox-btn-subtle'
          }`}
        >
          <PlayCircle className="h-3.5 w-3.5" />
          <span>In Progress ({counts.inProgress})</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeFilter('done')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
            activeFilter === 'done' ? 'vox-lozenge-success' : 'vox-btn-subtle'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>Closed / Done ({counts.done})</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeFilter('high_priority')}
          className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
            activeFilter === 'high_priority' ? 'vox-lozenge-danger' : 'vox-btn-subtle'
          }`}
        >
          <Flame className="h-3.5 w-3.5" />
          <span>High / Critical ({counts.highPriority})</span>
        </button>
      </div>

      {/* SECTION 3: Priority Bento Grid */}
      <div className="flex-1 p-3.5 sm:p-4">
        {loading && tickets.length === 0 ? (
          <div className="vox-bento-grid">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="vox-subtle-box h-36 animate-pulse rounded-lg p-4" />
            ))}
          </div>
        ) : visibleTickets.length === 0 ? (
          <div className="vox-subtle-box flex flex-col items-center justify-center rounded-lg border-dashed px-6 py-10 text-center">
            <p className="vox-text text-sm font-semibold">No Jira work items match this view</p>
            <p className="vox-text-muted mt-1 max-w-sm text-xs">
              {selectedCell
                ? 'Clear the selected date or switch filter pills above to inspect more tickets.'
                : 'Try switching filter pills above or ask VoxOps to create a new Jira ticket.'}
            </p>
          </div>
        ) : (
          <div className="vox-bento-grid">
            {visibleTickets.map((ticket) => {
              const isHighlighted = ticket.key === highlightedIssueKey;
              const isUpdating = updatingIssueKey === ticket.key;
              const done = isTicketDone(ticket);
              const inProgress = isTicketInProgress(ticket);
              const livePills = isHighlighted ? highlightedBadges.slice(0, 2) : [];

              return (
                <article
                  key={ticket.key}
                  className={`vox-bento-card vox-card-enter flex flex-col justify-between rounded-lg p-3.5 ${getBentoAccentClass(
                    ticket
                  )} ${isHighlighted ? 'vox-bento-card-highlighted' : ''}`}
                >
                  <div>
                    {/* Optional Live Confirmation Pill */}
                    {livePills.length > 0 && (
                      <div className="mb-2 flex flex-wrap items-center gap-1">
                        {livePills.map((pill) => (
                          <span
                            key={pill}
                            className="vox-lozenge-success inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold tracking-wider uppercase"
                          >
                            <Sparkles className="h-2.5 w-2.5" />
                            {pill}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Card Top Row: Key + Issue Type Icon + Status Pill */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="vox-lozenge-brand rounded px-1.5 py-0.5 font-mono text-[11px] font-bold">
                          {ticket.key}
                        </span>
                        <span className="vox-lozenge-purple inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold">
                          {renderIssueTypeIcon(ticket.issueType)}
                          <span>{ticket.issueType}</span>
                        </span>
                      </div>

                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold tracking-wider uppercase ${statusLozengeClass(
                          ticket
                        )}`}
                      >
                        {ticket.status}
                      </span>
                    </div>

                    {/* Concise 2-Line Clamped Summary */}
                    <h4 className="vox-text mt-2 line-clamp-2 text-[13px] font-semibold leading-snug">
                      {ticket.summary}
                    </h4>

                    {/* Compact Metadata Pills: Priority, Due Date, Logged Time, Attachments */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${priorityLozengeClass(
                          ticket.priority
                        )}`}
                      >
                        {isTicketHighPriority(ticket) && <AlertTriangle className="h-2.5 w-2.5" />}
                        {ticket.priority}
                      </span>

                      {ticket.dueDate && (
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium ${
                            ticket.isOverdue ? 'vox-lozenge-danger' : 'vox-lozenge-neutral'
                          }`}
                        >
                          <Calendar className="h-2.5 w-2.5" />
                          {ticket.isOverdue ? `Overdue ${ticket.dueDate}` : ticket.dueDate}
                        </span>
                      )}

                      {ticket.timeSpent && (
                        <span className="vox-lozenge-success inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono font-semibold">
                          <Timer className="h-2.5 w-2.5" />
                          {ticket.timeSpent}
                        </span>
                      )}

                      {(ticket.attachmentCount ?? 0) > 0 && (
                        <span className="vox-lozenge-brand inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium">
                          <Paperclip className="h-2.5 w-2.5" />
                          {ticket.attachmentCount}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Card Footer: Assignee Initials + Quick Add Note / Status Action */}
                  <div className="vox-divider mt-3 flex items-center justify-between gap-2 border-t pt-2.5 text-[11px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="vox-btn-brand-soft inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[9px] font-bold"
                      >
                        {getInitials(ticket.assignee)}
                      </span>
                      <span className="vox-text-muted truncate">{ticket.assignee}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectForComment(ticket)}
                        className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[10px] font-semibold transition"
                      >
                        <MessageSquarePlus className="h-3 w-3" />
                        Add Note
                      </button>

                      {!done && !inProgress && (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => onQuickTransition(ticket.key, 'In Progress')}
                          title="Move to In Progress"
                          className="vox-btn-brand-soft inline-flex cursor-pointer items-center gap-0.5 rounded px-2 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                        >
                          <PlayCircle className="h-3 w-3" />
                          Start
                        </button>
                      )}

                      {!done && inProgress && (
                        <button
                          type="button"
                          disabled={isUpdating}
                          onClick={() => onQuickTransition(ticket.key, 'Done')}
                          title="Mark Done"
                          className="vox-lozenge-success inline-flex cursor-pointer items-center gap-0.5 rounded px-2 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Done
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
