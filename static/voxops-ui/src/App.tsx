import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  ChefHat,
  ClipboardList,
  Cpu,
  Factory,
  Headphones,
  Loader2,
  Moon,
  Play,
  PlayCircle,
  Radio,
  RotateCcw,
  Send,
  Sparkles,
  Stethoscope,
  Sun,
  Volume2,
  VolumeX,
  Waves,
  X,
  Zap,
} from 'lucide-react';
import { VoiceOrb } from './components/VoiceOrb';
import { ImageUploadPanel } from './components/ImageUploadPanel';
import { TicketCardFeed } from './components/TicketCardFeed';
import { JiraDropdown } from './components/JiraDropdown';
import type { DropdownOption } from './components/JiraDropdown';
import {
  ensureLocalAiPreload,
  getLocalAiState,
  scheduleLocalAiPreload,
  speakWithPhonon,
  subscribeLocalAiState,
} from './lib/phononEngine';
import {
  createSpeechRecognizer,
  DEFAULT_SPEECH_RATE,
  describeSpeechError,
  GEMINI_VOICE_OPTIONS,
  getSortedEnglishVoices,
  getSpeechRecognitionCtor,
  playGeminiAudio,
  selectPreferredVoice,
  speakAsTechnician,
  speakNaturally,
  stopSpeaking,
  unlockAudioContext,
} from './lib/speech';
import type {
  BriefingStats,
  ConversationEntry,
  GeminiVoiceId,
  GitHubGridFilter,
  HighlightType,
  IndustryId,
  IndustryPreset,
  InitialStateResponse,
  JiraProject,
  JiraTicket,
  JiraUser,
  ListTicketsResponse,
  LocalAiState,
  ProcessVoiceResponse,
  QuickUpdateResponse,
  ShiftBriefingResponse,
  SpeechRecognitionLike,
  SynthesizeSpeechResponse,
  TicketScopeLabel,
  TicketViewMode,
  UploadTicketImageResponse,
  VoiceEngineMode,
  VoiceState,
} from './types';

type ThemeMode = 'light' | 'dark';

const THEME_STORAGE_KEY = 'voxops-ui-theme';

function loadSavedTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
  } catch {
    // Sandboxed iframe environments may restrict localStorage; default cleanly to light mode.
  }
  return 'light';
}

/**
 * Specialized industry presets featuring 5 one-tap Voice-Ops demo commands each:
 *   1. MULTI-ACTION  (Worklog + Comment + Status in one sentence)
 *   2. VOICE-JQL     (Natural language -> live Jira Cloud JQL)
 *   3. BRIEFING      (15-second Shift Handover Briefing)
 *   4. AUTO-TRIAGE   (Safety hazard auto-escalated to Highest + safety-critical + Today)
 *   5. ASSIGN+LINK   (Instant hands-free ownership transfer, start, or blocker linking)
 */
const INDUSTRY_PRESETS: IndustryPreset[] = [
  {
    id: 'factory',
    label: 'Factory Floor',
    roleLabel: 'Maintenance',
    tagline: 'Hands-free equipment triage, worklogs, and blocker tracking for Jira',
    sampleCommands: [
      {
        tag: 'MULTI-ACTION',
        command:
          'I spent 45 minutes replacing the pump on {KEY}, add a comment that pressure is normal, and mark it Done',
      },
      {
        tag: 'VOICE-JQL',
        command: 'Show me all unassigned high priority tickets',
      },
      {
        tag: 'BRIEFING',
        command: 'Give me my shift briefing',
      },
      {
        tag: 'AUTO-TRIAGE',
        command: 'Conveyor belt 3 drive motor is overheating and smoking',
      },
      {
        tag: 'ASSIGN+LINK',
        command: 'Assign {KEY} to me and start working on it',
      },
      {
        tag: 'PHOTO',
        command: 'Upload a photo to {KEY}',
      },
      {
        tag: 'GRID VIEW',
        command: 'Show my work in GitHub grid view',
      },
    ],
  },
  {
    id: 'healthcare',
    label: 'Hospital Ward',
    roleLabel: 'Clinical',
    tagline: 'Sterile hands-free biomedical dispatch and ICU safety auto-triage',
    sampleCommands: [
      {
        tag: 'MULTI-ACTION',
        command:
          'I spent 30 minutes calibrating {KEY}, add a comment that backup unit is active, and mark it Done',
      },
      {
        tag: 'VOICE-JQL',
        command: 'Which tickets are overdue?',
      },
      {
        tag: 'BRIEFING',
        command: 'Start shift handover',
      },
      {
        tag: 'AUTO-TRIAGE',
        command: 'Oxygen sensor in ICU Bay 4 is leaking',
      },
      {
        tag: 'ASSIGN+LINK',
        command: 'Mark {KEY} as blocking {KEY2} and tag it blocked',
      },
      {
        tag: 'PHOTO',
        command: 'Upload a photo to {KEY}',
      },
      {
        tag: 'GRID VIEW',
        command: 'Show my work in GitHub grid view',
      },
    ],
  },
  {
    id: 'kitchen',
    label: 'Commercial Kitchen',
    roleLabel: 'Operations',
    tagline: 'Zero-touch cold-chain alerts, repair worklogs, and shift handovers',
    sampleCommands: [
      {
        tag: 'MULTI-ACTION',
        command:
          'I spent 20 minutes resealing {KEY}, add a comment that temp is back to minus 18, and mark it Done',
      },
      {
        tag: 'VOICE-JQL',
        command: 'Show safety critical tickets in progress',
      },
      {
        tag: 'BRIEFING',
        command: 'Give me my shift briefing',
      },
      {
        tag: 'AUTO-TRIAGE',
        command: 'Walk-in freezer door seal is leaking cold air',
      },
      {
        tag: 'ASSIGN+LINK',
        command: 'Assign {KEY} to me and start working on it',
      },
      {
        tag: 'PHOTO',
        command: 'Upload a photo to {KEY}',
      },
      {
        tag: 'GRID VIEW',
        command: 'Show my work in GitHub grid view',
      },
    ],
  },
];

function formatClockTime(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Detects transient Forge gateway / sandbox blips that reject a call before
 * the backend executes, making an automatic short-backoff retry completely safe.
 */
function isTransientForgeError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('inactive or suspended cloud product') ||
    msg.includes('no active activationid') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('temporarily unavailable')
  );
}

/**
 * Formats platform errors into concise, user-friendly copy without internal UUIDs.
 */
function formatFriendlyBridgeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/inactive or suspended cloud product/i.test(raw)) {
    return 'Jira Cloud had a brief gateway hiccup. Please try again or tap Refresh.';
  }
  return raw;
}

/**
 * Resilient Forge Custom UI bridge wrapper with deferred bridge wait and automatic retry.
 */
async function callResolver<T>(
  functionKey: string,
  payload?: Record<string, unknown>
): Promise<T> {
  const win = globalThis as unknown as { __bridge?: { callBridge?: unknown } };
  if (!win.__bridge?.callBridge) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      if (win.__bridge?.callBridge) {
        break;
      }
    }
  }

  const { invoke } = await import('@forge/bridge');
  const retryDelays = [450, 1000];
  let lastError: unknown;

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    try {
      const raw = await invoke(functionKey, payload);
      return raw as T;
    } catch (error) {
      lastError = error;
      if (attempt < retryDelays.length && isTransientForgeError(error)) {
        console.warn(
          `VoxOps transient gateway blip on "${functionKey}" (attempt ${attempt + 1}), retrying...`,
          error
        );
        await new Promise((resolve) => window.setTimeout(resolve, retryDelays[attempt]));
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

export default function App() {
  // Theme state (Light Mode default matching Jira Cloud, switchable to Dark Mode via toggle)
  const [theme, setTheme] = useState<ThemeMode>(loadSavedTheme);

  // Jira workspace state
  const [user, setUser] = useState<JiraUser | null>(null);
  const [projects, setProjects] = useState<JiraProject[]>([]);
  const [selectedProject, setSelectedProject] = useState<string>('');
  const [tickets, setTickets] = useState<JiraTicket[]>([]);
  const [scopeLabel, setScopeLabel] = useState<TicketScopeLabel>('assigned');
  const [activeJql, setActiveJql] = useState<string>('');
  const [studioVoiceReady, setStudioVoiceReady] = useState<boolean>(true);
  const [loadingTickets, setLoadingTickets] = useState<boolean>(true);
  const [updatingIssueKey, setUpdatingIssueKey] = useState<string>('');

  // Telemetry & Shift Handover Summary Card state
  const [totalClicksSaved, setTotalClicksSaved] = useState<number>(0);
  const [activeBriefing, setActiveBriefing] = useState<BriefingStats | null>(null);
  const [worklogPromptIssueKey, setWorklogPromptIssueKey] = useState<string>('');

  // Dynamic Voice-Triggered Image / Camera Attachment Panel state
  const [uploadModeActive, setUploadModeActive] = useState<boolean>(false);
  const [uploadTargetIssueKey, setUploadTargetIssueKey] = useState<string>('');

  // Dynamic Ticket Feed View Mode (7 modes) & Focus War Room Live Stopwatch Timer
  const [viewMode, setViewMode] = useState<TicketViewMode>('list');
  const [gridFilter, setGridFilter] = useState<GitHubGridFilter>('all');
  const [focusIssueKey, setFocusIssueKey] = useState<string>('');
  const [focusElapsedSeconds, setFocusElapsedSeconds] = useState<number>(0);
  const [focusTimerRunning, setFocusTimerRunning] = useState<boolean>(false);

  // Highlighted ticket & multi-action confirmation state
  const [highlightedIssueKey, setHighlightedIssueKey] = useState<string>('');
  const [highlightType, setHighlightType] = useState<HighlightType>('');
  const [highlightedBadges, setHighlightedBadges] = useState<string[]>([]);

  // Voice console state (3-Tier Smart Auto-Voice Priority Manager: Auto default)
  const [industryId, setIndustryId] = useState<IndustryId>('factory');
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceEngine, setVoiceEngine] = useState<VoiceEngineMode>('auto');
  const [localAiState, setLocalAiState] = useState<LocalAiState>(getLocalAiState);
  const [studioVoice, setStudioVoice] = useState<GeminiVoiceId>('Kore');
  const [activeTtsLabel, setActiveTtsLabel] = useState<string>('Instant Voice');
  const [testingVoice, setTestingVoice] = useState<boolean>(false);
  const [handsFreeMode, setHandsFreeMode] = useState<boolean>(false);
  const [voiceSimEnabled, setVoiceSimEnabled] = useState<boolean>(true);
  const [completedTourSteps, setCompletedTourSteps] = useState<number[]>([]);
  const [runningTourStep, setRunningTourStep] = useState<number | null>(null);
  const [activeSpeakerRole, setActiveSpeakerRole] = useState<'user_sim' | 'assistant' | null>(null);
  const [spokenPreviewText, setSpokenPreviewText] = useState<string>('');
  const [speechMuted, setSpeechMuted] = useState<boolean>(false);
  const [interimTranscript, setInterimTranscript] = useState<string>('');
  const [textInput, setTextInput] = useState<string>('');
  const [conversation, setConversation] = useState<ConversationEntry[]>([]);
  const [statusBanner, setStatusBanner] = useState<string>('');
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedBrowserVoiceUri, setSelectedBrowserVoiceUri] = useState<string>('');

  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  const currentIndustry = useMemo(
    () => INDUSTRY_PRESETS.find((p) => p.id === industryId) || INDUSTRY_PRESETS[0],
    [industryId]
  );

  // Sync theme class to document root and persist selection cleanly
  useEffect(() => {
    const rootEl = document.documentElement;
    rootEl.classList.remove('vox-theme-light', 'vox-theme-dark');
    rootEl.classList.add(theme === 'dark' ? 'vox-theme-dark' : 'vox-theme-light');
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage restrictions inside sandboxed iframes
    }
  }, [theme]);

  // Refs to prevent stale closures across async Web Speech / Web Audio / WASM callbacks
  const recognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const handsFreeRef = useRef<boolean>(false);
  const mutedRef = useRef<boolean>(false);
  const voiceEngineRef = useRef<VoiceEngineMode>('auto');
  const localAiStatusRef = useRef<LocalAiState['status']>(getLocalAiState().status);
  const studioVoiceRef = useRef<GeminiVoiceId>('Kore');
  const studioVoiceReadyRef = useRef<boolean>(true);
  const browserVoiceUriRef = useRef<string>('');
  const selectedProjectRef = useRef<string>('');
  const viewModeRef = useRef<TicketViewMode>('list');
  const focusIssueKeyRef = useRef<string>('');
  const focusElapsedSecondsRef = useRef<number>(0);
  const industryLabelRef = useRef<string>(currentIndustry.label);
  const ticketsRef = useRef<JiraTicket[]>([]);
  const lastBriefingTopKeyRef = useRef<string>('');
  const rearmTimerRef = useRef<number | null>(null);
  const simWordTimerRef = useRef<number | null>(null);
  const commandRunIdRef = useRef<number>(0);
  const refreshReqIdRef = useRef<number>(0);
  const lastSyncAtRef = useRef<number>(0);
  const activeJqlRef = useRef<string>('');
  const voiceStateRef = useRef<VoiceState>('idle');
  const uploadModeActiveRef = useRef<boolean>(false);
  const recentMutationsRef = useRef<Map<string, { ticket: JiraTicket; expiresAt: number }>>(
    new Map()
  );
  const voiceSimEnabledRef = useRef<boolean>(true);
  const userStoppedRef = useRef<boolean>(false);
  const silentRetriesRef = useRef<number>(0);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const audioCacheRef = useRef<Map<string, { audioBase64: string; mimeType: string; ttsModel?: string }>>(
    new Map()
  );

  useEffect(() => {
    handsFreeRef.current = handsFreeMode;
  }, [handsFreeMode]);

  useEffect(() => {
    voiceSimEnabledRef.current = voiceSimEnabled;
  }, [voiceSimEnabled]);

  useEffect(() => {
    mutedRef.current = speechMuted;
  }, [speechMuted]);

  useEffect(() => {
    voiceEngineRef.current = voiceEngine;
  }, [voiceEngine]);

  useEffect(() => {
    localAiStatusRef.current = localAiState.status;
  }, [localAiState.status]);

  useEffect(() => {
    studioVoiceRef.current = studioVoice;
  }, [studioVoice]);

  useEffect(() => {
    studioVoiceReadyRef.current = studioVoiceReady;
  }, [studioVoiceReady]);

  // Subscribe to Phonon 31M background preloader and defer startup ~1500ms so Jira hydration stays instant
  useEffect(() => {
    const unsubscribe = subscribeLocalAiState((nextState) => {
      setLocalAiState(nextState);
      localAiStatusRef.current = nextState.status;
      if (nextState.status === 'unavailable' && voiceEngineRef.current === 'local_ai') {
        setVoiceEngine('auto');
      }
    });
    const cancelSchedule = scheduleLocalAiPreload(1500);
    return () => {
      cancelSchedule();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    browserVoiceUriRef.current = selectedBrowserVoiceUri;
  }, [selectedBrowserVoiceUri]);

  useEffect(() => {
    selectedProjectRef.current = selectedProject;
  }, [selectedProject]);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  useEffect(() => {
    focusIssueKeyRef.current = focusIssueKey;
  }, [focusIssueKey]);

  useEffect(() => {
    focusElapsedSecondsRef.current = focusElapsedSeconds;
  }, [focusElapsedSeconds]);

  // Live 1-second stopwatch tick while Focus War Room is active and running
  useEffect(() => {
    if (viewMode !== 'focus' || !focusTimerRunning) {
      return;
    }
    const intervalId = window.setInterval(() => {
      setFocusElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [focusTimerRunning, viewMode]);

  useEffect(() => {
    industryLabelRef.current = currentIndustry.label;
  }, [currentIndustry.label]);

  useEffect(() => {
    ticketsRef.current = tickets;
  }, [tickets]);

  useEffect(() => {
    activeJqlRef.current = activeJql;
  }, [activeJql]);

  useEffect(() => {
    voiceStateRef.current = voiceState;
  }, [voiceState]);

  useEffect(() => {
    uploadModeActiveRef.current = uploadModeActive;
  }, [uploadModeActive]);

  // Remember freshly created/updated/attached tickets for 15s so Jira Cloud's JQL search
  // index lag (1-3s) never causes a new or moved card to vanish when switching to Kanban or Grid.
  const recordMutatedTickets = useCallback((mutated: Array<JiraTicket | undefined | null>) => {
    const expiresAt = Date.now() + 15000;
    for (const ticket of mutated) {
      if (ticket?.key) {
        recentMutationsRef.current.set(ticket.key, { ticket, expiresAt });
      }
    }
  }, []);

  const mergeWithRecentMutations = useCallback(
    (serverTickets: JiraTicket[], projectKey: string, includeClosed: boolean): JiraTicket[] => {
      const now = Date.now();
      for (const [key, entry] of recentMutationsRef.current.entries()) {
        if (entry.expiresAt <= now) {
          recentMutationsRef.current.delete(key);
        }
      }
      if (recentMutationsRef.current.size === 0) {
        return serverTickets;
      }

      const byKey = new Map<string, JiraTicket>();
      for (const ticket of serverTickets) {
        byKey.set(ticket.key, ticket);
      }

      const prepended: JiraTicket[] = [];
      for (const { ticket: cached } of recentMutationsRef.current.values()) {
        if (projectKey && cached.projectKey && cached.projectKey !== projectKey) {
          continue;
        }
        const isDone =
          cached.statusCategory === 'done' || /done|closed|resolved/i.test(cached.status || '');
        if (!includeClosed && isDone) {
          continue;
        }

        const existing = byKey.get(cached.key);
        if (!existing) {
          prepended.push(cached);
          continue;
        }

        const serverTs = Date.parse(existing.updated || '') || 0;
        const cachedTs = Date.parse(cached.updated || '') || 0;
        const serverIsStale =
          cachedTs > serverTs ||
          (cached.attachmentCount ?? 0) > (existing.attachmentCount ?? 0) ||
          (cached.issueLinks?.length ?? 0) > (existing.issueLinks?.length ?? 0);

        if (serverIsStale) {
          byKey.set(cached.key, cached);
        }
      }

      return [...prepended, ...serverTickets.map((t) => byKey.get(t.key) || t)];
    },
    []
  );

  // Discover available system fallback voices from window.speechSynthesis
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }

    const loadVoices = () => {
      const sorted = getSortedEnglishVoices();
      setBrowserVoices(sorted);
      if (sorted.length > 0 && !browserVoiceUriRef.current) {
        const best = selectPreferredVoice();
        if (best) {
          setSelectedBrowserVoiceUri(best.voiceURI);
        }
      }
    };

    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
    };
  }, []);

  // Load initial Jira workspace state
  const loadInitialWorkspace = useCallback(async () => {
    const reqId = refreshReqIdRef.current + 1;
    refreshReqIdRef.current = reqId;
    setLoadingTickets(true);
    setStatusBanner('');
    try {
      const result = await callResolver<InitialStateResponse>('getInitialState');
      if (refreshReqIdRef.current !== reqId) {
        return;
      }
      if (result && result.ok) {
        setUser(result.user);
        setProjects(result.projects || []);
        const nextProj = result.defaultProjectKey || '';
        setSelectedProject(nextProj);
        selectedProjectRef.current = nextProj;
        setTickets(result.tickets || []);
        setScopeLabel(result.scopeLabel || 'workspace');
        setActiveJql(result.activeJql || '');
        lastSyncAtRef.current = Date.now();
        const configured = Boolean(result.geminiConfigured);
        setStudioVoiceReady(configured);
        if (!configured && voiceEngineRef.current === 'gemini') {
          setVoiceEngine('auto');
        }
      } else {
        setStatusBanner(result?.error || 'Could not load Jira workspace data.');
      }
    } catch (error) {
      setStatusBanner(formatFriendlyBridgeError(error));
    } finally {
      if (refreshReqIdRef.current === reqId) {
        setLoadingTickets(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadInitialWorkspace();
    return () => {
      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
      }
      if (simWordTimerRef.current !== null) {
        window.clearInterval(simWordTimerRef.current);
      }
      recognizerRef.current?.abort();
      stopSpeaking();
    };
  }, [loadInitialWorkspace]);

  // Refresh tickets (monotonic race guard + recent-mutation merge + optional silent sync)
  const refreshTickets = useCallback(
    async (
      projectOverride?: string,
      clearJql = false,
      includeClosedOverride?: boolean,
      silent = false
    ) => {
      const reqId = refreshReqIdRef.current + 1;
      refreshReqIdRef.current = reqId;
      if (!silent) {
        setLoadingTickets(true);
      }
      try {
        const projectKey =
          projectOverride !== undefined ? projectOverride : selectedProjectRef.current;
        const needsHistory =
          viewModeRef.current === 'github_grid' ||
          viewModeRef.current === 'kanban' ||
          viewModeRef.current === 'blocker_map' ||
          viewModeRef.current === 'analytics';
        const includeClosed =
          includeClosedOverride !== undefined ? includeClosedOverride : needsHistory;
        const result = await callResolver<ListTicketsResponse>('listTickets', {
          projectKey,
          jqlFilter: clearJql ? '' : undefined,
          includeClosed,
          maxResults: includeClosed ? 100 : 35,
        });
        if (refreshReqIdRef.current !== reqId) {
          return;
        }
        if (result?.ok) {
          const merged = mergeWithRecentMutations(result.tickets || [], projectKey, includeClosed);
          setTickets(merged);
          lastSyncAtRef.current = Date.now();
          if (result.scopeLabel) {
            setScopeLabel(result.scopeLabel);
          }
          setActiveJql(result.activeJql || '');
          if (result.warning && !silent) {
            setStatusBanner(result.warning);
          }
        } else if (result?.error && !silent) {
          setStatusBanner(result.error);
        }
      } catch (error) {
        if (refreshReqIdRef.current === reqId && !silent) {
          setStatusBanner(`Jira refresh failed: ${formatFriendlyBridgeError(error)}`);
        }
      } finally {
        if (refreshReqIdRef.current === reqId && !silent) {
          setLoadingTickets(false);
        }
      }
    },
    [mergeWithRecentMutations]
  );

  // Instant silent sync when returning to the VoxOps iframe (e.g., right after creating a ticket
  // via Jira's top "+ Create" modal or editing a ticket in another tab) with zero idle polling cost.
  useEffect(() => {
    const triggerSilentResync = () => {
      if (
        document.hidden ||
        !selectedProjectRef.current ||
        activeJqlRef.current ||
        voiceStateRef.current !== 'idle' ||
        uploadModeActiveRef.current
      ) {
        return;
      }
      if (Date.now() - lastSyncAtRef.current < 4000) {
        return;
      }
      void refreshTickets(undefined, false, undefined, true);
    };

    const handleVisibility = () => {
      if (!document.hidden) {
        triggerSilentResync();
      }
    };

    window.addEventListener('focus', triggerSilentResync);
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('pointerenter', triggerSilentResync);
    return () => {
      window.removeEventListener('focus', triggerSilentResync);
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('pointerenter', triggerSilentResync);
    };
  }, [refreshTickets]);

  // Switch between all 7 dynamic views (auto-starts Focus stopwatch and loads Done tickets where needed)
  const handleChangeViewMode = useCallback(
    (nextMode: TicketViewMode) => {
      setViewMode(nextMode);
      viewModeRef.current = nextMode;

      if (nextMode === 'focus') {
        const existingFocus = ticketsRef.current.find((t) => t.key === focusIssueKeyRef.current);
        const firstOpen = ticketsRef.current.find(
          (t) => t.statusCategory !== 'done' && !/done|closed|resolved/i.test(t.status || '')
        );
        const targetKey =
          (existingFocus && existingFocus.statusCategory !== 'done' ? existingFocus.key : '') ||
          firstOpen?.key ||
          ticketsRef.current[0]?.key ||
          '';
        setFocusIssueKey(targetKey);
        focusIssueKeyRef.current = targetKey;
        setFocusElapsedSeconds(0);
        focusElapsedSecondsRef.current = 0;
        setFocusTimerRunning(true);
        void refreshTickets(undefined, false, false, true);
        return;
      }

      setFocusTimerRunning(false);
      const needsFullHistory =
        nextMode === 'github_grid' ||
        nextMode === 'kanban' ||
        nextMode === 'blocker_map' ||
        nextMode === 'analytics';
      void refreshTickets(undefined, false, needsFullHistory);
    },
    [refreshTickets]
  );

  const handleSelectFocusTicket = useCallback((nextKey: string) => {
    setFocusIssueKey(nextKey);
    focusIssueKeyRef.current = nextKey;
    setFocusElapsedSeconds(0);
    focusElapsedSecondsRef.current = 0;
    setFocusTimerRunning(true);
  }, []);

  // Speak response via Studio Voice (with in-memory cache and silent System Voice fallback)
  const startListeningRef = useRef<() => void>(() => {});

  const scheduleHandsFreeRearm = useCallback(() => {
    if (handsFreeRef.current) {
      rearmTimerRef.current = window.setTimeout(() => {
        if (handsFreeRef.current) {
          startListeningRef.current();
        }
      }, 750);
    }
  }, []);

  // 3-Tier Smart Auto-Voice Priority Router (shared by BOTH Assistant Female & Technician Male):
  //   Auto mode: Priority 1 Local AI (Phonon 31M WASM when verified ready: Zoey Female / Easton Male)
  //              -> Priority 2 Browser Instant Neural (0ms while warming or unavailable)
  //              -> Priority 3 Gemini Studio Voice (instant cached replay, or when no browser voices exist)
  const resolveEffectiveEngine = useCallback(
    (
      mode: VoiceEngineMode,
      cleanText?: string,
      geminiVoiceOverride?: GeminiVoiceId
    ): 'local_ai' | 'browser' | 'gemini' => {
      const localReady = localAiStatusRef.current === 'ready';
      const hasSystemVoices =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        getSortedEnglishVoices().length > 0;
      const cacheVoice = geminiVoiceOverride || studioVoiceRef.current;
      const hasCachedGemini = Boolean(
        cleanText && audioCacheRef.current.has(`${cacheVoice}::${cleanText}`)
      );

      if (mode === 'local_ai') {
        if (localReady) {
          return 'local_ai';
        }
        return hasSystemVoices || !studioVoiceReadyRef.current ? 'browser' : 'gemini';
      }

      if (mode === 'gemini') {
        return studioVoiceReadyRef.current ? 'gemini' : 'browser';
      }

      if (mode === 'browser') {
        return 'browser';
      }

      // Auto mode priority routing
      if (localReady) {
        return 'local_ai';
      }
      if (hasCachedGemini && studioVoiceReadyRef.current) {
        return 'gemini';
      }
      if (hasSystemVoices || !studioVoiceReadyRef.current) {
        return 'browser';
      }
      return 'gemini';
    },
    []
  );

  // Synthesizes & plays Gemini Studio Voice (with in-memory replay cache)
  const playWithGeminiEngine = useCallback(
    async (
      cleanText: string,
      options: { voiceOverride?: GeminiVoiceId; keepOrbState?: boolean } = {}
    ): Promise<boolean> => {
      if (!studioVoiceReadyRef.current || mutedRef.current) {
        return false;
      }
      const chosenVoice = options.voiceOverride || studioVoiceRef.current;
      const cacheKey = `${chosenVoice}::${cleanText}`;
      let cached = audioCacheRef.current.get(cacheKey);

      if (!cached) {
        if (!options.keepOrbState) {
          setVoiceState('processing');
        }
        try {
          const ttsRes = await callResolver<SynthesizeSpeechResponse>('synthesizeSpeech', {
            text: cleanText,
            voiceName: chosenVoice,
          });

          if (ttsRes?.ok && ttsRes.audioBase64) {
            cached = {
              audioBase64: ttsRes.audioBase64,
              mimeType: ttsRes.mimeType || 'audio/L16;codec=pcm;rate=24000',
              ttsModel: ttsRes.ttsModel,
            };
            if (audioCacheRef.current.size >= 25) {
              const oldestKey = audioCacheRef.current.keys().next().value;
              if (oldestKey) {
                audioCacheRef.current.delete(oldestKey);
              }
            }
            audioCacheRef.current.set(cacheKey, cached);
          } else if (ttsRes?.error) {
            console.warn('VoxOps Gemini Studio Voice fallback:', ttsRes.error);
          }
        } catch (error) {
          console.warn(
            'VoxOps Gemini Studio Voice unavailable, using Instant Voice fallback:',
            error
          );
        }
      }

      if (cached && !mutedRef.current) {
        if (!options.keepOrbState) {
          setActiveTtsLabel(`Studio Voice · ${chosenVoice}`);
        }
        return playGeminiAudio(cached.audioBase64, cached.mimeType, {
          onStart: options.keepOrbState ? undefined : () => setVoiceState('speaking'),
          onEnd: options.keepOrbState ? undefined : () => setVoiceState('idle'),
        });
      }

      return false;
    },
    []
  );

  // Speaks simulated Technician command using the EXACT same 3-Tier priority (always Male persona):
  //   Priority 1: Local AI (Phonon 31M Easton Male) -> Priority 2: Browser Male -> Priority 3: Gemini Male (Puck/Charon)
  const speakTechnicianCommand = useCallback(
    async (transcript: string, myRunId: number): Promise<{ completed: boolean }> => {
      const cleanText = transcript.trim();
      if (!cleanText || mutedRef.current) {
        return { completed: true };
      }

      const techGeminiVoice: GeminiVoiceId = studioVoiceRef.current === 'Puck' ? 'Charon' : 'Puck';
      const targetEngine = resolveEffectiveEngine(voiceEngineRef.current, cleanText, techGeminiVoice);

      // Tier 1: On-Device Local AI (Phonon 31M Easton Male)
      if (targetEngine === 'local_ai') {
        const playedLocal = await speakWithPhonon(cleanText, {
          role: 'technician',
          timeoutMs: 4000,
        });
        if (commandRunIdRef.current !== myRunId) {
          return { completed: false };
        }
        if (playedLocal) {
          return { completed: true };
        }
      }

      // Tier 3: Gemini Studio Male Voice (when Gemini selected, cached replay, or no browser voices)
      if (targetEngine === 'gemini') {
        const playedGemini = await playWithGeminiEngine(cleanText, {
          voiceOverride: techGeminiVoice,
          keepOrbState: true,
        });
        if (commandRunIdRef.current !== myRunId) {
          return { completed: false };
        }
        if (playedGemini) {
          return { completed: true };
        }
      }

      if (mutedRef.current || commandRunIdRef.current !== myRunId) {
        return { completed: false };
      }

      // Tier 2 / Instant Fallback: Browser Neural Male Voice (0 ms wait)
      const browserRes = await speakAsTechnician(cleanText);
      return { completed: browserRes.completed && commandRunIdRef.current === myRunId };
    },
    [playWithGeminiEngine, resolveEffectiveEngine]
  );

  const speakResponse = useCallback(
    async (replyText: string, options: { skipHandsFreeRearm?: boolean } = {}) => {
      const cleanReply = replyText.trim();
      if (!cleanReply) {
        setVoiceState('idle');
        return;
      }

      if (mutedRef.current) {
        setVoiceState('idle');
        if (!options.skipHandsFreeRearm) {
          scheduleHandsFreeRearm();
        }
        return;
      }

      const mode = voiceEngineRef.current;
      const targetEngine = resolveEffectiveEngine(mode, cleanReply);

      // Tier 1: On-Device Local AI (Phonon 31M WASM)
      if (targetEngine === 'local_ai') {
        setActiveTtsLabel('Local AI · On-Device');
        setVoiceState('processing');
        const playedLocal = await speakWithPhonon(cleanReply, {
          timeoutMs: 4000,
          onStart: () => setVoiceState('speaking'),
          onEnd: () => setVoiceState('idle'),
        });

        if (playedLocal) {
          setVoiceState('idle');
          if (!options.skipHandsFreeRearm) {
            scheduleHandsFreeRearm();
          }
          return;
        }
      }

      // Tier 3 (Explicit Gemini, cached replay, or no browser voices)
      if (targetEngine === 'gemini') {
        const playedGemini = await playWithGeminiEngine(cleanReply);
        if (playedGemini) {
          if (!options.skipHandsFreeRearm) {
            scheduleHandsFreeRearm();
          }
          return;
        }
      }

      if (mutedRef.current) {
        setVoiceState('idle');
        return;
      }

      // Tier 2 / Universal Fallback: Instant Browser Neural TTS (0ms wait)
      const isWarmingFallback =
        (mode === 'local_ai' || mode === 'auto') && localAiStatusRef.current === 'loading';
      const isEngineFallback = targetEngine === 'local_ai' || targetEngine === 'gemini';
      setActiveTtsLabel(
        isEngineFallback
          ? 'Instant Voice (Fallback)'
          : isWarmingFallback
            ? 'Instant Voice (Warming Local AI)'
            : 'Instant Voice'
      );
      setVoiceState('speaking');
      await speakNaturally(cleanReply, {
        voiceURI: browserVoiceUriRef.current,
        rate: DEFAULT_SPEECH_RATE,
        onStart: () => setVoiceState('speaking'),
        onEnd: () => setVoiceState('idle'),
      });

      if (!options.skipHandsFreeRearm) {
        scheduleHandsFreeRearm();
      }
    },
    [playWithGeminiEngine, resolveEffectiveEngine, scheduleHandsFreeRearm]
  );

  // Cleanly stop continuous live voice session OR active 2-Voice Speak & Run simulation
  const stopLiveSession = useCallback(() => {
    commandRunIdRef.current += 1;
    userStoppedRef.current = true;
    silentRetriesRef.current = 0;
    handsFreeRef.current = false;
    setHandsFreeMode(false);
    if (rearmTimerRef.current !== null) {
      window.clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    if (simWordTimerRef.current !== null) {
      window.clearInterval(simWordTimerRef.current);
      simWordTimerRef.current = null;
    }
    recognizerRef.current?.abort();
    recognizerRef.current = null;
    stopSpeaking();
    setRunningTourStep(null);
    setActiveSpeakerRole(null);
    setSpokenPreviewText('');
    setInterimTranscript('');
    setVoiceState('idle');
  }, []);

  // Streams simulated technician command text word-by-word into the live transcript box
  const startSimulatedWordStream = useCallback((transcript: string) => {
    if (simWordTimerRef.current !== null) {
      window.clearInterval(simWordTimerRef.current);
      simWordTimerRef.current = null;
    }
    const words = transcript.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      setInterimTranscript('');
      return;
    }
    let idx = 1;
    setInterimTranscript(words[0]);
    if (words.length === 1) {
      return;
    }
    const msPerWord = Math.min(280, Math.max(150, Math.round(3200 / Math.max(words.length, 6))));
    simWordTimerRef.current = window.setInterval(() => {
      idx += 1;
      setInterimTranscript(words.slice(0, idx).join(' '));
      if (idx >= words.length && simWordTimerRef.current !== null) {
        window.clearInterval(simWordTimerRef.current);
        simWordTimerRef.current = null;
      }
    }, msPerWord);
  }, []);

  // Execute natural voice, text, or 2-Voice 'Speak & Run' parallel simulated command
  const executeCommand = useCallback(
    async (rawCommand: string, options: { simulateUserVoice?: boolean } = {}) => {
      const transcript = rawCommand.trim();
      if (!transcript) {
        return;
      }

      const myRunId = commandRunIdRef.current + 1;
      commandRunIdRef.current = myRunId;

      unlockAudioContext();

      if (rearmTimerRef.current !== null) {
        window.clearTimeout(rearmTimerRef.current);
        rearmTimerRef.current = null;
      }
      if (simWordTimerRef.current !== null) {
        window.clearInterval(simWordTimerRef.current);
        simWordTimerRef.current = null;
      }

      // Hands-free spoken exit phrase (e.g., "stop listening", "end session", "goodbye")
      if (
        handsFreeRef.current &&
        /^(stop listening|stop talking|stop talk|end session|end voice|goodbye|bye voxops|that'?s all)\.?$/i.test(
          transcript
        )
      ) {
        handsFreeRef.current = false;
        setHandsFreeMode(false);
        const byeReply = 'Got it. Ending our voice session. Tap to talk anytime.';
        setConversation((prev) =>
          [
            {
              id: `${Date.now()}-bye`,
              timestamp: formatClockTime(),
              userText: transcript,
              assistantReply: byeReply,
              actionBadge: 'SESSION ENDED',
            },
            ...prev,
          ].slice(0, 20)
        );
        setActiveSpeakerRole('assistant');
        setSpokenPreviewText(byeReply);
        await speakResponse(byeReply, { skipHandsFreeRearm: true });
        if (commandRunIdRef.current === myRunId) {
          setActiveSpeakerRole(null);
          setSpokenPreviewText('');
        }
        return;
      }

      // Step 1: Immediately cancel any active audio (Phonon, Gemini, or Browser)
      stopSpeaking();
      setStatusBanner('');
      setSpokenPreviewText('');

      const shouldSimulateUserVoice =
        Boolean(options.simulateUserVoice) && !mutedRef.current;

      const backendRequestPayload = {
        transcript,
        projectKey: selectedProjectRef.current,
        industry: industryLabelRef.current,
        recentTickets: ticketsRef.current.slice(0, 15),
        lastBriefingTopIssueKey: lastBriefingTopKeyRef.current,
        activeViewMode: viewModeRef.current,
        activeFocusIssueKey: viewModeRef.current === 'focus' ? focusIssueKeyRef.current : '',
        focusElapsedSeconds:
          viewModeRef.current === 'focus' ? focusElapsedSecondsRef.current : 0,
      };

      try {
        let result: ProcessVoiceResponse | undefined;
        let backendError: unknown = null;

        if (shouldSimulateUserVoice) {
          // Step 2: Launch Technician Speech (Task A) & Real Gemini+Jira Backend (Task B) IN PARALLEL
          setActiveSpeakerRole('user_sim');
          setVoiceState('listening');
          startSimulatedWordStream(transcript);

          const userSpeechPromise = speakTechnicianCommand(transcript, myRunId);
          const backendPromise = callResolver<ProcessVoiceResponse>(
            'processVoiceCommand',
            backendRequestPayload
          );

          // Step 3: Synchronize — wait for BOTH Technician speech AND Jira response
          const [speechOutcome, backendOutcome] = await Promise.allSettled([
            userSpeechPromise,
            backendPromise,
          ]);

          if (simWordTimerRef.current !== null) {
            window.clearInterval(simWordTimerRef.current);
            simWordTimerRef.current = null;
          }

          // Step 4: Barge-in / Cancel guard — discard stale result if interrupted mid-simulation
          if (
            commandRunIdRef.current !== myRunId ||
            (speechOutcome.status === 'fulfilled' && !speechOutcome.value.completed)
          ) {
            return;
          }

          setInterimTranscript('');

          if (backendOutcome.status === 'fulfilled') {
            result = backendOutcome.value;
          } else {
            backendError = backendOutcome.reason;
          }
        } else {
          setActiveSpeakerRole(null);
          setInterimTranscript('');
          setVoiceState('processing');
          result = await callResolver<ProcessVoiceResponse>(
            'processVoiceCommand',
            backendRequestPayload
          );
          if (commandRunIdRef.current !== myRunId) {
            return;
          }
        }

        if (backendError) {
          throw backendError;
        }

        if (result?.createdTicket || (result?.updatedTickets && result.updatedTickets.length > 0)) {
          recordMutatedTickets([result.createdTicket, ...(result.updatedTickets || [])]);
        }
        if (result?.tickets) {
          refreshReqIdRef.current += 1;
          lastSyncAtRef.current = Date.now();
          const resultView = result.viewMode || viewModeRef.current;
          const resultIncludesClosed =
            resultView === 'github_grid' ||
            resultView === 'kanban' ||
            resultView === 'blocker_map' ||
            resultView === 'analytics';
          const mergedResultTickets =
            result.intent === 'SEARCH_JQL'
              ? result.tickets
              : mergeWithRecentMutations(
                  result.tickets,
                  selectedProjectRef.current,
                  resultIncludesClosed
                );
          setTickets(mergedResultTickets);
        }
        if (result?.scopeLabel) {
          setScopeLabel(result.scopeLabel);
        }
        if (result?.activeJql !== undefined) {
          setActiveJql(result.activeJql || '');
        }
        if (result?.briefingStats) {
          setActiveBriefing(result.briefingStats);
          lastBriefingTopKeyRef.current = result.briefingStats.topIssueKey || '';
        }
        if (typeof result?.clicksSaved === 'number' && result.clicksSaved > 0) {
          setTotalClicksSaved((prev) => prev + (result.clicksSaved || 0));
        }
        if (result?.needsWorklogPrompt && result.worklogPromptIssueKey) {
          setWorklogPromptIssueKey(result.worklogPromptIssueKey);
        } else {
          setWorklogPromptIssueKey('');
        }
        if (result?.highlightedIssueKey) {
          setHighlightedIssueKey(result.highlightedIssueKey);
          setHighlightType(result.highlightType || 'listed');
          setHighlightedBadges(result.actionBadges || []);
        }
        if (result?.warning) {
          setStatusBanner(result.warning);
        }

        // Dynamic UI Swap: Voice-triggered 7-mode View Switch & Focus War Room auto-timer
        if (result?.ok && result?.clearFocusMode) {
          setFocusTimerRunning(false);
          setFocusElapsedSeconds(0);
          focusElapsedSecondsRef.current = 0;
          const exitTarget: TicketViewMode = result.viewMode || 'list';
          setViewMode(exitTarget);
          viewModeRef.current = exitTarget;
        }

        const didLinkAction = Boolean(
          result?.actionsExecuted?.some((a) => String(a?.type || '').toUpperCase() === 'LINK_ISSUE') ||
            result?.actionSummary?.some((a) => String(a?.type || '').toUpperCase() === 'LINK_ISSUE')
        );

        if (result?.ok && result.viewMode) {
          const nextMode: TicketViewMode = result.viewMode;
          setViewMode(nextMode);
          viewModeRef.current = nextMode;
          if (nextMode === 'github_grid') {
            setGridFilter(result.gridFilter || 'all');
          }
          if (nextMode === 'focus') {
            const targetFocusKey =
              result.focusIssueKey ||
              result.highlightedIssueKey ||
              ticketsRef.current[0]?.key ||
              '';
            setFocusIssueKey(targetFocusKey);
            focusIssueKeyRef.current = targetFocusKey;
            setFocusElapsedSeconds(0);
            focusElapsedSecondsRef.current = 0;
            setFocusTimerRunning(true);
          } else {
            setFocusTimerRunning(false);
          }
        }

        // Force a fresh includeClosed=true Jira reload whenever switching to Blocker Map or after linking issues
        if (result?.ok && (result.viewMode === 'blocker_map' || didLinkAction)) {
          void refreshTickets(undefined, false, true);
        }

        // Dynamic UI Swap: Voice-triggered photo / camera attachment workflow
        const isUploadIntent = Boolean(result?.ok && result?.intent === 'UPLOAD_IMAGE');
        if (isUploadIntent) {
          const targetKey =
            result?.targetIssueKey ||
            result?.highlightedIssueKey ||
            ticketsRef.current[0]?.key ||
            '';
          setUploadTargetIssueKey(targetKey);
          setUploadModeActive(true);
        } else {
          setUploadModeActive(false);
        }

        const reply =
          result?.spokenReply ||
          result?.error ||
          'Command completed. Your Jira board has been updated.';

        const entry: ConversationEntry = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: formatClockTime(),
          userText: transcript,
          assistantReply: reply,
          intent: result?.intent,
          actionBadge: result?.actionBadge,
          actionBadges: result?.actionBadges,
          clicksSaved: result?.clicksSaved,
          autoTriagedSafety: result?.autoTriagedSafety,
          highlightedIssueKey: result?.highlightedIssueKey,
          isError: !result?.ok,
        };

        setConversation((prev) => [entry, ...prev].slice(0, 20));

        if (commandRunIdRef.current !== myRunId) {
          return;
        }

        // Immediately play VoxOps AI's distinct Assistant Voice with ~0ms gap
        setActiveSpeakerRole('assistant');
        setSpokenPreviewText(reply);
        await speakResponse(reply, {
          skipHandsFreeRearm: isUploadIntent || shouldSimulateUserVoice,
        });

        if (commandRunIdRef.current === myRunId) {
          setActiveSpeakerRole(null);
          setSpokenPreviewText('');
        }
      } catch (error) {
        if (commandRunIdRef.current !== myRunId) {
          return;
        }
        const spokenError =
          'Sorry, Jira had a brief connection hiccup. Please try that command again.';

        setStatusBanner(formatFriendlyBridgeError(error));
        setConversation((prev) =>
          [
            {
              id: `${Date.now()}-err`,
              timestamp: formatClockTime(),
              userText: transcript,
              assistantReply: spokenError,
              actionBadge: 'SYNC RETRY',
              isError: true,
            },
            ...prev,
          ].slice(0, 20)
        );
        setActiveSpeakerRole('assistant');
        setSpokenPreviewText(spokenError);
        await speakResponse(spokenError, { skipHandsFreeRearm: shouldSimulateUserVoice });
        if (commandRunIdRef.current === myRunId) {
          setActiveSpeakerRole(null);
          setSpokenPreviewText('');
        }
      }
    },
    [
      mergeWithRecentMutations,
      recordMutatedTickets,
      refreshTickets,
      speakResponse,
      speakTechnicianCommand,
      startSimulatedWordStream,
    ]
  );

  // One-click 15-second Shift Handover Briefing
  const handleShiftBriefing = useCallback(async () => {
    unlockAudioContext();
    if (voiceState === 'processing') {
      return;
    }

    stopSpeaking();
    setStatusBanner('');
    setVoiceState('processing');

    try {
      const keepClosed =
        viewModeRef.current === 'github_grid' ||
        viewModeRef.current === 'kanban' ||
        viewModeRef.current === 'blocker_map' ||
        viewModeRef.current === 'analytics';
      const res = await callResolver<ShiftBriefingResponse>('getShiftBriefing', {
        projectKey: selectedProjectRef.current,
        includeClosed: keepClosed,
      });

      if (res?.tickets) {
        refreshReqIdRef.current += 1;
        lastSyncAtRef.current = Date.now();
        setTickets(
          mergeWithRecentMutations(res.tickets, selectedProjectRef.current, keepClosed)
        );
      }
      if (res?.scopeLabel) {
        setScopeLabel(res.scopeLabel);
      }
      setActiveJql('');

      if (res?.briefingStats) {
        setActiveBriefing(res.briefingStats);
        lastBriefingTopKeyRef.current = res.briefingStats.topIssueKey || '';
      }
      if (typeof res?.clicksSaved === 'number' && res.clicksSaved > 0) {
        setTotalClicksSaved((prev) => prev + (res.clicksSaved || 0));
      }

      if (res?.highlightedIssueKey) {
        setHighlightedIssueKey(res.highlightedIssueKey);
        setHighlightType(res.highlightType || 'listed');
        setHighlightedBadges(res.actionBadges || []);
      }

      const reply = res?.spokenReply || res?.error || 'Shift briefing complete.';
      setConversation((prev) =>
        [
          {
            id: `${Date.now()}-brief`,
            timestamp: formatClockTime(),
            userText: 'Give me my shift briefing',
            assistantReply: reply,
            intent: 'SHIFT_BRIEFING',
            actionBadge: res?.actionBadge || 'SHIFT BRIEFING',
            actionBadges: res?.actionBadges,
            clicksSaved: res?.clicksSaved,
            highlightedIssueKey: res?.highlightedIssueKey,
            isError: !res?.ok,
          },
          ...prev,
        ].slice(0, 20)
      );

      await speakResponse(reply, { skipHandsFreeRearm: true });
    } catch (error) {
      setStatusBanner(`Shift briefing failed: ${formatFriendlyBridgeError(error)}`);
      setVoiceState('idle');
    }
  }, [mergeWithRecentMutations, speakResponse, voiceState]);

  // Browser Web Speech Recognition trigger (continuous while Live Session is ON)
  const startListening = useCallback(() => {
    unlockAudioContext();

    if (!speechSupported) {
      setStatusBanner(
        'Voice input is unavailable in this browser. Type a command or select a quick command below.'
      );
      return;
    }

    if (rearmTimerRef.current !== null) {
      window.clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }

    stopSpeaking();
    userStoppedRef.current = false;
    recognizerRef.current?.abort();

    const recognizer = createSpeechRecognizer();
    if (!recognizer) {
      return;
    }

    recognizerRef.current = recognizer;
    let finalTranscript = '';
    let receivedSpeech = false;
    let fatalError = false;

    setStatusBanner('');
    setInterimTranscript('');
    setVoiceState('listening');

    recognizer.onresult = (event) => {
      silentRetriesRef.current = 0;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const segment = event.results[i][0]?.transcript || '';
        if (event.results[i].isFinal) {
          finalTranscript += `${segment} `;
          receivedSpeech = true;
        } else {
          interim += segment;
        }
      }
      setInterimTranscript((finalTranscript + interim).trim());
    };

    recognizer.onerror = (event) => {
      if (userStoppedRef.current || event.error === 'aborted') {
        return;
      }

      // During an active continuous session, gentle silence ("no-speech") should stay listening without error banners
      if (event.error === 'no-speech' && handsFreeRef.current) {
        silentRetriesRef.current += 1;
        if (silentRetriesRef.current >= 12) {
          fatalError = true;
          handsFreeRef.current = false;
          setHandsFreeMode(false);
          setStatusBanner('Voice session paused after extended silence. Tap to Talk anytime.');
        }
        return;
      }

      const friendly = describeSpeechError(event.error);
      if (friendly) {
        setStatusBanner(friendly);
      }
      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        fatalError = true;
        handsFreeRef.current = false;
        setHandsFreeMode(false);
      }
      setVoiceState('idle');
    };

    recognizer.onend = () => {
      recognizerRef.current = null;

      if (userStoppedRef.current) {
        setInterimTranscript('');
        setVoiceState('idle');
        return;
      }

      const captured = finalTranscript.trim();
      if (receivedSpeech && captured) {
        silentRetriesRef.current = 0;
        void executeCommand(captured);
        return;
      }

      setInterimTranscript('');
      setVoiceState('idle');

      // Keep listening continuously until the user explicitly taps "Stop Talk"
      if (handsFreeRef.current && !fatalError) {
        rearmTimerRef.current = window.setTimeout(() => {
          if (handsFreeRef.current && !userStoppedRef.current) {
            startListeningRef.current();
          }
        }, 450);
      }
    };

    try {
      recognizer.start();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatusBanner(`Could not start microphone: ${msg}`);
      handsFreeRef.current = false;
      setHandsFreeMode(false);
      setVoiceState('idle');
    }
  }, [executeCommand, speechSupported]);

  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Tactile Voice Orb press: Tap once to start continuous talk; tap again to Stop Talk!
  const handleOrbPress = useCallback(() => {
    unlockAudioContext();

    if (
      handsFreeRef.current ||
      activeSpeakerRole === 'user_sim' ||
      voiceState === 'listening' ||
      voiceState === 'speaking' ||
      voiceState === 'processing'
    ) {
      stopLiveSession();
      return;
    }

    // Start continuous Live Voice Session on a single tap
    userStoppedRef.current = false;
    silentRetriesRef.current = 0;
    handsFreeRef.current = true;
    setHandsFreeMode(true);
    startListening();
  }, [activeSpeakerRole, startListening, stopLiveSession, voiceState]);

  // Toolbar toggle mirrors the same Continuous Live Session state
  const handleToggleHandsFree = useCallback(() => {
    unlockAudioContext();
    if (handsFreeRef.current) {
      stopLiveSession();
    } else if (speechSupported) {
      userStoppedRef.current = false;
      silentRetriesRef.current = 0;
      handsFreeRef.current = true;
      setHandsFreeMode(true);
      if (voiceState === 'idle') {
        startListening();
      }
    }
  }, [speechSupported, startListening, stopLiveSession, voiceState]);

  // Test whichever voice engine the Smart Auto-Voice Router selects for the active mode
  const handleTestVoice = useCallback(async () => {
    unlockAudioContext();
    setTestingVoice(true);
    setStatusBanner('');
    try {
      const routed = resolveEffectiveEngine(voiceEngineRef.current);
      const previewLine =
        routed === 'local_ai'
          ? 'VoxOps on-device Local AI voice is active and ready for hands-free Jira commands.'
          : routed === 'gemini'
            ? 'VoxOps Studio voice is active and ready for hands-free Jira commands.'
            : 'VoxOps instant voice is active and ready for hands-free Jira commands.';
      await speakResponse(previewLine, { skipHandsFreeRearm: true });
    } finally {
      setTestingVoice(false);
    }
  }, [resolveEffectiveEngine, speakResponse]);

  // Submit text command bar (Enter respects Voice Sim toggle; Speak & Run always plays 2-voice simulation)
  const handleTextSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      unlockAudioContext();
      if (!textInput.trim() || voiceState === 'processing') {
        return;
      }
      const command = textInput.trim();
      setTextInput('');
      void executeCommand(command, { simulateUserVoice: voiceSimEnabledRef.current });
    },
    [executeCommand, textInput, voiceState]
  );

  const handleSpeakAndRun = useCallback(() => {
    unlockAudioContext();
    if (!textInput.trim() || voiceState === 'processing') {
      return;
    }
    const command = textInput.trim();
    setTextInput('');
    void executeCommand(command, { simulateUserVoice: true });
  }, [executeCommand, textInput, voiceState]);

  const handleSilentRun = useCallback(() => {
    unlockAudioContext();
    if (!textInput.trim() || voiceState === 'processing') {
      return;
    }
    const command = textInput.trim();
    setTextInput('');
    void executeCommand(command, { simulateUserVoice: false });
  }, [executeCommand, textInput, voiceState]);

  // Quick ticket update handler (status buttons, +15m/+30m/+1h worklog, Shift Briefing Assign & Start)
  const runQuickTicketUpdate = useCallback(
    async (params: {
      issueKey: string;
      userLabel: string;
      targetStatus?: string;
      timeSpent?: string;
      assigneeQuery?: string;
    }) => {
      unlockAudioContext();
      setUpdatingIssueKey(params.issueKey);
      setStatusBanner('');
      try {
        const keepClosed =
          viewModeRef.current === 'github_grid' ||
          viewModeRef.current === 'kanban' ||
          viewModeRef.current === 'blocker_map' ||
          viewModeRef.current === 'analytics';
        const res = await callResolver<QuickUpdateResponse>('commentOrUpdateTicket', {
          issueKey: params.issueKey,
          targetStatus: params.targetStatus,
          timeSpent: params.timeSpent,
          assigneeQuery: params.assigneeQuery,
          projectKey: selectedProjectRef.current,
          includeClosed: keepClosed,
        });

        if (res?.ok) {
          if (res.updatedTicket) {
            recordMutatedTickets([res.updatedTicket]);
          }
          if (res.tickets) {
            refreshReqIdRef.current += 1;
            lastSyncAtRef.current = Date.now();
            setTickets(
              mergeWithRecentMutations(res.tickets, selectedProjectRef.current, keepClosed)
            );
          }
          if (typeof res.clicksSaved === 'number' && res.clicksSaved > 0) {
            setTotalClicksSaved((prev) => prev + (res.clicksSaved || 0));
          }
          if (res.needsWorklogPrompt && res.worklogPromptIssueKey) {
            setWorklogPromptIssueKey(res.worklogPromptIssueKey);
          } else if (params.timeSpent) {
            setWorklogPromptIssueKey('');
          }

          setHighlightedIssueKey(res.highlightedIssueKey || params.issueKey);
          setHighlightType(res.highlightType || 'status');
          setHighlightedBadges(res.actionBadges || []);

          if (res.spokenReply) {
            setConversation((prev) =>
              [
                {
                  id: `${Date.now()}-quick`,
                  timestamp: formatClockTime(),
                  userText: params.userLabel,
                  assistantReply: res.spokenReply || `Updated ${params.issueKey}.`,
                  actionBadge: res.actionBadges?.[0] || `UPDATED ${params.issueKey}`,
                  actionBadges: res.actionBadges,
                  clicksSaved: res.clicksSaved,
                  highlightedIssueKey: params.issueKey,
                },
                ...prev,
              ].slice(0, 20)
            );
            await speakResponse(res.spokenReply, { skipHandsFreeRearm: true });
          }
        } else if (res?.error) {
          setStatusBanner(res.error);
        }
      } catch (error) {
        setStatusBanner(`Could not update ${params.issueKey}: ${formatFriendlyBridgeError(error)}`);
      } finally {
        setUpdatingIssueKey('');
      }
    },
    [mergeWithRecentMutations, recordMutatedTickets, speakResponse]
  );

  // Upload compressed photo / mobile camera image directly to Jira issue
  const handleUploadTicketImage = useCallback(
    async (payload: {
      issueKey: string;
      fileName: string;
      mimeType: string;
      base64Data: string;
    }): Promise<{ ok: boolean; error?: string }> => {
      unlockAudioContext();
      setStatusBanner('');

      try {
        const keepClosed =
          viewModeRef.current === 'github_grid' ||
          viewModeRef.current === 'kanban' ||
          viewModeRef.current === 'blocker_map' ||
          viewModeRef.current === 'analytics';
        const res = await callResolver<UploadTicketImageResponse>('uploadTicketImage', {
          issueKey: payload.issueKey,
          fileName: payload.fileName,
          mimeType: payload.mimeType,
          base64Data: payload.base64Data,
          projectKey: selectedProjectRef.current,
          includeClosed: keepClosed,
        });

        if (!res?.ok) {
          return {
            ok: false,
            error: res?.error || `Failed to upload photo to ${payload.issueKey}.`,
          };
        }

        if (res.updatedTicket) {
          recordMutatedTickets([res.updatedTicket]);
        }
        if (res.tickets) {
          refreshReqIdRef.current += 1;
          lastSyncAtRef.current = Date.now();
          setTickets(
            mergeWithRecentMutations(res.tickets, selectedProjectRef.current, keepClosed)
          );
          if (res.scopeLabel) {
            setScopeLabel(res.scopeLabel);
          }
        } else {
          void refreshTickets(undefined, false, keepClosed);
        }

        if (typeof res.clicksSaved === 'number' && res.clicksSaved > 0) {
          setTotalClicksSaved((prev) => prev + (res.clicksSaved || 0));
        }

        const attachedKey = res.issueKey || payload.issueKey;
        setHighlightedIssueKey(res.highlightedIssueKey || attachedKey);
        setHighlightType(res.highlightType || 'commented');
        setHighlightedBadges(res.actionBadges || ['PHOTO ATTACHED']);

        const reply = res.spokenReply || `Photo attached to ${attachedKey}.`;
        setConversation((prev) =>
          [
            {
              id: `${Date.now()}-photo`,
              timestamp: formatClockTime(),
              userText: `Attach ${res.fileName || payload.fileName} to ${attachedKey}`,
              assistantReply: reply,
              intent: 'UPLOAD_IMAGE',
              actionBadge: res.actionBadge || `PHOTO ATTACHED · ${attachedKey}`,
              actionBadges: res.actionBadges || ['PHOTO ATTACHED'],
              clicksSaved: res.clicksSaved,
              highlightedIssueKey: attachedKey,
            },
            ...prev,
          ].slice(0, 20)
        );

        // Return smoothly to the Voice Command Orb and speak confirmation
        setUploadModeActive(false);
        void speakResponse(reply);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: formatFriendlyBridgeError(error),
        };
      }
    },
    [mergeWithRecentMutations, recordMutatedTickets, refreshTickets, speakResponse]
  );

  // Pre-fill note input when tapping Note on a card
  const handleSelectForComment = useCallback((ticket: JiraTicket) => {
    setUploadModeActive(false);
    setTextInput(`Add a comment to ${ticket.key} saying `);
    window.setTimeout(() => textInputRef.current?.focus(), 40);
  }, []);

  // Complete active Focus War Room ticket: auto-log rounded timer minutes + mark Done + exit Focus
  const handleCompleteFocusTicket = useCallback(
    async (issueKey: string, durationStr: string) => {
      setFocusTimerRunning(false);
      await runQuickTicketUpdate({
        issueKey,
        userLabel: `Complete ${issueKey} and log ${durationStr}`,
        timeSpent: durationStr,
        targetStatus: 'Done',
      });
      setFocusElapsedSeconds(0);
      focusElapsedSecondsRef.current = 0;
      setViewMode('list');
      viewModeRef.current = 'list';
    },
    [runQuickTicketUpdate]
  );

  // Build dynamic demo commands using live Jira ticket keys
  const resolvedSampleCommands = useMemo(() => {
    const key1 = tickets[0]?.key || (selectedProject ? `${selectedProject}-6` : 'CLSD-6');
    const key2 = tickets[1]?.key || (selectedProject ? `${selectedProject}-4` : 'CLSD-4');
    return currentIndustry.sampleCommands.map((item) => ({
      tag: item.tag,
      command: item.command.replace('{KEY}', key1).replace('{KEY2}', key2),
    }));
  }, [currentIndustry.sampleCommands, selectedProject, tickets]);

  // Execute a Guided Voice Tour step through the 2-Voice Speak & Run simulator and track completion
  const handleRunTourStep = useCallback(
    async (stepNumber: number, command: string) => {
      const expectedRunId = commandRunIdRef.current + 1;
      setRunningTourStep(stepNumber);
      try {
        await executeCommand(command, { simulateUserVoice: true });
        if (commandRunIdRef.current === expectedRunId) {
          setCompletedTourSteps((prev) =>
            prev.includes(stepNumber) ? prev : [...prev, stepNumber]
          );
        }
      } finally {
        setRunningTourStep((prev) => (prev === stepNumber ? null : prev));
      }
    },
    [executeCommand]
  );

  // 11-Step Ordered Guided Voice Tour with dynamic live open ticket keys
  const guidedVoiceTourSteps = useMemo(() => {
    const openTickets = tickets.filter(
      (t) =>
        t.statusCategory !== 'done' && !/done|closed|resolved/i.test(t.status || '')
    );
    const primaryKey = openTickets[0]?.key || tickets[0]?.key || 'CLSD-28';
    const secondaryKey =
      openTickets[1]?.key ||
      tickets.find((t) => t.key !== primaryKey)?.key ||
      'CLSD-27';

    return [
      {
        step: 1,
        label: '1. Briefing',
        command: 'Give me my shift briefing',
        styleVariant: 'default' as const,
      },
      {
        step: 2,
        label: '2. Auto-Triage',
        command:
          'Create a safety-critical ticket: conveyor belt 4 motor is overheating and smoking',
        styleVariant: 'default' as const,
      },
      {
        step: 3,
        label: '3. Multi-Action',
        command: `I spent 30 minutes inspecting ${primaryKey}, add a comment that sensors are recalibrated, and set priority to High`,
        styleVariant: 'default' as const,
      },
      {
        step: 4,
        label: '4. Voice-JQL',
        command: 'Show me all high priority open tickets',
        styleVariant: 'default' as const,
      },
      {
        step: 5,
        label: '5. Photo Upload',
        command: `Upload a photo to ${primaryKey}`,
        styleVariant: 'default' as const,
      },
      {
        step: 6,
        label: '6. GitHub Grid',
        command: 'Show my work in GitHub grid view',
        styleVariant: 'default' as const,
      },
      {
        step: 7,
        label: '7. Kanban',
        command: 'Show Kanban board',
        styleVariant: 'default' as const,
      },
      {
        step: 8,
        label: '8. Blocker Map',
        command: `Link ${primaryKey} as blocking ${secondaryKey} and show blocker map`,
        styleVariant: 'default' as const,
      },
      {
        step: 9,
        label: '9. Analytics',
        command: 'Show shift analytics',
        styleVariant: 'default' as const,
      },
      {
        step: 10,
        label: '10. War Room',
        command: `Focus on ${primaryKey}`,
        styleVariant: 'default' as const,
      },
      {
        step: 11,
        label: '11. Code Red',
        command: 'Activate Code Red mode',
        styleVariant: 'danger-chip' as const,
      },
    ];
  }, [tickets]);

  const nextTourStep = useMemo(() => {
    const next = guidedVoiceTourSteps.find((s) => !completedTourSteps.includes(s.step));
    return next ? next.step : null;
  }, [completedTourSteps, guidedVoiceTourSteps]);

  // 1-Click Dynamic View Voice Command Chips (every mode instantly testable)
  const dynamicViewQuickChips = useMemo(() => {
    const key1 = tickets[0]?.key || (selectedProject ? `${selectedProject}-6` : 'CLSD-6');
    return [
      { label: `Focus on ${key1}`, command: `Focus on ${key1}` },
      { label: 'Show Kanban board', command: 'Show Kanban board' },
      { label: 'Show blocker map', command: 'Show blocker map' },
      { label: 'Show shift analytics', command: 'Show shift analytics' },
      { label: 'Code Red mode', command: 'Code Red mode' },
    ];
  }, [selectedProject, tickets]);

  // Memoized dropdown options for Jira Project Switcher & Voice Selector
  const projectDropdownOptions = useMemo<DropdownOption[]>(
    () =>
      projects.map((proj) => ({
        value: proj.key,
        label: proj.name,
        badge: proj.key,
        subtitle:
          proj.projectTypeKey === 'service_desk'
            ? 'Jira Service Management'
            : proj.projectTypeKey === 'business'
              ? 'Jira Work Management'
              : 'Jira Software',
      })),
    [projects]
  );

  const studioVoiceOptions = useMemo<DropdownOption[]>(
    () =>
      GEMINI_VOICE_OPTIONS.map((v) => ({
        value: v.id,
        label: v.id,
        subtitle: v.tone,
      })),
    []
  );

  const systemVoiceOptions = useMemo<DropdownOption[]>(
    () =>
      browserVoices.slice(0, 12).map((v) => ({
        value: v.voiceURI,
        label: v.name,
        subtitle: v.lang,
      })),
    [browserVoices]
  );

  const latestReply = conversation[0]?.assistantReply || '';

  // Live-derived Shift Handover Summary: automatically stays 100% in sync with live Jira tickets
  // across all 7 views (create, transition, block/link, photo upload, refresh, or Jira + Create).
  const liveBriefing = useMemo<BriefingStats | null>(() => {
    if (!activeBriefing) {
      return null;
    }
    if (activeJql) {
      return activeBriefing;
    }

    const openTickets = tickets.filter((t) => {
      const cat = (t.statusCategory || '').toLowerCase();
      const st = (t.status || '').toLowerCase();
      return cat !== 'done' && !/done|closed|resolved/i.test(st);
    });

    const priorityRank = (priority: string): number => {
      const p = (priority || '').toLowerCase();
      if (p.includes('highest') || p.includes('crit') || p.includes('blocker')) return 4;
      if (p.includes('high') || p.includes('urgent')) return 3;
      if (p.includes('medium')) return 2;
      return 1;
    };

    const sortedOpen = [...openTickets].sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) {
        return a.isOverdue ? -1 : 1;
      }
      const pDiff = priorityRank(b.priority) - priorityRank(a.priority);
      if (pDiff !== 0) {
        return pDiff;
      }
      return (Date.parse(b.updated || '') || 0) - (Date.parse(a.updated || '') || 0);
    });

    const highPriority = sortedOpen.filter((t) =>
      /^(highest|high|urgent|critical)$/i.test((t.priority || '').trim())
    );
    const overdue = sortedOpen.filter((t) => t.isOverdue);
    const inProgress = sortedOpen.filter(
      (t) => t.statusCategory === 'indeterminate' || /progress/i.test(t.status || '')
    );
    const blocked = sortedOpen.filter(
      (t) =>
        (Array.isArray(t.issueLinks) &&
          t.issueLinks.some((l) => /blocked\s*by/i.test(l.relation || ''))) ||
        (Array.isArray(t.labels) && t.labels.some((lbl) => /^blocked$/i.test(lbl)))
    );

    const urgentFocus = overdue[0] || highPriority[0] || inProgress[0] || sortedOpen[0] || null;

    return {
      totalOpen: sortedOpen.length,
      highPriorityCount: highPriority.length,
      overdueCount: overdue.length,
      inProgressCount: inProgress.length,
      blockedCount: blocked.length,
      topIssueKey: urgentFocus?.key || '',
      topIssueSummary: urgentFocus?.summary || '',
      topIssueStatus: urgentFocus?.status || '',
      topIssuePriority: urgentFocus?.priority || '',
    };
  }, [activeBriefing, activeJql, tickets]);

  useEffect(() => {
    if (liveBriefing) {
      lastBriefingTopKeyRef.current = liveBriefing.topIssueKey || '';
    }
  }, [liveBriefing]);

  const topBriefingTicket = useMemo(
    () => (liveBriefing?.topIssueKey ? tickets.find((t) => t.key === liveBriefing.topIssueKey) || null : null),
    [liveBriefing?.topIssueKey, tickets]
  );

  const topBriefingAlreadyStarted = Boolean(
    topBriefingTicket &&
      (topBriefingTicket.statusCategory === 'indeterminate' ||
        /progress/i.test(topBriefingTicket.status || '')) &&
      (!user?.displayName || topBriefingTicket.assignee === user.displayName)
  );

  return (
    <div
      className={`vox-app-root w-full max-w-full overflow-x-hidden pb-10 ${
        theme === 'dark' ? 'vox-theme-dark' : 'vox-theme-light'
      } ${viewMode === 'code_red' ? 'voxops-code-red' : ''}`}
    >
      <div className="vox-cockpit-shell w-full px-3 py-3 sm:px-5 sm:py-4 lg:px-6">
        {/* Top Native Jira-Style Application Header */}
        <header className="vox-panel rounded-xl px-4 py-3.5 sm:px-5">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            {/* Brand Identity */}
            <div className="flex items-start gap-3 sm:items-center">
              <div className="vox-btn-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-lg shadow-sm">
                <Waves className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="vox-text text-base font-bold tracking-tight sm:text-lg">
                    VoxOps AI
                  </h1>
                  <span className="vox-lozenge-brand rounded px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase">
                    Voice Operations
                  </span>
                  <span className="vox-lozenge-purple inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold">
                    <Bot className="h-3 w-3" />
                    Rovo Agent + MCP
                  </span>
                </div>
                <p className="vox-text-muted mt-0.5 text-xs">
                  {currentIndustry.tagline}
                </p>
              </div>
            </div>

            {/* Right Controls: Telemetry, Project Picker, User, Light/Dark Theme Toggle */}
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              <div
                title="Estimated manual Jira clicks saved by voice this shift"
                className="vox-lozenge-success inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
              >
                <Zap className="h-3.5 w-3.5" />
                <span className="font-mono font-bold">{totalClicksSaved}</span>
                <span>Clicks Saved</span>
              </div>

              {projectDropdownOptions.length > 0 && (
                <JiraDropdown
                  ariaLabel="Select Jira Project"
                  prefixLabel="Project"
                  value={selectedProject}
                  options={projectDropdownOptions}
                  searchable
                  searchPlaceholder="Filter Jira projects..."
                  align="left"
                  triggerMaxWidthClass="max-w-[115px] sm:max-w-[220px] xl:max-w-[260px]"
                  menuWidthClass="w-72 sm:w-80"
                  onChange={(nextProj) => {
                    recentMutationsRef.current.clear();
                    setSelectedProject(nextProj);
                    selectedProjectRef.current = nextProj;
                    setActiveBriefing(null);
                    setFocusIssueKey('');
                    focusIssueKeyRef.current = '';
                    setWorklogPromptIssueKey('');
                    void refreshTickets(nextProj, true);
                  }}
                />
              )}

              {user && (
                <div className="vox-subtle-box vox-text-secondary hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium sm:inline-flex">
                  <span className="h-2 w-2 rounded-full bg-[#22A06B]" />
                  <span className="max-w-[140px] truncate">{user.displayName}</span>
                </div>
              )}

              {/* Light / Dark Mode Switch (Light Default) */}
              <button
                type="button"
                onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
                aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
                title={theme === 'light' ? 'Switch to Jira Dark Mode' : 'Switch to Jira Light Mode'}
                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
              >
                {theme === 'light' ? (
                  <>
                    <Moon className="h-3.5 w-3.5" />
                    <span>Dark</span>
                  </>
                ) : (
                  <>
                    <Sun className="h-3.5 w-3.5" />
                    <span>Light</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Secondary Toolbar: Industry Mode Switcher + Shift Briefing + Audio Controls */}
        <div className="mt-3 flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
          {/* Scrollable Industry Presets + Prominent Shift Briefing CTA */}
          <div className="vox-hide-scrollbar flex items-center gap-2 overflow-x-auto pb-0.5">
            {INDUSTRY_PRESETS.map((preset) => {
              const active = preset.id === industryId;
              const Icon =
                preset.id === 'factory'
                  ? Factory
                  : preset.id === 'healthcare'
                    ? Stethoscope
                    : ChefHat;

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setIndustryId(preset.id)}
                  className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    active ? 'vox-btn-brand-soft' : 'vox-btn-secondary'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{preset.label}</span>
                  <span className="vox-text-muted hidden text-[11px] font-normal xl:inline">
                    · {preset.roleLabel}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => void handleShiftBriefing()}
              disabled={voiceState === 'processing'}
              className="vox-btn-primary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold shadow-sm transition disabled:opacity-45"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              <span>Shift Briefing</span>
            </button>
          </div>

          {/* Hands-Free, Audio Output & Replay Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleHandsFree}
              disabled={!speechSupported}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                handsFreeMode ? 'vox-lozenge-success' : 'vox-btn-secondary'
              }`}
            >
              <Radio className={`h-3.5 w-3.5 ${handsFreeMode ? 'animate-pulse' : ''}`} />
              <span>{handsFreeMode ? 'Live Talk: ON' : 'Live Talk: OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!speechMuted) {
                  stopSpeaking();
                  setVoiceState((prev) => (prev === 'speaking' ? 'idle' : prev));
                }
                setSpeechMuted((prev) => !prev);
              }}
              title={speechMuted ? 'Unmute voice responses' : 'Mute voice responses'}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                speechMuted ? 'vox-lozenge-danger' : 'vox-btn-secondary'
              }`}
            >
              {speechMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              <span>
                {speechMuted
                  ? 'Muted'
                  : voiceEngine === 'auto'
                    ? localAiState.status === 'ready'
                      ? 'Auto · Local AI'
                      : 'Auto · Instant'
                    : voiceEngine === 'local_ai'
                      ? localAiState.status === 'ready'
                        ? 'Local AI'
                        : 'Local AI (Warming)'
                      : voiceEngine === 'gemini'
                        ? `Gemini · ${studioVoice}`
                        : `Browser ${DEFAULT_SPEECH_RATE}x`}
              </span>
            </button>

            {latestReply && (
              <button
                type="button"
                onClick={() => {
                  unlockAudioContext();
                  void speakResponse(latestReply, { skipHandsFreeRearm: true });
                }}
                disabled={voiceState === 'processing' || speechMuted}
                title="Replay last spoken reply"
                className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Replay
              </button>
            )}
          </div>
        </div>

        {/* Live-Synced Shift Handover Summary Card */}
        {liveBriefing && (
          <section className="vox-panel-elevated vox-card-enter mt-3.5 rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardList className="h-4 w-4 text-[#0C66E4]" />
                <h2 className="vox-text text-xs font-bold tracking-wider uppercase">
                  Shift Handover Summary
                </h2>
                <span className="vox-lozenge-brand rounded px-2 py-0.5 font-mono text-[10px] font-bold">
                  {liveBriefing.totalOpen} OPEN
                </span>
              </div>

              <button
                type="button"
                onClick={() => setActiveBriefing(null)}
                aria-label="Close shift handover summary"
                className="vox-btn-subtle cursor-pointer rounded-md p-1 transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="vox-lozenge-danger rounded-lg px-3 py-2">
                <p className="text-[10px] font-bold tracking-wider uppercase opacity-90">
                  High / Highest
                </p>
                <p className="mt-0.5 font-mono text-xl font-bold">
                  {liveBriefing.highPriorityCount}
                </p>
              </div>
              <div className="vox-lozenge-brand rounded-lg px-3 py-2">
                <p className="text-[10px] font-bold tracking-wider uppercase opacity-90">
                  In Progress
                </p>
                <p className="mt-0.5 font-mono text-xl font-bold">
                  {liveBriefing.inProgressCount}
                </p>
              </div>
              <div className="vox-lozenge-warning rounded-lg px-3 py-2">
                <p className="text-[10px] font-bold tracking-wider uppercase opacity-90">
                  Overdue
                </p>
                <p className="mt-0.5 font-mono text-xl font-bold">
                  {liveBriefing.overdueCount}
                </p>
              </div>
              <div className="vox-lozenge-purple rounded-lg px-3 py-2">
                <p className="text-[10px] font-bold tracking-wider uppercase opacity-90">
                  Blocked
                </p>
                <p className="mt-0.5 font-mono text-xl font-bold">
                  {liveBriefing.blockedCount}
                </p>
              </div>
            </div>

            {liveBriefing.topIssueKey && (
              <div className="vox-subtle-box mt-3 flex flex-col gap-2.5 rounded-lg px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-[#B38600]" />
                  <span className="vox-text-muted shrink-0 font-semibold">Top Priority:</span>
                  <span className="vox-lozenge-brand shrink-0 rounded px-1.5 py-0.5 font-mono font-bold">
                    {liveBriefing.topIssueKey}
                  </span>
                  <span className="vox-text truncate font-semibold">
                    {liveBriefing.topIssueSummary}
                  </span>
                </div>

                {topBriefingAlreadyStarted ? (
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectFocusTicket(liveBriefing.topIssueKey || '');
                      handleChangeViewMode('focus');
                    }}
                    className="vox-btn-brand-soft inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
                  >
                    <PlayCircle className="h-3.5 w-3.5" />
                    In Progress · Open Focus
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={updatingIssueKey === liveBriefing.topIssueKey}
                    onClick={() =>
                      void runQuickTicketUpdate({
                        issueKey: liveBriefing.topIssueKey || '',
                        userLabel: `Assign ${liveBriefing.topIssueKey} to me and start it`,
                        assigneeQuery: 'me',
                        targetStatus: 'In Progress',
                      })
                    }
                    className="vox-btn-primary inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-45"
                  >
                    <PlayCircle className="h-3.5 w-3.5" />
                    Assign to Me &amp; Start
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {/* Non-blocking status/notice banner */}
        {statusBanner && (
          <div
            role="status"
            className="vox-lozenge-warning mt-3.5 flex items-center justify-between gap-3 rounded-lg px-4 py-2.5 text-xs font-medium"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{statusBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusBanner('')}
              className="cursor-pointer rounded px-2 py-0.5 text-[11px] font-bold hover:opacity-75"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Main Responsive Workspace: 1-col on Phone/Tablet, 5/7 on Laptop, 4/8 Full-Width Jira Split on Desktop */}
        <main className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-5">
          {/* LEFT COLUMN: Voice Console + Command Input + Quick Demos + Activity Log */}
          <section className="flex min-w-0 flex-col gap-4 lg:col-span-5 xl:col-span-4">
            {/* Voice Command Card */}
            <div className="vox-panel rounded-xl p-4 sm:p-5">
              {/* Voice Controls Header: 4-Mode Smart Auto-Voice Priority Manager + Voice Sim Toggle */}
              <div className="vox-divider space-y-2.5 border-b pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="vox-text flex items-center gap-2 text-xs font-bold tracking-wider uppercase">
                    <Headphones className="h-4 w-4 text-[#0C66E4]" />
                    <span>Voice Assistant</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => setVoiceSimEnabled((prev) => !prev)}
                    title={
                      voiceSimEnabled
                        ? '2-Voice Simulator ON: Typed & demo commands speak aloud as a Technician, then VoxOps AI responds'
                        : '2-Voice Simulator OFF: Typed & demo commands execute silently without simulated user speech'
                    }
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      voiceSimEnabled ? 'vox-lozenge-brand' : 'vox-lozenge-neutral'
                    }`}
                  >
                    <Volume2 className="h-3 w-3 shrink-0" />
                    <span>{voiceSimEnabled ? 'Voice Sim: ON' : 'Voice Sim: OFF'}</span>
                  </button>
                </div>

                {/* 4-Mode Segmented Control + Voice Selector + Test Preview */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="Voice Engine Priority Mode"
                    className="vox-subtle-box inline-flex flex-wrap items-center rounded-lg p-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => setVoiceEngine('auto')}
                      title="Auto: Uses Local AI when ready, Instant Browser Voice while warming, or Gemini fallback"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-semibold transition ${
                        voiceEngine === 'auto' ? 'vox-btn-primary' : 'vox-text-secondary'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      Auto
                    </button>

                    <button
                      type="button"
                      disabled={localAiState.status === 'unavailable'}
                      onClick={() => {
                        setVoiceEngine('local_ai');
                        if (localAiState.status === 'idle') {
                          void ensureLocalAiPreload();
                        }
                      }}
                      title={
                        localAiState.status === 'unavailable'
                          ? localAiState.errorReason
                            ? `On-device Local AI unavailable (${localAiState.errorReason}). Instant Voice is active.`
                            : 'On-device Local AI is unavailable in this browser or network. Instant Voice is active.'
                          : localAiState.status === 'ready'
                            ? 'Use on-device Local AI voice directly'
                            : 'Warming Local AI in background — Instant Voice will speak until ready'
                      }
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        voiceEngine === 'local_ai' ? 'vox-btn-primary' : 'vox-text-secondary'
                      }`}
                    >
                      {voiceEngine === 'local_ai' && localAiState.status === 'loading' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Cpu className="h-3 w-3" />
                      )}
                      Local AI
                    </button>

                    <button
                      type="button"
                      disabled={!studioVoiceReady}
                      onClick={() => setVoiceEngine('gemini')}
                      title={
                        studioVoiceReady
                          ? 'Use cloud Studio Voice synthesis'
                          : 'Cloud Studio Voice is not configured'
                      }
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        voiceEngine === 'gemini' ? 'vox-btn-primary' : 'vox-text-secondary'
                      }`}
                    >
                      <Sparkles className="h-3 w-3" />
                      Gemini
                    </button>

                    <button
                      type="button"
                      onClick={() => setVoiceEngine('browser')}
                      title="Use instant browser neural voice (0 ms wait)"
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-semibold transition ${
                        voiceEngine === 'browser' ? 'vox-btn-primary' : 'vox-text-secondary'
                      }`}
                    >
                      Browser
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {voiceEngine === 'gemini' && (
                      <JiraDropdown
                        ariaLabel="Select Studio Voice Profile"
                        value={studioVoice}
                        options={studioVoiceOptions}
                        align="right"
                        compact
                        triggerMaxWidthClass="max-w-[100px]"
                        menuWidthClass="w-64"
                        onChange={(nextVoice) => setStudioVoice(nextVoice as GeminiVoiceId)}
                      />
                    )}

                    {voiceEngine === 'browser' && systemVoiceOptions.length > 0 && (
                      <JiraDropdown
                        ariaLabel="Select Browser Voice"
                        value={selectedBrowserVoiceUri}
                        options={systemVoiceOptions}
                        align="right"
                        compact
                        triggerMaxWidthClass="max-w-[130px]"
                        menuWidthClass="w-64"
                        onChange={(nextUri) => setSelectedBrowserVoiceUri(nextUri)}
                      />
                    )}

                    <button
                      type="button"
                      onClick={() => void handleTestVoice()}
                      disabled={voiceState === 'processing' || testingVoice || speechMuted}
                      title="Preview the voice engine currently selected by the Smart Auto-Voice Router"
                      className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                      Test
                    </button>
                  </div>
                </div>
              </div>

              {uploadModeActive ? (
                <ImageUploadPanel
                  tickets={tickets}
                  targetIssueKey={uploadTargetIssueKey}
                  onChangeTargetIssueKey={setUploadTargetIssueKey}
                  onUpload={handleUploadTicketImage}
                  onCancel={() => {
                    setUploadModeActive(false);
                    setVoiceState('idle');
                  }}
                />
              ) : (
                <>
                  <VoiceOrb
                    voiceState={voiceState}
                    liveSessionActive={handsFreeMode}
                    speechSupported={speechSupported}
                    interimTranscript={interimTranscript}
                    voiceSourceLabel={activeTtsLabel}
                    activeSpeakerRole={activeSpeakerRole}
                    spokenPreviewText={spokenPreviewText}
                    onOrbPress={handleOrbPress}
                    onStopSession={stopLiveSession}
                  />

                  {/* Command Input Bar with Primary 'Speak & Run' + Silent Run Fallback */}
                  <form onSubmit={handleTextSubmit} className="mt-2 flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
                    <input
                      ref={textInputRef}
                      type="text"
                      value={textInput}
                      onChange={(e) => setTextInput(e.target.value)}
                      placeholder='Type a Jira command (worklog, status, JQL, photo)...'
                      disabled={voiceState === 'processing'}
                      className="vox-input min-w-0 flex-1 rounded-lg px-3 py-2 text-xs sm:text-sm disabled:opacity-50"
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleSpeakAndRun}
                        disabled={!textInput.trim() || voiceState === 'processing'}
                        title="Speak this command aloud as a Technician while syncing Jira in parallel, then hear VoxOps AI reply"
                        className="vox-btn-primary inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>Speak &amp; Run</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleSilentRun}
                        disabled={!textInput.trim() || voiceState === 'processing'}
                        title="Run command silently (text only)"
                        aria-label="Run command silently"
                        className="vox-btn-secondary inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg px-2.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Send className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </form>
                </>
              )}

              {/* 11-Step Guided Voice Tour · 2-Voice Sim with Live Progress Tracking */}
              <div className="mt-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="vox-text-muted text-[10px] font-bold tracking-wider uppercase">
                    Guided Voice Tour · 2-Voice Sim
                  </p>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="vox-lozenge-brand rounded-full px-2 py-0.5 font-mono text-[10px] font-bold">
                      {completedTourSteps.length}/{guidedVoiceTourSteps.length} Completed
                    </span>
                    {completedTourSteps.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCompletedTourSteps([]);
                          setRunningTourStep(null);
                        }}
                        className="vox-text-muted cursor-pointer text-[11px] font-semibold underline-offset-2 transition hover:underline"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {guidedVoiceTourSteps.map((item) => {
                    const isCompleted = completedTourSteps.includes(item.step);
                    const isRunning = runningTourStep === item.step;
                    const isNext = !isRunning && !isCompleted && nextTourStep === item.step;
                    const isDanger = item.styleVariant === 'danger-chip';

                    const stateClasses = isRunning
                      ? 'vox-tour-chip-running'
                      : isCompleted
                        ? 'vox-tour-chip-done'
                        : isDanger
                          ? 'vox-lozenge-danger'
                          : 'vox-btn-brand-soft';

                    return (
                      <button
                        key={item.step}
                        type="button"
                        disabled={voiceState === 'processing' && !isRunning}
                        onClick={() => void handleRunTourStep(item.step, item.command)}
                        title={item.command}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-45 ${stateClasses} ${
                          isNext ? 'vox-tour-chip-next' : ''
                        }`}
                      >
                        {isRunning ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                        ) : isCompleted ? (
                          <span aria-hidden="true" className="font-bold">
                            ✓
                          </span>
                        ) : null}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Quick Voice-Ops Demo Commands */}
              <div className="mt-4">
                <p className="vox-text-muted mb-2 text-[11px] font-bold tracking-wider uppercase">
                  {currentIndustry.label} · Quick Commands
                </p>
                <div className="flex flex-col gap-1.5">
                  {resolvedSampleCommands.map((item) => (
                    <button
                      key={`${item.tag}-${item.command}`}
                      type="button"
                      disabled={voiceState === 'processing'}
                      onClick={() =>
                        void executeCommand(item.command, {
                          simulateUserVoice: voiceSimEnabledRef.current,
                        })
                      }
                      className="vox-btn-secondary flex cursor-pointer items-start gap-2 rounded-lg px-3 py-2 text-left text-xs leading-relaxed transition disabled:opacity-45"
                    >
                      <span
                        className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${
                          item.tag === 'AUTO-TRIAGE'
                            ? 'vox-lozenge-danger'
                            : item.tag === 'MULTI-ACTION'
                              ? 'vox-lozenge-success'
                              : item.tag === 'VOICE-JQL'
                                ? 'vox-lozenge-purple'
                                : item.tag === 'BRIEFING'
                                  ? 'vox-lozenge-warning'
                                  : item.tag === 'PHOTO'
                                    ? 'vox-lozenge-success'
                                    : item.tag === 'GRID VIEW'
                                      ? 'vox-lozenge-purple'
                                      : 'vox-lozenge-brand'
                        }`}
                      >
                        {item.tag}
                      </span>
                      <span className="vox-text-secondary">&ldquo;{item.command}&rdquo;</span>
                    </button>
                  ))}
                </div>
              </div>
              {/* Compact 1-Click Dynamic View Voice Chips */}
              <div className="mt-3">
                <p className="vox-text-muted mb-1.5 text-[10px] font-bold tracking-wider uppercase">
                  Dynamic Voice Views · 1-Click Demo
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {dynamicViewQuickChips.map((chip) => (
                    <button
                      key={chip.command}
                      type="button"
                      disabled={voiceState === 'processing'}
                      onClick={() =>
                        void executeCommand(chip.command, {
                          simulateUserVoice: voiceSimEnabledRef.current,
                        })
                      }
                      className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-45 ${
                        chip.command === 'Code Red mode'
                          ? 'vox-lozenge-danger'
                          : 'vox-btn-secondary'
                      }`}
                    >
                      &ldquo;{chip.label}&rdquo;
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Activity & Spoken Confirmation Log (Clean — Zero Model Identifiers) */}
            <div className="vox-panel flex flex-1 flex-col rounded-xl p-4 sm:p-5">
              <div className="vox-divider flex items-center justify-between border-b pb-2.5">
                <h2 className="vox-text text-xs font-bold tracking-wider uppercase">
                  Activity Log
                </h2>
                <span className="vox-text-muted font-mono text-[11px]">
                  {conversation.length} event{conversation.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="vox-scroll vox-telemetry-scroll mt-3 max-h-[250px] space-y-2.5 overflow-y-auto pr-1">
                {conversation.length === 0 ? (
                  <div className="vox-subtle-box vox-text-muted rounded-lg border-dashed px-4 py-6 text-center text-xs">
                    Tap Talk, open Shift Briefing, or run a quick command above. Every Jira action and spoken confirmation is logged here.
                  </div>
                ) : (
                  conversation.map((item) => (
                    <div
                      key={item.id}
                      className={`vox-card-enter rounded-lg p-3 ${
                        item.isError ? 'vox-lozenge-danger' : 'vox-subtle-box'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="vox-text-muted font-mono">{item.timestamp}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.actionBadge && (
                            <span
                              className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                                item.isError
                                  ? 'vox-lozenge-danger'
                                  : item.autoTriagedSafety
                                    ? 'vox-lozenge-danger'
                                    : 'vox-lozenge-brand'
                              }`}
                            >
                              {item.actionBadge}
                            </span>
                          )}
                          {typeof item.clicksSaved === 'number' && item.clicksSaved > 0 && (
                            <span className="vox-lozenge-success inline-flex items-center gap-0.5 rounded px-2 py-0.5 font-mono text-[10px] font-bold">
                              <Zap className="h-2.5 w-2.5" />
                              {item.clicksSaved} saved
                            </span>
                          )}
                        </div>
                      </div>

                      {item.actionBadges && item.actionBadges.length > 1 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {item.actionBadges.map((b) => (
                            <span
                              key={b}
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                b.includes('AUTO-TRIAGED')
                                  ? 'vox-lozenge-danger'
                                  : 'vox-lozenge-success'
                              }`}
                            >
                              {b}
                            </span>
                          ))}
                        </div>
                      )}

                      <p className="vox-text-secondary mt-2 text-xs">
                        <span className="vox-text font-semibold">You:</span> &ldquo;{item.userText}&rdquo;
                      </p>
                      <p className="vox-text mt-1 text-xs font-medium leading-relaxed sm:text-[13px]">
                        <span className="font-bold text-[#0C66E4]">VoxOps:</span> {item.assistantReply}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* RIGHT COLUMN: Live 12-Field Jira Work Queue */}
          <div className="min-w-0 lg:col-span-7 xl:col-span-8">
            <TicketCardFeed
              tickets={tickets}
              scopeLabel={scopeLabel}
              activeJql={activeJql}
              loading={loadingTickets}
              viewMode={viewMode}
              gridFilter={gridFilter}
              focusIssueKey={focusIssueKey}
              focusElapsedSeconds={focusElapsedSeconds}
              focusTimerRunning={focusTimerRunning}
              highlightedIssueKey={highlightedIssueKey}
              highlightType={highlightType}
              highlightedBadges={highlightedBadges}
              worklogPromptIssueKey={worklogPromptIssueKey}
              updatingIssueKey={updatingIssueKey}
              onChangeViewMode={handleChangeViewMode}
              onChangeGridFilter={setGridFilter}
              onSelectFocusIssueKey={handleSelectFocusTicket}
              onToggleFocusTimer={() => setFocusTimerRunning((prev) => !prev)}
              onAddFocusFiveMinutes={() => setFocusElapsedSeconds((prev) => prev + 300)}
              onCompleteFocusTicket={(key, dur) => void handleCompleteFocusTicket(key, dur)}
              onRunVoiceCommand={(cmd) =>
                void executeCommand(cmd, { simulateUserVoice: voiceSimEnabledRef.current })
              }
              onRefresh={() => void refreshTickets()}
              onResetFilter={() => void refreshTickets(undefined, true)}
              onSelectForComment={handleSelectForComment}
              onQuickTransition={(key, status) =>
                void runQuickTicketUpdate({
                  issueKey: key,
                  userLabel: `Move ${key} to ${status}`,
                  targetStatus: status,
                })
              }
              onQuickLogWork={(key, duration) =>
                void runQuickTicketUpdate({
                  issueKey: key,
                  userLabel: `Log ${duration} on ${key}`,
                  timeSpent: duration,
                })
              }
              onDismissWorklogPrompt={() => setWorklogPromptIssueKey('')}
            />
          </div>
        </main>
      </div>
    </div>
  );
}
