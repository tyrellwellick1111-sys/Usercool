import 'dotenv/config';
import { normalizeNaturalTyposPreservingLiterals } from './src/shared/memoryCaptureUtils.ts';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  buildRealTurnWhyTrace,
  buildStructuredExecutionPlan,
  classifyAgentIntent,
  createRateLimiterStore,
  detectSensitiveData,
  evaluateMathExpression,
  extractSafeErrorTelemetry,
  filterSafeImportedMemories,
  findExactTaskMatch,
  getDefaultAttachmentPrompt,
  hasDuplicateMemoryTitle,
  isSimpleChatPrompt,
  isValidRecordId,
  normalizeResearchMode,
  parseGeminiErrorDetails,
  type RoutingDecision,
  sanitizeText,
  selectModelForTurn,
  validateAudioPayload,
  validateFileAttachment,
  validateImageAttachment,
  validateMemoryPayload,
  validateNotePayload,
  validateTaskPayload,
  verifyToolExecution,
} from './src/shared/jarvisLogic.ts';
import {
  buildTranscriptionPrompt,
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceLanguage,
  normalizeVoiceStyle,
  sanitizeTextForSpeech,
} from './src/shared/voiceUtils.ts';
import {
  computeNextRepeatIso,
  formatIstDueLabel,
  reconcileMissedReminders,
  tryHandleNaturalTaskReminderCommand,
} from './src/shared/reminderUtils.ts';
import {
  DAILY_BRIEFING_ROUTINE_ID,
  getIstDateKey,
  isValidIstScheduleTime,
  routineRequiresWriteConfirmation,
  validateRoutinePayload,
} from './src/shared/automationUtils.ts';
import {
  buildFullBackupPayload,
  validateAndApplyBackupToWorkspace,
} from './src/shared/backupUtils.ts';
import {
  NUDGE_KINDS,
  normalizeNudgeSettings,
  recordNudgeFired,
  tryHandleWeeklySummaryCommand,
} from './src/shared/proactiveUtils.ts';
import {
  getDefaultChatModeForAgent,
  getDefaultSessionTitleForAgent,
} from './src/shared/followUpAndAgentChatUtils.ts';
import { isTavilyConfigured } from './server/tavilySearch.ts';
import {
  evaluateQuotaGuard,
  resolveModelWithQuotaGuard,
  serverQuotaTracker,
} from './src/shared/quotaGuardUtils.ts';
import {
  collectUniqueGeminiFileRefs,
  computeGeminiExpiryIso,
  extractGeminiFileName,
} from './src/shared/uploadUtils.ts';
import {
  MAX_RAW_CHUNK_BYTES,
  type UploadHttpError,
  uploadManager,
} from './server/uploadManager.ts';
import type {
  AgentId,
  AgentRunRecord,
  AutomationRoutine,
  AutomationTriggerType,
  ChatMessage,
  ConversationSession,
  FallbackStatusInfo,
  FileAttachment,
  FreeTierModelId,
  HealthStatusSnapshot,
  ImageAttachment,
  MemoryCategory,
  MemoryItem,
  MemoryTier,
  NudgeKind,
  ReminderRepeat,
} from './src/shared/types.ts';
import {
  type AgentTurnOutput,
  consolidateSessionMemories,
  getMemoryCacheStats,
  runAgentTurn,
  runGroqFallbackTurn,
  runOpenRouterFallbackTurn,
  searchMemoriesCached,
} from './server/agentEngine.ts';
import { createOpenRouterProvider } from './server/providers/openrouterProvider.ts';
import { createDefaultProviderRegistry } from './server/providers/registry.ts';
import {
  DEFAULT_OPENROUTER_FREE_MODEL,
  isGroqFallbackEligibleError,
  isStrictFreeOpenRouterModel,
  normalizeOpenRouterFreeModelId,
  resolveRequestedChatProvider,
} from './src/shared/providerUtils.ts';
import {
  AutomationConfirmationError,
  AutomationValidationError,
  executeAutomationRoutine,
} from './server/automationEngine.ts';
import {
  assertProductionSecrets,
  createLoginLockoutStore,
  extractBearerToken,
  getClientIpKey,
  getConfiguredEnvPasscode,
  hashPasscode,
  issueSessionToken,
  revokeSessionToken,
  validatePasscodeStrength,
  verifyEnvPasscode,
  verifyPasscodeHash,
  verifySessionToken,
} from './server/auth.ts';
import {
  applySecurityHeaders,
  createApiCorsAndCsrfMiddleware,
} from './server/securityHeaders.ts';
import { ai, isGeminiConfigured, ttsAi, withGeminiRetry } from './server/geminiClient.ts';
import {
  isExplicitLibraryQuery,
  shouldQueryLibraryForPrompt,
  TOP_LIBRARY_CHUNKS,
} from './src/shared/libraryUtils.ts';
import {
  claimAdminAuthHash,
  createId,
  getAdminAuthHash,
  mergeAgentStats,
  readWorkspace,
  updateWorkspace,
} from './server/memoryStore.ts';
import {
  addLibraryDocumentToStore,
  computeLibraryStats,
  deleteLibraryDocumentFromStore,
  readLibrary,
  searchLibraryHybrid,
  stripChunkEmbedding,
} from './server/libraryStore.ts';
import { generateStudyPack } from './server/studyEngine.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const VALID_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
const VALID_THINKING = new Set(['LOW', 'MEDIUM', 'HIGH']);
const VALID_AGENT_IDS = new Set([
  'auto',
  'orchestrator',
  'research',
  'coding',
  'architect',
  'planner',
  'writer',
  'curator',
  'exam_prep',
]);

// Bounded in-memory rate limiter for API endpoints
const rateLimiter = createRateLimiterStore(60_000, 2000);
// Bounded in-memory login lockout: 5 wrong attempts -> 15-minute block per client IP
const loginLockout = createLoginLockoutStore();

function rateLimit(maxPerMinute: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${getClientIpKey(req.ip)}:${req.baseUrl}${req.path}`;
    const decision = rateLimiter.consume(key, maxPerMinute);
    res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit reached. Please wait a few seconds before sending another request.',
      });
      return;
    }
    next();
  };
}

let lastModelUsed = 'gemini-3.5-flash-lite';
let lastFallbackStatus: FallbackStatusInfo | null = null;
let lastServerError: { message: string; context: string; timestamp: string } | null =
  null;

function getActiveQuotaGuardStatus() {
  const quotaSnap = serverQuotaTracker.getSnapshot(new Date());
  return evaluateQuotaGuard({
    dailyRequestsUsed: quotaSnap.totalCalls,
    quotaErrorEncounteredToday: quotaSnap.errors429Count > 0,
    lastSwitchedAt: quotaSnap.last429At,
  });
}

function updateModelAndFallbackTelemetry(
  turnResult: Pick<AgentTurnOutput, 'modelUsed' | 'toolsUsed'>
) {
  lastModelUsed = turnResult.modelUsed;
  const fallbackTool = turnResult.toolsUsed.find(
    (t) =>
      t.name === 'model_quota_fallback' ||
      t.name === 'web_grounding_fallback' ||
      t.name === 'provider_fallback_groq'
  );
  if (fallbackTool) {
    lastFallbackStatus = {
      active: true,
      reason: fallbackTool.summary,
      toModel: turnResult.modelUsed,
      timestamp: new Date().toISOString(),
    };
  } else if (turnResult.modelUsed !== 'local-command') {
    lastFallbackStatus = {
      active: false,
      reason: 'Primary model active (no fallback needed)',
      toModel: turnResult.modelUsed,
      timestamp: new Date().toISOString(),
    };
  }
}

function formatGeminiError(
  err: unknown,
  context = 'gemini'
): { status: number; message: string; isSearchGroundingUnavailable?: boolean } {
  console.error('[Jarvis API Error]', context, extractSafeErrorTelemetry(err));
  const parsed = parseGeminiErrorDetails(err);
  lastServerError = {
    message: parsed.message,
    context,
    timestamp: new Date().toISOString(),
  };
  return parsed;
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req.headers.authorization);
  const payload = verifySessionToken(token);
  if (!payload || !token) {
    res.status(401).json({
      error: 'Authentication required. Unlock the workspace to continue.',
    });
    return;
  }
  res.locals.authUserKey = crypto
    .createHash('sha256')
    .update(token)
    .digest('hex')
    .slice(0, 24);
  next();
}

function getAuthUserKey(res: Response): string {
  return typeof res.locals.authUserKey === 'string' && res.locals.authUserKey
    ? res.locals.authUserKey
    : 'default-user';
}

function requireValidIdParam(req: Request, res: Response, next: NextFunction) {
  if (!isValidRecordId(req.params.id)) {
    res.status(400).json({ error: 'Invalid record identifier.' });
    return;
  }
  next();
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

async function startServer() {
  if (IS_PROD) {
    const secretCheck = assertProductionSecrets(process.env);
    if (!secretCheck.ok) {
      for (const msg of secretCheck.errors) {
        console.error(`[Jarvis Startup Security] ${msg}`);
      }
      throw new Error(
        'Refusing to start in production: missing or weak ADMIN_PASSCODE / SESSION_SECRET.'
      );
    }
  }

  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    applySecurityHeaders(req, res, { isProd: IS_PROD });
    next();
  });
  app.use('/api', createApiCorsAndCsrfMiddleware());

  const openRouterProvider = createOpenRouterProvider();
  const providerRegistry = createDefaultProviderRegistry({
    getGeminiModel: () => lastModelUsed,
    openRouterProvider,
  });

  uploadManager.startBackgroundCleanup();
  void uploadManager.cleanupAbandonedUploads().catch(() => undefined);

  const smallJsonParser = express.json({ limit: '128kb' });
  const importJsonParser = express.json({ limit: '512kb' });
  const backupJsonParser = express.json({ limit: '2mb' });
  const mediaJsonParser = express.json({ limit: '16mb' });
  const rawChunkParser = express.raw({
    type: '*/*',
    limit: MAX_RAW_CHUNK_BYTES,
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.path.startsWith('/uploads/') && req.path.endsWith('/chunk')) {
      next();
      return;
    }
    if (
      req.path === '/chat' ||
      req.path === '/chat/stream' ||
      req.path === '/transcribe' ||
      req.path === '/library' ||
      req.path === '/study/generate'
    ) {
      mediaJsonParser(req, res, next);
      return;
    }
    if (req.path === '/backup/restore') {
      backupJsonParser(req, res, next);
      return;
    }
    if (req.path === '/memories/import') {
      importJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });

  app.get('/api/auth/status', rateLimit(60), async (req, res) => {
    const envPass = getConfiguredEnvPasscode();
    const claimedHash = await getAdminAuthHash();
    const source = envPass ? 'env' : claimedHash ? 'claimed' : 'none';
    const token = extractBearerToken(req.headers.authorization);
    const authenticated = Boolean(verifySessionToken(token));
    const lockout = loginLockout.getStatus(getClientIpKey(req.ip));
    res.json({
      authenticated,
      setupRequired: source === 'none',
      source,
      locked: lockout.locked,
      retryAfterSec: lockout.retryAfterSec,
      lockedUntil: lockout.lockedUntil,
    });
  });

  app.post('/api/auth/setup', rateLimit(10), async (req, res) => {
    const envPass = getConfiguredEnvPasscode();
    const existingHash = await getAdminAuthHash();
    if (envPass || existingHash) {
      res.status(409).json({
        error: 'Workspace passcode is already configured. Please unlock instead.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const strength = validatePasscodeStrength(body.passcode);
    if (!strength.ok) {
      res.status(400).json({ error: strength.error });
      return;
    }

    if (
      body.confirmPasscode !== undefined &&
      typeof body.confirmPasscode === 'string' &&
      body.confirmPasscode.trim() !== strength.value
    ) {
      res.status(400).json({ error: 'Passcodes do not match.' });
      return;
    }

    const hash = hashPasscode(strength.value);
    const claimed = await claimAdminAuthHash(hash);
    if (!claimed) {
      res.status(409).json({
        error: 'Workspace passcode was already claimed. Please unlock instead.',
      });
      return;
    }

    const session = issueSessionToken();
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      source: 'claimed',
    });
  });

  app.post('/api/auth/login', rateLimit(10), async (req, res) => {
    const loginKey = getClientIpKey(req.ip);
    const lockoutStatus = loginLockout.getStatus(loginKey);
    if (lockoutStatus.locked) {
      res.setHeader('Retry-After', String(lockoutStatus.retryAfterSec));
      res.status(429).json({
        error: `Too many wrong passcode attempts. Login is blocked for ${Math.ceil(lockoutStatus.retryAfterSec / 60)} minute${Math.ceil(lockoutStatus.retryAfterSec / 60) === 1 ? '' : 's'}.`,
        locked: true,
        retryAfterSec: lockoutStatus.retryAfterSec,
        lockedUntil: lockoutStatus.lockedUntil,
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    if (!passcode || passcode.length > 128) {
      res.status(400).json({ error: 'Enter your workspace passcode.' });
      return;
    }

    const respondInvalidPasscode = () => {
      const updated = loginLockout.recordFailure(loginKey);
      if (updated.locked) {
        res.setHeader('Retry-After', String(updated.retryAfterSec));
        res.status(429).json({
          error: 'Too many wrong passcode attempts. Login is blocked for 15 minutes.',
          locked: true,
          retryAfterSec: updated.retryAfterSec,
          lockedUntil: updated.lockedUntil,
        });
        return;
      }
      res.status(401).json({
        error: 'Invalid workspace passcode.',
        remainingAttempts: updated.remainingAttempts,
        failedAttempts: updated.failedAttempts,
      });
    };

    const envPass = getConfiguredEnvPasscode();
    if (envPass) {
      if (!verifyEnvPasscode(passcode, envPass)) {
        respondInvalidPasscode();
        return;
      }
      loginLockout.recordSuccess(loginKey);
      const session = issueSessionToken();
      res.json({
        token: session.token,
        expiresAt: session.expiresAt,
        source: 'env',
      });
      return;
    }

    const claimedHash = await getAdminAuthHash();
    if (!claimedHash) {
      res.status(409).json({
        error: 'No workspace passcode configured yet. Complete first-run setup first.',
      });
      return;
    }

    if (!verifyPasscodeHash(passcode, claimedHash)) {
      respondInvalidPasscode();
      return;
    }

    loginLockout.recordSuccess(loginKey);
    const session = issueSessionToken();
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      source: 'claimed',
    });
  });

  app.post('/api/auth/logout', rateLimit(30), (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    revokeSessionToken(token);
    res.json({ ok: true });
  });

  // Require valid Bearer token for all workspace, upload, health & AI API routes below
  app.use('/api', requireAuth);

  // Authenticated Chunked Binary Upload -> Gemini Files API (supports up to 150 MB PDFs / 50 MB images)
  app.post('/api/uploads/init', rateLimit(60), async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const userKey = getAuthUserKey(res);
      const started = await uploadManager.initUpload({
        userKey,
        name: typeof body.name === 'string' ? body.name : 'attachment',
        kind: typeof body.kind === 'string' ? body.kind : '',
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        totalSizeHint:
          typeof body.totalSizeHint === 'number' ? body.totalSizeHint : undefined,
      });
      res.status(201).json({
        ok: true,
        ...started,
      });
    } catch (err) {
      const uErr = err as UploadHttpError;
      res.status(uErr.status || 400).json({
        error: uErr.message || 'Could not start file upload.',
        ...(uErr.code ? { code: uErr.code } : {}),
      });
    }
  });

  app.get('/api/uploads/:id', rateLimit(120), requireValidIdParam, (req, res) => {
    try {
      const status = uploadManager.getUploadStatus(
        getAuthUserKey(res),
        sanitizeText(req.params.id, 64)
      );
      res.json(status);
    } catch (err) {
      const uErr = err as UploadHttpError;
      res.status(uErr.status || 404).json({
        error: uErr.message || 'Upload session not found.',
      });
    }
  });

  app.post(
    '/api/uploads/:id/chunk',
    rateLimit(240),
    requireValidIdParam,
    (req, res, next) => {
      rawChunkParser(req, res, (err) => {
        if (err) {
          res.status(413).json({
            error: 'Upload chunk exceeds the 4 MB chunk limit.',
          });
          return;
        }
        next();
      });
    },
    async (req, res) => {
      try {
        const uploadId = sanitizeText(req.params.id, 64);
        const offsetHeader = req.headers['x-chunk-offset'];
        const indexHeader = req.headers['x-chunk-index'];
        const offset = Number(
          Array.isArray(offsetHeader)
            ? offsetHeader[0]
            : offsetHeader ?? req.query.offset ?? 0
        );
        const chunkIndex = Number(
          Array.isArray(indexHeader)
            ? indexHeader[0]
            : indexHeader ?? req.query.chunkIndex ?? 0
        );
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

        const ack = await uploadManager.appendChunk({
          userKey: getAuthUserKey(res),
          uploadId,
          offset,
          chunkIndex,
          data,
        });
        res.json({
          ok: true,
          ...ack,
        });
      } catch (err) {
        const uErr = err as UploadHttpError;
        res.status(uErr.status || 400).json({
          error: uErr.message || 'Failed to save upload chunk.',
          ...(typeof uErr.receivedBytes === 'number'
            ? { receivedBytes: uErr.receivedBytes }
            : {}),
          ...(typeof uErr.nextChunkIndex === 'number'
            ? { nextChunkIndex: uErr.nextChunkIndex }
            : {}),
        });
      }
    }
  );

  app.post(
    '/api/uploads/:id/complete',
    rateLimit(60),
    requireValidIdParam,
    async (req, res) => {
      try {
        const result = await uploadManager.completeUpload(
          getAuthUserKey(res),
          sanitizeText(req.params.id, 64)
        );
        res.json({
          ok: true,
          file: result,
        });
      } catch (err) {
        const uErr = err as UploadHttpError;
        res.status(uErr.status || 500).json({
          error: uErr.message || 'Failed to finalize uploaded file.',
          ...(uErr.code ? { code: uErr.code } : {}),
          isQuotaError: uErr.status === 429,
        });
      }
    }
  );

  app.post('/api/uploads/delete-file', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const geminiFileName =
      typeof body.geminiFileName === 'string' ? body.geminiFileName : undefined;
    const fileUri = typeof body.fileUri === 'string' ? body.fileUri : undefined;
    const name = typeof body.name === 'string' ? body.name : undefined;

    const resourceName = extractGeminiFileName({ geminiFileName, fileUri });
    if (!resourceName) {
      res.status(400).json({
        deleted: false,
        error: 'Invalid or missing Gemini file identifier.',
      });
      return;
    }

    // Do not delete a file that is still referenced by a saved chat session (follow-up questions need it)
    const snapshot = await readWorkspace().catch(() => null);
    if (snapshot) {
      const stillReferenced = snapshot.sessions.some((s) =>
        s.messages.some(
          (m) => extractGeminiFileName(m.uploadedFileRef) === resourceName
        )
      );
      if (stillReferenced) {
        res.json({ ok: true, deleted: false, stillReferenced: true });
        return;
      }
    }

    const outcome = await uploadManager.deleteGeminiFile({
      geminiFileName: resourceName,
      fileUri,
      name,
    });
    res.json({
      ok: true,
      deleted: outcome.deleted,
      ...(outcome.alreadyGone ? { alreadyGone: true } : {}),
      ...(outcome.error ? { warning: outcome.error } : {}),
    });
  });

  app.delete('/api/uploads/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    try {
      const result = await uploadManager.cancelUpload(
        getAuthUserKey(res),
        sanitizeText(req.params.id, 64)
      );
      res.json({
        ok: true,
        cancelled: true,
        ...(typeof result.fileDeleted === 'boolean'
          ? { fileDeleted: result.fileDeleted }
          : {}),
        ...(result.fileDeleteWarning
          ? { fileDeleteWarning: result.fileDeleteWarning }
          : {}),
      });
    } catch (err) {
      const uErr = err as UploadHttpError;
      res.status(uErr.status || 404).json({
        error: uErr.message || 'Upload session not found.',
      });
    }
  });

  app.get('/api/health', rateLimit(60), async (_req, res) => {
    const envPass = getConfiguredEnvPasscode();
    const claimedHash = await getAdminAuthHash();
    const workspace = await readWorkspace().catch(() => null);
    const libraryData = await readLibrary().catch(() => ({ documents: [], chunks: [] }));
    const libraryStats = computeLibraryStats(libraryData);
    const cacheStats = getMemoryCacheStats();
    const allTasks = workspace?.tasks ?? [];
    const reminders = allTasks.filter((t) => t.kind === 'reminder');
    const pendingReminders = reminders.filter((r) => r.status !== 'completed');
    const missedReminders = pendingReminders.filter((r) => Boolean(r.missed));
    const quotaGuardStatus = getActiveQuotaGuardStatus();
    const quotaTelemetry = serverQuotaTracker.getSnapshot(new Date());
    const liteMode = Boolean(workspace?.securitySettings?.liteMode);

    const snapshot: HealthStatusSnapshot = {
      ok: true,
      geminiConfigured: isGeminiConfigured(),
      groqConfigured: Boolean(providerRegistry.getAdapter('groq')?.isConfigured()),
      openRouterConfigured: openRouterProvider.isConfigured(),
      tavilyConfigured: isTavilyConfigured(),
      authConfigured: Boolean(envPass || claimedHash),
      liteMode,
      defaultFastModel: 'gemini-3.5-flash-lite',
      complexModel:
        liteMode || quotaGuardStatus.guardActive
          ? 'gemini-3.5-flash-lite'
          : 'gemini-4-hydrogen',
      lastModelUsed,
      fallbackStatus: lastFallbackStatus,
      quotaGuard: quotaGuardStatus,
      quotaTelemetry,
      memoryCount: workspace?.memories.length ?? 0,
      remindersCount: reminders.length,
      pendingRemindersCount: pendingReminders.length,
      missedRemindersCount: missedReminders.length,
      memoryCacheHits: cacheStats.hits,
      memoryCacheMisses: cacheStats.misses,
      libraryDocumentsCount: libraryStats.documentCount,
      libraryChunksCount: libraryStats.chunkCount,
      libraryTotalBytes: libraryStats.totalBytes,
      libraryFormattedSize: formatBytes(libraryStats.totalBytes),
      libraryEmbeddedChunksCount: libraryStats.embeddedChunkCount,
      lastError: lastServerError,
      lastBackupAt: workspace?.lastBackupAt ?? null,
      timestamp: new Date().toISOString(),
    };
    res.json(snapshot);
  });

  app.get('/api/providers', rateLimit(60), (_req, res) => {
    res.json({
      ok: true,
      providers: providerRegistry.listStatuses(),
    });
  });

  app.get('/api/providers/openrouter/models', rateLimit(30), async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const [catalog, workspace] = await Promise.all([
      openRouterProvider.fetchFreeModels({ forceRefresh }),
      readWorkspace().catch(() => null),
    ]);
    const selectedModel = normalizeOpenRouterFreeModelId(
      workspace?.securitySettings?.openRouterModel,
      DEFAULT_OPENROUTER_FREE_MODEL
    );
    res.json({
      ok: catalog.ok,
      configured: openRouterProvider.isConfigured(),
      selectedModel,
      models: catalog.models,
      fromCache: catalog.fromCache,
      fetchedAt: catalog.fetchedAt,
      ...(catalog.error ? { error: catalog.error } : {}),
    });
  });

  app.get('/api/workspace', rateLimit(60), async (_req, res) => {
    try {
      const precheck = await readWorkspace();
      const changed = reconcileMissedReminders(precheck.tasks, new Date());
      const workspace = changed
        ? (
            await updateWorkspace((draft) => {
              reconcileMissedReminders(draft.tasks, new Date());
              return true;
            })
          ).state
        : precheck;
      res.json({
        workspace,
        geminiConfigured: isGeminiConfigured(),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load workspace state.' });
    }
  });

  async function parseChatPayload(req: Request) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.prompt !== undefined && typeof body.prompt !== 'string') {
      return { ok: false, errorStatus: 400, error: 'Prompt must be a text string.' } as const;
    }
    const prompt = sanitizeText(body.prompt, 4000);
    const sessionId = sanitizeText(body.sessionId, 64);
    const privateMode = Boolean(body.privateMode);
    const clientNow =
      typeof body.clientNowMs === 'number' &&
      Number.isFinite(body.clientNowMs) &&
      body.clientNowMs > 1_577_836_800_000
        ? new Date(body.clientNowMs)
        : new Date();
    const preferredRaw = sanitizeText(body.preferredAgentId, 32) || 'auto';
    const preferredAgentId = VALID_AGENT_IDS.has(preferredRaw)
      ? (preferredRaw as AgentId | 'auto')
      : 'auto';
    const researchMode = normalizeResearchMode(body.researchMode);
    const { requestedProvider, providerPrompt } = resolveRequestedChatProvider({
      bodyProvider: body.provider,
      prompt,
    });
    const requestedOpenRouterModelRaw =
      typeof body.openRouterModel === 'string'
        ? body.openRouterModel.trim()
        : undefined;

    const ephemeralHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (privateMode && Array.isArray(body.ephemeralHistory)) {
      for (const item of body.ephemeralHistory.slice(-12)) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const role = rec.role === 'assistant' ? 'assistant' : rec.role === 'user' ? 'user' : null;
        const content = sanitizeText(rec.content, 2000);
        if (role && content) {
          ephemeralHistory.push({ role, content });
        }
      }
    }

    if (!prompt && !body.imageAttachment && !body.fileAttachment) {
      return { ok: false, errorStatus: 400, error: 'Please enter a command or attach a file.' } as const;
    }

    let imageAttachment: ImageAttachment | undefined;
    if (body.imageAttachment !== undefined && body.imageAttachment !== null) {
      const imgValidation = validateImageAttachment(body.imageAttachment);
      if (!imgValidation.ok) {
        return { ok: false, errorStatus: 400, error: imgValidation.error } as const;
      }
      imageAttachment = imgValidation.data;
    }

    let fileAttachment: FileAttachment | undefined;
    if (body.fileAttachment !== undefined && body.fileAttachment !== null) {
      const fileValidation = validateFileAttachment(body.fileAttachment);
      if (!fileValidation.ok) {
        const lowerErr = fileValidation.error.toLowerCase();
        const errStatus = lowerErr.includes('too large') || lowerErr.includes('exceeds')
          ? 413
          : lowerErr.includes('wrong file type')
            ? 415
            : 400;
        return { ok: false, errorStatus: errStatus, error: fileValidation.error } as const;
      }
      fileAttachment = fileValidation.data;
    }

    const attachmentLabel = fileAttachment?.name ?? imageAttachment?.name;
    const effectivePrompt =
      prompt ||
      (fileAttachment
        ? getDefaultAttachmentPrompt(fileAttachment)
        : imageAttachment
          ? getDefaultAttachmentPrompt({ name: imageAttachment.name, kind: 'image' })
          : 'Hello');

    const snapshot = await readWorkspace();
    const targetSession =
      snapshot.sessions.find((s) => s.id === sessionId) ?? snapshot.sessions[0];

    const routingPrompt = normalizeNaturalTyposPreservingLiterals(effectivePrompt);
    const routing = classifyAgentIntent(
      routingPrompt,
      preferredAgentId,
      snapshot.agents,
      { attachmentKind: fileAttachment?.kind }
    );
    const activeAgent =
      snapshot.agents.find((a) => a.id === routing.agentId) ??
      snapshot.agents[0];

    const uploadedFileRef =
      !privateMode && fileAttachment?.fileUri
        ? {
            name: fileAttachment.name,
            mimeType: fileAttachment.mimeType,
            kind: fileAttachment.kind,
            sizeBytes: fileAttachment.sizeBytes,
            fileUri: fileAttachment.fileUri,
            ...(fileAttachment.geminiFileName
              ? { geminiFileName: fileAttachment.geminiFileName }
              : {}),
            uploadedAt: fileAttachment.uploadedAt || new Date().toISOString(),
            expiresAt: fileAttachment.expiresAt || computeGeminiExpiryIso(Date.now()),
          }
        : undefined;

    const userMessage: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: effectivePrompt,
      agentId: activeAgent.id,
      agentName: activeAgent.name,
      ...(attachmentLabel && !privateMode ? { attachmentName: attachmentLabel } : {}),
      ...(uploadedFileRef ? { uploadedFileRef } : {}),
      createdAt: new Date().toISOString(),
    };

    return {
      ok: true,
      rawPrompt: prompt,
      providerPrompt,
      effectivePrompt,
      preferredAgentId,
      requestedProvider,
      requestedOpenRouterModelRaw,
      researchMode,
      privateMode,
      clientNow,
      ephemeralHistory,
      imageAttachment,
      fileAttachment,
      snapshot,
      targetSession,
      routing,
      activeAgent,
      userMessage,
    } as const;
  }

  async function commitChatTurn(params: {
    targetSessionId: string;
    preferredAgentId: AgentId | 'auto';
    effectivePrompt: string;
    activeAgentId: AgentId;
    activeAgentName: string;
    routingReason: string;
    userMessage: ChatMessage;
    turnResult: AgentTurnOutput;
  }) {
    const {
      targetSessionId,
      preferredAgentId,
      effectivePrompt,
      activeAgentId,
      activeAgentName,
      routingReason,
      userMessage,
      turnResult,
    } = params;

    return updateWorkspace((draft) => {
      const session =
        draft.sessions.find((s) => s.id === targetSessionId) ?? draft.sessions[0];

      for (const memId of turnResult.recalledMemoryIds) {
        const mem = draft.memories.find((m) => m.id === memId);
        if (mem) mem.accessCount += 1;
      }
      for (const updatedMem of turnResult.updatedMemories) {
        const idx = draft.memories.findIndex((m) => m.id === updatedMem.id);
        if (idx !== -1) {
          draft.memories[idx] = updatedMem;
        }
      }
      for (const newMem of turnResult.addedMemories) {
        if (!hasDuplicateMemoryTitle(draft.memories, newMem.title)) {
          draft.memories.unshift(newMem);
        }
      }
      for (const newTask of turnResult.addedTasks) {
        draft.tasks.unshift(newTask);
      }
      for (const updatedTask of turnResult.updatedTasks ?? []) {
        const idx = draft.tasks.findIndex((t) => t.id === updatedTask.id);
        if (idx !== -1) {
          draft.tasks[idx] = updatedTask;
        }
      }
      for (const completedId of turnResult.completedTaskIds) {
        const task = draft.tasks.find((t) => t.id === completedId);
        if (task) {
          task.status = 'completed';
          task.updatedAt = new Date().toISOString();
        }
      }
      for (const deletedId of turnResult.deletedTaskIds ?? []) {
        draft.tasks = draft.tasks.filter((t) => t.id !== deletedId);
      }
      for (const newNote of turnResult.addedNotes) {
        draft.notes.unshift(newNote);
      }
      for (const act of turnResult.queuedActions) {
        draft.pendingActions.unshift(act);
      }

      const now = new Date().toISOString();
      const assistantMsg: ChatMessage = {
        id: createId('msg'),
        role: 'assistant',
        content: turnResult.replyText,
        agentId: activeAgentId,
        agentName: activeAgentName,
        ...(turnResult.routingCategory
          ? { routingCategory: turnResult.routingCategory }
          : {}),
        routingReason,
        ...(turnResult.whyTrace ? { whyTrace: turnResult.whyTrace } : {}),
        subtasks: turnResult.subtasks,
        planSteps: turnResult.planSteps,
        delegatedAgents: turnResult.delegatedAgents,
        modelUsed: turnResult.modelUsed,
        provider: turnResult.provider ?? 'gemini',
        toolsUsed: turnResult.toolsUsed,
        sources: turnResult.sources,
        ...(turnResult.libraryCitations?.length
          ? { libraryCitations: turnResult.libraryCitations }
          : {}),
        ...(turnResult.researchMode ? { researchMode: turnResult.researchMode } : {}),
        ...(turnResult.searchQueries?.length
          ? { searchQueries: turnResult.searchQueries }
          : {}),
        recalledMemoryIds: turnResult.recalledMemoryIds,
        ...(turnResult.addedMemories.length > 0 || turnResult.updatedMemories.length > 0
          ? {
              savedMemoryEvents: [
                ...turnResult.addedMemories.map((m) => ({
                  id: m.id,
                  title: m.title,
                  content: m.content,
                  action: 'saved' as const,
                })),
                ...turnResult.updatedMemories.map((m) => ({
                  id: m.id,
                  title: m.title,
                  content: m.content,
                  action: 'updated' as const,
                })),
              ],
            }
          : {}),
        ...(turnResult.pendingMemorySuggestions?.length
          ? { pendingMemorySuggestions: turnResult.pendingMemorySuggestions }
          : {}),
        ...(turnResult.queuedActions.length > 0
          ? { pendingActionIds: turnResult.queuedActions.map((a) => a.id) }
          : {}),
        ...(turnResult.followUps?.length ? { followUps: turnResult.followUps } : {}),
        createdAt: now,
      };

      session.messages.push(userMessage, assistantMsg);
      if (
        session.messages.length === 3 &&
        (session.title === 'New Session' || session.title.endsWith(' Chat'))
      ) {
        session.title =
          effectivePrompt.slice(0, 36) + (effectivePrompt.length > 36 ? '...' : '');
      }
      session.activeAgentId = preferredAgentId;
      session.updatedAt = now;

      const runEntry: AgentRunRecord = {
        id: createId('run'),
        agentId: activeAgentId,
        agentName: activeAgentName,
        ...(turnResult.routingCategory
          ? { routingCategory: turnResult.routingCategory }
          : {}),
        routingReason,
        toolsUsed: turnResult.toolsUsed.map((t) => t.name),
        delegatedAgents: turnResult.delegatedAgents,
        modelUsed: turnResult.modelUsed,
        provider: turnResult.provider ?? 'gemini',
        durationMs: turnResult.durationMs,
        status: 'ok',
        createdAt: now,
      };
      draft.agentRuns = [runEntry, ...(draft.agentRuns ?? [])].slice(0, 40);

      draft.activeSessionId = session.id;
      draft.agents = mergeAgentStats(draft.agents, activeAgentId);
      for (const delegatedId of turnResult.delegatedAgents ?? []) {
        if (delegatedId !== activeAgentId) {
          draft.agents = mergeAgentStats(draft.agents, delegatedId);
        }
      }

      return assistantMsg;
    });
  }

  function tryLocalTaskTurn(params: {
    prompt: string;
    preferredAgentId: AgentId | 'auto';
    routingDecision: RoutingDecision;
    privateMode: boolean;
    hasAttachment: boolean;
    snapshot: Awaited<ReturnType<typeof readWorkspace>>;
    activeAgentId: AgentId;
    activeAgentName: string;
    now?: Date;
  }): AgentTurnOutput | null {
    const {
      prompt,
      preferredAgentId,
      routingDecision,
      privateMode,
      hasAttachment,
      snapshot,
      activeAgentId,
      activeAgentName,
      now = new Date(),
    } = params;
    if (hasAttachment) return null;
    if (
      preferredAgentId !== 'auto' &&
      preferredAgentId !== 'planner' &&
      preferredAgentId !== 'orchestrator'
    ) {
      return null;
    }
    const startedAt = Date.now();
    const weeklyOutcome = tryHandleWeeklySummaryCommand({
      prompt,
      workspace: snapshot,
      now,
    });
    if (weeklyOutcome) {
      const totalMs = Math.max(1, Date.now() - startedAt);
      const whyTrace = buildRealTurnWhyTrace({
        routingCategory: 'Task',
        agentId: activeAgentId,
        agentName: activeAgentName,
        routingReason: routingDecision.reason,
        matchedSignals: routingDecision.matchedSignals,
        fastPath: true,
        modelUsed: 'local-command',
        recalledMemoryCount: 0,
        memoryLookupMs: 0,
        toolsUsed: weeklyOutcome.toolsUsed,
        geminiCallCount: 0,
        durationMs: totalMs,
      });
      return {
        replyText: weeklyOutcome.replyText,
        subtasks: [],
        planSteps: [],
        delegatedAgents: [],
        routingCategory: 'Task',
        whyTrace,
        modelUsed: 'local-command',
        provider: 'local',
        fastPath: true,
        toolsUsed: weeklyOutcome.toolsUsed,
        sources: [],
        recalledMemoryIds: [],
        addedMemories: [],
        updatedMemories: [],
        addedTasks: [],
        updatedTasks: [],
        completedTaskIds: [],
        deletedTaskIds: [],
        addedNotes: [],
        queuedActions: [],
        durationMs: totalMs,
        timing: {
          promptPreview: sanitizeText(prompt, 48),
          agentId: activeAgentId,
          modelUsed: 'local-command',
          fastPath: true,
          memoryLookupMs: 0,
          memoryCacheHit: false,
          planningMs: 0,
          geminiCalls: [],
          firstTokenMs: totalMs,
          speechStartMs: null,
          totalMs,
          recalledMemoryCount: 0,
          historyCount: 0,
          timestamp: new Date().toISOString(),
        },
      };
    }

    if (preferredAgentId !== 'auto' && preferredAgentId !== 'planner') {
      return null;
    }
    const outcome = tryHandleNaturalTaskReminderCommand({
      prompt,
      tasks: snapshot.tasks,
      memories: snapshot.memories,
      notes: snapshot.notes,
      pendingActions: snapshot.pendingActions,
      privateMode,
      now,
      createIdFn: createId,
    });
    if (!outcome) return null;
    const totalMs = Math.max(1, Date.now() - startedAt);
    const whyTrace = buildRealTurnWhyTrace({
      routingCategory: 'Task',
      agentId: activeAgentId,
      agentName: activeAgentName,
      routingReason: routingDecision.reason,
      matchedSignals: routingDecision.matchedSignals,
      fastPath: true,
      modelUsed: 'local-command',
      recalledMemoryCount: 0,
      memoryLookupMs: 0,
      toolsUsed: outcome.toolsUsed,
      geminiCallCount: 0,
      durationMs: totalMs,
    });
    return {
      replyText: outcome.replyText,
      subtasks: [],
      planSteps: [],
      delegatedAgents: [],
      routingCategory: 'Task',
      whyTrace,
      modelUsed: 'local-command',
      provider: 'local',
      fastPath: true,
      toolsUsed: outcome.toolsUsed,
      sources: [],
      recalledMemoryIds: [],
      addedMemories: outcome.addedMemories,
      updatedMemories: outcome.updatedMemories,
      addedTasks: outcome.addedTasks,
      updatedTasks: outcome.updatedTasks,
      completedTaskIds: outcome.completedTaskIds,
      deletedTaskIds: outcome.deletedTaskIds,
      addedNotes: outcome.addedNotes,
      queuedActions: outcome.queuedActions,
      durationMs: totalMs,
      timing: {
        promptPreview: sanitizeText(prompt, 48),
        agentId: activeAgentId,
        modelUsed: 'local-command',
        fastPath: true,
        memoryLookupMs: 0,
        memoryCacheHit: false,
        planningMs: 0,
        geminiCalls: [],
        firstTokenMs: totalMs,
        speechStartMs: null,
        totalMs,
        recalledMemoryCount: 0,
        historyCount: 0,
        timestamp: new Date().toISOString(),
      },
    };
  }

  app.post('/api/chat', rateLimit(30), async (req, res) => {
    let parseCtx: Awaited<ReturnType<typeof parseChatPayload>> | null = null;
    try {
      const ctx = await parseChatPayload(req);
      if (!ctx.ok) {
        res.status(ctx.errorStatus).json({ error: ctx.error });
        return;
      }
      parseCtx = ctx;

      const hasAttachment = Boolean(ctx.imageAttachment || ctx.fileAttachment);
      const groqConfigured = Boolean(
        providerRegistry.getAdapter('groq')?.isConfigured()
      );
      const openRouterConfigured = openRouterProvider.isConfigured();
      const selectedOpenRouterModel =
        ctx.requestedOpenRouterModelRaw ??
        normalizeOpenRouterFreeModelId(
          ctx.snapshot.securitySettings?.openRouterModel,
          DEFAULT_OPENROUTER_FREE_MODEL
        );
      const autoGroqFallback = Boolean(
        ctx.snapshot.securitySettings?.autoGroqFallback
      );

      if (ctx.requestedProvider === 'openrouter') {
        if (
          ctx.requestedOpenRouterModelRaw !== undefined &&
          (!isStrictFreeOpenRouterModel(ctx.requestedOpenRouterModelRaw) ||
            openRouterProvider.isKnownPaidModel(ctx.requestedOpenRouterModelRaw))
        ) {
          res.status(403).json({
            error:
              'Blocked: only OpenRouter models ending in ":free" are allowed. Paid models are never called.',
            provider: 'openrouter',
            errorKind: 'paid_approval_required',
          });
          return;
        }
        const orOut = await runOpenRouterFallbackTurn({
          registry: providerRegistry,
          prompt: ctx.providerPrompt,
          model: selectedOpenRouterModel,
          agent: ctx.activeAgent,
          routingDecision: ctx.routing,
          privateMode: ctx.privateMode,
          hasAttachment,
          now: ctx.clientNow,
        });
        if (!orOut.ok) {
          res.status(orOut.statusCode).json({
            error: orOut.error,
            provider: 'openrouter',
            errorKind: orOut.errorKind,
          });
          return;
        }

        const orTurn = orOut.turnResult;
        updateModelAndFallbackTelemetry(orTurn);

        const { state: updatedWorkspace, result: assistantMessage } =
          await commitChatTurn({
            targetSessionId: ctx.targetSession.id,
            preferredAgentId: ctx.preferredAgentId,
            effectivePrompt: ctx.effectivePrompt,
            activeAgentId: ctx.activeAgent.id,
            activeAgentName: ctx.activeAgent.name,
            routingReason: ctx.routing.reason,
            userMessage: ctx.userMessage,
            turnResult: orTurn,
          });

        res.json({
          message: assistantMessage,
          workspace: updatedWorkspace,
          provider: 'openrouter',
          modelUsed: orTurn.modelUsed,
          timing: orTurn.timing,
        });
        return;
      }

      if (ctx.requestedProvider === 'groq') {
        const groqOut = await runGroqFallbackTurn({
          registry: providerRegistry,
          prompt: ctx.providerPrompt,
          agent: ctx.activeAgent,
          routingDecision: ctx.routing,
          privateMode: ctx.privateMode,
          hasAttachment,
          allowTextOnlyInPrivateMode: true,
          isAutoFallback: false,
          now: ctx.clientNow,
        });
        if (!groqOut.ok) {
          res.status(groqOut.statusCode).json({
            error: groqOut.error,
            provider: 'groq',
            errorKind: groqOut.errorKind,
          });
          return;
        }

        const groqTurn = groqOut.turnResult;
        updateModelAndFallbackTelemetry(groqTurn);

        if (ctx.privateMode) {
          const ephemeralAssistant: ChatMessage = {
            id: createId('msg'),
            role: 'assistant',
            content: groqTurn.replyText,
            agentId: ctx.activeAgent.id,
            agentName: ctx.activeAgent.name,
            ...(groqTurn.routingCategory
              ? { routingCategory: groqTurn.routingCategory }
              : {}),
            routingReason: 'Private Mode · Groq text-only fallback',
            ...(groqTurn.whyTrace ? { whyTrace: groqTurn.whyTrace } : {}),
            subtasks: groqTurn.subtasks,
            planSteps: groqTurn.planSteps,
            delegatedAgents: groqTurn.delegatedAgents,
            modelUsed: groqTurn.modelUsed,
            provider: 'groq',
            toolsUsed: groqTurn.toolsUsed,
            sources: [],
            recalledMemoryIds: [],
            createdAt: new Date().toISOString(),
          };
          res.json({
            message: ephemeralAssistant,
            privateMode: true,
            provider: 'groq',
            timing: groqTurn.timing,
          });
          return;
        }

        const { state: updatedWorkspace, result: assistantMessage } =
          await commitChatTurn({
            targetSessionId: ctx.targetSession.id,
            preferredAgentId: ctx.preferredAgentId,
            effectivePrompt: ctx.effectivePrompt,
            activeAgentId: ctx.activeAgent.id,
            activeAgentName: ctx.activeAgent.name,
            routingReason: ctx.routing.reason,
            userMessage: ctx.userMessage,
            turnResult: groqTurn,
          });

        res.json({
          message: assistantMessage,
          workspace: updatedWorkspace,
          provider: 'groq',
          timing: groqTurn.timing,
        });
        return;
      }

      const localTurn = tryLocalTaskTurn({
        prompt: ctx.effectivePrompt,
        preferredAgentId: ctx.preferredAgentId,
        routingDecision: ctx.routing,
        privateMode: ctx.privateMode,
        hasAttachment,
        snapshot: ctx.snapshot,
        activeAgentId: ctx.activeAgent.id,
        activeAgentName: ctx.activeAgent.name,
        now: ctx.clientNow,
      });

      let turnResult: AgentTurnOutput;
      if (localTurn) {
        turnResult = localTurn;
      } else if (!isGeminiConfigured()) {
        if (autoGroqFallback && !ctx.privateMode && !hasAttachment && groqConfigured) {
          const autoRes = await runGroqFallbackTurn({
            registry: providerRegistry,
            prompt: ctx.rawPrompt,
            agent: ctx.activeAgent,
            routingDecision: ctx.routing,
            privateMode: false,
            hasAttachment: false,
            allowTextOnlyInPrivateMode: false,
            isAutoFallback: true,
            now: ctx.clientNow,
          });
          if (autoRes.ok) {
            turnResult = autoRes.turnResult;
          } else {
            res.status(503).json({
              error:
                'GEMINI_API_KEY is not configured. Add it in Settings > Secrets or choose another connected provider.',
              offerGroqFallback: !hasAttachment,
              groqConfigured,
              offerOpenRouterFallback: !ctx.privateMode && !hasAttachment,
              openRouterConfigured,
              openRouterModel: selectedOpenRouterModel,
              fallbackReasonKind: 'not_connected',
            });
            return;
          }
        } else {
          res.status(503).json({
            error:
              'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to use Jarvis.',
            offerGroqFallback: !hasAttachment,
            groqConfigured,
            offerOpenRouterFallback: !ctx.privateMode && !hasAttachment,
            openRouterConfigured,
            openRouterModel: selectedOpenRouterModel,
            fallbackReasonKind: 'not_connected',
          });
          return;
        }
      } else {
        const historyForModel = ctx.privateMode
          ? ctx.ephemeralHistory
          : ctx.targetSession.messages.map((m) => ({
              role: m.role,
              content: m.content,
            }));

        const libraryData = ctx.privateMode
          ? { documents: [], chunks: [] }
          : await readLibrary();
        const workspaceForTurn = ctx.privateMode
          ? {
              ...ctx.snapshot,
              memories: [],
              tasks: [],
              notes: [],
              sessions: [],
            }
          : ctx.snapshot;

        try {
          turnResult = await runAgentTurn({
            agent: ctx.activeAgent,
            prompt: ctx.effectivePrompt,
            history: historyForModel,
            workspace: workspaceForTurn,
            activeSessionId: ctx.targetSession.id,
            preferredAgentId: ctx.preferredAgentId,
            routingDecision: ctx.routing,
            researchMode: ctx.researchMode,
            privateMode: ctx.privateMode,
            imageAttachment: ctx.imageAttachment,
            fileAttachment: ctx.fileAttachment,
            libraryDocuments: libraryData.documents,
            libraryChunks: libraryData.chunks,
            now: ctx.clientNow,
          });
        } catch (geminiErr) {
          const parsedErr = parseGeminiErrorDetails(geminiErr);
          const groqEligibility = isGroqFallbackEligibleError(geminiErr, parsedErr.status);
          if (
            groqEligibility.eligible &&
            autoGroqFallback &&
            !ctx.privateMode &&
            !hasAttachment &&
            groqConfigured
          ) {
            const autoGroq = await runGroqFallbackTurn({
              registry: providerRegistry,
              prompt: ctx.rawPrompt,
              agent: ctx.activeAgent,
              routingDecision: ctx.routing,
              privateMode: false,
              hasAttachment: false,
              allowTextOnlyInPrivateMode: false,
              isAutoFallback: true,
              now: ctx.clientNow,
            });
            if (autoGroq.ok) {
              turnResult = autoGroq.turnResult;
            } else {
              throw geminiErr;
            }
          } else {
            throw geminiErr;
          }
        }
      }

      updateModelAndFallbackTelemetry(turnResult);
      const answeredProvider = turnResult.provider ?? 'gemini';

      if (ctx.privateMode) {
        let fileDeleteWarning: string | undefined;
        if (ctx.fileAttachment?.fileUri || ctx.fileAttachment?.geminiFileName) {
          const delOutcome = await uploadManager.deleteGeminiFile({
            geminiFileName: ctx.fileAttachment.geminiFileName,
            fileUri: ctx.fileAttachment.fileUri,
            name: ctx.fileAttachment.name,
          });
          if (!delOutcome.deleted && delOutcome.error) {
            fileDeleteWarning = delOutcome.error;
          }
        }
        const ephemeralAssistant: ChatMessage = {
          id: createId('msg'),
          role: 'assistant',
          content: turnResult.replyText,
          agentId: ctx.activeAgent.id,
          agentName: ctx.activeAgent.name,
          ...(turnResult.routingCategory
            ? { routingCategory: turnResult.routingCategory }
            : {}),
          routingReason: 'Private Mode (nothing saved)',
          ...(turnResult.whyTrace ? { whyTrace: turnResult.whyTrace } : {}),
          subtasks: turnResult.subtasks,
          planSteps: turnResult.planSteps,
          delegatedAgents: turnResult.delegatedAgents,
          modelUsed: turnResult.modelUsed,
          provider: answeredProvider,
          toolsUsed: turnResult.toolsUsed,
          sources: turnResult.sources,
          ...(turnResult.libraryCitations?.length
            ? { libraryCitations: turnResult.libraryCitations }
            : {}),
          ...(turnResult.researchMode ? { researchMode: turnResult.researchMode } : {}),
          ...(turnResult.searchQueries?.length
            ? { searchQueries: turnResult.searchQueries }
            : {}),
          recalledMemoryIds: turnResult.recalledMemoryIds,
          ...(turnResult.followUps?.length ? { followUps: turnResult.followUps } : {}),
          createdAt: new Date().toISOString(),
        };
        res.json({
          message: ephemeralAssistant,
          privateMode: true,
          provider: answeredProvider,
          timing: turnResult.timing,
          ...(fileDeleteWarning ? { fileDeleteWarning } : {}),
        });
        return;
      }

      const { state: updatedWorkspace, result: assistantMessage } =
        await commitChatTurn({
          targetSessionId: ctx.targetSession.id,
          preferredAgentId: ctx.preferredAgentId,
          effectivePrompt: ctx.effectivePrompt,
          activeAgentId: ctx.activeAgent.id,
          activeAgentName: ctx.activeAgent.name,
          routingReason: ctx.routing.reason,
          userMessage: ctx.userMessage,
          turnResult,
        });

      res.json({
        message: assistantMessage,
        workspace: updatedWorkspace,
        provider: answeredProvider,
        timing: turnResult.timing,
      });
    } catch (err) {
      const formatted = formatGeminiError(err, 'POST /api/chat');
      const groqEligibility = isGroqFallbackEligibleError(err, formatted.status);
      const hasAttachment = Boolean(
        parseCtx?.ok && (parseCtx.imageAttachment || parseCtx.fileAttachment)
      );
      const isPrivate = Boolean(parseCtx?.ok && parseCtx.privateMode);
      res.status(formatted.status).json({
        error: formatted.message,
        isQuotaError: formatted.status === 429 && !formatted.isSearchGroundingUnavailable,
        offerGroqFallback: !hasAttachment && groqEligibility.eligible,
        groqConfigured: Boolean(providerRegistry.getAdapter('groq')?.isConfigured()),
        offerOpenRouterFallback:
          !isPrivate && !hasAttachment && groqEligibility.eligible,
        openRouterConfigured: openRouterProvider.isConfigured(),
        openRouterModel: normalizeOpenRouterFreeModelId(
          parseCtx?.ok ? parseCtx.snapshot.securitySettings?.openRouterModel : undefined
        ),
        fallbackReasonKind: groqEligibility.kind,
      });
    }
  });

  app.post('/api/chat/stream', rateLimit(30), async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    let parseCtx: Awaited<ReturnType<typeof parseChatPayload>> | null = null;
    try {
      const ctx = await parseChatPayload(req);
      if (!ctx.ok) {
        res.status(ctx.errorStatus).json({ error: ctx.error });
        return;
      }
      parseCtx = ctx;

      const hasAttachment = Boolean(ctx.imageAttachment || ctx.fileAttachment);
      const groqConfigured = Boolean(
        providerRegistry.getAdapter('groq')?.isConfigured()
      );
      const openRouterConfigured = openRouterProvider.isConfigured();
      const selectedOpenRouterModel =
        ctx.requestedOpenRouterModelRaw ??
        normalizeOpenRouterFreeModelId(
          ctx.snapshot.securitySettings?.openRouterModel,
          DEFAULT_OPENROUTER_FREE_MODEL
        );
      const autoGroqFallback = Boolean(
        ctx.snapshot.securitySettings?.autoGroqFallback
      );

      if (ctx.requestedProvider === 'openrouter') {
        if (ctx.privateMode) {
          res.status(403).json({
            error: 'Private Mode is ON: nothing is sent to OpenRouter.',
            provider: 'openrouter',
            errorKind: 'private_mode_blocked',
          });
          return;
        }
        if (hasAttachment) {
          res.status(400).json({
            error:
              'Files and attachments stay on Gemini and are never sent to OpenRouter.',
            provider: 'openrouter',
            errorKind: 'private_mode_blocked',
          });
          return;
        }
        if (
          !isStrictFreeOpenRouterModel(selectedOpenRouterModel) ||
          openRouterProvider.isKnownPaidModel(selectedOpenRouterModel)
        ) {
          res.status(403).json({
            error:
              'Blocked: only OpenRouter models ending in ":free" are allowed. Paid models are never called.',
            provider: 'openrouter',
            errorKind: 'paid_approval_required',
          });
          return;
        }
        if (!openRouterConfigured) {
          res.status(503).json({
            error:
              'OpenRouter is not configured yet. Add OPENROUTER_API_KEY in server secrets / Render environment variables.',
            provider: 'openrouter',
            errorKind: 'not_connected',
          });
          return;
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();

        const sendOpenRouterEvent = (event: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        sendOpenRouterEvent('start', {
          agentId: ctx.activeAgent.id,
          agentName: ctx.activeAgent.name,
          routingCategory: ctx.routing.category,
          routingReason: `OpenRouter (${selectedOpenRouterModel}, current chat text only)`,
          subtasks: [],
          planSteps: [],
          modelUsed: selectedOpenRouterModel,
          provider: 'openrouter',
          fastPath: true,
          privateMode: false,
        });

        const orOut = await runOpenRouterFallbackTurn({
          registry: providerRegistry,
          prompt: ctx.providerPrompt,
          model: selectedOpenRouterModel,
          agent: ctx.activeAgent,
          routingDecision: ctx.routing,
          privateMode: false,
          hasAttachment: false,
          now: ctx.clientNow,
        });

        if (controller.signal.aborted) {
          res.end();
          return;
        }

        if (!orOut.ok) {
          sendOpenRouterEvent('error', {
            status: orOut.statusCode,
            provider: 'openrouter',
            error: orOut.error,
          });
          res.end();
          return;
        }

        const orTurn = orOut.turnResult;
        updateModelAndFallbackTelemetry(orTurn);

        for (const t of orTurn.toolsUsed) {
          sendOpenRouterEvent('tool', t);
        }
        sendOpenRouterEvent('delta', { text: orTurn.replyText });

        const { state: updatedWorkspace, result: assistantMessage } =
          await commitChatTurn({
            targetSessionId: ctx.targetSession.id,
            preferredAgentId: ctx.preferredAgentId,
            effectivePrompt: ctx.effectivePrompt,
            activeAgentId: ctx.activeAgent.id,
            activeAgentName: ctx.activeAgent.name,
            routingReason: ctx.routing.reason,
            userMessage: ctx.userMessage,
            turnResult: orTurn,
          });

        sendOpenRouterEvent('done', {
          message: assistantMessage,
          workspace: updatedWorkspace,
          provider: 'openrouter',
          modelUsed: orTurn.modelUsed,
          timing: orTurn.timing,
        });
        res.end();
        return;
      }

      if (ctx.requestedProvider === 'groq') {
        if (hasAttachment) {
          res.status(400).json({
            error:
              'Attachments stay on Gemini. Remove the file or retry with Gemini to analyze files and images.',
            provider: 'groq',
            errorKind: 'private_mode_blocked',
          });
          return;
        }
        if (!groqConfigured) {
          res.status(503).json({
            error:
              'Groq is not configured yet. Add GROQ_API_KEY in server secrets / Render environment variables.',
            provider: 'groq',
            errorKind: 'not_connected',
          });
          return;
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();

        const sendGroqEvent = (event: string, data: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        const groqModelName =
          providerRegistry.getStatus('groq')?.model || 'openai/gpt-oss-20b';

        sendGroqEvent('start', {
          agentId: ctx.activeAgent.id,
          agentName: ctx.activeAgent.name,
          routingCategory: ctx.routing.category,
          routingReason: ctx.privateMode
            ? 'Private Mode · Groq text-only fallback'
            : 'Groq fallback (current chat text only)',
          subtasks: [],
          planSteps: [],
          modelUsed: groqModelName,
          provider: 'groq',
          fastPath: true,
          privateMode: ctx.privateMode,
        });

        const groqOut = await runGroqFallbackTurn({
          registry: providerRegistry,
          prompt: ctx.providerPrompt,
          agent: ctx.activeAgent,
          routingDecision: ctx.routing,
          privateMode: ctx.privateMode,
          hasAttachment: false,
          allowTextOnlyInPrivateMode: true,
          isAutoFallback: false,
          now: ctx.clientNow,
        });

        if (controller.signal.aborted) {
          res.end();
          return;
        }

        if (!groqOut.ok) {
          sendGroqEvent('error', {
            status: groqOut.statusCode,
            provider: 'groq',
            error: groqOut.error,
          });
          res.end();
          return;
        }

        const groqTurn = groqOut.turnResult;
        updateModelAndFallbackTelemetry(groqTurn);

        for (const t of groqTurn.toolsUsed) {
          sendGroqEvent('tool', t);
        }
        sendGroqEvent('delta', { text: groqTurn.replyText });

        if (ctx.privateMode) {
          const ephemeralAssistant: ChatMessage = {
            id: createId('msg'),
            role: 'assistant',
            content: groqTurn.replyText,
            agentId: ctx.activeAgent.id,
            agentName: ctx.activeAgent.name,
            ...(groqTurn.routingCategory
              ? { routingCategory: groqTurn.routingCategory }
              : {}),
            routingReason: 'Private Mode · Groq text-only fallback',
            ...(groqTurn.whyTrace ? { whyTrace: groqTurn.whyTrace } : {}),
            subtasks: groqTurn.subtasks,
            planSteps: groqTurn.planSteps,
            delegatedAgents: groqTurn.delegatedAgents,
            modelUsed: groqTurn.modelUsed,
            provider: 'groq',
            toolsUsed: groqTurn.toolsUsed,
            sources: [],
            recalledMemoryIds: [],
            createdAt: new Date().toISOString(),
          };
          sendGroqEvent('done', {
            message: ephemeralAssistant,
            privateMode: true,
            provider: 'groq',
            timing: groqTurn.timing,
          });
          res.end();
          return;
        }

        const { state: updatedWorkspace, result: assistantMessage } =
          await commitChatTurn({
            targetSessionId: ctx.targetSession.id,
            preferredAgentId: ctx.preferredAgentId,
            effectivePrompt: ctx.effectivePrompt,
            activeAgentId: ctx.activeAgent.id,
            activeAgentName: ctx.activeAgent.name,
            routingReason: ctx.routing.reason,
            userMessage: ctx.userMessage,
            turnResult: groqTurn,
          });

        sendGroqEvent('done', {
          message: assistantMessage,
          workspace: updatedWorkspace,
          provider: 'groq',
          timing: groqTurn.timing,
        });
        res.end();
        return;
      }

      const localTurn = tryLocalTaskTurn({
        prompt: ctx.effectivePrompt,
        preferredAgentId: ctx.preferredAgentId,
        routingDecision: ctx.routing,
        privateMode: ctx.privateMode,
        hasAttachment,
        snapshot: ctx.snapshot,
        activeAgentId: ctx.activeAgent.id,
        activeAgentName: ctx.activeAgent.name,
        now: ctx.clientNow,
      });

      if (!localTurn && !isGeminiConfigured()) {
        if (autoGroqFallback && !ctx.privateMode && !hasAttachment && groqConfigured) {
          const autoRes = await runGroqFallbackTurn({
            registry: providerRegistry,
            prompt: ctx.rawPrompt,
            agent: ctx.activeAgent,
            routingDecision: ctx.routing,
            privateMode: false,
            hasAttachment: false,
            allowTextOnlyInPrivateMode: false,
            isAutoFallback: true,
            now: ctx.clientNow,
          });
          if (autoRes.ok) {
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-transform');
            res.setHeader('Connection', 'keep-alive');
            res.flushHeaders?.();
            const groqTurn = autoRes.turnResult;
            updateModelAndFallbackTelemetry(groqTurn);
            res.write(
              `event: start\ndata: ${JSON.stringify({
                agentId: ctx.activeAgent.id,
                agentName: ctx.activeAgent.name,
                routingCategory: ctx.routing.category,
                routingReason: 'Auto Groq fallback (current chat text only)',
                subtasks: [],
                planSteps: [],
                modelUsed: groqTurn.modelUsed,
                provider: 'groq',
                fastPath: true,
                privateMode: false,
              })}\n\n`
            );
            for (const t of groqTurn.toolsUsed) {
              res.write(`event: tool\ndata: ${JSON.stringify(t)}\n\n`);
            }
            res.write(
              `event: delta\ndata: ${JSON.stringify({ text: groqTurn.replyText })}\n\n`
            );
            const { state: updatedWorkspace, result: assistantMessage } =
              await commitChatTurn({
                targetSessionId: ctx.targetSession.id,
                preferredAgentId: ctx.preferredAgentId,
                effectivePrompt: ctx.effectivePrompt,
                activeAgentId: ctx.activeAgent.id,
                activeAgentName: ctx.activeAgent.name,
                routingReason: ctx.routing.reason,
                userMessage: ctx.userMessage,
                turnResult: groqTurn,
              });
            res.write(
              `event: done\ndata: ${JSON.stringify({
                message: assistantMessage,
                workspace: updatedWorkspace,
                provider: 'groq',
                timing: groqTurn.timing,
              })}\n\n`
            );
            res.end();
            return;
          }
        }

        res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to use Jarvis.',
          offerGroqFallback: !hasAttachment,
          groqConfigured,
          offerOpenRouterFallback: !ctx.privateMode && !hasAttachment,
          openRouterConfigured,
          openRouterModel: selectedOpenRouterModel,
          fallbackReasonKind: 'not_connected',
        });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const sendEvent = (event: string, data: unknown) => {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const libraryData =
        localTurn || ctx.privateMode
          ? { documents: [], chunks: [] }
          : await readLibrary();
      const libraryRequested =
        !localTurn &&
        !ctx.privateMode &&
        (isExplicitLibraryQuery(ctx.effectivePrompt) ||
          shouldQueryLibraryForPrompt({
            prompt: ctx.effectivePrompt,
            documents: libraryData.documents,
            chunks: libraryData.chunks,
            preferredAgentId: ctx.preferredAgentId,
          }));

      const fastPath = localTurn
        ? true
        : !libraryRequested &&
          isSimpleChatPrompt({
            prompt: ctx.effectivePrompt,
            preferredAgentId: ctx.preferredAgentId,
            hasAttachment,
          });
      const planSteps = fastPath
        ? []
        : buildStructuredExecutionPlan(
            ctx.effectivePrompt,
            ctx.activeAgent.id,
            ctx.activeAgent.name,
            hasAttachment,
            ctx.snapshot.agents
          );
      const subtasks = planSteps.map((s) => s.step);
      const allowSearch =
        !fastPath &&
        ctx.activeAgent.enableSearchGrounding &&
        (ctx.snapshot.securitySettings?.allowWebGrounding ?? true);
      const liteMode = Boolean(ctx.snapshot.securitySettings?.liteMode);
      const initialModel = localTurn
        ? 'local-command'
        : liteMode || fastPath
          ? 'gemini-3.5-flash-lite'
          : selectModelForTurn({
              agent: ctx.activeAgent,
              prompt: ctx.effectivePrompt,
              fastPath: false,
              hasAttachment,
              allowSearch,
              delegationDepth: 0,
              liteMode,
              researchMode: ctx.researchMode,
            });

      const quotaGuard = getActiveQuotaGuardStatus();
      const guardedModelResolution = resolveModelWithQuotaGuard({
        requestedModel: initialModel as FreeTierModelId,
        guardStatus: quotaGuard,
        liteMode,
      });
      const effectiveModel = guardedModelResolution.model;

      sendEvent('start', {
        agentId: ctx.activeAgent.id,
        agentName: ctx.activeAgent.name,
        routingCategory: ctx.routing.category,
        routingReason: localTurn
          ? 'Instant local task/reminder command (0 Gemini calls)'
          : libraryRequested
            ? 'Personal Library Reference lookup'
            : fastPath
              ? 'Fast single-call response'
              : ctx.routing.reason,
        subtasks,
        planSteps,
        modelUsed: effectiveModel,
        provider: localTurn ? 'local' : 'gemini',
        fastPath,
        ...(guardedModelResolution.notice
          ? { quotaGuardNotice: guardedModelResolution.notice }
          : {}),
        ...(allowSearch ? { researchMode: ctx.researchMode } : {}),
        privateMode: ctx.privateMode,
      });

      let turnResult: AgentTurnOutput;
      let anyGeminiDeltaSent = false;
      const keepaliveTimer = setInterval(() => {
        if (!res.writableEnded && !controller.signal.aborted) {
          res.write(': keepalive\n\n');
        }
      }, 15_000);
      try {
        if (localTurn) {
          for (const t of localTurn.toolsUsed) {
            sendEvent('tool', t);
          }
          sendEvent('delta', { text: localTurn.replyText });
          turnResult = localTurn;
        } else {
          const historyForModel = ctx.privateMode
            ? ctx.ephemeralHistory
            : ctx.targetSession.messages.map((m) => ({
                role: m.role,
                content: m.content,
              }));

          const workspaceForTurn = ctx.privateMode
            ? {
                ...ctx.snapshot,
                memories: [],
                tasks: [],
                notes: [],
                sessions: [],
              }
            : ctx.snapshot;

          try {
            turnResult = await runAgentTurn({
              agent: ctx.activeAgent,
              prompt: ctx.effectivePrompt,
              history: historyForModel,
              workspace: workspaceForTurn,
              activeSessionId: ctx.targetSession.id,
              preferredAgentId: ctx.preferredAgentId,
              routingDecision: ctx.routing,
              researchMode: ctx.researchMode,
              privateMode: ctx.privateMode,
              imageAttachment: ctx.imageAttachment,
              fileAttachment: ctx.fileAttachment,
              libraryDocuments: libraryData.documents,
              libraryChunks: libraryData.chunks,
              now: ctx.clientNow,
              abortSignal: controller.signal,
              onDelta: (deltaText) => {
                if (deltaText) anyGeminiDeltaSent = true;
                sendEvent('delta', { text: deltaText });
              },
              onTool: (toolExec) => {
                sendEvent('tool', toolExec);
              },
            });
          } catch (geminiErr) {
            const parsedErr = parseGeminiErrorDetails(geminiErr);
            const groqEligibility = isGroqFallbackEligibleError(
              geminiErr,
              parsedErr.status
            );
            if (
              !controller.signal.aborted &&
              !anyGeminiDeltaSent &&
              groqEligibility.eligible &&
              autoGroqFallback &&
              !ctx.privateMode &&
              !hasAttachment &&
              groqConfigured
            ) {
              const autoGroq = await runGroqFallbackTurn({
                registry: providerRegistry,
                prompt: ctx.rawPrompt,
                agent: ctx.activeAgent,
                routingDecision: ctx.routing,
                privateMode: false,
                hasAttachment: false,
                allowTextOnlyInPrivateMode: false,
                isAutoFallback: true,
                now: ctx.clientNow,
              });
              if (autoGroq.ok) {
                turnResult = autoGroq.turnResult;
                sendEvent('start', {
                  agentId: ctx.activeAgent.id,
                  agentName: ctx.activeAgent.name,
                  routingCategory: turnResult.routingCategory ?? ctx.routing.category,
                  routingReason: 'Auto Groq fallback (current chat text only)',
                  subtasks: [],
                  planSteps: [],
                  modelUsed: turnResult.modelUsed,
                  provider: 'groq',
                  fastPath: true,
                  privateMode: false,
                });
                for (const t of turnResult.toolsUsed) {
                  sendEvent('tool', t);
                }
                sendEvent('delta', { text: turnResult.replyText });
              } else {
                throw geminiErr;
              }
            } else {
              throw geminiErr;
            }
          }
        }
      } finally {
        clearInterval(keepaliveTimer);
      }

      updateModelAndFallbackTelemetry(turnResult);
      const answeredProvider = turnResult.provider ?? 'gemini';

      if (controller.signal.aborted) {
        res.end();
        return;
      }

      if (ctx.privateMode) {
        const ephemeralAssistant: ChatMessage = {
          id: createId('msg'),
          role: 'assistant',
          content: turnResult.replyText,
          agentId: ctx.activeAgent.id,
          agentName: ctx.activeAgent.name,
          ...(turnResult.routingCategory
            ? { routingCategory: turnResult.routingCategory }
            : {}),
          routingReason: 'Private Mode (nothing saved)',
          ...(turnResult.whyTrace ? { whyTrace: turnResult.whyTrace } : {}),
          subtasks: turnResult.subtasks,
          planSteps: turnResult.planSteps,
          delegatedAgents: turnResult.delegatedAgents,
          modelUsed: turnResult.modelUsed,
          provider: answeredProvider,
          toolsUsed: turnResult.toolsUsed,
          sources: turnResult.sources,
          ...(turnResult.libraryCitations?.length
            ? { libraryCitations: turnResult.libraryCitations }
            : {}),
          ...(turnResult.researchMode ? { researchMode: turnResult.researchMode } : {}),
          ...(turnResult.searchQueries?.length
            ? { searchQueries: turnResult.searchQueries }
            : {}),
          recalledMemoryIds: turnResult.recalledMemoryIds,
          ...(turnResult.followUps?.length ? { followUps: turnResult.followUps } : {}),
          createdAt: new Date().toISOString(),
        };
        let fileDeleteWarning: string | undefined;
        if (ctx.fileAttachment?.fileUri || ctx.fileAttachment?.geminiFileName) {
          const delOutcome = await uploadManager.deleteGeminiFile({
            geminiFileName: ctx.fileAttachment.geminiFileName,
            fileUri: ctx.fileAttachment.fileUri,
            name: ctx.fileAttachment.name,
          });
          if (!delOutcome.deleted && delOutcome.error) {
            fileDeleteWarning = delOutcome.error;
          }
        }
        sendEvent('done', {
          message: ephemeralAssistant,
          privateMode: true,
          provider: answeredProvider,
          timing: turnResult.timing,
          ...(fileDeleteWarning ? { fileDeleteWarning } : {}),
        });
        res.end();
        return;
      }

      const { state: updatedWorkspace, result: assistantMessage } =
        await commitChatTurn({
          targetSessionId: ctx.targetSession.id,
          preferredAgentId: ctx.preferredAgentId,
          effectivePrompt: ctx.effectivePrompt,
          activeAgentId: ctx.activeAgent.id,
          activeAgentName: ctx.activeAgent.name,
          routingReason: ctx.routing.reason,
          userMessage: ctx.userMessage,
          turnResult,
        });

      sendEvent('done', {
        message: assistantMessage,
        workspace: updatedWorkspace,
        provider: answeredProvider,
        modelUsed: turnResult.modelUsed,
        timing: turnResult.timing,
      });
      res.end();
    } catch (err) {
      if (controller.signal.aborted) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      const formatted = formatGeminiError(err, 'POST /api/chat/stream');
      const groqEligibility = isGroqFallbackEligibleError(err, formatted.status);
      const hasAttachment = Boolean(
        parseCtx?.ok && (parseCtx.imageAttachment || parseCtx.fileAttachment)
      );
      const isPrivate = Boolean(parseCtx?.ok && parseCtx.privateMode);
      const offerGroqFallback = !hasAttachment && groqEligibility.eligible;
      const offerOpenRouterFallback =
        !isPrivate && !hasAttachment && groqEligibility.eligible;
      const groqConfigured = Boolean(
        providerRegistry.getAdapter('groq')?.isConfigured()
      );
      const openRouterConfigured = openRouterProvider.isConfigured();
      const openRouterModel = normalizeOpenRouterFreeModelId(
        parseCtx?.ok ? parseCtx.snapshot.securitySettings?.openRouterModel : undefined
      );
      if (!res.headersSent) {
        res.status(formatted.status).json({
          error: formatted.message,
          isQuotaError: formatted.status === 429 && !formatted.isSearchGroundingUnavailable,
          offerGroqFallback,
          groqConfigured,
          offerOpenRouterFallback,
          openRouterConfigured,
          openRouterModel,
          fallbackReasonKind: groqEligibility.kind,
        });
      } else if (!res.writableEnded) {
        res.write(
          `event: error\ndata: ${JSON.stringify({
            status: formatted.status,
            isQuotaError: formatted.status === 429 && !formatted.isSearchGroundingUnavailable,
            error: formatted.message,
            offerGroqFallback,
            groqConfigured,
            offerOpenRouterFallback,
            openRouterConfigured,
            openRouterModel,
            fallbackReasonKind: groqEligibility.kind,
          })}\n\n`
        );
        res.end();
      }
    }
  });

  app.post('/api/tts', rateLimit(25), async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.text !== undefined && typeof body.text !== 'string') {
      res.status(400).json({ error: 'Speech text must be a string.' });
      return;
    }
    const rawText = sanitizeText(body.text, 1800);
    const voiceStyle = normalizeVoiceStyle(body.voiceStyle);
    const voiceRaw = sanitizeText(body.voiceName, 24);
    const voiceName = VALID_VOICES.has(voiceRaw)
      ? voiceRaw
      : voiceStyle === 'tyler'
        ? 'Fenrir'
        : voiceStyle === 'friendly'
          ? 'Puck'
          : 'Charon';

    if (!rawText) {
      res.status(400).json({ error: 'Text is required for speech generation.' });
      return;
    }

    // Strip dense markdown, emojis, and symbols for cleaner spoken cadence
    const spokenText = sanitizeTextForSpeech(rawText, 1200);
    if (!spokenText) {
      res.status(400).json({ error: 'Text contains no speakable content.' });
      return;
    }

    const speechStyleHint =
      voiceStyle === 'tyler'
        ? 'Calm, cold, deadpan, composed delivery with crisp short pauses between sentences'
        : voiceStyle === 'friendly'
          ? 'Warm, cheerful, caring friend-like tone with natural conversational pacing'
          : 'Clear, poised, articulate personal assistant briefing';

    try {
      const response = await withGeminiRetry(() => {
        serverQuotaTracker.recordCall('gemini-3.8-flash-lite-tts');
        return ttsAi.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: spokenText,
                  speechMetadata: {
                    style: speechStyleHint,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({ error: 'Speech model returned empty audio.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (err) {
      const formatted = formatGeminiError(err, 'POST /api/tts');
      if (formatted.status === 429) {
        serverQuotaTracker.record429();
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/transcribe', rateLimit(20), async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const validatedAudio = validateAudioPayload(req.body);
    if (!validatedAudio.ok) {
      res.status(400).json({ error: validatedAudio.error });
      return;
    }

    const reqBody = (req.body ?? {}) as Record<string, unknown>;
    const langPref = normalizeVoiceLanguage(reqBody.language);

    try {
      const response = await withGeminiRetry(() => {
        serverQuotaTracker.recordCall('gemini-3.5-transcribe');
        return ai.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: validatedAudio.data.mimeType,
                  data: validatedAudio.data.audioBase64,
                },
              },
              { text: buildTranscriptionPrompt(langPref) },
            ],
          },
        });
      });

      res.json({
        transcript: (response.text ?? '').trim(),
      });
    } catch (err) {
      const formatted = formatGeminiError(err, 'POST /api/transcribe');
      if (formatted.status === 429) {
        serverQuotaTracker.record429();
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Persistent Memory CRUD & Scored Retrieval
  app.get('/api/memories', rateLimit(120), async (_req, res) => {
    const workspace = await readWorkspace();
    res.json({ memories: workspace.memories });
  });

  app.get('/api/memories/search', rateLimit(120), async (req, res) => {
    const q = sanitizeText(req.query.q, 200);
    const tierRaw = sanitizeText(req.query.tier, 24);
    const categoryRaw = sanitizeText(req.query.category, 24);
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(50, Math.max(1, Math.round(rawLimit)))
      : 20;

    const validTiers = new Set(['core', 'episodic', 'procedural', 'working']);
    const validCategories = new Set(['preference', 'fact', 'project', 'device', 'workflow']);

    const workspace = await readWorkspace();
    const results = searchMemoriesCached(workspace.memories, q, {
      tier: validTiers.has(tierRaw) ? (tierRaw as MemoryTier) : 'all',
      category: validCategories.has(categoryRaw) ? (categoryRaw as MemoryCategory) : 'all',
      limit,
    });

    res.json({
      query: q,
      results,
      totalMatches: results.length,
    });
  });

  app.post('/api/memories', rateLimit(120), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: memories cannot be saved.',
      });
      return;
    }
    const validated = validateMemoryPayload(body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.content}`
    );
    if (sensitive.hasSensitive && body.allowSensitive !== true) {
      res.status(422).json({
        warning: true,
        sensitiveMatches: sensitive.matches,
        error: `This looks like sensitive data (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before saving it to memory.`,
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const now = new Date().toISOString();
      const item = {
        id: createId('mem'),
        ...validated.data,
        accessCount: 0,
        sourceAgent: 'user' as const,
        createdAt: now,
        updatedAt: now,
      };
      draft.memories.unshift(item);
      return item;
    });

    res.status(201).json({ memory: result, workspace: state });
  });

  app.patch('/api/memories/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: memories cannot be modified.',
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.memories.find((m) => m.id === id);
      if (!existing) {
        return null;
      }

      const merged = validateMemoryPayload({
        title: body.title ?? existing.title,
        content: body.content ?? existing.content,
        tier: body.tier ?? existing.tier,
        category: body.category ?? existing.category,
        tags: body.tags ?? existing.tags,
        importance: body.importance ?? existing.importance,
        pinned: body.pinned !== undefined ? body.pinned : existing.pinned,
      });

      if (!merged.ok) {
        return { error: merged.error };
      }

      const sensitive = detectSensitiveData(
        `${merged.data.title} ${merged.data.content}`
      );
      if (sensitive.hasSensitive && body.allowSensitive !== true) {
        return {
          warning: true as const,
          sensitiveMatches: sensitive.matches,
          error: `This looks like sensitive data (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before saving it to memory.`,
        };
      }

      Object.assign(existing, merged.data, {
        updatedAt: new Date().toISOString(),
      });
      return { item: existing };
    });

    if (!result) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    if ('warning' in result && result.warning) {
      res.status(422).json({
        warning: true,
        sensitiveMatches: result.sensitiveMatches,
        error: result.error,
      });
      return;
    }
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json({ memory: result.item, workspace: state });
  });

  app.delete('/api/memories/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const before = draft.memories.length;
      draft.memories = draft.memories.filter((m) => m.id !== id);
      return draft.memories.length < before;
    });

    if (!result) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }

    res.json({ workspace: state });
  });

  app.post('/api/memories/import', rateLimit(10), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: memories cannot be imported.',
      });
      return;
    }
    const rawItems = Array.isArray(body.memories) ? body.memories.slice(0, 50) : null;
    if (!rawItems) {
      res.status(400).json({ error: 'Expected a memories array to import.' });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const { validItems, skippedSensitiveCount, skippedDuplicateCount } =
        filterSafeImportedMemories(rawItems, draft.memories);
      const now = new Date().toISOString();
      for (const item of validItems) {
        draft.memories.unshift({
          id: createId('mem'),
          ...item,
          accessCount: 0,
          sourceAgent: 'user',
          createdAt: now,
          updatedAt: now,
        });
      }
      return {
        importedCount: validItems.length,
        skippedSensitiveCount,
        skippedDuplicateCount,
      };
    });

    res.json({
      importedCount: result.importedCount,
      skippedSensitiveCount: result.skippedSensitiveCount,
      skippedDuplicateCount: result.skippedDuplicateCount,
      workspace: state,
    });
  });

  // Personal Knowledge Base (Library) CRUD & Top-3 Hybrid Search
  app.get('/api/library', rateLimit(60), async (_req, res) => {
    const library = await readLibrary();
    res.json({
      documents: library.documents,
      stats: computeLibraryStats(library),
    });
  });

  app.get('/api/library/:id/chunks', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const library = await readLibrary();
    const document = library.documents.find((d) => d.id === id);
    if (!document) {
      res.status(404).json({ error: 'Library document not found.' });
      return;
    }
    const chunks = library.chunks
      .filter((c) => c.documentId === id)
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map(stripChunkEmbedding);
    res.json({ document, chunks });
  });

  app.post('/api/library', rateLimit(20), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: documents cannot be added to your Library.',
      });
      return;
    }

    try {
      const outcome = await addLibraryDocumentToStore({
        payload: body,
        allowSensitive: body.allowSensitive === true,
        deleteGeminiFile: (ref) => uploadManager.deleteGeminiFile(ref),
      });

      if (!outcome.ok) {
        if (outcome.statusCode === 422 && outcome.warning) {
          res.status(422).json({
            warning: true,
            sensitiveMatches: outcome.sensitiveMatches ?? [],
            error: outcome.error,
          });
          return;
        }
        res.status(outcome.statusCode).json({
          error: outcome.error,
          ...(outcome.remoteFileDeleteWarning
            ? { remoteFileDeleteWarning: outcome.remoteFileDeleteWarning }
            : {}),
        });
        return;
      }

      res.status(201).json({
        document: outcome.document,
        documents: outcome.documents,
        stats: outcome.stats,
        ...(outcome.remoteFileDeleteWarning
          ? { remoteFileDeleteWarning: outcome.remoteFileDeleteWarning }
          : {}),
      });
    } catch (err) {
      const safe = formatGeminiError(err, 'POST /api/library');
      res.status(safe.status).json({ error: safe.message });
    }
  });

  app.post('/api/library/search', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const query = sanitizeText(body.query, 400);
    if (!query) {
      res.status(400).json({ error: 'Enter a search query for the Library.' });
      return;
    }

    const library = await readLibrary();
    const searchOutcome = await searchLibraryHybrid({
      query,
      chunks: library.chunks,
      topK: TOP_LIBRARY_CHUNKS,
    });

    res.json({
      query,
      totalDocuments: library.documents.length,
      usedEmbeddings: searchOutcome.usedEmbeddings,
      citations: searchOutcome.citations,
      results: searchOutcome.ranked.map((r) => ({
        chunk: stripChunkEmbedding(r.chunk),
        score: r.score,
        keywordScore: r.keywordScore,
        semanticScore: r.semanticScore,
        matchedTerms: r.matchedTerms,
      })),
    });
  });

  app.delete('/api/library/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: Library documents cannot be deleted.',
      });
      return;
    }

    const id = sanitizeText(req.params.id, 64);
    const outcome = await deleteLibraryDocumentFromStore({ id });
    if (!outcome.deleted) {
      res.status(404).json({ error: 'Library document not found.' });
      return;
    }

    res.json({
      deleted: true,
      id,
      removedChunksCount: outcome.removedChunksCount,
      documents: outcome.documents,
      stats: outcome.stats,
    });
  });

  // Study Mode Pack Generator (ephemeral — saves nothing until the user asks)
  app.post('/api/study/generate', rateLimit(20), async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to generate Study Packs.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const workspace = await readWorkspace();
      const result = await generateStudyPack({
        topic: body.topic,
        fileAttachment: body.fileAttachment,
        allowSensitive: body.allowSensitive === true,
        liteMode: Boolean(workspace.securitySettings?.liteMode),
        deleteGeminiFile: (ref) => uploadManager.deleteGeminiFile(ref),
      });

      if (!result.ok) {
        if (result.statusCode === 422 && result.warning) {
          res.status(422).json({
            warning: true,
            sensitiveMatches: result.sensitiveMatches ?? [],
            error: result.error,
          });
          return;
        }
        res.status(result.statusCode).json({
          error: result.error,
          isQuotaError: Boolean(result.isQuotaError || result.statusCode === 429),
        });
        return;
      }

      lastModelUsed = result.studyPack.modelUsed;
      if (result.fallbackUsed) {
        lastFallbackStatus = {
          active: true,
          reason: result.fallbackReason || 'Switched to lighter model after quota/error',
          toModel: result.studyPack.modelUsed,
          timestamp: new Date().toISOString(),
        };
      }

      res.json({
        studyPack: result.studyPack,
        fallbackUsed: result.fallbackUsed,
        ...(result.remoteFileDeleteWarning
          ? { remoteFileDeleteWarning: result.remoteFileDeleteWarning }
          : {}),
      });
    } catch (err) {
      const safe = formatGeminiError(err, 'POST /api/study/generate');
      res.status(safe.status).json({
        error: safe.message,
        isQuotaError: safe.status === 429,
      });
    }
  });

  // Persistent Task & Reminder CRUD
  app.post('/api/tasks', rateLimit(120), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: tasks and reminders cannot be saved.',
      });
      return;
    }

    const validated = validateTaskPayload(body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.notes}`
    );
    if (sensitive.hasSensitive && body.allowSensitive !== true) {
      res.status(422).json({
        warning: true,
        sensitiveMatches: sensitive.matches,
        error: `This item looks like it contains sensitive data (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before saving.`,
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const now = new Date().toISOString();
      const isReminder = validated.data.kind === 'reminder';
      const task = {
        id: createId('task'),
        ...validated.data,
        ...(isReminder
          ? {
              snoozedUntil: validated.data.snoozedUntil ?? null,
              triggeredAt: validated.data.triggeredAt ?? null,
              missed: false,
            }
          : {}),
        agentId: 'user' as const,
        createdAt: now,
        updatedAt: now,
      };
      draft.tasks.unshift(task);
      return task;
    });

    res.status(201).json({ task: result, workspace: state });
  });

  app.patch('/api/tasks/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: tasks and reminders cannot be modified.',
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.tasks.find((t) => t.id === id);
      if (!existing) {
        return null;
      }

      const nextRemindAt =
        body.remindAt !== undefined ? body.remindAt : existing.remindAt;
      const nextDueLabel =
        body.dueLabel !== undefined
          ? body.dueLabel
          : typeof nextRemindAt === 'string' &&
              nextRemindAt &&
              body.remindAt !== undefined &&
              !Number.isNaN(new Date(nextRemindAt).getTime())
            ? formatIstDueLabel(nextRemindAt)
            : existing.dueLabel;

      const merged = validateTaskPayload({
        title: body.title ?? existing.title,
        notes: body.notes ?? existing.notes,
        priority: body.priority ?? existing.priority,
        status: body.status ?? existing.status,
        dueLabel: nextDueLabel,
        kind: body.kind ?? existing.kind ?? (nextRemindAt ? 'reminder' : 'task'),
        remindAt: nextRemindAt,
        repeat: body.repeat ?? existing.repeat,
        snoozedUntil:
          body.snoozedUntil !== undefined
            ? body.snoozedUntil
            : body.remindAt !== undefined
              ? null
              : existing.snoozedUntil,
        triggeredAt:
          body.triggeredAt !== undefined
            ? body.triggeredAt
            : body.remindAt !== undefined
              ? null
              : existing.triggeredAt,
        missed:
          body.missed !== undefined
            ? body.missed
            : body.remindAt !== undefined
              ? false
              : existing.missed,
      });

      if (!merged.ok) {
        return { error: merged.error, statusCode: 400 as const };
      }

      const sensitive = detectSensitiveData(
        `${merged.data.title} ${merged.data.notes}`
      );
      if (sensitive.hasSensitive && body.allowSensitive !== true) {
        return {
          warning: true as const,
          sensitiveMatches: sensitive.matches,
          error: `Sensitive data detected (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before saving.`,
          statusCode: 422 as const,
        };
      }

      Object.assign(existing, merged.data, {
        updatedAt: new Date().toISOString(),
      });
      if (existing.status === 'completed') {
        existing.missed = false;
      }
      return { item: existing };
    });

    if (!result) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if ('error' in result) {
      res.status(result.statusCode ?? 400).json(result);
      return;
    }

    res.json({ task: result.item, workspace: state });
  });

  app.post('/api/tasks/:id/snooze', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: reminders cannot be snoozed in the persistent store.',
      });
      return;
    }
    const rawMins = Number(body.minutes);
    const minutes = Number.isFinite(rawMins)
      ? Math.min(1440, Math.max(1, Math.round(rawMins)))
      : 10;

    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.tasks.find((t) => t.id === id);
      if (!existing) return null;
      const now =
        typeof body.clientNowMs === 'number' &&
        Number.isFinite(body.clientNowMs) &&
        body.clientNowMs > 1_577_836_800_000
          ? new Date(body.clientNowMs)
          : new Date();
      const nextIso = new Date(now.getTime() + minutes * 60_000).toISOString();
      existing.kind = 'reminder';
      existing.remindAt = nextIso;
      existing.snoozedUntil = nextIso;
      existing.dueLabel = formatIstDueLabel(nextIso, now);
      existing.triggeredAt = null;
      existing.missed = false;
      existing.status = 'pending';
      existing.updatedAt = now.toISOString();
      return existing;
    });

    if (!result) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }

    res.json({ task: result, workspace: state });
  });

  app.post('/api/tasks/:id/trigger', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.tasks.find((t) => t.id === id);
      if (!existing) return null;
      const nowIso = new Date().toISOString();
      existing.triggeredAt = nowIso;
      existing.missed = false;
      existing.updatedAt = nowIso;
      return existing;
    });

    if (!result) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }

    res.json({ task: result, workspace: state });
  });

  app.post('/api/tasks/:id/miss', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.tasks.find((t) => t.id === id);
      if (!existing) return null;
      if (existing.status === 'completed') return existing;
      const nowIso = new Date().toISOString();
      existing.missed = true;
      existing.triggeredAt = null;
      existing.snoozedUntil = null;
      existing.updatedAt = nowIso;
      return existing;
    });

    if (!result) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }

    res.json({ task: result, workspace: state });
  });

  app.post('/api/tasks/:id/acknowledge', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = body.action === 'dismiss' ? 'dismiss' : 'done';
    const completeSeries = body.completeSeries === true;

    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.tasks.find((t) => t.id === id);
      if (!existing) return null;
      const now = new Date();
      const repeat = (existing.repeat ?? 'none') as ReminderRepeat;

      if (
        existing.kind === 'reminder' &&
        repeat !== 'none' &&
        !completeSeries
      ) {
        const nextIso = computeNextRepeatIso(existing.remindAt, repeat, now);
        existing.remindAt = nextIso;
        existing.snoozedUntil = null;
        existing.triggeredAt = null;
        existing.missed = false;
        existing.status = 'pending';
        existing.dueLabel = nextIso ? formatIstDueLabel(nextIso, now) : existing.dueLabel;
        existing.updatedAt = now.toISOString();
        return existing;
      }

      if (action === 'done') {
        existing.status = 'completed';
      } else {
        existing.triggeredAt = existing.triggeredAt ?? now.toISOString();
      }
      existing.missed = false;
      existing.snoozedUntil = null;
      existing.updatedAt = now.toISOString();
      return existing;
    });

    if (!result) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }

    res.json({ task: result, workspace: state });
  });

  app.post('/api/tasks/delete-exact', rateLimit(120), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const identifier = sanitizeText(body.identifier, 200);
    if (!identifier) {
      res.status(400).json({
        deleted: false,
        status: 'failed',
        verified: false,
        error: 'Exact task ID or exact title is required.',
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const matched = findExactTaskMatch(draft.tasks, identifier);
      if (!matched) {
        return { deleted: false as const, error: `No task matched exact ID or exact title "${identifier}".` };
      }
      draft.tasks = draft.tasks.filter((t) => t.id !== matched.id);
      const verification = verifyToolExecution(
        'delete_task',
        { deleted: true, taskId: matched.id },
        {
          memories: draft.memories,
          tasks: draft.tasks,
          notes: draft.notes,
          queuedActions: draft.pendingActions,
        }
      );
      return {
        deleted: verification.verified,
        taskId: matched.id,
        title: matched.title,
        status: verification.status,
        verified: verification.verified,
        detail: verification.detail,
      };
    });

    if (!result.deleted) {
      res.status(404).json({
        deleted: false,
        status: 'failed',
        verified: false,
        error: 'error' in result ? result.error : result.detail,
      });
      return;
    }

    res.json({
      deleted: true,
      taskId: result.taskId,
      title: result.title,
      status: result.status,
      verified: result.verified,
      detail: result.detail,
      workspace: state,
    });
  });

  app.delete('/api/tasks/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const matched = findExactTaskMatch(draft.tasks, id);
      if (!matched || matched.id !== id) {
        return { deleted: false as const };
      }
      draft.tasks = draft.tasks.filter((t) => t.id !== id);
      const verification = verifyToolExecution(
        'delete_task',
        { deleted: true, taskId: id },
        {
          memories: draft.memories,
          tasks: draft.tasks,
          notes: draft.notes,
          queuedActions: draft.pendingActions,
        }
      );
      return {
        deleted: verification.verified,
        status: verification.status,
        verified: verification.verified,
        detail: verification.detail,
      };
    });

    if (!result.deleted) {
      res.status(404).json({
        deleted: false,
        status: 'failed',
        verified: false,
        error: 'Task not found.',
      });
      return;
    }

    res.json({
      deleted: true,
      taskId: id,
      status: result.status,
      verified: result.verified,
      detail: result.detail,
      workspace: state,
    });
  });

  // Sessions CRUD
  app.post('/api/sessions', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawAgentId =
      typeof body.agentId === 'string' && VALID_AGENT_IDS.has(body.agentId)
        ? (body.agentId as AgentId | 'auto')
        : null;
    const rawMode = typeof body.chatMode === 'string' ? body.chatMode : '';
    const chatMode: 'general' | 'coding' | 'research' =
      rawMode === 'coding' || rawMode === 'research' || rawMode === 'general'
        ? rawMode
        : rawAgentId
          ? getDefaultChatModeForAgent(rawAgentId)
          : 'general';
    const defaultAgentId: AgentId | 'auto' =
      rawAgentId ??
      (chatMode === 'coding'
        ? 'coding'
        : chatMode === 'research'
          ? 'research'
          : 'auto');
    const defaultTitle = getDefaultSessionTitleForAgent(defaultAgentId);
    const title = sanitizeText(body.title, 64) || defaultTitle;

    const { state, result } = await updateWorkspace((draft) => {
      const now = new Date().toISOString();
      const targetAgentMeta = draft.agents.find((a) => a.id === defaultAgentId);
      const welcomeAgentId: AgentId =
        defaultAgentId === 'auto' ? 'orchestrator' : defaultAgentId;
      const welcomeAgentName =
        defaultAgentId === 'auto'
          ? 'Jarvis Core'
          : targetAgentMeta?.name ||
            (defaultAgentId === 'coding'
              ? 'Coding Agent'
              : defaultAgentId === 'research'
                ? 'Research Analyst'
                : defaultAgentId === 'writer'
                  ? 'Writing Agent'
                  : 'Jarvis Agent');
      const welcomeContent =
        defaultAgentId === 'auto' || defaultAgentId === 'orchestrator'
          ? 'Started a fresh conversation thread. Your persistent Memory Vault and open Tasks remain connected.'
          : `Started a fresh ${welcomeAgentName} chat. Its chat list and history stay separate from other agents, while saved personal memory remains shared.`;
      const newSession: ConversationSession = {
        id: createId('session'),
        title,
        chatMode,
        activeAgentId: defaultAgentId,
        messages: [
          {
            id: createId('msg'),
            role: 'assistant',
            content: welcomeContent,
            agentId: welcomeAgentId,
            agentName: welcomeAgentName,
            routingReason: `${welcomeAgentName} session started`,
            createdAt: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      draft.sessions.unshift(newSession);
      draft.activeSessionId = newSession.id;
      return newSession;
    });

    res.status(201).json({ session: result, workspace: state });
  });

  app.patch('/api/sessions/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;

    const { state, result } = await updateWorkspace((draft) => {
      const existing = draft.sessions.find((s) => s.id === id);
      if (!existing) {
        return null;
      }
      if (body.activate) {
        draft.activeSessionId = existing.id;
      }
      if (typeof body.title === 'string' && sanitizeText(body.title, 64)) {
        existing.title = sanitizeText(body.title, 64);
      }
      if (
        typeof body.activeAgentId === 'string' &&
        VALID_AGENT_IDS.has(body.activeAgentId)
      ) {
        existing.activeAgentId = body.activeAgentId as AgentId | 'auto';
      }
      if (
        body.chatMode === 'general' ||
        body.chatMode === 'coding' ||
        body.chatMode === 'research'
      ) {
        existing.chatMode = body.chatMode;
      }
      existing.updatedAt = new Date().toISOString();
      return existing;
    });

    if (!result) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }

    res.json({ session: result, workspace: state });
  });

  app.delete('/api/sessions', rateLimit(30), async (_req, res) => {
    let filesToDelete: ReturnType<typeof collectUniqueGeminiFileRefs> = [];
    const { state } = await updateWorkspace((draft) => {
      filesToDelete = collectUniqueGeminiFileRefs(
        draft.sessions.flatMap((s) => s.messages)
      );
      const now = new Date().toISOString();
      const freshSession: ConversationSession = {
        id: createId('session'),
        title: 'New Session',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      draft.sessions = [freshSession];
      draft.activeSessionId = freshSession.id;
      draft.agentRuns = [];
    });

    const deleteSummary =
      filesToDelete.length > 0
        ? await uploadManager.deleteGeminiFiles(filesToDelete)
        : { deletedCount: 0, warnings: [] as string[] };

    res.json({
      deletedAll: true,
      workspace: state,
      ...(deleteSummary.warnings.length > 0
        ? { fileDeleteWarnings: deleteSummary.warnings }
        : {}),
    });
  });

  app.delete('/api/sessions/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    let filesToDelete: ReturnType<typeof collectUniqueGeminiFileRefs> = [];
    const { state } = await updateWorkspace((draft) => {
      if (draft.sessions.length <= 1) {
        return;
      }
      const target = draft.sessions.find((s) => s.id === id);
      if (!target) {
        return;
      }
      const remaining = draft.sessions.filter((s) => s.id !== id);
      const remainingFileNames = new Set(
        collectUniqueGeminiFileRefs(remaining.flatMap((s) => s.messages)).map(
          (r) => r.geminiFileName
        )
      );
      filesToDelete = collectUniqueGeminiFileRefs(target.messages).filter(
        (r) => !remainingFileNames.has(r.geminiFileName)
      );
      draft.sessions = remaining;
      if (draft.activeSessionId === id) {
        draft.activeSessionId = draft.sessions[0].id;
      }
    });

    const deleteSummary =
      filesToDelete.length > 0
        ? await uploadManager.deleteGeminiFiles(filesToDelete)
        : { deletedCount: 0, warnings: [] as string[] };

    res.json({
      workspace: state,
      ...(deleteSummary.warnings.length > 0
        ? { fileDeleteWarnings: deleteSummary.warnings }
        : {}),
    });
  });

  app.post('/api/sessions/:id/consolidate', rateLimit(15), requireValidIdParam, async (req, res) => {
    if (!isGeminiConfigured()) {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const id = sanitizeText(req.params.id, 64);
    try {
      const snapshot = await readWorkspace();
      const targetSession = snapshot.sessions.find((s) => s.id === id);
      if (!targetSession) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      const added = await consolidateSessionMemories(targetSession, snapshot);
      const { state } = await updateWorkspace((draft) => {
        for (const mem of added) {
          if (!hasDuplicateMemoryTitle(draft.memories, mem.title)) {
            draft.memories.unshift(mem);
          }
        }
      });

      res.json({ addedMemories: added, workspace: state });
    } catch (err) {
      const formatted = formatGeminiError(err, 'POST /api/sessions/consolidate');
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Modular Agent Configuration
  app.patch('/api/agents/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 32);
    const body = (req.body ?? {}) as Record<string, unknown>;

    const { state, result } = await updateWorkspace((draft) => {
      const agent = draft.agents.find((a) => a.id === id);
      if (!agent) {
        return null;
      }
      if (typeof body.enabled === 'boolean') {
        const otherEnabled = draft.agents.some((a) => a.id !== id && a.enabled);
        if (body.enabled || otherEnabled) {
          agent.enabled = body.enabled;
        }
      }
      if (
        typeof body.thinkingLevel === 'string' &&
        VALID_THINKING.has(body.thinkingLevel)
      ) {
        agent.thinkingLevel = body.thinkingLevel as 'LOW' | 'MEDIUM' | 'HIGH';
      }
      if (typeof body.enableSearchGrounding === 'boolean') {
        agent.enableSearchGrounding = body.enableSearchGrounding;
      }
      if (typeof body.enableMemoryTools === 'boolean') {
        agent.enableMemoryTools = body.enableMemoryTools;
      }
      if (typeof body.enableTaskTools === 'boolean') {
        agent.enableTaskTools = body.enableTaskTools;
      }
      if (typeof body.voiceName === 'string' && VALID_VOICES.has(body.voiceName)) {
        agent.voiceName = body.voiceName as
          | 'Kore'
          | 'Puck'
          | 'Charon'
          | 'Fenrir'
          | 'Zephyr';
      }
      return agent;
    });

    if (!result) {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }

    res.json({ agent: result, workspace: state });
  });

  // Voice Settings
  app.patch('/api/voice-settings', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { state } = await updateWorkspace((draft) => {
      if (typeof body.ttsEnabled === 'boolean') {
        draft.voiceSettings.ttsEnabled = body.ttsEnabled;
      }
      if (body.ttsEngine === 'gemini' || body.ttsEngine === 'browser') {
        draft.voiceSettings.ttsEngine = body.ttsEngine;
        draft.voiceSettings.ttsEngineUserSelected = true;
      }
      if (
        body.voiceStyle === 'friendly' ||
        body.voiceStyle === 'professional' ||
        body.voiceStyle === 'tyler' ||
        body.voiceStyle === 'default'
      ) {
        draft.voiceSettings.voiceStyle = normalizeVoiceStyle(body.voiceStyle);
        draft.voiceSettings.voiceStyleUserSelected = true;
      }
      if (typeof body.voiceName === 'string' && VALID_VOICES.has(body.voiceName)) {
        draft.voiceSettings.voiceName = body.voiceName as
          | 'Kore'
          | 'Puck'
          | 'Charon'
          | 'Fenrir'
          | 'Zephyr';
      }
      if (typeof body.browserVoiceName === 'string') {
        draft.voiceSettings.browserVoiceName = sanitizeText(body.browserVoiceName, 160);
      }
      if (typeof body.browserVoiceLang === 'string') {
        draft.voiceSettings.browserVoiceLang = sanitizeText(body.browserVoiceLang, 32);
      }
      if (typeof body.browserVoiceURI === 'string') {
        draft.voiceSettings.browserVoiceURI = sanitizeText(body.browserVoiceURI, 160);
      }
      if (body.recognitionLang !== undefined) {
        draft.voiceSettings.recognitionLang = normalizeVoiceLanguage(body.recognitionLang);
      }
      if (typeof body.autoSendVoice === 'boolean') {
        draft.voiceSettings.autoSendVoice = body.autoSendVoice;
        draft.voiceSettings.autoSendVoiceUserSelected = true;
      }
      if (body.silenceWaitSec !== undefined) {
        draft.voiceSettings.silenceWaitSec = clampVoiceSilenceWaitSec(
          body.silenceWaitSec,
          draft.voiceSettings.silenceWaitSec
        );
      }
      if (typeof body.handsFreeMode === 'boolean') {
        draft.voiceSettings.handsFreeMode = body.handsFreeMode;
      }
      if (typeof body.speechRate === 'number' && body.speechRate >= 0.7 && body.speechRate <= 1.5) {
        draft.voiceSettings.speechRate = clampSpeechRate(body.speechRate, 1.0);
      }
      if (typeof body.speechPitch === 'number' && body.speechPitch >= 0.5 && body.speechPitch <= 1.5) {
        draft.voiceSettings.speechPitch = clampSpeechPitch(body.speechPitch, 1.0);
      }
    });

    res.json({ workspace: state });
  });

  app.post('/api/voice-settings/reset', rateLimit(30), async (_req, res) => {
    const { state } = await updateWorkspace((draft) => {
      draft.voiceSettings = { ...DEFAULT_VOICE_SETTINGS };
    });

    res.json({ reset: true, workspace: state });
  });

  // Security & Permission Guardrails
  app.patch('/api/security-settings', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    let validatedOpenRouterModel: string | undefined;
    if (body.openRouterModel !== undefined) {
      if (
        typeof body.openRouterModel !== 'string' ||
        !isStrictFreeOpenRouterModel(body.openRouterModel) ||
        openRouterProvider.isKnownPaidModel(body.openRouterModel)
      ) {
        res.status(400).json({
          error:
            'Only OpenRouter models ending in ":free" are allowed. Paid models are blocked.',
        });
        return;
      }
      validatedOpenRouterModel = body.openRouterModel.trim();
    }

    const { state } = await updateWorkspace((draft) => {
      draft.securitySettings.requireExternalApproval = true;
      if (typeof body.requireMemoryApproval === 'boolean') {
        draft.securitySettings.requireMemoryApproval = body.requireMemoryApproval;
      }
      if (typeof body.allowWebGrounding === 'boolean') {
        draft.securitySettings.allowWebGrounding = body.allowWebGrounding;
      }
      if (typeof body.liteMode === 'boolean') {
        draft.securitySettings.liteMode = body.liteMode;
      }
      if (typeof body.showFollowUps === 'boolean') {
        draft.securitySettings.showFollowUps = body.showFollowUps;
      }
      if (typeof body.shareCrossAgentContext === 'boolean') {
        draft.securitySettings.shareCrossAgentContext = body.shareCrossAgentContext;
      }
      if (typeof body.autoGroqFallback === 'boolean') {
        draft.securitySettings.autoGroqFallback = body.autoGroqFallback;
      }
      if (validatedOpenRouterModel !== undefined) {
        draft.securitySettings.openRouterModel = validatedOpenRouterModel;
      }
    });

    res.json({ workspace: state });
  });

  // Gentle Nudges (In-App Proactive Care, strictly <= 3 per IST day)
  app.patch('/api/nudge-settings', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: gentle nudge settings cannot be modified on disk.',
      });
      return;
    }

    for (const kind of NUDGE_KINDS) {
      const candidate = body[kind];
      if (candidate !== undefined) {
        if (!candidate || typeof candidate !== 'object') {
          res.status(400).json({ error: `Invalid ${kind} nudge payload.` });
          return;
        }
        const rec = candidate as Record<string, unknown>;
        if (rec.timeIst !== undefined && !isValidIstScheduleTime(rec.timeIst)) {
          res.status(400).json({
            error: `Invalid IST time "${String(rec.timeIst)}" for ${kind} nudge. Use 24-hour HH:MM format.`,
          });
          return;
        }
      }
    }

    const { state } = await updateWorkspace((draft) => {
      const current = normalizeNudgeSettings(draft.nudgeSettings);
      const next = { ...current };
      for (const kind of NUDGE_KINDS) {
        const candidate = body[kind];
        if (candidate && typeof candidate === 'object') {
          const rec = candidate as Record<string, unknown>;
          next[kind] = {
            enabled:
              typeof rec.enabled === 'boolean'
                ? rec.enabled
                : current[kind].enabled,
            timeIst: isValidIstScheduleTime(rec.timeIst)
              ? rec.timeIst.trim()
              : current[kind].timeIst,
          };
        }
      }
      if (typeof body.speakAloud === 'boolean') {
        next.speakAloud = body.speakAloud;
      }
      draft.nudgeSettings = normalizeNudgeSettings(next);
    });

    res.json({ workspace: state });
  });

  app.post('/api/nudge-settings/ack', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: nudge logs are not written to disk.',
      });
      return;
    }

    const rawKind = typeof body.kind === 'string' ? body.kind.trim() : '';
    if (!NUDGE_KINDS.includes(rawKind as NudgeKind)) {
      res.status(400).json({ error: 'Valid nudge kind (water, break, or sleep) is required.' });
      return;
    }
    const kind = rawKind as NudgeKind;

    const { state, result } = await updateWorkspace((draft) => {
      const outcome = recordNudgeFired(draft.nudgeSettings, kind, new Date());
      draft.nudgeSettings = outcome.settings;
      return outcome;
    });

    if (!result.accepted) {
      res.status(429).json({
        accepted: false,
        error: result.reason || 'Daily nudge limit reached.',
        workspace: state,
      });
      return;
    }

    res.json({ accepted: true, workspace: state });
  });

  // Persistent Notes CRUD
  app.post('/api/notes', rateLimit(120), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: notes cannot be saved.',
      });
      return;
    }
    const validated = validateNotePayload(body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.content}`
    );
    if (sensitive.hasSensitive && body.allowSensitive !== true) {
      res.status(422).json({
        warning: true,
        sensitiveMatches: sensitive.matches,
        error: `This note looks like it contains sensitive data (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before saving.`,
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const now = new Date().toISOString();
      const note = {
        id: createId('note'),
        ...validated.data,
        sourceAgent: 'user' as const,
        createdAt: now,
        updatedAt: now,
      };
      draft.notes.unshift(note);
      return note;
    });

    res.status(201).json({ note: result, workspace: state });
  });

  app.delete('/api/notes/:id', rateLimit(120), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const before = draft.notes.length;
      draft.notes = draft.notes.filter((n) => n.id !== id);
      return draft.notes.length < before;
    });

    if (!result) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }

    res.json({ workspace: state });
  });

  // Explicit Permission Gate for Pending External Actions & Memory Preferences
  app.post('/api/approvals/:id/approve', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const action = draft.pendingActions.find((a) => a.id === id);
      if (!action) return null;
      if (action.status !== 'pending') return { action };

      const now = new Date().toISOString();

      if (action.actionType === 'delete_task') {
        const targetId =
          typeof action.payload.taskId === 'string' ? action.payload.taskId : '';
        const targetTitle =
          typeof action.payload.title === 'string' ? action.payload.title : '';
        const matched =
          (targetId ? findExactTaskMatch(draft.tasks, targetId) : null) ??
          (targetTitle ? findExactTaskMatch(draft.tasks, targetTitle) : null);

        if (!matched) {
          action.status = 'rejected';
          action.resolvedAt = now;
          const failDetail = 'No matching task exists for exact ID or title.';
          for (const sess of draft.sessions) {
            for (const msg of sess.messages) {
              if (msg.pendingActionIds?.includes(action.id)) {
                msg.toolsUsed = [
                  ...(msg.toolsUsed ?? []),
                  {
                    name: 'delete_task',
                    summary: `Task deletion failed: "${targetTitle || targetId}" no longer exists`,
                    status: 'failed',
                    verified: false,
                    detail: failDetail,
                    agentId: action.requestedByAgent,
                  },
                ];
              }
            }
          }
          return { action, deleteError: failDetail, verified: false };
        }

        draft.tasks = draft.tasks.filter((t) => t.id !== matched.id);
        const verification = verifyToolExecution(
          'delete_task',
          { deleted: true, taskId: matched.id },
          {
            memories: draft.memories,
            tasks: draft.tasks,
            notes: draft.notes,
            queuedActions: draft.pendingActions,
          }
        );

        action.status = verification.verified ? 'approved' : 'rejected';
        action.resolvedAt = now;

        for (const sess of draft.sessions) {
          for (const msg of sess.messages) {
            if (msg.pendingActionIds?.includes(action.id)) {
              msg.toolsUsed = [
                ...(msg.toolsUsed ?? []),
                {
                  name: 'delete_task',
                  summary: `Deleted task "${matched.title}" (${matched.id})`,
                  status: verification.status,
                  verified: verification.verified,
                  detail: verification.detail,
                  agentId: action.requestedByAgent,
                },
              ];
            }
          }
        }
        return verification.verified
          ? { action, verified: true, verification }
          : { action, deleteError: verification.detail, verified: false };
      }

      action.status = 'approved';
      action.resolvedAt = now;

      if (action.actionType === 'save_preference') {
        const validated = validateMemoryPayload(action.payload);
        if (validated.ok && !hasDuplicateMemoryTitle(draft.memories, validated.data.title)) {
          const newMem: MemoryItem = {
            id: createId('mem'),
            ...validated.data,
            accessCount: 0,
            sourceAgent: action.requestedByAgent,
            createdAt: now,
            updatedAt: now,
          };
          draft.memories.unshift(newMem);
        }
      } else {
        draft.notes.unshift({
          id: createId('note'),
          title: `Approved Draft: ${action.title}`,
          content: `Target: ${action.target}\n\n${action.summary}`,
          tags: ['approved-action', action.actionType],
          sourceAgent: action.requestedByAgent,
          createdAt: now,
          updatedAt: now,
        });
      }
      return { action, verified: true };
    });

    if (!result) {
      res.status(404).json({ error: 'Pending action not found.' });
      return;
    }

    if ('deleteError' in result && result.deleteError) {
      res.status(404).json({
        error: result.deleteError,
        status: 'failed',
        verified: false,
        action: result.action,
        workspace: state,
      });
      return;
    }

    res.json({
      action: result.action,
      verified: result.verified ?? true,
      workspace: state,
    });
  });

  app.post('/api/approvals/:id/reject', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const { state, result } = await updateWorkspace((draft) => {
      const action = draft.pendingActions.find((a) => a.id === id);
      if (!action) return null;
      action.status = 'rejected';
      action.resolvedAt = new Date().toISOString();

      if (action.actionType === 'delete_task') {
        for (const sess of draft.sessions) {
          for (const msg of sess.messages) {
            if (msg.pendingActionIds?.includes(action.id)) {
              msg.toolsUsed = [
                ...(msg.toolsUsed ?? []),
                {
                  name: 'delete_task',
                  summary: `Skipped deletion for "${action.title}"`,
                  status: 'skipped',
                  verified: true,
                  detail: 'Cancelled by user in chat',
                  agentId: action.requestedByAgent,
                },
              ];
            }
          }
        }
      }
      return action;
    });

    if (!result) {
      res.status(404).json({ error: 'Pending action not found.' });
      return;
    }

    res.json({ action: result, workspace: state });
  });

  // Automation Routines CRUD, Plan Execution & Honest Run Logging
  app.get('/api/routines', rateLimit(120), async (_req, res) => {
    const workspace = await readWorkspace();
    res.json({
      routines: workspace.routines ?? [],
      automationRuns: workspace.automationRuns ?? [],
    });
  });

  app.post('/api/routines', rateLimit(60), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: routines cannot be saved.',
      });
      return;
    }

    const validated = validateRoutinePayload(body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const current = draft.routines ?? [];
      if (current.length >= 40) {
        return { error: 'Routine limit reached (40 max). Delete an old routine first.' };
      }
      const now = new Date().toISOString();
      const routine: AutomationRoutine = {
        id: createId('routine'),
        ...validated.data,
        lastScheduledRunDateIst: null,
        builtIn: false,
        createdAt: now,
        updatedAt: now,
      };
      draft.routines = [...current, routine];
      return { routine };
    });

    if ('error' in result && result.error) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.status(201).json({ routine: result.routine, workspace: state });
  });

  app.patch('/api/routines/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: routines cannot be modified.',
      });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const list = draft.routines ?? [];
      const existing = list.find((r) => r.id === id);
      if (!existing) {
        return null;
      }

      if (
        body.scheduleTimeIst !== undefined &&
        !isValidIstScheduleTime(body.scheduleTimeIst)
      ) {
        return { error: 'Schedule time must use 24-hour IST HH:MM format (e.g. 08:00).' };
      }

      const plainTextChanged =
        typeof body.plainText === 'string' &&
        sanitizeText(body.plainText, 600) !== existing.plainText;

      const validated = validateRoutinePayload({
        title: body.title ?? existing.title,
        description: body.description ?? existing.description,
        plainText: body.plainText ?? existing.plainText,
        voiceTrigger: body.voiceTrigger ?? existing.voiceTrigger,
        scheduleEnabled:
          typeof body.scheduleEnabled === 'boolean'
            ? body.scheduleEnabled
            : existing.scheduleEnabled,
        scheduleTimeIst: body.scheduleTimeIst ?? existing.scheduleTimeIst,
        steps:
          Array.isArray(body.steps) && body.steps.length > 0
            ? body.steps
            : plainTextChanged
              ? undefined
              : existing.steps,
      });

      if (!validated.ok) {
        return { error: validated.error };
      }

      Object.assign(existing, validated.data, {
        updatedAt: new Date().toISOString(),
      });
      return { routine: existing };
    });

    if (!result) {
      res.status(404).json({ error: 'Routine not found.' });
      return;
    }
    if ('error' in result && result.error) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json({ routine: result.routine, workspace: state });
  });

  app.delete('/api/routines/:id', rateLimit(60), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    if (id === DAILY_BRIEFING_ROUTINE_ID) {
      res.status(400).json({ error: 'Built-in Daily Briefing routine cannot be deleted.' });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const list = draft.routines ?? [];
      const existing = list.find((r) => r.id === id);
      if (!existing) return 'not_found' as const;
      if (existing.builtIn) return 'built_in' as const;
      draft.routines = list.filter((r) => r.id !== id);
      return 'deleted' as const;
    });

    if (result === 'not_found') {
      res.status(404).json({ error: 'Routine not found.' });
      return;
    }
    if (result === 'built_in') {
      res.status(400).json({ error: 'Built-in routine cannot be deleted.' });
      return;
    }

    res.json({ deleted: true, workspace: state });
  });

  app.post('/api/routines/:id/run', rateLimit(30), requireValidIdParam, async (req, res) => {
    const id = sanitizeText(req.params.id, 64);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawTrigger = sanitizeText(body.trigger, 24);
    const trigger: AutomationTriggerType =
      rawTrigger === 'voice' || rawTrigger === 'schedule' ? rawTrigger : 'button';
    const confirmedWrites = body.confirmedWrites === true;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    const wantsStream =
      body.stream === true ||
      Boolean(req.headers.accept?.includes('text/event-stream'));
    const clientNow =
      typeof body.clientNowMs === 'number' &&
      Number.isFinite(body.clientNowMs) &&
      body.clientNowMs > 1_577_836_800_000
        ? new Date(body.clientNowMs)
        : new Date();

    const snapshot = await readWorkspace();
    const routine = (snapshot.routines ?? []).find((r) => r.id === id);
    if (!routine) {
      res.status(404).json({ error: 'Routine not found.' });
      return;
    }

    if (!isPrivate && routineRequiresWriteConfirmation(routine.steps) && !confirmedWrites) {
      res.status(400).json({
        confirmationRequired: true,
        error:
          'This routine creates tasks or reminders. Please review the plan and confirm before running.',
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      sendEvent('start', {
        routineId: routine.id,
        routineTitle: routine.title,
        trigger,
        confirmedWrites,
        privateMode: isPrivate,
        steps: routine.steps,
      });
    }

    try {
      const execution = await executeAutomationRoutine({
        routine,
        workspace: snapshot,
        trigger,
        confirmedWrites,
        privateMode: isPrivate,
        abortSignal: controller.signal,
        now: clientNow,
        onStep: wantsStream ? (stepLog) => sendEvent('step', stepLog) : undefined,
      });

      let updatedWorkspace = snapshot;
      if (!isPrivate) {
        const todayIstKey = getIstDateKey(clientNow);
        const persisted = await updateWorkspace((draft) => {
          for (const created of execution.createdTasks) {
            draft.tasks.unshift(created);
          }
          if (trigger === 'schedule') {
            draft.routines = (draft.routines ?? []).map((r) =>
              r.id === routine.id
                ? { ...r, lastScheduledRunDateIst: todayIstKey, updatedAt: new Date().toISOString() }
                : r
            );
          }
          draft.automationRuns = [
            execution.runLog,
            ...(draft.automationRuns ?? []),
          ].slice(0, 50);
          return true;
        });
        updatedWorkspace = persisted.state;
      }

      const payload = {
        runLog: execution.runLog,
        createdTasks: execution.createdTasks,
        sources: execution.sources,
        speakText: execution.speakText,
        privateMode: isPrivate,
        ...(isPrivate ? {} : { workspace: updatedWorkspace }),
      };

      if (wantsStream) {
        sendEvent('done', payload);
        if (!res.writableEnded) res.end();
      } else {
        res.json(payload);
      }
    } catch (err) {
      if (err instanceof AutomationConfirmationError) {
        if (wantsStream) {
          sendEvent('error', { confirmationRequired: true, error: err.message });
          if (!res.writableEnded) res.end();
        } else {
          res.status(400).json({ confirmationRequired: true, error: err.message });
        }
        return;
      }
      if (err instanceof AutomationValidationError) {
        if (wantsStream) {
          sendEvent('error', { error: err.message });
          if (!res.writableEnded) res.end();
        } else {
          res.status(400).json({ error: err.message });
        }
        return;
      }
      const formatted = formatGeminiError(err, 'POST /api/routines/:id/run');
      if (wantsStream) {
        sendEvent('error', {
          status: formatted.status,
          isQuotaError: formatted.status === 429 && !formatted.isSearchGroundingUnavailable,
          error: formatted.message,
        });
        if (!res.writableEnded) res.end();
      } else {
        res.status(formatted.status).json({
          error: formatted.message,
          isQuotaError: formatted.status === 429 && !formatted.isSearchGroundingUnavailable,
        });
      }
    }
  });

  app.post('/api/routines/runs/:runId/speak-status', rateLimit(60), async (req, res) => {
    const runId = sanitizeText(req.params.runId, 64);
    if (!isValidRecordId(runId)) {
      res.status(400).json({ error: 'Invalid run identifier.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    const rawStatus = sanitizeText(body.status, 24);
    if (rawStatus !== 'completed' && rawStatus !== 'failed' && rawStatus !== 'stopped') {
      res.status(400).json({ error: 'Speak status must be completed, failed, or stopped.' });
      return;
    }
    const detail = sanitizeText(body.detail, 220);

    if (isPrivate) {
      res.json({ ok: true, privateMode: true });
      return;
    }

    const { state, result } = await updateWorkspace((draft) => {
      const runs = draft.automationRuns ?? [];
      const targetRun = runs.find((r) => r.id === runId);
      if (!targetRun) return false;

      const speakStep = targetRun.steps.find((s) => s.kind === 'speak');
      if (!speakStep) return false;

      speakStep.status = rawStatus;
      speakStep.detail =
        detail ||
        (rawStatus === 'completed'
          ? 'Spoke routine briefing in selected voice.'
          : rawStatus === 'stopped'
            ? 'Speech playback stopped by user.'
            : 'Browser speech playback failed.');
      speakStep.executedAt = new Date().toISOString();

      if (rawStatus === 'stopped' && targetRun.status === 'completed') {
        targetRun.status = 'stopped';
      } else if (rawStatus === 'failed' && targetRun.status === 'completed') {
        targetRun.status = 'partial';
      }
      return true;
    });

    if (!result) {
      res.status(404).json({ error: 'Routine run or speak step not found.' });
      return;
    }

    res.json({ ok: true, workspace: state });
  });

  // One-Click Full Backup & Restore (never exports or overwrites API keys or passcode)
  app.get('/api/backup/export', rateLimit(20), async (req, res) => {
    const isPrivate = req.headers['x-jarvis-private'] === 'true';
    const exportedAt = new Date().toISOString();
    const snapshot = await readWorkspace();
    const backup = buildFullBackupPayload(snapshot, exportedAt);

    if (isPrivate) {
      res.json({ backup, privateMode: true });
      return;
    }

    const { state } = await updateWorkspace((draft) => {
      draft.lastBackupAt = exportedAt;
      return true;
    });

    res.json({
      backup,
      lastBackupAt: exportedAt,
      workspace: state,
    });
  });

  app.post('/api/backup/restore', rateLimit(10), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isPrivate =
      body.privateMode === true || req.headers['x-jarvis-private'] === 'true';
    if (isPrivate) {
      res.status(403).json({
        privateMode: true,
        error: 'Private Mode is ON: workspace backups cannot be restored.',
      });
      return;
    }

    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    const rawBackup = body.backup ?? body;

    const { state, result } = await updateWorkspace((draft) => {
      return validateAndApplyBackupToWorkspace({
        rawBackup,
        draft,
        mode,
        createIdFn: createId,
      });
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json({
      restored: true,
      mode,
      summary: result.summary,
      workspace: state,
    });
  });

  // Safe Calculator Endpoint
  app.post('/api/tools/calculate', rateLimit(120), (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.expression !== 'string') {
      res.status(400).json({ error: 'Expression must be a string.' });
      return;
    }
    const expr = sanitizeText(body.expression, 300);
    const result = evaluateMathExpression(expr);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // Unknown API routes return clean JSON 404 rather than SPA HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global safe JSON error handler (handles oversized bodies, invalid JSON, and unexpected faults)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const typedErr = err as { type?: string; status?: number; statusCode?: number };
    if (typedErr?.type === 'entity.too.large' || typedErr?.status === 413) {
      res.status(413).json({ error: 'Request payload exceeds allowed size limit.' });
      return;
    }
    if (typedErr?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    console.error('[Jarvis Server Error]', req.path, extractSafeErrorTelemetry(err));
    res.status(500).json({ error: 'Internal server error.' });
  });

  // Frontend middleware / static serving
  if (!IS_PROD) {
    if (!process.env.DISABLE_HMR) {
      process.env.DISABLE_HMR = 'true';
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
      plugins: [
        {
          name: 'jarvis-disable-dev-ws-connect',
          enforce: 'post',
          transform(code, id) {
            if (id.includes('vite/dist/client/client.mjs')) {
              return code
                .replaceAll(
                  'await wsTransport.connect(handlers);',
                  '/* HMR WebSocket disabled in middleware mode */'
                )
                .replace(
                  'wsTransport.send(data);',
                  '/* no-op when HMR WebSocket disabled */'
                );
            }
          },
        },
      ],
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Project Jarvis server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Project Jarvis server:', err);
  process.exit(1);
});
