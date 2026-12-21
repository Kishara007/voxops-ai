import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleDot,
  Crosshair,
  Paperclip,
  PlayCircle,
  Sparkles,
  Timer,
  UserCheck,
} from 'lucide-react';
import type { HighlightType, JiraTicket } from '../types';

interface KanbanBoardViewProps {
  tickets: JiraTicket[];
  loading: boolean;
  highlightedIssueKey: string;
  highlightType: HighlightType;
  updatingIssueKey: string;
  onQuickTransition: (issueKey: string, targetStatus: string) => void;
  onFocusTicket: (issueKey: string) => void;
}

type KanbanColumnId = 'todo' | 'in_progress' | 'done';

function classifyKanbanColumn(ticket: JiraTicket): KanbanColumnId {
  const cat = (ticket.statusCategory || '').toLowerCase();
  const name = (ticket.status || '').toLowerCase();
  if (cat === 'done' || name.includes('done') || name.includes('closed') || name.includes('resolved')) {
    return 'done';
  }
  if (cat === 'indeterminate' || name.includes('progress')) {
    return 'in_progress';
  }
  return 'todo';
}

function getCardAccentClass(ticket: JiraTicket, col: KanbanColumnId): string {
  if (col === 'done') {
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

export function KanbanBoardView({
  tickets,
  loading,
  highlightedIssueKey,
  highlightType,
  updatingIssueKey,
  onQuickTransition,
  onFocusTicket,
}: KanbanBoardViewProps) {
  const columns = useMemo(() => {
    const grouped: Record<KanbanColumnId, JiraTicket[]> = {
      todo: [],
      in_progress: [],
      done: [],
    };
    for (const ticket of tickets) {
      grouped[classifyKanbanColumn(ticket)].push(ticket);
    }
    return [
      {
        id: 'todo' as const,
        title: 'To Do',
        badgeClass: 'vox-lozenge-neutral',
        items: grouped.todo,
      },
      {
        id: 'in_progress' as const,
        title: 'In Progress',
        badgeClass: 'vox-lozenge-brand',
        items: grouped.in_progress,
      },
      {
        id: 'done' as const,
        title: 'Done',
        badgeClass: 'vox-lozenge-success',
        items: grouped.done,
      },
    ];
  }, [tickets]);

  return (
    <div className="vox-card-enter flex flex-1 flex-col p-3.5 sm:p-4">
      {loading && tickets.length === 0 ? (
        <div className="vox-kanban-board">
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="vox-subtle-box h-64 animate-pulse rounded-xl p-3" />
          ))}
        </div>
      ) : (
        <div className="vox-kanban-board flex-1">
          {columns.map((col) => (
            <div
              key={col.id}
              className="vox-subtle-box flex flex-col rounded-xl p-2.5"
            >
              {/* Column Header */}
              <div className="vox-divider mb-2.5 flex items-center justify-between border-b pb-2 px-1">
                <div className="flex items-center gap-1.5">
                  {col.id === 'todo' ? (
                    <CircleDot className="vox-text-muted h-3.5 w-3.5" />
                  ) : col.id === 'in_progress' ? (
                    <PlayCircle className="h-3.5 w-3.5 text-[#0C66E4]" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#216E4E]" />
                  )}
                  <h3 className="vox-text text-xs font-bold tracking-wider uppercase">
                    {col.title}
                  </h3>
                </div>
                <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${col.badgeClass}`}>
                  {col.items.length}
                </span>
              </div>

              {/* Column Cards */}
              <div className="flex-1 space-y-2">
                {col.items.length === 0 ? (
                  <div className="vox-text-muted rounded-lg border border-dashed border-current/20 px-3 py-6 text-center text-[11px]">
                    No tickets in {col.title}
                  </div>
                ) : (
                  col.items.map((ticket) => {
                    const isMovedByVoice =
                      ticket.key === highlightedIssueKey && highlightType === 'status';
                    const isCreatedByVoice =
                      ticket.key === highlightedIssueKey && highlightType === 'created';
                    const isUpdatedByVoice =
                      ticket.key === highlightedIssueKey && highlightType === 'commented';
                    const hasVoiceHighlight = isMovedByVoice || isCreatedByVoice || isUpdatedByVoice;
                    const isUpdating = updatingIssueKey === ticket.key;

                    return (
                      <article
                        key={ticket.key}
                        className={`vox-bento-card vox-card-enter rounded-lg p-3 ${getCardAccentClass(
                          ticket,
                          col.id
                        )} ${hasVoiceHighlight ? 'vox-kanban-moved' : ''}`}
                      >
                        {hasVoiceHighlight && (
                          <div className="mb-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-extrabold tracking-wider uppercase ${
                                isCreatedByVoice ? 'vox-lozenge-success' : 'vox-lozenge-brand'
                              }`}
                            >
                              <Sparkles className="h-2.5 w-2.5" />
                              {isCreatedByVoice
                                ? 'NEW TICKET'
                                : isMovedByVoice
                                  ? 'MOVED BY VOICE'
                                  : 'UPDATED'}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-1.5">
                          <span className="vox-lozenge-brand rounded px-1.5 py-0.5 font-mono text-[10px] font-bold">
                            {ticket.key}
                          </span>
                          <span
                            className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${priorityLozengeClass(
                              ticket.priority
                            )}`}
                          >
                            {/highest|high|urgent|crit/i.test(ticket.priority) && (
                              <AlertTriangle className="h-2.5 w-2.5" />
                            )}
                            {ticket.priority}
                          </span>
                        </div>

                        <h4 className="vox-text mt-2 line-clamp-2 text-xs font-semibold leading-snug">
                          {ticket.summary}
                        </h4>

                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="vox-text-muted inline-flex items-center gap-1 truncate">
                            <UserCheck className="h-3 w-3 shrink-0" />
                            <span className="max-w-[115px] truncate">{ticket.assignee}</span>
                          </span>
                          {ticket.timeSpent && (
                            <span className="vox-lozenge-success inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono font-semibold">
                              <Timer className="h-2.5 w-2.5" />
                              {ticket.timeSpent}
                            </span>
                          )}
                          {(ticket.attachmentCount ?? 0) > 0 && (
                            <span className="vox-lozenge-brand inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-medium">
                              <Paperclip className="h-2.5 w-2.5" />
                              {ticket.attachmentCount}
                            </span>
                          )}
                        </div>

                        {/* 1-Click Forward / Back Transitions + Focus Trigger */}
                        <div className="vox-divider mt-2.5 flex items-center justify-between gap-1 border-t pt-2">
                          <button
                            type="button"
                            onClick={() => onFocusTicket(ticket.key)}
                            title={`Open ${ticket.key} in Focus War Room`}
                            className="vox-btn-subtle inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-[10px] font-semibold transition"
                          >
                            <Crosshair className="h-3 w-3" />
                            Focus
                          </button>

                          <div className="flex items-center gap-1">
                            {col.id === 'in_progress' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onQuickTransition(ticket.key, 'To Do')}
                                title="Move back to To Do"
                                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                              >
                                <ArrowLeft className="h-2.5 w-2.5" />
                                To Do
                              </button>
                            )}

                            {col.id === 'todo' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onQuickTransition(ticket.key, 'In Progress')}
                                title="Start work (In Progress)"
                                className="vox-btn-brand-soft inline-flex cursor-pointer items-center gap-0.5 rounded px-2 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                              >
                                Start
                                <ArrowRight className="h-2.5 w-2.5" />
                              </button>
                            )}

                            {col.id === 'in_progress' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onQuickTransition(ticket.key, 'Done')}
                                title="Mark Done"
                                className="vox-lozenge-success inline-flex cursor-pointer items-center gap-0.5 rounded px-2 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                              >
                                Done
                                <ArrowRight className="h-2.5 w-2.5" />
                              </button>
                            )}

                            {col.id === 'done' && (
                              <button
                                type="button"
                                disabled={isUpdating}
                                onClick={() => onQuickTransition(ticket.key, 'In Progress')}
                                title="Reopen to In Progress"
                                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-1 text-[10px] font-semibold transition disabled:opacity-40"
                              >
                                <ArrowLeft className="h-2.5 w-2.5" />
                                Reopen
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
