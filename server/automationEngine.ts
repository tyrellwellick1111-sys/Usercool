import {
  collectTodaysTasksAndReminders,
  getIstGreetingByTime,
  routineRequiresWriteConfirmation,
  validateAutomationSteps,
} from '../src/shared/automationUtils.ts';
import {
  dedupeGroundingSources,
  detectSensitiveData,
  formatUserFriendlyError,
  isSearchGroundingQuotaError,
  isValidHttpUrl,
  LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
  parseGeminiErrorDetails,
  sanitizeText,
  validateTaskPayload,
} from '../src/shared/jarvisLogic.ts';
import {
  type DailyQuotaTracker,
  serverQuotaTracker,
  serverSearchGroundingCooldown,
  type SearchGroundingCooldownController,
} from '../src/shared/quotaGuardUtils.ts';
import {
  formatIstDueLabel,
  parseIstDateTimeFromText,
} from '../src/shared/reminderUtils.ts';
import type {
  AutomationRoutine,
  AutomationRunLog,
  AutomationStepLog,
  AutomationTriggerType,
  GroundingSource,
  TaskItem,
  WorkspaceState,
} from '../src/shared/types.ts';
import {
  ai,
  DEFAULT_GEMINI_TIMEOUT_MS,
  type GeminiClientLike,
  isGeminiConfigured,
  withTimeout,
} from './geminiClient.ts';
import { createId } from './memoryStore.ts';

export interface AutomationExecutionResult {
  runLog: AutomationRunLog;
  createdTasks: TaskItem[];
  sources: GroundingSource[];
  speakText: string | null;
}

export class AutomationConfirmationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutomationConfirmationError';
  }
}

export class AutomationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutomationValidationError';
  }
}

function buildStoppedStep(
  step: { id: string; kind: AutomationStepLog['kind']; label: string },
  detail = 'Stopped before execution.'
): AutomationStepLog {
  return {
    stepId: step.id,
    kind: step.kind,
    label: step.label,
    status: 'stopped',
    detail,
    executedAt: new Date().toISOString(),
  };
}

export async function executeAutomationRoutine(params: {
  routine: AutomationRoutine;
  workspace: WorkspaceState;
  trigger: AutomationTriggerType;
  confirmedWrites: boolean;
  privateMode?: boolean;
  abortSignal?: AbortSignal;
  onStep?: (stepLog: AutomationStepLog) => void;
  geminiClient?: GeminiClientLike;
  geminiConfiguredOverride?: boolean;
  timeoutMs?: number;
  now?: Date;
  nowMs?: number;
  searchGroundingCooldown?: SearchGroundingCooldownController;
  quotaTracker?: DailyQuotaTracker;
}): Promise<AutomationExecutionResult> {
  const {
    routine,
    workspace,
    trigger,
    confirmedWrites,
    privateMode = false,
    abortSignal,
    onStep,
    geminiClient = ai as unknown as GeminiClientLike,
    geminiConfiguredOverride,
    timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS,
    now = new Date(),
    nowMs,
    searchGroundingCooldown = serverSearchGroundingCooldown,
    quotaTracker = serverQuotaTracker,
  } = params;

  const stepCheck = validateAutomationSteps(routine.steps);
  if (!stepCheck.ok) {
    throw new AutomationValidationError(stepCheck.error);
  }
  const steps = stepCheck.steps;

  if (!privateMode && routineRequiresWriteConfirmation(steps) && !confirmedWrites) {
    throw new AutomationConfirmationError(
      'This routine creates tasks or reminders. Explicit confirmation is required before running.'
    );
  }

  const startedAt = new Date().toISOString();
  const stepLogs: AutomationStepLog[] = [];
  const createdTasks: TaskItem[] = [];
  const collectedSources: GroundingSource[] = [];

  let tasksSummaryText = '';
  let webSearchText = '';
  let webSearchError: string | null = null;
  let finalSummaryText = '';
  let speakText: string | null = null;
  let stopped = false;

  const hasGemini =
    typeof geminiConfiguredOverride === 'boolean'
      ? geminiConfiguredOverride
      : isGeminiConfigured();

  const recordStep = (log: AutomationStepLog) => {
    stepLogs.push(log);
    onStep?.(log);
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (abortSignal?.aborted || stopped) {
      stopped = true;
      recordStep(buildStoppedStep(step));
      continue;
    }

    if (step.kind === 'read_tasks_reminders') {
      const result = collectTodaysTasksAndReminders(workspace.tasks, now);
      tasksSummaryText = result.formattedSummary;
      recordStep({
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: 'completed',
        detail: `Read ${result.todaysReminders.length} today's reminders, ${result.missedReminders.length} missed reminders, and ${result.todaysTasks.length} today's tasks.`,
        output: result.formattedSummary,
        executedAt: new Date().toISOString(),
      });
      continue;
    }

    if (step.kind === 'create_task') {
      if (privateMode) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'skipped',
          detail: 'Private Mode is ON: task creation skipped.',
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const rawTitle = step.params?.title || step.label.replace(/^Create task:\s*/i, '');
      const sensitive = detectSensitiveData(rawTitle);
      if (sensitive.hasSensitive) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: `Blocked by sensitive data guard (${sensitive.matches.map((m) => m.label).join(', ')}).`,
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const validated = validateTaskPayload({
        title: rawTitle,
        dueLabel: step.params?.dueLabel || 'Today',
        priority: 'medium',
        kind: 'task',
      });
      if (!validated.ok) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: validated.error,
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const ts = new Date().toISOString();
      const newTask: TaskItem = {
        id: createId('task'),
        ...validated.data,
        kind: 'task',
        status: 'pending',
        agentId: 'planner',
        createdAt: ts,
        updatedAt: ts,
      };
      createdTasks.push(newTask);
      recordStep({
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: 'completed',
        detail: `Created task "${newTask.title}" (${newTask.dueLabel}).`,
        output: newTask.title,
        executedAt: ts,
      });
      continue;
    }

    if (step.kind === 'create_reminder') {
      if (privateMode) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'skipped',
          detail: 'Private Mode is ON: reminder creation skipped.',
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const rawText =
        step.params?.remindAtText ||
        step.params?.title ||
        step.label.replace(/^Create reminder:\s*/i, '');
      const sensitive = detectSensitiveData(rawText);
      if (sensitive.hasSensitive) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: `Blocked by sensitive data guard (${sensitive.matches.map((m) => m.label).join(', ')}).`,
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const parsedIst = parseIstDateTimeFromText(rawText, now);
      if (!parsedIst.ok || parsedIst.clarificationQuestion || !parsedIst.remindAt) {
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail:
            parsedIst.clarificationQuestion ||
            'Could not parse a valid IST date/time for this reminder.',
          executedAt: new Date().toISOString(),
        });
        continue;
      }
      const title =
        sanitizeText(step.params?.title || parsedIst.strippedTitle, 120) ||
        'Routine reminder';
      const dueLabel = parsedIst.dueLabel || formatIstDueLabel(parsedIst.remindAt, now);
      const ts = new Date().toISOString();
      const newReminder: TaskItem = {
        id: createId('task'),
        title,
        notes: `Created by routine "${routine.title}"`,
        priority: 'medium',
        dueLabel,
        kind: 'reminder',
        remindAt: parsedIst.remindAt,
        repeat: step.params?.repeat ?? parsedIst.repeat ?? 'none',
        snoozedUntil: null,
        triggeredAt: null,
        missed: false,
        status: 'pending',
        agentId: 'planner',
        createdAt: ts,
        updatedAt: ts,
      };
      createdTasks.push(newReminder);
      recordStep({
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: 'completed',
        detail: `Created reminder "${newReminder.title}" for ${newReminder.dueLabel}.`,
        output: `${newReminder.title} (${newReminder.dueLabel})`,
        executedAt: ts,
      });
      continue;
    }

    if (step.kind === 'search_web') {
      const query =
        sanitizeText(step.params?.query || step.label, 180) ||
        'today weather forecast and top news';
      if (!hasGemini) {
        webSearchError = 'Gemini API key is not configured, so live web search could not run.';
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: webSearchError,
          executedAt: new Date().toISOString(),
        });
        continue;
      }

      const cooldownNowMs = nowMs ?? Date.now();
      if (searchGroundingCooldown.isUnavailable(cooldownNowMs)) {
        webSearchError = `${LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE} Live web search is paused for 30 minutes; any summary without live sources may be out of date.`;
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: webSearchError,
          executedAt: new Date().toISOString(),
        });
        continue;
      }

      try {
        const searchModel = workspace.securitySettings?.liteMode
          ? 'gemini-3.5-flash-lite'
          : 'gemini-4-hydrogen';
        quotaTracker.recordCall(searchModel);
        const searchPromise = withTimeout(
          geminiClient.models.generateContent({
            model: searchModel,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Search the web for: ${query}\nReturn 2 to 4 concise factual bullet points based only on verified search results. Do not invent facts or URLs.`,
                  },
                ],
              },
            ],
            config: {
              temperature: 0.2,
              tools: [{ googleSearch: {} }],
              ...(abortSignal ? { abortSignal } : {}),
            },
          }),
          timeoutMs,
          'Routine web search'
        );

        const abortRace = abortSignal
          ? new Promise<never>((_resolve, reject) => {
              if (abortSignal.aborted) {
                reject(new Error('Routine aborted by user'));
                return;
              }
              abortSignal.addEventListener(
                'abort',
                () => reject(new Error('Routine aborted by user')),
                { once: true }
              );
            })
          : null;

        const resp = await (abortRace
          ? Promise.race([searchPromise, abortRace])
          : searchPromise);

        if (abortSignal?.aborted) {
          stopped = true;
          recordStep(buildStoppedStep(step, 'Web search stopped by user.'));
          continue;
        }

        const candidate = resp.candidates?.[0] as
          | {
              groundingMetadata?: {
                groundingChunks?: Array<{
                  web?: { title?: string; uri?: string };
                }>;
              };
            }
          | undefined;

        const rawChunks = candidate?.groundingMetadata?.groundingChunks ?? [];
        const stepSources: GroundingSource[] = [];
        for (const chunk of rawChunks) {
          const uri = chunk.web?.uri;
          if (uri && isValidHttpUrl(uri)) {
            stepSources.push({
              title: sanitizeText(chunk.web?.title || uri, 120) || uri,
              uri: uri.trim(),
            });
          }
        }
        const deduped = dedupeGroundingSources(stepSources, 5);
        for (const s of deduped) {
          if (!collectedSources.some((existing) => existing.uri === s.uri)) {
            collectedSources.push(s);
          }
        }

        const answer = sanitizeText(resp.text ?? '', 900);
        if (!answer) {
          webSearchError = 'Web search returned no readable results.';
          recordStep({
            stepId: step.id,
            kind: step.kind,
            label: step.label,
            status: 'failed',
            detail: webSearchError,
            executedAt: new Date().toISOString(),
          });
          continue;
        }

        webSearchText = answer;
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'completed',
          detail:
            deduped.length > 0
              ? `Found ${deduped.length} verified source(s) for "${query}".`
              : `Completed web search for "${query}".`,
          output: answer,
          executedAt: new Date().toISOString(),
        });
      } catch (err) {
        if (abortSignal?.aborted) {
          stopped = true;
          recordStep(buildStoppedStep(step, 'Web search stopped by user.'));
          continue;
        }
        const parsedErr = parseGeminiErrorDetails(err);
        if (parsedErr.status === 429) {
          quotaTracker.record429();
        }
        if (
          isSearchGroundingQuotaError(err, { searchToolAttached: true }) ||
          parsedErr.status === 429
        ) {
          searchGroundingCooldown.markUnavailable(
            LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
            cooldownNowMs
          );
          webSearchError = `${LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE} Answer without live sources may be out of date.`;
        } else {
          webSearchError = formatUserFriendlyError(err, 'chat');
        }
        recordStep({
          stepId: step.id,
          kind: step.kind,
          label: step.label,
          status: 'failed',
          detail: webSearchError,
          executedAt: new Date().toISOString(),
        });
      }
      continue;
    }

    if (step.kind === 'summarize') {
      const greeting = getIstGreetingByTime(now);
      const summaryParts: string[] = [`${greeting}! Here is your ${routine.title}.`];

      if (tasksSummaryText) {
        summaryParts.push(tasksSummaryText);
      }
      if (createdTasks.length > 0) {
        summaryParts.push(
          `Created ${createdTasks.length} item(s): ${createdTasks
            .map((t) => `${t.title} (${t.dueLabel})`)
            .join(', ')}.`
        );
      }
      if (webSearchText) {
        summaryParts.push(`Live Web Update:\n${webSearchText}`);
      } else if (webSearchError) {
        summaryParts.push(`Web search note: ${webSearchError}`);
      }

      if (collectedSources.length > 0) {
        summaryParts.push(
          `Sources: ${collectedSources.map((s) => `${s.title} (${s.uri})`).join(' · ')}`
        );
      }

      finalSummaryText = summaryParts.join('\n\n');
      recordStep({
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: 'completed',
        detail: 'Prepared IST greeting and briefing summary from actual step outputs.',
        output: finalSummaryText,
        executedAt: new Date().toISOString(),
      });
      continue;
    }

    if (step.kind === 'speak') {
      const textToSpeak =
        finalSummaryText ||
        tasksSummaryText ||
        webSearchText ||
        `${getIstGreetingByTime(now)}! ${routine.title} finished.`;
      speakText = textToSpeak;
      recordStep({
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: 'skipped',
        detail: 'Prepared text for browser voice playback.',
        output: textToSpeak,
        executedAt: new Date().toISOString(),
      });
    }
  }

  const finishedAt = new Date().toISOString();
  const hasFailures = stepLogs.some((s) => s.status === 'failed');
  const hasCompleted = stepLogs.some((s) => s.status === 'completed');
  const finalStatus: AutomationRunLog['status'] = stopped
    ? 'stopped'
    : !hasCompleted && hasFailures
      ? 'failed'
      : hasFailures
        ? 'partial'
        : 'completed';

  const summary =
    finalSummaryText ||
    (stopped
      ? `${routine.title} stopped by user.`
      : stepLogs.map((s) => `${s.label}: ${s.status} (${s.detail})`).join('\n'));

  const runLog: AutomationRunLog = {
    id: createId('run'),
    routineId: routine.id,
    routineTitle: routine.title,
    trigger,
    status: finalStatus,
    confirmedWrites,
    startedAt,
    finishedAt,
    steps: stepLogs,
    summary,
  };

  return {
    runLog,
    createdTasks,
    sources: collectedSources,
    speakText,
  };
}
