export type AgentId =
  | 'orchestrator'
  | 'research'
  | 'coding'
  | 'architect'
  | 'planner'
  | 'writer'
  | 'curator'
  | 'exam_prep';

export type RoutingCategory =
  | 'Chat'
  | 'Research'
  | 'Coding'
  | 'Task'
  | 'Memory'
  | 'Automation';

export interface WhyTraceStep {
  stage: 'route' | 'memory' | 'library' | 'plan' | 'model' | 'tool' | 'fallback';
  title: string;
  detail: string;
  status?: 'ok' | 'info' | 'skipped' | 'failed';
}

export interface TurnWhyTrace {
  routingCategory: RoutingCategory;
  agentId: AgentId;
  agentName: string;
  routingReason: string;
  matchedSignals?: string[];
  fastPath: boolean;
  modelUsed: string;
  recalledMemoryCount: number;
  geminiCallCount: number;
  durationMs: number;
  steps: WhyTraceStep[];
}

export type MemoryTier = 'core' | 'episodic' | 'procedural' | 'working';

export type MemoryCategory =
  | 'preference'
  | 'fact'
  | 'project'
  | 'device'
  | 'workflow';

export interface MemoryItem {
  id: string;
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  tags: string[];
  importance: 1 | 2 | 3 | 4 | 5;
  pinned: boolean;
  accessCount: number;
  sourceAgent: AgentId | 'user';
  createdAt: string;
  updatedAt: string;
}

export type TaskPriority = 'low' | 'medium' | 'high';
export type TaskStatus = 'pending' | 'in_progress' | 'completed';
export type TaskKind = 'task' | 'reminder';
export type ReminderRepeat = 'none' | 'daily' | 'weekly';

export interface TaskItem {
  id: string;
  title: string;
  notes: string;
  priority: TaskPriority;
  status: TaskStatus;
  dueLabel: string;
  kind?: TaskKind;
  remindAt?: string | null;
  repeat?: ReminderRepeat;
  snoozedUntil?: string | null;
  triggeredAt?: string | null;
  missed?: boolean;
  agentId: AgentId | 'user';
  createdAt: string;
  updatedAt: string;
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  tags: string[];
  sourceAgent: AgentId | 'user';
  createdAt: string;
  updatedAt: string;
}

export interface PendingAction {
  id: string;
  actionType: 'external_message' | 'save_preference' | 'external_request' | 'delete_task';
  title: string;
  target: string;
  summary: string;
  payload: Record<string, unknown>;
  requestedByAgent: AgentId;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt: string | null;
}

export interface SecuritySettings {
  requireExternalApproval: boolean;
  requireMemoryApproval: boolean;
  allowWebGrounding: boolean;
  liteMode?: boolean;
  showFollowUps?: boolean;
  shareCrossAgentContext?: boolean;
  autoGroqFallback?: boolean;
  openRouterModel?: string;
}

export interface OpenRouterFreeModel {
  id: string;
  name: string;
  contextLength: number | null;
  pricing: {
    prompt: string;
    completion: string;
  };
}

export type FreeTierModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';

export interface AgentConfig {
  id: AgentId;
  name: string;
  role: string;
  description: string;
  model: FreeTierModelId;
  thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  enableSearchGrounding: boolean;
  enableMemoryTools: boolean;
  enableTaskTools: boolean;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  enabled: boolean;
  runCount: number;
  lastRunAt: string | null;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export type LibraryDocKind = 'note' | 'pdf' | 'text';

export type ExamCourse = 'BA' | 'Veterinary AHDP';

export type ExamMaterialType = 'syllabus' | 'notes' | 'question_paper';

export type ExamPrepMode =
  | 'explain_hinglish'
  | 'short_answer'
  | 'long_answer'
  | 'mcq_quiz'
  | 'revision_notes'
  | 'study_plan';

export interface LibraryChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  sectionTitle: string;
  chunkIndex: number;
  text: string;
  embedding?: number[];
  keywords: string[];
}

export interface LibraryDocument {
  id: string;
  title: string;
  kind: LibraryDocKind;
  fileName?: string;
  sizeBytes: number;
  chunkCount: number;
  embeddingModel?: string | null;
  tags: string[];
  examCourse?: ExamCourse;
  examYear?: string;
  examSubject?: string;
  examMaterialType?: ExamMaterialType;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryCitation {
  documentId: string;
  documentTitle: string;
  sectionTitle: string;
  chunkIndex: number;
  snippet: string;
  score: number;
}

export type ResearchMode = 'quick' | 'deep';

export type ToolVerificationStatus = 'verified' | 'queued' | 'skipped' | 'failed';

export interface AgentToolExecution {
  name: string;
  summary: string;
  status?: ToolVerificationStatus;
  verified?: boolean;
  detail?: string;
  agentId?: AgentId;
}

export interface ExecutionPlanStep {
  step: string;
  agentId: AgentId;
  toolHint?: string;
}

export interface MemorySearchResult {
  memory: MemoryItem;
  score: number;
  matchedTerms: string[];
}

export interface ImageAttachment {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataBase64: string;
}

export interface UploadedFileRef {
  name: string;
  mimeType: string;
  kind: 'image' | 'text' | 'code' | 'pdf';
  sizeBytes: number;
  fileUri: string;
  geminiFileName?: string;
  uploadedAt: string;
  expiresAt: string;
}

export interface FileAttachment {
  name: string;
  mimeType: string;
  kind: 'image' | 'text' | 'code' | 'pdf';
  sizeBytes: number;
  uploadId?: string;
  thumbnailUrl?: string;
  dataBase64?: string;
  textContent?: string;
  fileUri?: string;
  geminiFileName?: string;
  uploadedAt?: string;
  expiresAt?: string;
  storageMode?: 'inline' | 'files_api';
}

export type ChunkUploadStage =
  | 'idle'
  | 'uploading'
  | 'processing'
  | 'active'
  | 'paused'
  | 'cancelled'
  | 'error';

export interface UploadInitResponse {
  ok: true;
  uploadId: string;
  chunkSizeBytes: number;
  maxBytes: number;
  expiresInMinutes: number;
}

export interface UploadStatusResponse {
  ok: true;
  uploadId: string;
  name: string;
  kind: 'image' | 'text' | 'code' | 'pdf';
  mimeType: string;
  receivedBytes: number;
  nextChunkIndex: number;
  chunkSizeBytes: number;
  status: 'uploading' | 'completing' | 'processing' | 'active' | 'cancelled' | 'error';
  error?: string;
  result?: UploadedFileRef;
}

export interface SavedMemoryEvent {
  id: string;
  title: string;
  content: string;
  action: 'saved' | 'updated';
}

export interface PendingMemorySuggestion {
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  importance: number;
  pinned: boolean;
  tags: string[];
  reason: 'unsure' | 'sensitive';
  existingId?: string;
}

export type ChatMode = 'general' | 'coding' | 'research';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  agentId: AgentId;
  agentName: string;
  routingCategory?: RoutingCategory;
  routingReason?: string;
  whyTrace?: TurnWhyTrace;
  researchMode?: ResearchMode;
  searchQueries?: string[];
  subtasks?: string[];
  planSteps?: ExecutionPlanStep[];
  delegatedAgents?: AgentId[];
  modelUsed?: string;
  provider?: 'gemini' | 'groq' | 'openrouter' | 'claude' | 'grok' | 'local';
  toolsUsed?: AgentToolExecution[];
  sources?: GroundingSource[];
  libraryCitations?: LibraryCitation[];
  recalledMemoryIds?: string[];
  savedMemoryEvents?: SavedMemoryEvent[];
  pendingMemorySuggestions?: PendingMemorySuggestion[];
  attachmentName?: string;
  uploadedFileRef?: UploadedFileRef;
  pendingActionIds?: string[];
  followUps?: string[];
  createdAt: string;
}

export interface ConversationSession {
  id: string;
  title: string;
  chatMode?: ChatMode;
  activeAgentId: AgentId | 'auto';
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunRecord {
  id: string;
  agentId: AgentId;
  agentName: string;
  routingCategory?: RoutingCategory;
  routingReason: string;
  toolsUsed: string[];
  delegatedAgents?: AgentId[];
  modelUsed?: string;
  provider?: 'gemini' | 'groq' | 'openrouter' | 'claude' | 'grok' | 'local';
  durationMs: number;
  status: 'ok' | 'error';
  createdAt: string;
}

export type VoiceLanguage = 'bilingual' | 'en-IN' | 'en-US' | 'hi-IN';

export type VoiceStyle = 'friendly' | 'professional' | 'tyler' | 'default';

export interface VoiceSettings {
  ttsEnabled: boolean;
  ttsEngine: 'gemini' | 'browser';
  ttsEngineUserSelected?: boolean;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  voiceStyle?: VoiceStyle;
  voiceStyleUserSelected?: boolean;
  browserVoiceName?: string;
  browserVoiceLang?: string;
  browserVoiceURI?: string;
  recognitionLang?: VoiceLanguage;
  autoSendVoice: boolean;
  autoSendVoiceUserSelected?: boolean;
  silenceWaitSec?: number;
  handsFreeMode: boolean;
  speechRate: number;
  speechPitch?: number;
}

export interface GeminiCallTiming {
  round: number;
  model: string;
  firstTokenMs: number | null;
  totalMs: number;
}

export interface TurnTimingMetrics {
  id?: string;
  agentId?: AgentId;
  promptPreview: string;
  fastPath: boolean;
  modelUsed: string;
  memoryLookupMs: number;
  memoryCacheHit: boolean;
  planningMs: number;
  geminiCalls: GeminiCallTiming[];
  firstTokenMs: number | null;
  totalMs: number;
  speechStartMs?: number | null;
  recalledMemoryCount?: number;
  historyCount?: number;
  timestamp: string;
}

export type SensitiveDataKind = 'password' | 'otp' | 'card' | 'aadhaar' | 'pan';

export interface SensitiveDataMatch {
  kind: SensitiveDataKind;
  label: string;
}

export interface FallbackStatusInfo {
  active: boolean;
  reason: string;
  toModel?: string;
  timestamp: string;
}

export interface FreeQuotaGuardStatus {
  dailyRequestsUsed: number;
  dailyRequestsLimit: number;
  warningThreshold: number;
  guardActive: boolean;
  notice: string | null;
  lastSwitchedAt: string | null;
}

export interface ApiQuotaTelemetry {
  dateIst: string;
  totalCalls: number;
  callsByModel: Record<string, number>;
  errors429Count: number;
  last429At: string | null;
}

export interface HealthStatusSnapshot {
  ok: boolean;
  geminiConfigured: boolean;
  groqConfigured?: boolean;
  openRouterConfigured?: boolean;
  tavilyConfigured?: boolean;
  authConfigured: boolean;
  liteMode?: boolean;
  defaultFastModel: FreeTierModelId;
  complexModel: FreeTierModelId;
  lastModelUsed: string;
  fallbackStatus?: FallbackStatusInfo | null;
  quotaGuard?: FreeQuotaGuardStatus;
  quotaTelemetry?: ApiQuotaTelemetry;
  memoryCount: number;
  remindersCount?: number;
  pendingRemindersCount?: number;
  missedRemindersCount?: number;
  memoryCacheHits: number;
  memoryCacheMisses: number;
  libraryDocumentsCount?: number;
  libraryChunksCount?: number;
  libraryTotalBytes?: number;
  libraryFormattedSize?: string;
  libraryEmbeddedChunksCount?: number;
  lastError: { message: string; context: string; timestamp: string } | null;
  lastBackupAt?: string | null;
  timestamp: string;
}

export type AutomationStepKind =
  | 'read_tasks_reminders'
  | 'create_task'
  | 'create_reminder'
  | 'search_web'
  | 'summarize'
  | 'speak';

export type AutomationTriggerType = 'button' | 'voice' | 'schedule';

export interface AutomationStepSpec {
  id: string;
  kind: AutomationStepKind;
  label: string;
  params?: {
    title?: string;
    dueLabel?: string;
    remindAtText?: string;
    query?: string;
    prompt?: string;
    repeat?: ReminderRepeat;
  };
}

export interface AutomationRoutine {
  id: string;
  title: string;
  description: string;
  plainText: string;
  voiceTrigger: string;
  scheduleEnabled: boolean;
  scheduleTimeIst: string;
  lastScheduledRunDateIst?: string | null;
  steps: AutomationStepSpec[];
  builtIn?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationStepLog {
  stepId: string;
  kind: AutomationStepKind;
  label: string;
  status: 'completed' | 'failed' | 'skipped' | 'stopped';
  detail: string;
  output?: string;
  executedAt: string;
}

export interface AutomationRunLog {
  id: string;
  routineId: string;
  routineTitle: string;
  trigger: AutomationTriggerType;
  status: 'completed' | 'partial' | 'stopped' | 'failed';
  confirmedWrites: boolean;
  startedAt: string;
  finishedAt: string;
  steps: AutomationStepLog[];
  summary: string;
}

export type NudgeKind = 'water' | 'break' | 'sleep';

export interface NudgePreference {
  enabled: boolean;
  timeIst: string; // HH:MM (24h IST)
}

export interface NudgeSettings {
  water: NudgePreference;
  break: NudgePreference;
  sleep: NudgePreference;
  speakAloud?: boolean;
  firedDateIst?: string | null;
  firedTodayCount?: number;
  lastFiredKinds?: Partial<Record<NudgeKind, string>>;
}

export interface ActiveInAppNudge {
  kind: NudgeKind;
  title: string;
  message: string;
  scheduledTimeIst: string;
  triggeredAt: string;
  countToday: number;
  maxPerDay: number;
}

export interface TodaySummarySnapshot {
  istDateKey: string;
  istDateTimeLabel: string;
  greeting: string;
  tasksDueToday: TaskItem[];
  remindersToday: TaskItem[];
  missedReminders: TaskItem[];
  suggestion: string;
  nudgesEnabledCount: number;
  nudgesUsedToday: number;
  nudgesRemainingToday: number;
}

export interface WeeklySummaryReport {
  windowLabel: string;
  completedTasks: TaskItem[];
  completedReminders: TaskItem[];
  completedRoutinesCount: number;
  slippedItems: Array<{
    task: TaskItem;
    reason: string;
  }>;
  nextActions: Array<{
    task: TaskItem;
    reason: string;
  }>;
  plainText: string;
}

export type FocusPhase = 'focus' | 'break' | 'long_break';

export interface FocusConfig {
  focusMinutes: number;
  breakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
  spokenAlerts: boolean;
  autoStartNextPhase: boolean;
}

export interface FocusTimerState {
  config: FocusConfig;
  phase: FocusPhase;
  status: 'idle' | 'running' | 'paused';
  phaseStarted: boolean;
  totalDurationMs: number;
  remainingMs: number;
  phaseEndsAtMs: number | null;
  completedPomodoros: number;
  totalFocusedMinutes: number;
  focusLabel: string;
  linkedTaskId: string | null;
}

export interface StudyQuizQuestion {
  id: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
}

export interface StudyFlashcard {
  id: string;
  front: string;
  back: string;
}

export interface StudyPack {
  id: string;
  title: string;
  sourceLabel: string;
  topic: string;
  summary: string;
  keyPoints: string[];
  quiz: StudyQuizQuestion[];
  flashcards: StudyFlashcard[];
  modelUsed: string;
  generatedAt: string;
}

export interface WorkspaceState {
  memories: MemoryItem[];
  tasks: TaskItem[];
  notes: NoteItem[];
  pendingActions: PendingAction[];
  agents: AgentConfig[];
  sessions: ConversationSession[];
  activeSessionId: string;
  voiceSettings: VoiceSettings;
  securitySettings: SecuritySettings;
  nudgeSettings?: NudgeSettings;
  agentRuns: AgentRunRecord[];
  routines?: AutomationRoutine[];
  automationRuns?: AutomationRunLog[];
  lastBackupAt?: string | null;
}
