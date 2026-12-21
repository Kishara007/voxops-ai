import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Columns3,
  Crosshair,
  Filter,
  GitBranch,
  Layers,
  LayoutGrid,
  Link2,
  List,
  MessageSquarePlus,
  Paperclip,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Tag,
  Timer,
  User,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import { GitHubGridView } from './GitHubGridView';
import { FocusModeView } from './FocusModeView';
import { KanbanBoardView } from './KanbanBoardView';
import { BlockerMapView } from './BlockerMapView';
import { ShiftAnalyticsView } from './ShiftAnalyticsView';
import { CodeRedView } from './CodeRedView';
import type {
  GitHubGridFilter,
  HighlightType,
  JiraTicket,
  TicketScopeLabel,
  TicketViewMode,
} from '../types';

interface TicketCardFeedProps {
  tickets: JiraTicket[];
  scopeLabel: TicketScopeLabel;
  activeJql: string;
  loading: boolean;
  viewMode: TicketViewMode;
  gridFilter: GitHubGridFilter;
  focusIssueKey: string;
  focusElapsedSeconds: number;
  focusTimerRunning: boolean;
  highlightedIssueKey: string;
  highlightType: HighlightType;
  highlightedBadges: string[];
  worklogPromptIssueKey: string;
  updatingIssueKey: string;
  onChangeViewMode: (nextMode: TicketViewMode) => void;
  onChangeGridFilter: (nextFilter: GitHubGridFilter) => void;
  onSelectFocusIssueKey: (key: string) => void;
  onToggleFocusTimer: () => void;
  onAddFocusFiveMinutes: () => void;
  onCompleteFocusTicket: (issueKey: string, durationStr: string) => void;
  onRunVoiceCommand: (command: string) => void;
  onRefresh: () => void;
  onResetFilter: () => void;
  onSelectForComment: (ticket: JiraTicket) => void;
  onQuickTransition: (issueKey: string, targetStatus: string) => void;
  onQuickLogWork: (issueKey: string, duration: string) => void;
  onDismissWorklogPrompt: () => void;
}

type FilterTab = 'all' | 'high' | 'overdue' | 'active';

function formatRelativeTime(isoDate: string): string {
  if (!isoDate) {
    return 'just now';
  }
  const timestamp = Date.parse(isoDate);
  if (Number.isNaN(timestamp)) {
    return 'recently';
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) {
    return 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  return `${Math.floor(diffHr / 24)}d ago`;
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

function statusLozengeClass(category: string, status: string): string {
  const cat = (category || '').toLowerCase();
  const name = (status || '').toLowerCase();
  if (cat === 'done' || name.includes('done') || name.includes('closed') || name.includes('resolved')) {
    return 'vox-lozenge-success';
  }
  if (cat === 'indeterminate' || name.includes('progress')) {
    return 'vox-lozenge-brand';
  }
  return 'vox-lozenge-neutral';
}

function fallbackBannerText(type: HighlightType): string {
  switch (type) {
    case 'created':
      return 'CREATED BY VOICE';
    case 'commented':
      return 'VOICE COMMENT POSTED';
    case 'status':
      return 'STATUS UPDATED LIVE';
    case 'listed':
      return 'TOP PRIORITY FOCUS';
    default:
      return '';
  }
}

export function TicketCardFeed({
  tickets,
  scopeLabel,
  activeJql,
  loading,
  viewMode,
  gridFilter,
  focusIssueKey,
  focusElapsedSeconds,
  focusTimerRunning,
  highlightedIssueKey,
  highlightType,
  highlightedBadges,
  worklogPromptIssueKey,
  updatingIssueKey,
  onChangeViewMode,
  onChangeGridFilter,
  onSelectFocusIssueKey,
  onToggleFocusTimer,
  onAddFocusFiveMinutes,
  onCompleteFocusTicket,
  onRunVoiceCommand,
  onRefresh,
  onResetFilter,
  onSelectForComment,
  onQuickTransition,
  onQuickLogWork,
  onDismissWorklogPrompt,
}: TicketCardFeedProps) {
  const [filter, setFilter] = useState<FilterTab>('all');

  // Whenever a Voice-to-JQL query activates or a new/auto-triaged ticket is created,
  // reset the local list tab filter to "All" so the card appears immediately at the top.
  useEffect(() => {
    if (activeJql || highlightType === 'created') {
      setFilter('all');
    }
  }, [activeJql, highlightType, highlightedIssueKey]);

  const listBaseTickets = useMemo(() => {
    if (viewMode !== 'list' || activeJql) {
      return tickets;
    }
    return tickets.filter((t) => {
      const isDone =
        (t.statusCategory || '').toLowerCase() === 'done' ||
        /done|closed|resolved/i.test(t.status || '');
      return !isDone || t.key === worklogPromptIssueKey;
    });
  }, [activeJql, tickets, viewMode, worklogPromptIssueKey]);

  const filteredTickets = useMemo(() => {
    if (filter === 'high') {
      return listBaseTickets.filter((t) => /highest|high|urgent|crit/i.test(t.priority));
    }
    if (filter === 'overdue') {
      return listBaseTickets.filter((t) => t.isOverdue);
    }
    if (filter === 'active') {
      return listBaseTickets.filter(
        (t) => t.statusCategory === 'indeterminate' || /progress/i.test(t.status)
      );
    }
    return listBaseTickets;
  }, [listBaseTickets, filter]);

  const highCount = useMemo(
    () => listBaseTickets.filter((t) => /highest|high|urgent|crit/i.test(t.priority)).length,
    [listBaseTickets]
  );

  const overdueCount = useMemo(
    () => listBaseTickets.filter((t) => t.isOverdue).length,
    [listBaseTickets]
  );

  const activeCount = useMemo(
    () =>
      listBaseTickets.filter(
        (t) => t.statusCategory === 'indeterminate' || /progress/i.test(t.status)
      ).length,
    [listBaseTickets]
  );

  return (
    <section className="vox-panel flex h-full flex-col rounded-xl">
      {/* Feed Header */}
      <div className="vox-divider flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="vox-text text-sm font-bold tracking-tight">
              Jira Work Queue
            </h2>
            <span className="vox-lozenge-brand rounded-full px-2 py-0.5 font-mono text-[11px] font-bold">
              {viewMode === 'list' ? listBaseTickets.length : tickets.length}
            </span>
          </div>
          <p className="vox-text-muted mt-0.5 text-xs">
            {viewMode === 'github_grid'
              ? 'Open, in progress & completed Jira activity (last 12 weeks)'
              : viewMode === 'focus'
                ? 'Single-ticket War Room with live auto-logging stopwatch'
                : viewMode === 'kanban'
                  ? 'Voice-controlled 3-column To Do, In Progress & Done board'
                  : viewMode === 'blocker_map'
                    ? 'Live dependency & bottleneck graph across Jira links'
                    : viewMode === 'analytics'
                      ? 'Executive shift completion rate, priority mix & team workload pulse'
                      : viewMode === 'code_red'
                        ? 'Emergency triage filter — Highest/Critical & safety incidents only'
                        : scopeLabel === 'filtered'
                          ? 'Showing filtered Voice-to-JQL results'
                          : scopeLabel === 'assigned'
                            ? 'Open work items assigned to you'
                            : 'Active open work items in your Jira project'}
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="vox-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Scrollable 7-Mode Dynamic View Switcher Bar */}
      <div className="vox-divider vox-hide-scrollbar flex items-center gap-1 overflow-x-auto border-b px-4 py-2 sm:px-5">
        <div
          role="group"
          aria-label="Workspace view mode"
          className="vox-subtle-box inline-flex shrink-0 items-center gap-0.5 rounded-lg p-0.5 text-[11px]"
        >
          <button
            type="button"
            onClick={() => onChangeViewMode('list')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'list' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            <span>List</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('github_grid')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'github_grid' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('kanban')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'kanban' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span>Kanban</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('focus')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'focus' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <Crosshair className="h-3.5 w-3.5" />
            <span>Focus</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('blocker_map')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'blocker_map' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>Blockers</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('analytics')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'analytics' ? 'vox-btn-primary' : 'vox-text-secondary'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Analytics</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeViewMode('code_red')}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
              viewMode === 'code_red' ? 'vox-lozenge-danger font-bold' : 'vox-text-secondary'
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>Code Red</span>
          </button>
        </div>
      </div>

      {/* Active Voice-to-JQL Filter Bar */}
      {activeJql && (
        <div className="vox-divider vox-lozenge-brand flex flex-wrap items-center justify-between gap-2 border-b border-x-0 border-t-0 px-4 py-2.5 text-xs sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Filter className="h-3.5 w-3.5 shrink-0" />
            <span className="shrink-0 text-[10px] font-bold tracking-wider uppercase">
              Active JQL
            </span>
            <code className="vox-panel vox-text truncate rounded px-2 py-0.5 font-mono text-[11px]">
              {activeJql}
            </code>
          </div>
          <button
            type="button"
            onClick={onResetFilter}
            className="vox-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition"
          >
            <X className="h-3 w-3" />
            Clear Filter
          </button>
        </div>
      )}

      {/* View Body: Dynamic 7-Mode Renderer */}
      {viewMode === 'github_grid' ? (
        <GitHubGridView
          tickets={tickets}
          loading={loading}
          activeFilter={gridFilter}
          highlightedIssueKey={highlightedIssueKey}
          highlightedBadges={highlightedBadges}
          updatingIssueKey={updatingIssueKey}
          onChangeFilter={onChangeGridFilter}
          onSelectForComment={onSelectForComment}
          onQuickTransition={onQuickTransition}
        />
      ) : viewMode === 'focus' ? (
        <FocusModeView
          tickets={tickets}
          focusIssueKey={focusIssueKey}
          elapsedSeconds={focusElapsedSeconds}
          timerRunning={focusTimerRunning}
          updating={Boolean(updatingIssueKey)}
          onSelectFocusIssueKey={onSelectFocusIssueKey}
          onToggleTimer={onToggleFocusTimer}
          onAddFiveMinutes={onAddFocusFiveMinutes}
          onCompleteAndLog={onCompleteFocusTicket}
          onSelectForComment={onSelectForComment}
          onExitFocus={() => onChangeViewMode('list')}
        />
      ) : viewMode === 'kanban' ? (
        <KanbanBoardView
          tickets={tickets}
          loading={loading}
          highlightedIssueKey={highlightedIssueKey}
          highlightType={highlightType}
          updatingIssueKey={updatingIssueKey}
          onQuickTransition={onQuickTransition}
          onFocusTicket={(key) => {
            onSelectFocusIssueKey(key);
            onChangeViewMode('focus');
          }}
        />
      ) : viewMode === 'blocker_map' ? (
        <BlockerMapView
          tickets={tickets}
          loading={loading}
          onFocusTicket={(key) => {
            onSelectFocusIssueKey(key);
            onChangeViewMode('focus');
          }}
          onRunDemoCommand={onRunVoiceCommand}
        />
      ) : viewMode === 'analytics' ? (
        <ShiftAnalyticsView tickets={tickets} loading={loading} />
      ) : viewMode === 'code_red' ? (
        <CodeRedView
          tickets={tickets}
          loading={loading}
          updatingIssueKey={updatingIssueKey}
          onExitCodeRed={() => onChangeViewMode('list')}
          onFocusTicket={(key) => {
            onSelectFocusIssueKey(key);
            onChangeViewMode('focus');
          }}
          onSelectForComment={onSelectForComment}
          onQuickTransition={onQuickTransition}
        />
      ) : (
        <>
          {/* Filter Tabs (Horizontally scrollable on narrow mobile screens) */}
          <div className="vox-divider vox-hide-scrollbar flex items-center gap-1.5 overflow-x-auto border-b px-4 py-2.5 text-xs sm:px-5">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`shrink-0 cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${
            filter === 'all' ? 'vox-btn-brand-soft' : 'vox-btn-subtle'
          }`}
        >
          All ({listBaseTickets.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('high')}
          className={`shrink-0 cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${
            filter === 'high' ? 'vox-lozenge-danger' : 'vox-btn-subtle'
          }`}
        >
          High Priority ({highCount})
        </button>
        <button
          type="button"
          onClick={() => setFilter('overdue')}
          className={`shrink-0 cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${
            filter === 'overdue' ? 'vox-lozenge-danger' : 'vox-btn-subtle'
          }`}
        >
          Overdue ({overdueCount})
        </button>
        <button
          type="button"
          onClick={() => setFilter('active')}
          className={`shrink-0 cursor-pointer rounded-md px-3 py-1.5 font-semibold transition ${
            filter === 'active' ? 'vox-btn-brand-soft' : 'vox-btn-subtle'
          }`}
        >
          In Progress ({activeCount})
        </button>
      </div>

      {/* Ticket Cards List */}
      <div className="flex-1 space-y-2.5 p-3.5 sm:p-4">
        {loading && tickets.length === 0 ? (
          <div className="space-y-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="vox-subtle-box h-28 animate-pulse rounded-lg"
              />
            ))}
          </div>
        ) : filteredTickets.length === 0 ? (
          <div className="vox-subtle-box flex flex-col items-center justify-center rounded-lg border-dashed px-6 py-12 text-center">
            <Sparkles className="vox-text-muted h-7 w-7" />
            <p className="vox-text mt-3 text-sm font-semibold">
              No matching Jira work items
            </p>
            <p className="vox-text-muted mt-1 max-w-xs text-xs">
              {activeJql
                ? 'Select Clear Filter above or issue a new Voice-to-JQL query.'
                : 'Tap Talk and report an issue to create a Jira work item hands-free.'}
            </p>
          </div>
        ) : (
          filteredTickets.map((ticket) => {
            const isHighlighted =
              Boolean(highlightedIssueKey) && ticket.key === highlightedIssueKey;
            const livePills = isHighlighted
              ? highlightedBadges.length > 0
                ? highlightedBadges
                : fallbackBannerText(highlightType)
                  ? [fallbackBannerText(highlightType)]
                  : []
              : [];
            const showWorklogPrompt = worklogPromptIssueKey === ticket.key;
            const isUpdating = updatingIssueKey === ticket.key;
            const isDone = ticket.statusCategory === 'done';
            const visibleLabels = (ticket.labels || []).slice(0, 3);
            const extraLabelsCount = Math.max(0, (ticket.labels || []).length - 3);
            const visibleLinks = (ticket.issueLinks || []).slice(0, 3);

            return (
              <article
                key={ticket.key}
                className={`vox-card-enter rounded-lg p-3.5 sm:p-4 ${
                  isHighlighted ? 'vox-ticket-card-highlighted' : 'vox-ticket-card'
                }`}
              >
                {/* Live Confirmation & Auto-Triage Pills */}
                {livePills.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                    {livePills.map((pill) => {
                      const isSafetyAutoTriage = pill.includes('AUTO-TRIAGED');
                      const isClicksSaved = pill.includes('CLICKS SAVED');
                      const isPhotoAttached = pill.includes('PHOTO ATTACHED');

                      return (
                        <span
                          key={pill}
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase ${
                            isSafetyAutoTriage
                              ? 'vox-lozenge-danger animate-pulse'
                              : isClicksSaved || isPhotoAttached
                                ? 'vox-lozenge-success'
                                : 'vox-lozenge-brand'
                          }`}
                        >
                          {isSafetyAutoTriage ? (
                            <ShieldAlert className="h-3 w-3" />
                          ) : isPhotoAttached ? (
                            <Camera className="h-3 w-3" />
                          ) : isClicksSaved ? (
                            <Zap className="h-2.5 w-2.5" />
                          ) : (
                            <Sparkles className="h-2.5 w-2.5" />
                          )}
                          {pill}
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Top Metadata Row: Key + Issue Type + Priority + Status Lozenge */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="vox-lozenge-brand rounded px-2 py-0.5 font-mono text-xs font-bold">
                      {ticket.key}
                    </span>
                    <span className="vox-lozenge-purple inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold">
                      <Layers className="h-3 w-3" />
                      {ticket.issueType}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${priorityLozengeClass(
                        ticket.priority
                      )}`}
                    >
                      {/highest|high|urgent|crit/i.test(ticket.priority) && (
                        <AlertTriangle className="h-3 w-3" />
                      )}
                      {ticket.priority}
                    </span>
                  </div>

                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase ${statusLozengeClass(
                      ticket.statusCategory,
                      ticket.status
                    )}`}
                  >
                    {ticket.status}
                  </span>
                </div>

                {/* Summary */}
                <h3 className="vox-text mt-2 text-sm font-semibold leading-snug">
                  {ticket.summary}
                </h3>

                {/* Description Preview */}
                {ticket.description && (
                  <p className="vox-text-secondary mt-1 line-clamp-2 text-xs leading-relaxed">
                    {ticket.description}
                  </p>
                )}

                {/* 1-Tap Quick-Worklog Prompt Bar */}
                {showWorklogPrompt && (
                  <div className="vox-lozenge-warning mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Timer className="h-3.5 w-3.5" />
                      <span>Log time spent on {ticket.key}?</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {['15m', '30m', '1h'].map((dur) => (
                        <button
                          key={dur}
                          type="button"
                          disabled={isUpdating}
                          onClick={() => onQuickLogWork(ticket.key, dur)}
                          className="vox-lozenge-success cursor-pointer rounded px-2 py-0.5 font-mono text-[11px] font-bold transition hover:opacity-90 disabled:opacity-40"
                        >
                          +{dur}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={onDismissWorklogPrompt}
                        aria-label="Dismiss worklog prompt"
                        className="cursor-pointer rounded p-0.5 transition hover:opacity-75"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* 12-Field Enterprise Badges: Due Date, Logged Time, Attachments, Labels, Linked Issues */}
                {(ticket.dueDate ||
                  ticket.timeSpent ||
                  (ticket.attachmentCount ?? 0) > 0 ||
                  visibleLabels.length > 0 ||
                  visibleLinks.length > 0) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {ticket.dueDate && (
                      <span
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                          ticket.isOverdue ? 'vox-lozenge-danger' : 'vox-lozenge-neutral'
                        }`}
                      >
                        <Calendar className="h-3 w-3" />
                        {ticket.isOverdue ? `Overdue ${ticket.dueDate}` : `Due ${ticket.dueDate}`}
                      </span>
                    )}

                    {ticket.timeSpent && (
                      <span className="vox-lozenge-success inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono font-semibold">
                        <Timer className="h-3 w-3" />
                        {ticket.timeSpent}
                      </span>
                    )}

                    {(ticket.attachmentCount ?? 0) > 0 && (
                      <span className="vox-lozenge-brand inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium">
                        <Paperclip className="h-3 w-3" />
                        {ticket.attachmentCount}{' '}
                        {ticket.attachmentCount === 1 ? 'attachment' : 'attachments'}
                      </span>
                    )}

                    {visibleLabels.map((label) => (
                      <span
                        key={label}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium ${
                          label === 'safety-critical' ? 'vox-lozenge-danger' : 'vox-lozenge-neutral'
                        }`}
                      >
                        <Tag className="h-2.5 w-2.5" />
                        {label}
                      </span>
                    ))}
                    {extraLabelsCount > 0 && (
                      <span className="vox-lozenge-neutral rounded px-1.5 py-0.5 text-[10px] font-semibold">
                        +{extraLabelsCount}
                      </span>
                    )}

                    {visibleLinks.map((lnk, idx) => (
                      <span
                        key={`${lnk.key}-${lnk.relation}-${idx}`}
                        title={lnk.summary || `${lnk.relation} ${lnk.key}`}
                        className="vox-lozenge-purple inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium"
                      >
                        <Link2 className="h-3 w-3" />
                        <span>
                          {lnk.relation} <strong className="font-mono">{lnk.key}</strong>
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {/* Footer: People, Timestamp, & Touch-Friendly Quick Actions */}
                <div className="vox-divider mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px]">
                  <div className="vox-text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="vox-text-secondary inline-flex items-center gap-1 font-medium" title="Assignee">
                      <User className="h-3 w-3" />
                      {ticket.assignee}
                    </span>
                    {ticket.reporter && ticket.reporter !== ticket.assignee && (
                      <span className="inline-flex items-center gap-1" title="Reporter">
                        <UserCheck className="h-3 w-3" />
                        {ticket.reporter}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatRelativeTime(ticket.updated)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectForComment(ticket)}
                      disabled={isUpdating}
                      className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-40"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                      Note
                    </button>

                    {!isDone && ticket.statusCategory !== 'indeterminate' && (
                      <button
                        type="button"
                        onClick={() => onQuickTransition(ticket.key, 'In Progress')}
                        disabled={isUpdating}
                        className="vox-btn-brand-soft inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-40"
                      >
                        <PlayCircle className="h-3 w-3" />
                        Start
                      </button>
                    )}

                    {!isDone && (
                      <button
                        type="button"
                        onClick={() => onQuickTransition(ticket.key, 'Done')}
                        disabled={isUpdating}
                        className="vox-lozenge-success inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Done
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
        </>
      )}
    </section>
  );
}
