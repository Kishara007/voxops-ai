import { useMemo } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Crosshair,
  MessageSquarePlus,
  PlayCircle,
  ShieldAlert,
  ShieldCheck,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';
import type { JiraTicket } from '../types';

interface CodeRedViewProps {
  tickets: JiraTicket[];
  loading: boolean;
  updatingIssueKey: string;
  onExitCodeRed: () => void;
  onFocusTicket: (issueKey: string) => void;
  onSelectForComment: (ticket: JiraTicket) => void;
  onQuickTransition: (issueKey: string, targetStatus: string) => void;
}

function isEmergencyTicket(ticket: JiraTicket): boolean {
  const cat = (ticket.statusCategory || '').toLowerCase();
  const statusName = (ticket.status || '').toLowerCase();
  if (cat === 'done' || statusName.includes('done') || statusName.includes('closed') || statusName.includes('resolved')) {
    return false;
  }

  const p = (ticket.priority || '').toLowerCase();
  if (p.includes('highest') || p.includes('crit') || p.includes('blocker') || p.includes('emergency')) {
    return true;
  }

  const labels = (ticket.labels || []).map((l) => l.toLowerCase());
  return labels.some((l) =>
    ['safety-critical', 'safety-hazard', 'emergency', 'code-red'].includes(l)
  );
}

export function CodeRedView({
  tickets,
  loading,
  updatingIssueKey,
  onExitCodeRed,
  onFocusTicket,
  onSelectForComment,
  onQuickTransition,
}: CodeRedViewProps) {
  const emergencyTickets = useMemo(() => tickets.filter(isEmergencyTicket), [tickets]);

  return (
    <div className="vox-card-enter flex flex-1 flex-col gap-4 p-4 sm:p-5">
      {/* Top Emergency Status Banner */}
      <div className="vox-code-red-banner flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3.5">
        <div className="flex items-start gap-2.5 sm:items-center">
          <ShieldAlert className="h-5 w-5 shrink-0 animate-pulse text-[#F87168]" />
          <div>
            <p className="text-xs font-extrabold tracking-widest uppercase">
              CODE RED ACTIVE — EMERGENCY TRIAGE
            </p>
            <p className="mt-0.5 text-[11px] opacity-90">
              Showing Highest / Critical &amp; safety-critical incidents only · Say &ldquo;Exit Code Red&rdquo; to return
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onExitCodeRed}
          className="vox-btn-secondary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition"
        >
          <X className="h-3.5 w-3.5" />
          Exit Code Red
        </button>
      </div>

      {/* Emergency Queue OR All Clear Card */}
      {loading && tickets.length === 0 ? (
        <div className="vox-subtle-box h-48 animate-pulse rounded-xl" />
      ) : emergencyTickets.length === 0 ? (
        <div className="vox-lozenge-success flex flex-col items-center justify-center rounded-xl px-6 py-12 text-center">
          <ShieldCheck className="h-10 w-10" />
          <h3 className="mt-3 text-base font-extrabold">
            All Clear — Zero Active Safety Emergencies
          </h3>
          <p className="mt-1 max-w-md text-xs opacity-90">
            No Highest/Critical or safety-critical incidents are currently open in this Jira workspace.
          </p>
          <button
            type="button"
            onClick={onExitCodeRed}
            className="vox-btn-secondary mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition"
          >
            Return to Standard Queue
          </button>
        </div>
      ) : (
        <div className="flex-1 space-y-3">
          {emergencyTickets.map((ticket) => {
            const isUpdating = updatingIssueKey === ticket.key;
            const isInProgress =
              ticket.statusCategory === 'indeterminate' || /progress/i.test(ticket.status);

            return (
              <article key={ticket.key} className="vox-code-red-card rounded-xl p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="vox-lozenge-danger inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-mono text-sm font-extrabold">
                      <AlertTriangle className="h-4 w-4" />
                      {ticket.key}
                    </span>
                    <span className="vox-lozenge-danger rounded-md px-2.5 py-1 text-xs font-extrabold uppercase tracking-wider">
                      {ticket.priority}
                    </span>
                  </div>

                  <span className="vox-lozenge-warning rounded-md px-2.5 py-1 text-[11px] font-extrabold uppercase tracking-wider">
                    {ticket.status}
                  </span>
                </div>

                <h3 className="vox-text mt-3 text-base font-extrabold leading-snug sm:text-lg">
                  {ticket.summary}
                </h3>

                {ticket.description && (
                  <p className="vox-text-secondary mt-1.5 line-clamp-3 text-xs leading-relaxed sm:text-sm">
                    {ticket.description}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <span className="vox-subtle-box vox-text-secondary inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-semibold">
                    <UserCheck className="h-3.5 w-3.5" />
                    {ticket.assignee}
                  </span>
                  {ticket.dueDate && (
                    <span className="vox-lozenge-danger inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold">
                      <Calendar className="h-3 w-3" />
                      {ticket.isOverdue ? `Overdue ${ticket.dueDate}` : `Due ${ticket.dueDate}`}
                    </span>
                  )}
                  {(ticket.labels || []).map((lbl) => (
                    <span
                      key={lbl}
                      className="vox-lozenge-danger inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold"
                    >
                      <Tag className="h-2.5 w-2.5" />
                      {lbl}
                    </span>
                  ))}
                </div>

                {/* High-Visibility Triage Action Bar */}
                <div className="vox-divider mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                  <button
                    type="button"
                    onClick={() => onFocusTicket(ticket.key)}
                    className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition"
                  >
                    <Crosshair className="h-3.5 w-3.5" />
                    War Room
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectForComment(ticket)}
                    className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    Add Note
                  </button>
                  {!isInProgress && (
                    <button
                      type="button"
                      disabled={isUpdating}
                      onClick={() => onQuickTransition(ticket.key, 'In Progress')}
                      className="vox-btn-primary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition disabled:opacity-40"
                    >
                      <PlayCircle className="h-3.5 w-3.5" />
                      Dispatch Now
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isUpdating}
                    onClick={() => onQuickTransition(ticket.key, 'Done')}
                    className="vox-lozenge-success inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Resolve
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
