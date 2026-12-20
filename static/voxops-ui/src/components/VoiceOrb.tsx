import { Loader2, Mic, MicOff, Square, Volume2 } from 'lucide-react';
import type { VoiceState } from '../types';

interface VoiceOrbProps {
  voiceState: VoiceState;
  liveSessionActive: boolean;
  speechSupported: boolean;
  interimTranscript: string;
  voiceSourceLabel: string;
  activeSpeakerRole?: 'user_sim' | 'assistant' | null;
  spokenPreviewText?: string;
  onOrbPress: () => void;
  onStopSession: () => void;
}

/**
 * Centerpiece hands-free Voice Orb with Continuous Live Session UX:
 *   - Tap once ("Tap to Talk") to start a continuous hands-free conversation.
 *   - Automatically listens again after every spoken Jira confirmation.
 *   - Tap again ("Stop Talk") anytime to cleanly end the voice session.
 */
export function VoiceOrb({
  voiceState,
  liveSessionActive,
  speechSupported,
  interimTranscript,
  voiceSourceLabel,
  activeSpeakerRole = null,
  spokenPreviewText = '',
  onOrbPress,
  onStopSession,
}: VoiceOrbProps) {
  const isSimulatingUser = activeSpeakerRole === 'user_sim';
  const isListening = voiceState === 'listening';
  const isProcessing = voiceState === 'processing';
  const isSpeaking = voiceState === 'speaking';

  const orbSurfaceClasses = isListening
    ? 'from-[#1F845A] via-[#22A06B] to-[#0C66E4] shadow-[0_12px_32px_rgba(31,132,90,0.35)] ring-[#7EE2B8]/60'
    : isProcessing
      ? 'from-[#5E4DB2] via-[#1D7AFC] to-[#0C66E4] shadow-[0_12px_32px_rgba(94,77,178,0.32)] ring-[#B8ACF6]/60'
      : isSpeaking
        ? 'from-[#1D7AFC] via-[#0C66E4] to-[#5E4DB2] shadow-[0_12px_32px_rgba(12,102,228,0.35)] ring-[#85B8FF]/60'
        : liveSessionActive
          ? 'from-[#1F845A] via-[#0C66E4] to-[#0055CC] shadow-[0_12px_28px_rgba(12,102,228,0.3)] ring-[#7EE2B8]/60'
          : 'from-[#1D7AFC] via-[#0C66E4] to-[#0055CC] ring-[#85B8FF]/45 vox-orb-idle';

  const primaryLabel = isSimulatingUser
    ? 'Simulating Voice · Listening...'
    : !speechSupported
      ? 'Command Mode Ready'
      : isListening
        ? 'Listening — Continuous Talk Active'
        : isProcessing
          ? 'Syncing with Jira...'
          : isSpeaking
            ? 'Speaking — Tap to Stop'
            : liveSessionActive
              ? 'Live Session Active — Re-arming...'
              : 'Tap to Talk';

  const subLabel = isSimulatingUser
    ? interimTranscript || 'Speaking technician command aloud while syncing Jira in parallel...'
    : !speechSupported
      ? 'Voice capture is unavailable in this browser — use Speak & Run or quick commands below'
      : isListening
        ? interimTranscript || 'Keep speaking naturally — tap Stop Talk whenever you are finished'
        : isProcessing
          ? 'Applying updates to Jira and preparing spoken confirmation'
          : isSpeaking
            ? spokenPreviewText || `${voiceSourceLabel} · Ready when finished`
            : liveSessionActive
              ? 'Ready for your next voice command — tap Stop Talk to end'
              : 'Tap once for continuous hands-free Jira conversation, or use Speak & Run below';

  return (
    <div className="flex flex-col items-center justify-center py-3 sm:py-4">
      <div className="vox-orb-stage relative flex h-48 w-48 items-center justify-center sm:h-52 sm:w-52">
        {/* Subtle precision rings */}
        <div className="vox-divider pointer-events-none absolute inset-1 rounded-full border opacity-80" />
        <div className="vox-divider pointer-events-none absolute inset-4 rounded-full border border-dashed opacity-70" />

        {/* Acoustic ripple waves during listening or speaking */}
        {(isListening || isSpeaking) && (
          <>
            <span
              className={`pointer-events-none absolute h-32 w-32 rounded-full border-2 vox-ripple-1 sm:h-36 sm:w-36 ${
                isListening ? 'border-[#22A06B]/70' : 'border-[#1D7AFC]/70'
              }`}
            />
            <span
              className={`pointer-events-none absolute h-32 w-32 rounded-full border-2 vox-ripple-2 sm:h-36 sm:w-36 ${
                isListening ? 'border-[#0C66E4]/55' : 'border-[#5E4DB2]/55'
              }`}
            />
            <span
              className={`pointer-events-none absolute h-32 w-32 rounded-full border vox-ripple-3 sm:h-36 sm:w-36 ${
                isListening ? 'border-[#22A06B]/40' : 'border-[#1D7AFC]/40'
              }`}
            />
          </>
        )}

        {/* Orbital progress arc while syncing with Jira */}
        {isProcessing && (
          <div className="pointer-events-none absolute inset-3 rounded-full border-2 border-transparent border-t-[#0C66E4] border-r-[#6E5DC6] vox-orbit-spin" />
        )}

        {/* Main tactile Voice Orb button */}
        <button
          type="button"
          onClick={onOrbPress}
          disabled={!speechSupported && voiceState === 'idle' && !liveSessionActive && !isSimulatingUser}
          aria-label={liveSessionActive || isSimulatingUser || isSpeaking ? 'Stop Audio' : primaryLabel}
          className={`vox-orb-button group relative flex h-36 w-36 cursor-pointer flex-col items-center justify-center rounded-full bg-gradient-to-br p-4 text-white ring-2 transition-transform duration-200 hover:scale-[1.03] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${orbSurfaceClasses}`}
        >
          <span className="pointer-events-none absolute inset-2 rounded-full bg-gradient-to-b from-white/20 via-transparent to-transparent" />

          {isProcessing ? (
            <Loader2 className="relative h-10 w-10 animate-spin text-white sm:h-11 sm:w-11" />
          ) : isSpeaking || isSimulatingUser ? (
            <div className="relative flex h-10 items-center gap-1.5 sm:h-11" aria-hidden="true">
              <span className="h-7 w-1.5 rounded-full bg-white vox-eq-bar-1" />
              <span className="h-10 w-1.5 rounded-full bg-white vox-eq-bar-2" />
              <span className="h-8 w-1.5 rounded-full bg-white vox-eq-bar-3" />
              <span className="h-10 w-1.5 rounded-full bg-white vox-eq-bar-4" />
              <span className="h-6 w-1.5 rounded-full bg-white vox-eq-bar-5" />
            </div>
          ) : !speechSupported ? (
            <MicOff className="relative h-9 w-9 text-white/95 sm:h-10 sm:w-10" />
          ) : (
            <Mic className="relative h-10 w-10 text-white transition-transform duration-200 group-hover:scale-105 sm:h-11 sm:w-11" />
          )}

          <span className="relative mt-2 text-[10px] font-bold tracking-[0.16em] uppercase text-white/95">
            {liveSessionActive
              ? 'STOP TALK'
              : isSimulatingUser || isSpeaking
                ? 'STOP'
                : isProcessing
                  ? 'SYNC'
                  : 'TAP TO TALK'}
          </span>
        </button>
      </div>

      {/* Status Pill + Explicit Stop Talk Button while Session is Live */}
      <div className="mt-2 flex max-w-md flex-col items-center px-2 text-center">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <div
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${
              isListening
                ? 'vox-lozenge-success'
                : isProcessing
                  ? 'vox-lozenge-purple'
                  : isSpeaking
                    ? 'vox-lozenge-brand'
                    : liveSessionActive
                      ? 'vox-lozenge-success'
                      : 'vox-subtle-box vox-text'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isListening || liveSessionActive
                  ? 'animate-ping bg-[#22A06B]'
                  : isProcessing
                    ? 'animate-pulse bg-[#6E5DC6]'
                    : isSpeaking
                      ? 'animate-pulse bg-[#0C66E4]'
                      : 'bg-[#0C66E4]'
              }`}
            />
            <span>{primaryLabel}</span>
            {isSpeaking && <Volume2 className="h-3.5 w-3.5" />}
          </div>

          {(liveSessionActive || isSimulatingUser || isSpeaking) && (
            <button
              type="button"
              onClick={onStopSession}
              className="vox-lozenge-danger inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold transition hover:opacity-90"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              {liveSessionActive ? 'Stop Talk' : 'Stop'}
            </button>
          )}
        </div>

        {/* Role-Based Active Speaker Indicator Pill (You Simulated vs. VoxOps AI) */}
        {(isSimulatingUser || isSpeaking) && (
          <div className="mt-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                isSimulatingUser ? 'vox-lozenge-success' : 'vox-lozenge-brand'
              }`}
            >
              {isSimulatingUser ? '👷 You (Simulated)' : '🤖 VoxOps AI'}
            </span>
          </div>
        )}

        <p
          className={`mt-1.5 min-h-[2.25rem] text-xs leading-relaxed sm:text-[13px] ${
            (isListening || isSimulatingUser) && interimTranscript
              ? 'font-semibold vox-text'
              : isSpeaking && spokenPreviewText
                ? 'font-medium vox-text'
                : 'vox-text-muted'
          }`}
        >
          {(isListening || isSimulatingUser) && interimTranscript
            ? `"${interimTranscript}"`
            : subLabel}
        </p>
      </div>
    </div>
  );
}
