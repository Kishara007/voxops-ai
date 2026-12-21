export interface JiraUser {
  accountId: string;
  displayName: string;
  avatarUrl: string;
}

export interface JiraProject {
  key: string;
  name: string;
  projectTypeKey: string;
}

export interface JiraIssueLink {
  type: string;
  relation: string;
  key: string;
  summary: string;
  direction: 'outward' | 'inward';
}

export interface JiraTicket {
  id: string;
  key: string;
  summary: string;
  description: string;
  status: string;
  statusCategory: 'new' | 'indeterminate' | 'done' | string;
  priority: string;
  issueType: string;
  assignee: string;
  assigneeAccountId?: string;
  reporter: string;
  labels: string[];
  dueDate: string;
  isOverdue: boolean;
  timeSpent: string;
  timeSpentSeconds: number;
  issueLinks: JiraIssueLink[];
  attachmentCount?: number;
  projectKey: string;
  projectName: string;
  updated: string;
  created: string;
}

export type TicketScopeLabel = 'assigned' | 'workspace' | 'filtered';

export type TicketViewMode =
  | 'list'
  | 'github_grid'
  | 'focus'
  | 'kanban'
  | 'blocker_map'
  | 'analytics'
  | 'code_red';

export type GitHubGridFilter = 'all' | 'open' | 'in_progress' | 'done' | 'high_priority';

export type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking';

export type VoiceEngineMode = 'auto' | 'local_ai' | 'gemini' | 'browser';

export type LocalAiStatus = 'idle' | 'loading' | 'ready' | 'unavailable';

export interface LocalAiState {
  status: LocalAiStatus;
  progress: number;
  device?: 'webgpu' | 'cpu';
  errorReason?: string;
}

export type GeminiVoiceId = 'Kore' | 'Aoede' | 'Zephyr' | 'Puck' | 'Charon' | 'Fenrir';

export interface GeminiVoiceOption {
  id: GeminiVoiceId;
  label: string;
  tone: string;
}

export interface SynthesizeSpeechResponse {
  ok: boolean;
  error?: string;
  audioBase64?: string;
  mimeType?: string;
  voiceName?: string;
  ttsModel?: string;
}

export type HighlightType = 'created' | 'commented' | 'status' | 'listed' | '';

export type IndustryId = 'factory' | 'healthcare' | 'kitchen';

export interface SampleCommandItem {
  tag: string;
  command: string;
}

export interface IndustryPreset {
  id: IndustryId;
  label: string;
  roleLabel: string;
  tagline: string;
  sampleCommands: SampleCommandItem[];
}

export interface ActionSummaryItem {
  type: string;
  status: 'succeeded' | 'skipped' | 'failed';
  badge: string;
  detail: string;
  issueKey: string;
}

export interface BriefingStats {
  totalOpen: number;
  highPriorityCount: number;
  overdueCount: number;
  inProgressCount: number;
  blockedCount: number;
  topIssueKey?: string;
  topIssueSummary?: string;
  topIssueStatus?: string;
  topIssuePriority?: string;
}

export interface ConversationEntry {
  id: string;
  timestamp: string;
  userText: string;
  assistantReply: string;
  intent?: string;
  actionBadge?: string;
  actionBadges?: string[];
  clicksSaved?: number;
  autoTriagedSafety?: boolean;
  highlightedIssueKey?: string;
  aiEngine?: 'gemini' | 'fallback';
  modelUsed?: string;
  isError?: boolean;
}

export interface InitialStateResponse {
  ok: boolean;
  error?: string;
  user: JiraUser | null;
  projects: JiraProject[];
  defaultProjectKey: string;
  tickets: JiraTicket[];
  scopeLabel: TicketScopeLabel;
  activeJql?: string;
  geminiConfigured: boolean;
}

export interface ListTicketsResponse {
  ok: boolean;
  error?: string;
  warning?: string;
  tickets: JiraTicket[];
  scopeLabel?: TicketScopeLabel;
  activeJql?: string;
}

export interface ShiftBriefingResponse {
  ok: boolean;
  error?: string;
  intent?: string;
  spokenReply: string;
  briefingStats?: BriefingStats;
  clicksSaved?: number;
  tickets?: JiraTicket[];
  updatedTicket?: JiraTicket;
  scopeLabel?: TicketScopeLabel;
  highlightedIssueKey?: string;
  highlightType?: HighlightType;
  actionBadge?: string;
  actionBadges?: string[];
}

export interface ProcessVoiceResponse {
  ok: boolean;
  error?: string;
  intent?: string;
  viewMode?: TicketViewMode | null;
  focusIssueKey?: string | null;
  clearFocusMode?: boolean;
  gridFilter?: GitHubGridFilter | null;
  targetIssueKey?: string | null;
  autoTriagedSafety?: boolean;
  createdTicket?: JiraTicket;
  updatedTickets?: JiraTicket[];
  spokenReply: string;
  tickets?: JiraTicket[];
  scopeLabel?: TicketScopeLabel;
  activeJql?: string;
  briefingStats?: BriefingStats;
  actionSummary?: ActionSummaryItem[];
  actionsExecuted?: ActionSummaryItem[];
  clicksSaved?: number;
  needsWorklogPrompt?: boolean;
  worklogPromptIssueKey?: string;
  highlightedIssueKey?: string;
  highlightType?: HighlightType;
  actionBadge?: string;
  actionBadges?: string[];
  aiEngine?: 'gemini' | 'fallback';
  modelUsed?: string;
  warning?: string;
}

export interface UploadTicketImageResponse {
  ok: boolean;
  error?: string;
  issueKey?: string;
  attachmentId?: string;
  fileName?: string;
  clicksSaved?: number;
  tickets?: JiraTicket[];
  updatedTicket?: JiraTicket;
  scopeLabel?: TicketScopeLabel;
  highlightedIssueKey?: string;
  highlightType?: HighlightType;
  actionBadge?: string;
  actionBadges?: string[];
  spokenReply?: string;
}

export interface QuickUpdateResponse {
  ok: boolean;
  error?: string;
  tickets?: JiraTicket[];
  updatedTicket?: JiraTicket;
  actionsExecuted?: ActionSummaryItem[];
  clicksSaved?: number;
  needsWorklogPrompt?: boolean;
  worklogPromptIssueKey?: string;
  highlightedIssueKey?: string;
  highlightType?: HighlightType;
  actionBadges?: string[];
  spokenReply?: string;
}

/* Browser Web Speech API declarations (not always present in default lib.dom.d.ts) */
export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

export interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: ((this: SpeechRecognitionLike, ev: Event) => void) | null;
  onend: ((this: SpeechRecognitionLike, ev: Event) => void) | null;
  onerror: ((this: SpeechRecognitionLike, ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((this: SpeechRecognitionLike, ev: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}
