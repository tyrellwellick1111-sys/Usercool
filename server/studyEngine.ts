import {
  ThinkingLevel,
  Type,
  type GenerateContentResponse,
  type Part,
} from '@google/genai';
import {
  detectSensitiveData,
  parseGeminiErrorDetails,
  resolveModelFallback,
  sanitizeText,
  validateFileAttachment,
} from '../src/shared/jarvisLogic.ts';
import {
  normalizeGeneratedStudyPack,
  normalizeStudyQuizQuestions,
  STUDY_QUIZ_COUNT,
} from '../src/shared/studyUtils.ts';
import {
  buildExpiredFileNotice,
  classifyUploadOrGeminiFileError,
  isUploadedFileExpired,
  normalizeGeminiMimeType,
} from '../src/shared/uploadUtils.ts';
import type {
  FileAttachment,
  SensitiveDataMatch,
  StudyPack,
} from '../src/shared/types.ts';
import {
  ai,
  DEFAULT_GEMINI_TIMEOUT_MS,
  filesAi,
  type GeminiClientLike,
  LARGE_GEMINI_TIMEOUT_MS,
  withGeminiRetry,
} from './geminiClient.ts';
import {
  type DailyQuotaTracker,
  serverQuotaTracker,
} from '../src/shared/quotaGuardUtils.ts';
import { createId } from './memoryStore.ts';
import { extractTextFromPdfBuffer } from './pdfExtractor.ts';

export type GenerateStudyPackResult =
  | {
      ok: true;
      studyPack: StudyPack;
      fallbackUsed: boolean;
      fallbackReason?: string;
      remoteFileDeleteWarning?: string;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      warning?: boolean;
      sensitiveMatches?: SensitiveDataMatch[];
      isQuotaError?: boolean;
    };

function buildStudyResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      title: {
        type: Type.STRING,
        description: 'Concise study pack title (max 100 chars).',
      },
      summary: {
        type: Type.STRING,
        description: 'Clear 3 to 5 sentence summary of the topic or document.',
      },
      keyPoints: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '4 to 6 short bullet takeaways.',
      },
      quiz: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            question: { type: Type.STRING },
            options: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Exactly 4 distinct multiple-choice answer strings.',
            },
            correctIndex: {
              type: Type.INTEGER,
              description: '0-based index (0, 1, 2, or 3) of the single best option.',
            },
            explanation: {
              type: Type.STRING,
              description: 'One short sentence explaining why that answer is right.',
            },
          },
          required: ['question', 'options', 'correctIndex', 'explanation'],
        },
        description: `Exactly ${STUDY_QUIZ_COUNT} distinct multiple-choice questions.`,
      },
      flashcards: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            front: {
              type: Type.STRING,
              description: 'Short concept, term, or prompt on the front of the card.',
            },
            back: {
              type: Type.STRING,
              description: 'Clear concise explanation or answer on the back of the card.',
            },
          },
          required: ['front', 'back'],
        },
        description: '8 study flashcards covering core ideas and terms.',
      },
    },
    required: ['title', 'summary', 'keyPoints', 'quiz', 'flashcards'],
  };
}

function buildTopUpQuizSchema() {
  return {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        question: { type: Type.STRING },
        options: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        correctIndex: { type: Type.INTEGER },
        explanation: { type: Type.STRING },
      },
      required: ['question', 'options', 'correctIndex', 'explanation'],
    },
  };
}

function parseJsonSafely(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function generateStudyPack(params: {
  topic?: unknown;
  fileAttachment?: unknown;
  allowSensitive?: boolean;
  geminiClient?: GeminiClientLike;
  retryDelayMs?: number;
  liteMode?: boolean;
  quotaTracker?: DailyQuotaTracker;
  deleteGeminiFile?: (ref: {
    geminiFileName?: string;
    fileUri?: string;
    name?: string;
  }) => Promise<{ deleted: boolean; error?: string }>;
}): Promise<GenerateStudyPackResult> {
  const geminiClient =
    params.geminiClient ?? (ai as unknown as GeminiClientLike);
  const liteMode = Boolean(params.liteMode);
  const quotaTracker = params.quotaTracker ?? serverQuotaTracker;
  const topic = sanitizeText(params.topic, 300);

  let attachment: FileAttachment | undefined;
  if (params.fileAttachment !== undefined && params.fileAttachment !== null) {
    const validation = validateFileAttachment(params.fileAttachment);
    if (!validation.ok) {
      const lowerErr = validation.error.toLowerCase();
      return {
        ok: false,
        statusCode:
          lowerErr.includes('too large') || lowerErr.includes('exceeds')
            ? 413
            : lowerErr.includes('wrong file type')
              ? 415
              : 400,
        error: validation.error,
      };
    }
    attachment = validation.data;
  }

  if (attachment?.fileUri && isUploadedFileExpired(attachment.expiresAt)) {
    return {
      ok: false,
      statusCode: 410,
      error: buildExpiredFileNotice(attachment.name),
    };
  }

  if (!topic && !attachment) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Enter a study topic or attach a file (PDF or text) first.',
    };
  }

  let extractedPdfText = '';
  if (attachment?.kind === 'pdf' && attachment.dataBase64) {
    try {
      const pdfBuf = Buffer.from(attachment.dataBase64, 'base64');
      extractedPdfText = extractTextFromPdfBuffer(pdfBuf);
    } catch {
      extractedPdfText = '';
    }
  }

  const scanText = [
    topic,
    attachment?.textContent ?? '',
    extractedPdfText,
  ]
    .filter(Boolean)
    .join('\n');

  const sensitive = detectSensitiveData(scanText);
  if (sensitive.hasSensitive && params.allowSensitive !== true) {
    return {
      ok: false,
      statusCode: 422,
      warning: true,
      sensitiveMatches: sensitive.matches,
      error: `Sensitive data detected (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before sending to the study generator.`,
    };
  }

  const sourceLabel = attachment ? attachment.name : topic;
  const fallbackTitle = topic || attachment?.name.replace(/\.[^/.]+$/, '') || 'Study Pack';

  const contextLines: string[] = [
    'Create a focused Study Pack from the material below.',
    `Requirements:`,
    `1. Short summary: 3 to 5 clear, plain-language sentences.`,
    `2. Key takeaways: 4 to 6 crisp bullet points.`,
    `3. Quiz: EXACTLY ${STUDY_QUIZ_COUNT} distinct multiple-choice questions, each with EXACTLY 4 options, 0-based correctIndex (0..3), and a 1-sentence explanation.`,
    `4. Flashcards: 8 concise study flashcards with front (concept/question) and back (clear answer).`,
    `Stay faithful to any attached file content; do not invent facts outside the provided material.`,
  ];

  if (topic) {
    contextLines.push(`Study topic focus: ${topic}`);
  }
  if (
    (attachment?.kind === 'text' || attachment?.kind === 'code') &&
    attachment.textContent
  ) {
    contextLines.push(`Attached file (${attachment.name}):\n${attachment.textContent}`);
  } else if (attachment?.kind === 'pdf' && extractedPdfText) {
    contextLines.push(
      `Extracted text from attached PDF (${attachment.name}):\n${extractedPdfText}`
    );
  }

  const requestParts: Part[] = [];
  if (attachment?.fileUri) {
    requestParts.push({
      fileData: {
        fileUri: attachment.fileUri,
        mimeType: normalizeGeminiMimeType(attachment.kind, attachment.mimeType),
      },
    });
  } else if (attachment?.kind === 'pdf' && attachment.dataBase64) {
    requestParts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: attachment.dataBase64,
      },
    });
  } else if (attachment?.kind === 'image' && attachment.dataBase64) {
    requestParts.push({
      inlineData: {
        mimeType: attachment.mimeType,
        data: attachment.dataBase64,
      },
    });
  }
  requestParts.push({ text: contextLines.join('\n\n') });

  const usingFilesApi = Boolean(attachment?.fileUri);
  const activeClient =
    usingFilesApi && geminiClient === (ai as unknown as GeminiClientLike)
      ? (filesAi as unknown as GeminiClientLike)
      : geminiClient;
  const requestTimeoutMs = usingFilesApi
    ? LARGE_GEMINI_TIMEOUT_MS
    : DEFAULT_GEMINI_TIMEOUT_MS;

  let activeModel = liteMode ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';
  const attemptedModels: string[] = [];
  let fallbackUsed = false;
  let fallbackReason: string | undefined;
  let response: GenerateContentResponse;

  while (true) {
    try {
      const thinkingLevel =
        activeModel === 'gemini-3.5-flash-lite'
          ? ThinkingLevel.MINIMAL
          : ThinkingLevel.LOW;
      response = await withGeminiRetry(
        () => {
          quotaTracker.recordCall(activeModel);
          return activeClient.models.generateContent({
            model: activeModel,
            contents: [{ role: 'user', parts: requestParts }],
            config: {
              systemInstruction:
                'You are a careful study coach. Return valid JSON matching the exact schema with a short summary, keyPoints, 10 four-option quiz questions, and 8 flashcards.',
              thinkingConfig: { thinkingLevel },
              responseMimeType: 'application/json',
              responseSchema: buildStudyResponseSchema(),
            },
          });
        },
        1,
        requestTimeoutMs
      );
      break;
    } catch (err) {
      const fileErr = classifyUploadOrGeminiFileError(err);
      if (
        fileErr.code === 'too_many_pages' ||
        fileErr.code === 'still_processing' ||
        fileErr.code === 'expired'
      ) {
        return {
          ok: false,
          statusCode: fileErr.status,
          error: fileErr.message,
        };
      }

      const parsedErr = parseGeminiErrorDetails(err);
      if (parsedErr.status === 429) {
        quotaTracker.record429();
      }
      const fallback = resolveModelFallback({
        currentModel: activeModel,
        attemptedModels,
        errStatus: parsedErr.status,
        liteMode,
      });
      if (!fallback) {
        return {
          ok: false,
          statusCode: parsedErr.status,
          error: parsedErr.message,
          isQuotaError: parsedErr.status === 429,
        };
      }
      attemptedModels.push(activeModel);
      activeModel = fallback.nextModel;
      fallbackUsed = true;
      fallbackReason = fallback.reason;
    }
  }

  const parsedJson = parseJsonSafely(response.text ?? '');
  if (!parsedJson || typeof parsedJson !== 'object') {
    return {
      ok: false,
      statusCode: 502,
      error: 'Could not read structured study pack output from the model. Please try again.',
    };
  }

  const rawObj = { ...(parsedJson as Record<string, unknown>) };
  let quizList = normalizeStudyQuizQuestions(rawObj.quiz);

  // If model returned slightly fewer than 10 valid questions, run 1 targeted top-up pass
  if (quizList.length > 0 && quizList.length < STUDY_QUIZ_COUNT) {
    const needed = STUDY_QUIZ_COUNT - quizList.length;
    try {
      const existingQuestions = quizList.map((q) => q.question).join(' | ');
      const topUpThinking =
        activeModel === 'gemini-3.5-flash-lite'
          ? ThinkingLevel.MINIMAL
          : ThinkingLevel.LOW;
      const topUpResponse = await withGeminiRetry(
        () => {
          quotaTracker.recordCall(activeModel);
          return activeClient.models.generateContent({
            model: activeModel,
            contents: [
              {
                role: 'user',
                parts: [
                  ...requestParts.slice(0, requestParts.length - 1),
                  {
                    text: [
                      `Generate ${needed} additional multiple-choice quiz questions (4 options each, 0-based correctIndex, 1-sentence explanation) to complete a 10-question quiz on "${fallbackTitle}".`,
                      `Summary context: ${sanitizeText(rawObj.summary, 600)}`,
                      `Do not repeat these existing questions: ${existingQuestions}`,
                    ].join('\n\n'),
                  },
                ],
              },
            ],
            config: {
              thinkingConfig: { thinkingLevel: topUpThinking },
              responseMimeType: 'application/json',
              responseSchema: buildTopUpQuizSchema(),
            },
          });
        },
        1,
        requestTimeoutMs
      );
      const extraRaw = parseJsonSafely(topUpResponse.text ?? '');
      if (Array.isArray(extraRaw)) {
        quizList = normalizeStudyQuizQuestions([...quizList, ...extraRaw]);
        rawObj.quiz = quizList;
      }
    } catch (topUpErr) {
      if (parseGeminiErrorDetails(topUpErr).status === 429) {
        quotaTracker.record429();
      }
      // Fall through cleanly to normalizer error check without faking questions
    }
  } else {
    rawObj.quiz = quizList;
  }

  const normalized = normalizeGeneratedStudyPack({
    raw: rawObj,
    fallbackTitle,
    sourceLabel,
    topic,
    modelUsed: activeModel,
    id: createId('study'),
  });

  if (!normalized.ok) {
    return {
      ok: false,
      statusCode: 502,
      error: normalized.error,
    };
  }

  let remoteFileDeleteWarning: string | undefined;
  if (attachment?.fileUri && params.deleteGeminiFile) {
    try {
      const outcome = await params.deleteGeminiFile({
        geminiFileName: attachment.geminiFileName,
        fileUri: attachment.fileUri,
        name: attachment.name,
      });
      if (!outcome.deleted && outcome.error) {
        remoteFileDeleteWarning = outcome.error;
      }
    } catch {
      remoteFileDeleteWarning = `Could not delete "${attachment.name}" from Gemini Files right now. It will auto-expire within 48 hours.`;
    }
  }

  return {
    ok: true,
    studyPack: normalized.studyPack,
    fallbackUsed,
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
  };
}
