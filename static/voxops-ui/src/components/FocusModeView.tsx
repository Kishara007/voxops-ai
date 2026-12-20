import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Crosshair,
  Layers,
  Link2,
  MessageSquarePlus,
  Paperclip,
  Pause,
  Play,
  Plus,
  Tag,
  Timer,
  UserCheck,
} from 'lucide-react';
import { JiraDropdown } from './JiraDropdown';
import type { DropdownOption } from './JiraDropdown';
import type { JiraTicket } from '../types';

interface FocusModeViewProps {
  tickets: JiraTicket[];
  focusIssueKey: string;
  elapsedSeconds: number;
  timerRunning: boolean;
  updating: boolean;
  onSelectFocusIssueKey: (key: string) => void;
  onToggleTimer: () => void;
  onAddFiveMinutes: () => void;
  onCompleteAndLog: (issueKey: string, durationStr: string) => void;
  onSelectForComment: (ticket: JiraTicket) => void;
  onExitFocus: () => void;
}

function formatStopwatch(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function parseDescriptionBullets(rawDescription: string): string[] {
  const clean = (rawDescription || '').trim();
  if (!clean) {
    return [];
  }
  const byLines = clean
    .split(/\r?\n|(?=\b(?:Location|Symptom|Urgency|Asset|Impact|Immediate Action):)/i)
    .map((segment) => segment.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);
  return byLines.length > 0 ? byLines : [clean];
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

export function FocusModeView({
  tickets,
  focusIssueKey,
  elapsedSeconds,
  timerRunning,
  updating,
  onSelectFocusIssueKey,
  onToggleTimer,
  onAddFiveMinutes,
  onCompleteAndLog,
  onSelectForComment,
  onExitFocus,
}: FocusModeViewProps) {
  const activeTicket = useMemo(
    () => tickets.find((t) => t.key === focusIssueKey) || tickets[0] || null,
    [focusIssueKey, tickets]
  );

  const ticketOptions = useMemo<DropdownOption[]>(
    () =>
      tickets.map((t) => ({
        value: t.key,
        label: t.summary,
        badge: t.key,
        subtitle: `${t.status} · ${t.priority}`,
      })),
    [tickets]
  );

  const descriptionBullets = useMemo(
    () => parseDescriptionBullets(activeTicket?.description || ''),
    [activeTicket?.description]
  );

  const roundedMinutes = Math.max(1, Math.ceil(elapsedSeconds / 60));
  const logDurationLabel = `${roundedMinutes}m`;

  return (
    <div className="vox-card-enter flex flex-1 flex-col p-4 sm:p-5">
      {/* War Room Header Bar */}
      <div className="vox-divider flex flex-wrap items-center justify-between gap-2.5 border-b pb-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="vox-lozenge-brand inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold tracking-wider uppercase">
            <Crosshair className="h-3.5 w-3.5" />
            Focus War Room
          </span>

          {ticketOptions.length > 0 && (
            <JiraDropdown
              ariaLabel="Switch active Focus Mode ticket"
              value={activeTicket?.key || ''}
              options={ticketOptions}
              searchable={ticketOptions.length > 5}
              searchPlaceholder="Switch ticket..."
              compact
              triggerMaxWidthClass="max-w-[180px] sm:max-w-[260px]"
              menuWidthClass="w-80"
              onChange={(nextKey) => onSelectFocusIssueKey(nextKey)}
            />
          )}
        </div>

        <button
          type="button"
          onClick={onExitFocus}
          className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Exit Focus
        </button>
      </div>

      {!activeTicket ? (
        <div className="vox-subtle-box mt-4 flex flex-col items-center justify-center rounded-xl border-dashed px-6 py-12 text-center">
          <Crosshair className="vox-text-muted h-8 w-8" />
          <p className="vox-text mt-3 text-base font-bold">No active Jira ticket selected</p>
          <p className="vox-text-muted mt-1 text-xs">
            Create a ticket by voice or refresh your work queue to launch Focus War Room.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-1 flex-col gap-4">
          {/* Live Digital Auto-Timer & Complete Bar */}
          <div className="vox-subtle-box flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="vox-btn-brand-soft flex h-12 w-12 shrink-0 items-center justify-center rounded-xl">
                <Timer className={`h-6 w-6 ${timerRunning ? 'animate-pulse' : ''}`} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="vox-text-muted text-[10px] font-bold tracking-wider uppercase">
                    Live Shift Timer
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                      timerRunning ? 'vox-lozenge-success' : 'vox-lozenge-warning'
                    }`}
                  >
                    {timerRunning ? 'Running' : 'Paused'}
                  </span>
                </div>
                <p className="vox-text vox-stopwatch-display mt-0.5 font-mono text-3xl font-extrabold sm:text-4xl">
                  {formatStopwatch(elapsedSeconds)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onToggleTimer}
                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition"
              >
                {timerRunning ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    Resume
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onAddFiveMinutes}
                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded-lg px-3 py-2 font-mono text-xs font-bold transition"
              >
                <Plus className="h-3.5 w-3.5" />
                5m
              </button>

              <button
                type="button"
                disabled={updating}
                onClick={() => onCompleteAndLog(activeTicket.key, logDurationLabel)}
                className="vox-btn-primary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold shadow-sm transition disabled:opacity-45"
              >
                <CheckCircle2 className="h-4 w-4" />
                Complete &amp; Log {logDurationLabel}
              </button>
            </div>
          </div>

          <p className="vox-text-muted -mt-2 text-xs">
            Hands-free tip: Just say <span className="vox-text font-semibold">&ldquo;I&apos;m done&rdquo;</span> or{' '}
            <span className="vox-text font-semibold">&ldquo;Finish this ticket&rdquo;</span> to auto-log{' '}
            <span className="font-mono font-bold">{logDurationLabel}</span> and transition{' '}
            <span className="font-mono font-bold">{activeTicket.key}</span> to Done.
          </p>

          {/* Arm's-Length High-Legibility Ticket War Room Card */}
          <article className="vox-panel-elevated rounded-xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="vox-lozenge-brand rounded-md px-3 py-1 font-mono text-base font-extrabold">
                  {activeTicket.key}
                </span>
                <span className="vox-lozenge-purple inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold">
                  <Layers className="h-3.5 w-3.5" />
                  {activeTicket.issueType}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-bold ${priorityLozengeClass(
                    activeTicket.priority
                  )}`}
                >
                  {/highest|high|urgent|crit/i.test(activeTicket.priority) && (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  )}
                  {activeTicket.priority}
                </span>
              </div>

              <span
                className={`rounded-md px-3 py-1 text-xs font-extrabold tracking-wider uppercase ${statusLozengeClass(
                  activeTicket.statusCategory,
                  activeTicket.status
                )}`}
              >
                {activeTicket.status}
              </span>
            </div>

            <h3 className="vox-text mt-4 text-xl font-extrabold leading-snug sm:text-2xl">
              {activeTicket.summary}
            </h3>

            {/* Structured Description Bullets */}
            {descriptionBullets.length > 0 && (
              <div className="vox-subtle-box mt-4 rounded-xl p-4">
                <p className="vox-text-muted text-[11px] font-bold tracking-wider uppercase">
                  Field Details &amp; Diagnostics
                </p>
                <ul className="vox-text-secondary mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">
                  {descriptionBullets.map((line, idx) => (
                    <li key={`${idx}-${line.slice(0, 16)}`}>{line}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 12-Field Metadata Strip */}
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              <span className="vox-subtle-box vox-text-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold">
                <UserCheck className="h-3.5 w-3.5" />
                {activeTicket.assignee}
              </span>

              {activeTicket.dueDate && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold ${
                    activeTicket.isOverdue ? 'vox-lozenge-danger' : 'vox-lozenge-neutral'
                  }`}
                >
                  <Calendar className="h-3.5 w-3.5" />
                  {activeTicket.isOverdue
                    ? `Overdue ${activeTicket.dueDate}`
                    : `Due ${activeTicket.dueDate}`}
                </span>
              )}

              {activeTicket.timeSpent && (
                <span className="vox-lozenge-success inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono font-bold">
                  <Timer className="h-3.5 w-3.5" />
                  Logged: {activeTicket.timeSpent}
                </span>
              )}

              {(activeTicket.attachmentCount ?? 0) > 0 && (
                <span className="vox-lozenge-brand inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold">
                  <Paperclip className="h-3.5 w-3.5" />
                  {activeTicket.attachmentCount}{' '}
                  {activeTicket.attachmentCount === 1 ? 'attachment' : 'attachments'}
                </span>
              )}

              {(activeTicket.labels || []).map((lbl) => (
                <span
                  key={lbl}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold ${
                    lbl === 'safety-critical' ? 'vox-lozenge-danger' : 'vox-lozenge-neutral'
                  }`}
                >
                  <Tag className="h-3 w-3" />
                  {lbl}
                </span>
              ))}
            </div>

            {/* Linked Issues Section */}
            {activeTicket.issueLinks && activeTicket.issueLinks.length > 0 && (
              <div className="vox-divider mt-4 border-t pt-3.5">
                <p className="vox-text-muted mb-2 text-[11px] font-bold tracking-wider uppercase">
                  Linked Dependencies
                </p>
                <div className="flex flex-wrap gap-2">
                  {activeTicket.issueLinks.map((lnk, idx) => (
                    <span
                      key={`${lnk.key}-${lnk.relation}-${idx}`}
                      className="vox-lozenge-purple inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      <span>
                        {lnk.relation} <strong className="font-mono">{lnk.key}</strong>
                        {lnk.summary ? ` · ${lnk.summary}` : ''}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* War Room Footer Quick Actions */}
            <div className="vox-divider mt-5 flex flex-wrap items-center justify-end gap-2 border-t pt-3.5">
              <button
                type="button"
                onClick={() => onSelectForComment(activeTicket)}
                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                Add Field Note
              </button>
            </div>
          </article>
        </div>
      )}
    </div>
  );
}
