import type { VoiceLanguage, VoiceStyle } from './types.ts';

export const VOICE_SILENCE_WAIT_MIN_SEC = 2;
export const VOICE_SILENCE_WAIT_MAX_SEC = 8;
export const VOICE_SILENCE_WAIT_DEFAULT_SEC = 3;
export const VOICE_SILENCE_TIMEOUT_MS = VOICE_SILENCE_WAIT_DEFAULT_SEC * 1000;
export const VOICE_CANCEL_WINDOW_MS = 1000;
export const MIN_VOICE_TRANSCRIPT_CHARS = 2;
export const MAX_RECOGNITION_SILENT_RESTARTS = 30;
export const MAX_IDLE_MIC_LISTEN_MS = 60_000;

export function clampVoiceSilenceWaitSec(
  raw: unknown,
  fallback = VOICE_SILENCE_WAIT_DEFAULT_SEC
): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(
    VOICE_SILENCE_WAIT_MAX_SEC,
    Math.max(VOICE_SILENCE_WAIT_MIN_SEC, Math.round(num))
  );
}

export function getVoiceSilenceTimeoutMs(rawSec?: unknown): number {
  return clampVoiceSilenceWaitSec(rawSec, VOICE_SILENCE_WAIT_DEFAULT_SEC) * 1000;
}

function normalizeWordForCompare(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Merges a previously committed speech transcript with the text from a new/restarted
 * SpeechRecognition instance without duplicating overlapping or re-emitted words.
 */
export function mergeSpeechTranscriptSegments(
  committedPrefix: string,
  nextSegment: string
): string {
  const base = committedPrefix.replace(/\s+/g, ' ').trim();
  const next = nextSegment.replace(/\s+/g, ' ').trim();
  if (!base) return next;
  if (!next) return base;

  const baseWords = base.split(' ');
  const nextWords = next.split(' ');
  const baseNorm = baseWords.map(normalizeWordForCompare);
  const nextNorm = nextWords.map(normalizeWordForCompare);

  const baseNormClean = baseNorm.filter(Boolean);
  const nextNormClean = nextNorm.filter(Boolean);
  if (nextNormClean.length === 0) return base;
  if (baseNormClean.length === 0) return next;

  const baseKey = baseNormClean.join(' ');
  const nextKey = nextNormClean.join(' ');

  // Exact repeat or duplicate phrase emitted on restart
  if (baseKey === nextKey || baseKey.endsWith(nextKey)) {
    return base;
  }

  // Cumulative result emitted by browser containing the entire base text + new words
  if (nextKey.startsWith(baseKey)) {
    return next;
  }

  // Suffix-of-base / prefix-of-next word overlap check (e.g. Android Chrome repeats last 1-4 words)
  const maxOverlap = Math.min(baseNorm.length, nextNorm.length, 24);
  for (let overlap = maxOverlap; overlap >= 1; overlap--) {
    let matches = true;
    for (let i = 0; i < overlap; i++) {
      const b = baseNorm[baseNorm.length - overlap + i];
      const n = nextNorm[i];
      if (!b || !n || b !== n) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const tail = nextWords.slice(overlap);
      return tail.length > 0 ? `${base} ${tail.join(' ')}` : base;
    }
  }

  return `${base} ${next}`;
}

export function shouldSilentlyRestartRecognition(params: {
  sessionStopped: boolean;
  suppressRestart: boolean;
  finishedBySilence: boolean;
  manualSendRequested: boolean;
  fallbackTriggered: boolean;
  hasTranscript: boolean;
  silenceTimerActive: boolean;
  restartCount: number;
  elapsedSinceActivityMs: number;
  errorCode?: string;
}): boolean {
  const {
    sessionStopped,
    suppressRestart,
    finishedBySilence,
    manualSendRequested,
    fallbackTriggered,
    hasTranscript,
    silenceTimerActive,
    restartCount,
    elapsedSinceActivityMs,
    errorCode,
  } = params;

  if (
    sessionStopped ||
    suppressRestart ||
    finishedBySilence ||
    manualSendRequested ||
    fallbackTriggered
  ) {
    return false;
  }

  // Only tolerate benign early-stop/no-speech errors; bail on permission/hardware/network failures
  if (errorCode && errorCode !== 'no-speech' && errorCode !== 'aborted') {
    return false;
  }

  if (restartCount >= MAX_RECOGNITION_SILENT_RESTARTS) {
    return false;
  }

  if (hasTranscript && silenceTimerActive) {
    return true;
  }

  // Even before the first word, keep listening quietly up to MAX_IDLE_MIC_LISTEN_MS
  return elapsedSinceActivityMs < MAX_IDLE_MIC_LISTEN_MS;
}

export type VoiceEngineState =
  | 'idle'
  | 'listening'
  | 'recording'
  | 'pending_send'
  | 'transcribing'
  | 'speaking'
  | 'error';

export type VoiceDisplayStatus =
  | 'Voice Ready'
  | 'Listening'
  | 'Sending...'
  | 'Thinking'
  | 'Speaking'
  | 'Error';

const VALID_VOICE_LANGUAGES: ReadonlySet<string> = new Set([
  'bilingual',
  'en-IN',
  'en-US',
  'hi-IN',
]);

export function normalizeVoiceLanguage(raw: unknown): VoiceLanguage {
  if (typeof raw === 'string' && VALID_VOICE_LANGUAGES.has(raw)) {
    return raw as VoiceLanguage;
  }
  return 'bilingual';
}

export type IstTimePeriod = 'morning' | 'afternoon' | 'evening' | 'late_night';

export function getIstTimePeriod(now: Date = new Date()): {
  period: IstTimePeriod;
  hour: number;
  promptHint: string;
} {
  // IST is UTC+05:30 with no daylight saving transitions
  const istDate = new Date(now.getTime() + 330 * 60_000);
  const hour = istDate.getUTCHours();
  if (hour >= 5 && hour < 12) {
    return { period: 'morning', hour, promptHint: 'Morning' };
  }
  if (hour >= 12 && hour < 17) {
    return { period: 'afternoon', hour, promptHint: 'Afternoon' };
  }
  if (hour >= 17 && hour < 22) {
    return { period: 'evening', hour, promptHint: 'Evening' };
  }
  return {
    period: 'late_night',
    hour,
    promptHint: 'Late night (gently remind to rest)',
  };
}

export function normalizeVoiceStyle(raw: unknown): VoiceStyle {
  if (raw === 'tyler') return 'tyler';
  if (raw === 'professional') return 'professional';
  if (raw === 'default') return 'default';
  return 'friendly';
}

export function getVoiceStyleDefaults(style: VoiceStyle): {
  voiceStyle: VoiceStyle;
  speechPitch: number;
  speechRate: number;
  geminiVoiceName: 'Charon' | 'Fenrir' | 'Puck';
} {
  if (style === 'tyler') {
    return {
      voiceStyle: 'tyler',
      speechPitch: 0.7,
      speechRate: 0.9,
      geminiVoiceName: 'Fenrir',
    };
  }
  if (style === 'professional' || style === 'default') {
    return {
      voiceStyle: style,
      speechPitch: 1.0,
      speechRate: 1.0,
      geminiVoiceName: 'Charon',
    };
  }
  return {
    voiceStyle: 'friendly',
    speechPitch: 1.0,
    speechRate: 1.0,
    geminiVoiceName: 'Puck',
  };
}

export function clampSpeechPitch(raw: unknown, fallback = 1.0): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.min(1.5, Math.max(0.5, num)).toFixed(2));
}

export function clampSpeechRate(raw: unknown, fallback = 1.0): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.min(1.5, Math.max(0.7, num)).toFixed(2));
}

export function getInterSentencePauseMs(style?: VoiceStyle): number {
  if (style === 'tyler') return 240;
  if (style === 'friendly') return 150;
  return 140;
}

export function buildVoicePreviewText(
  style: VoiceStyle,
  langPref?: VoiceLanguage
): string {
  if (style === 'tyler') {
    if (langPref === 'hi-IN') {
      return 'सिस्टम ऑनलाइन है। सब कंट्रोल में है। बताओ, असल में क्या काम करना है?';
    }
    return 'Systems online. No drama, no filler. Tell me what actually needs doing.';
  }
  if (style === 'friendly') {
    if (langPref === 'hi-IN') {
      return 'अरे भाई, सब बढ़िया! बता क्या हाल चाल है, आज का दिन कैसा रहा?';
    }
    return 'Hey bhai! All good here. How is your day going today?';
  }
  if (style === 'professional') {
    if (langPref === 'hi-IN') {
      return 'प्रोजेक्ट जार्विस तैयार है। बताइए, आज किस कार्य में सहायता करूँ?';
    }
    return 'Project Jarvis is ready. Let me know what you would like to work on.';
  }
  if (langPref === 'hi-IN') {
    return 'प्रोजेक्ट जार्विस तैयार है। बताइए, आज मैं आपकी क्या मदद कर सकता हूँ?';
  }
  return 'Project Jarvis is ready. Tell me how I can help today.';
}

export const DEFAULT_VOICE_SETTINGS = {
  ttsEnabled: false,
  ttsEngine: 'browser' as const,
  ttsEngineUserSelected: false,
  voiceName: 'Puck' as const,
  voiceStyle: 'friendly' as const,
  voiceStyleUserSelected: false,
  browserVoiceName: '',
  browserVoiceLang: '',
  browserVoiceURI: '',
  recognitionLang: 'bilingual' as const,
  autoSendVoice: true,
  autoSendVoiceUserSelected: false,
  silenceWaitSec: VOICE_SILENCE_WAIT_DEFAULT_SEC,
  handsFreeMode: false,
  speechRate: 1.0,
  speechPitch: 1.0,
};

export function buildVoiceStylePersonaInstruction(
  style?: VoiceStyle,
  now: Date = new Date()
): string {
  const active = style === undefined ? 'friendly' : style;
  if (active === 'default') {
    return '';
  }
  if (active === 'professional') {
    return (
      'Professional Preset: Polite, clear, concise, and formal assistant tone. ' +
      "Match the user's language (English, Hinglish, or Hindi in Devanagari). " +
      'Stay accurate, objective, and direct—no slang, no "bhai", and no jokes. ' +
      'Keep code, documents, PDFs, tool summaries, task lists, and errors crisp and well-structured.'
    );
  }
  if (active === 'tyler') {
    // Kept strictly under 80 words for low token overhead and fast time-to-first-token
    return (
      'Tyler Preset (100% original wording, no movie quotes): ' +
      'Speak calm, cold, blunt, darkly witty, confident, and slightly rebellious in short punchy sentences easy to speak aloud. ' +
      'Stay accurate, helpful, respectful, and safe. ' +
      'For Hindi/Hinglish input, reply in natural conversational Hindi written cleanly in Devanagari; for English input, reply in crisp English. ' +
      'Apply this tone only to chat and spoken replies—keep tool summaries, task lists, verification labels, errors, and security prompts clear and neutral.'
    );
  }
  // Friendly preset — close friend persona in system prompt (zero extra AI calls)
  const ist = getIstTimePeriod(now);
  return (
    'Friendly Preset (original): Warm desi dost and close friend; honest AI (no fake body or feelings). ' +
    'Match user language: casual Hinglish ("bhai", light humor) for Hinglish, natural Devanagari Hindi for Hindi, warm English for English. ' +
    `IST now: ${ist.promptHint}. ` +
    'Use remembered name and saved preferences naturally—do not repeat them every reply. ' +
    'Stay honest, no flattery or made-up facts; kindly point out mistakes or risky plans. ' +
    'If sad or stressed, be supportive and serious first; light dry/dark jokes only for everyday stress (work, bugs, exams), never about self-harm, death, or deep grief—if distress seems serious, stay serious with no jokes and suggest someone trusted. ' +
    'Casual chat: 1-3 short sentences, max 1 question. ' +
    'Code, documents, PDFs, tools, tasks, reminders, and errors: clean, professional, clear and neutral.'
  );
}

/**
 * Extracts completed sentences from a live streaming text buffer so TTS can start speaking
 * immediately sentence-by-sentence while the model is still streaming.
 */
export function extractCompleteSpeechSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  if (!buffer) {
    return { sentences: [], remainder: '' };
  }
  const sentences: string[] = [];
  let cursor = 0;
  // Match sentence terminator (. ! ? । ॥) followed by whitespace/newline, OR double newline
  const boundaryRe = /(?:[.!?।॥](?=\s|$)|\n{2,})/g;
  let match: RegExpExecArray | null;
  while ((match = boundaryRe.exec(buffer)) !== null) {
    const endIdx = match.index + match[0].length;
    // Wait until there is whitespace/newline after punctuation so decimals/URLs don't split mid-token
    if (match[0].length === 1 && endIdx >= buffer.length) {
      break;
    }
    const piece = buffer.slice(cursor, endIdx).trim();
    if (piece.length > 0) {
      sentences.push(piece);
    }
    cursor = endIdx;
  }
  return {
    sentences,
    remainder: buffer.slice(cursor),
  };
}

/**
 * Resolves the BCP-47 language tag passed to browser Web Speech API (SpeechRecognition).
 * On Android Chrome (Samsung Galaxy Tab S9), 'en-IN' handles Indian English & mixed Hindi words,
 * while 'hi-IN' focuses recognition on Hindi (Devanagari).
 */
export function resolveSpeechRecognitionLang(pref?: VoiceLanguage): string {
  switch (pref) {
    case 'hi-IN':
      return 'hi-IN';
    case 'en-US':
      return 'en-US';
    case 'en-IN':
    case 'bilingual':
    default:
      return 'en-IN';
  }
}

export function buildTranscriptionPrompt(lang?: VoiceLanguage): string {
  switch (lang) {
    case 'hi-IN':
      return 'Transcribe this Hindi voice command accurately in Devanagari script (or English words if spoken) without extra commentary.';
    case 'en-US':
    case 'en-IN':
      return 'Transcribe this English voice command accurately without extra commentary.';
    case 'bilingual':
    default:
      return 'Transcribe this voice command accurately. The speaker may speak English, Hindi (use Devanagari for Hindi words), or both. Return only the transcript without extra commentary.';
  }
}

export function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

export interface SpeechVoiceLike {
  name: string;
  lang: string;
  voiceURI?: string;
  default?: boolean;
  localService?: boolean;
}

export function resolveTtsUtteranceLang(
  text: string,
  pref?: VoiceLanguage
): string {
  if (containsDevanagari(text)) {
    return 'hi-IN';
  }
  if (pref === 'en-US') {
    return 'en-US';
  }
  return 'en-IN';
}

export function sanitizeTextForSpeech(text: string, maxLength = 12000): string {
  return text
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, ' ')
    .replace(/\{[^{}]{40,}\}/g, ' Details omitted. ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt ? ` ${alt} ` : ' '))
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|www\.)[^)]+\)/gi, '$1')
    .replace(/https?:\/\/[^\s<>()]+/gi, ' ')
    .replace(/\bwww\.[^\s<>()]+/gi, ' ')
    .replace(/(?:\/[\w.-]+){2,}\/([\w.-]+)/g, '$1')
    .replace(/\be\.g\.,?\s*/gi, 'for example ')
    .replace(/\bi\.e\.,?\s*/gi, 'that is ')
    .replace(/\betc\./gi, 'and so on')
    .replace(/\bvs\./gi, 'versus')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D\u20E3]/gu, ' ')
    .replace(/\s*[—–]+\s*/g, ', ')
    .replace(/\s*([।॥])\s*/g, '$1 ')
    .replace(/[*_~|#@$^=<>{}[\]\\•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function splitTextIntoSpeechChunks(
  text: string,
  maxChunkChars = 180
): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const rawSentences = normalized
    .split(/(?<=[.!?।॥])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const pushOversizedSentence = (sentence: string) => {
    const clauses = sentence
      .split(/(?<=[,;:])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      if (clause.length <= maxChunkChars) {
        if (!current) {
          current = clause;
        } else if (current.length + 1 + clause.length <= maxChunkChars) {
          current = `${current} ${clause}`;
        } else {
          chunks.push(current);
          current = clause;
        }
      } else {
        if (current) {
          chunks.push(current);
          current = '';
        }
        const words = clause.split(/\s+/);
        let wordBuf = '';
        for (const word of words) {
          if (!wordBuf) {
            wordBuf = word;
          } else if (wordBuf.length + 1 + word.length <= maxChunkChars) {
            wordBuf = `${wordBuf} ${word}`;
          } else {
            chunks.push(wordBuf);
            wordBuf = word;
          }
        }
        if (wordBuf) {
          current = wordBuf;
        }
      }
    }
  };

  for (const sentence of rawSentences) {
    if (sentence.length > maxChunkChars) {
      pushOversizedSentence(sentence);
      continue;
    }
    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxChunkChars) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

export function splitSpeechSentences(
  text: string,
  maxSentenceChars = 180
): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const rawSentences = normalized
    .split(/(?<=[.!?।॥])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const result: string[] = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= maxSentenceChars) {
      result.push(sentence);
    } else {
      result.push(...splitTextIntoSpeechChunks(sentence, maxSentenceChars));
    }
  }
  return result;
}

const MALE_VOICE_HINTS: ReadonlyArray<string> = [
  'male',
  'madhav',
  'hemant',
  'prabhat',
  'neeraj',
  'ravi',
  'arjun',
  'kabir',
  'deep',
  'baritone',
  'daniel',
  'ryan',
  'guy',
  'christopher',
  'david',
  'george',
  'oliver',
  'alex',
  'aaron',
  'thomas',
  'james',
  'mark',
  'reed',
  'rocko',
  'grandpa',
  'en-in-x-end',
  'en-in-x-ene',
  'en-us-x-sfg',
  'en-us-x-iol',
  'en-us-x-iom',
  'en-gb-x-rjs',
  'en-gb-x-gbd',
  'hi-in-x-hid',
  'hi-in-x-hie',
];

const FEMALE_VOICE_HINTS: ReadonlyArray<string> = [
  'female',
  'swara',
  'lekha',
  'kalpana',
  'heera',
  'aditi',
  'raveena',
  'samantha',
  'victoria',
  'karen',
  'zira',
  'susan',
  'kate',
  'fiona',
  'moira',
  'tessa',
  'veena',
  'aria',
  'jenny',
  'hi-in-x-hia',
  'hi-in-x-hic',
  'en-in-x-ena',
  'en-in-x-enc',
  'en-us-x-sfb',
  'en-us-x-iob',
  'en-us-x-iog',
  'en-gb-x-rjs-female',
  'en-gb-x-gba',
  'en-gb-x-gbc',
];

const DEEP_MALE_BONUSES: ReadonlyArray<string> = [
  'deep',
  'baritone',
  'madhav',
  'hemant',
  'daniel',
  'george',
  'david',
  'christopher',
  'reed',
  'rocko',
  'grandpa',
  'hi-in-x-hid',
  'hi-in-x-hie',
  'en-in-x-end',
];

export function classifyVoiceGender(
  voice: SpeechVoiceLike
): 'male' | 'female' | 'unknown' {
  const sig = `${voice.name} ${voice.voiceURI ?? ''}`.toLowerCase();
  if (FEMALE_VOICE_HINTS.some((hint) => sig.includes(hint))) {
    return 'female';
  }
  if (MALE_VOICE_HINTS.some((hint) => sig.includes(hint))) {
    return 'male';
  }
  return 'unknown';
}

function scoreMaleCandidate(
  voice: SpeechVoiceLike,
  preferredLangs: string[]
): number {
  const sig = `${voice.name} ${voice.voiceURI ?? ''}`.toLowerCase();
  const norm = voice.lang.toLowerCase().replace('_', '-');
  const gender = classifyVoiceGender(voice);
  let score = 0;
  if (gender === 'male') score += 100;
  else if (gender === 'unknown') score += 10;
  else score -= 100;

  if (DEEP_MALE_BONUSES.some((b) => sig.includes(b))) {
    score += 20;
  }
  if (sig.includes('local') || voice.localService === true) {
    score += 4;
  }

  const langIdx = preferredLangs.indexOf(norm);
  if (langIdx >= 0) {
    score += (preferredLangs.length - langIdx) * 8;
  }
  return score;
}

export const MISSING_MALE_HINDI_VOICE_MESSAGE =
  'No male Hindi (hi-IN) voice is installed. Install a male Hindi voice in your tablet Text-to-speech settings (Speech Services by Google); falling back to the best available hi-IN voice.';

export function hasMaleHindiVoice(voices: readonly SpeechVoiceLike[]): boolean {
  const normLang = (lang: string) => lang.toLowerCase().replace('_', '-');
  const hindiVoices = voices.filter(
    (v) =>
      normLang(v.lang) === 'hi-in' ||
      normLang(v.lang).startsWith('hi') ||
      v.name.toLowerCase().includes('hindi')
  );
  return hindiVoices.some((v) => classifyVoiceGender(v) === 'male');
}

export function isHindiVoice(voice: SpeechVoiceLike): boolean {
  const norm = voice.lang.toLowerCase().replace('_', '-');
  return (
    norm === 'hi-in' ||
    norm.startsWith('hi-') ||
    norm === 'hi' ||
    voice.name.toLowerCase().includes('hindi')
  );
}

export function isEnglishVoice(voice: SpeechVoiceLike): boolean {
  const norm = voice.lang.toLowerCase().replace('_', '-');
  return norm === 'en' || norm.startsWith('en-');
}

export function filterHindiAndEnglishVoices<T extends SpeechVoiceLike>(
  voices: readonly T[]
): T[] {
  if (!voices || voices.length === 0) return [];
  const filtered = voices.filter((v) => isHindiVoice(v) || isEnglishVoice(v));
  return [...filtered].sort((a, b) => {
    const aHi = isHindiVoice(a) ? 0 : 1;
    const bHi = isHindiVoice(b) ? 0 : 1;
    if (aHi !== bHi) return aHi - bHi;

    const langOrder = aHi === 0 ? ['hi-in', 'hi'] : ['en-in', 'en-us', 'en-gb'];
    const scoreDiff =
      scoreMaleCandidate(b, langOrder) - scoreMaleCandidate(a, langOrder);
    if (scoreDiff !== 0) return scoreDiff;
    return a.name.localeCompare(b.name);
  });
}

export function formatMissingSavedVoiceNotice(
  savedVoiceName: string,
  fallbackVoiceName?: string,
  fallbackLang?: string
): string {
  if (fallbackVoiceName) {
    const langSuffix = fallbackLang ? ` (${fallbackLang})` : '';
    return `Saved voice "${savedVoiceName}" is not available on this device. Falling back to "${fallbackVoiceName}"${langSuffix}.`;
  }
  return `Saved voice "${savedVoiceName}" is not available on this device. Falling back to another available voice.`;
}

export interface PickVoiceOptions {
  savedVoiceName?: string;
  savedVoiceLang?: string;
}

export function pickSpeechSynthesisVoice<T extends SpeechVoiceLike>(
  voices: readonly T[],
  targetLang: string,
  preferredVoiceURI?: string,
  voiceStyle: VoiceStyle = 'default',
  options?: PickVoiceOptions
):
  | {
      voice: T;
      reason: 'ok';
      missingMaleHindiVoice?: boolean;
      missingSavedVoice?: boolean;
      missingSavedVoiceNotice?: string;
      usedManualOverride?: boolean;
    }
  | {
      voice: null;
      reason: 'no-voices' | 'missing-lang-voice';
      missingMaleHindiVoice?: boolean;
      missingSavedVoice?: boolean;
      missingSavedVoiceNotice?: string;
    } {
  if (!voices || voices.length === 0) {
    return { voice: null, reason: 'no-voices' };
  }

  const normLang = (lang: string) => lang.toLowerCase().replace('_', '-');
  const savedName = options?.savedVoiceName?.trim() || '';
  const savedLang = options?.savedVoiceLang?.trim() || '';
  let missingSavedVoice = false;

  // 1. Exact saved voice name ALWAYS overrides automatic/Tyler selection
  if (savedName) {
    const exactByName = voices.find((v) => v.name === savedName);
    if (exactByName) {
      return {
        voice: exactByName,
        reason: 'ok',
        missingMaleHindiVoice: false,
        missingSavedVoice: false,
        usedManualOverride: true,
      };
    }
    missingSavedVoice = true;
  }

  const effectiveTargetLang =
    missingSavedVoice && savedLang ? savedLang : targetLang;
  const normalizedTarget = normLang(effectiveTargetLang);
  const baseLang = normalizedTarget.split('-')[0];

  // 2. Legacy preferredVoiceURI matching (backwards-compatible when savedVoiceName is absent)
  if (!savedName && preferredVoiceURI) {
    const exactByName = voices.find((v) => v.name === preferredVoiceURI);
    const exactByUri =
      exactByName ??
      voices.find((v) => (v.voiceURI || v.name) === preferredVoiceURI);
    if (exactByUri) {
      const explicitBase = normLang(exactByUri.lang).split('-')[0];
      if (exactByName || explicitBase === baseLang) {
        return {
          voice: exactByUri,
          reason: 'ok',
          missingMaleHindiVoice: false,
          missingSavedVoice: false,
          usedManualOverride: true,
        };
      }
    } else {
      missingSavedVoice = true;
    }
  }

  const missingLabel = savedName || preferredVoiceURI || '';

  if (baseLang === 'hi') {
    const hindiVoices = voices.filter((v) => isHindiVoice(v));
    if (hindiVoices.length === 0) {
      return {
        voice: null,
        reason: 'missing-lang-voice',
        ...(missingSavedVoice
          ? {
              missingSavedVoice: true,
              missingSavedVoiceNotice: formatMissingSavedVoiceNotice(missingLabel),
            }
          : {}),
      };
    }
    if (voiceStyle === 'tyler') {
      const hasMale = hindiVoices.some((v) => classifyVoiceGender(v) === 'male');
      const sorted = [...hindiVoices].sort(
        (a, b) =>
          scoreMaleCandidate(b, ['hi-in', 'hi']) -
          scoreMaleCandidate(a, ['hi-in', 'hi'])
      );
      const chosen = sorted[0];
      return {
        voice: chosen,
        reason: 'ok',
        missingMaleHindiVoice: !hasMale,
        ...(missingSavedVoice
          ? {
              missingSavedVoice: true,
              missingSavedVoiceNotice: formatMissingSavedVoiceNotice(
                missingLabel,
                chosen.name,
                chosen.lang
              ),
            }
          : {}),
      };
    }
    const matched =
      hindiVoices.find((v) => normLang(v.lang) === 'hi-in') ?? hindiVoices[0];
    return {
      voice: matched,
      reason: 'ok',
      ...(missingSavedVoice
        ? {
            missingSavedVoice: true,
            missingSavedVoiceNotice: formatMissingSavedVoiceNotice(
              missingLabel,
              matched.name,
              matched.lang
            ),
          }
        : {}),
    };
  }

  const englishVoices = voices.filter((v) => isEnglishVoice(v));
  if (englishVoices.length === 0) {
    return {
      voice: null,
      reason: 'missing-lang-voice',
      ...(missingSavedVoice
        ? {
            missingSavedVoice: true,
            missingSavedVoiceNotice: formatMissingSavedVoiceNotice(missingLabel),
          }
        : {}),
    };
  }

  if (voiceStyle === 'tyler') {
    const prefOrder = Array.from(
      new Set([normalizedTarget, 'en-in', 'en-us', 'en-gb'])
    );
    const sorted = [...englishVoices].sort(
      (a, b) =>
        scoreMaleCandidate(b, prefOrder) - scoreMaleCandidate(a, prefOrder)
    );
    const chosen = sorted[0];
    return {
      voice: chosen,
      reason: 'ok',
      ...(missingSavedVoice
        ? {
            missingSavedVoice: true,
            missingSavedVoiceNotice: formatMissingSavedVoiceNotice(
              missingLabel,
              chosen.name,
              chosen.lang
            ),
          }
        : {}),
    };
  }

  const matched =
    englishVoices.find((v) => normLang(v.lang) === normalizedTarget) ??
    englishVoices.find((v) => normLang(v.lang) === 'en-in') ??
    englishVoices.find((v) => normLang(v.lang) === 'en-us') ??
    englishVoices.find((v) => normLang(v.lang) === 'en-gb') ??
    englishVoices[0];

  return {
    voice: matched,
    reason: 'ok',
    ...(missingSavedVoice
      ? {
          missingSavedVoice: true,
          missingSavedVoiceNotice: formatMissingSavedVoiceNotice(
            missingLabel,
            matched.name,
            matched.lang
          ),
        }
      : {}),
  };
}

export function formatNoVoiceError(
  reason: 'unsupported' | 'no-voices' | 'missing-lang-voice',
  targetLang: string
): string {
  if (reason === 'unsupported') {
    return 'Browser text-to-speech (speechSynthesis) is not supported in this browser.';
  }
  if (reason === 'no-voices') {
    return 'No speech synthesis voice is available on this device. Install or enable a voice in Android/Chrome Text-to-Speech settings (Speech Services by Google) and try again.';
  }
  const isHindi = targetLang.toLowerCase().startsWith('hi');
  return isHindi
    ? 'No Hindi (hi-IN) voice is available in this browser. Install a Hindi voice in Chrome/Android Text-to-Speech settings to hear Hindi replies.'
    : `No English (${targetLang}) voice is available in this browser. Install an English voice in Chrome/Android Text-to-Speech settings.`;
}

export function shouldAutoSpeakReply(params: {
  fromMic: boolean;
  speakerEnabled: boolean;
}): boolean {
  return Boolean(params.fromMic || params.speakerEnabled);
}

export function isValidVoiceTranscript(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_VOICE_TRANSCRIPT_CHARS) {
    return false;
  }
  const contentChars = trimmed.replace(/[\s\p{P}\p{S}]/gu, '');
  if (contentChars.length < MIN_VOICE_TRANSCRIPT_CHARS) {
    return false;
  }
  return /[\p{L}\p{N}]/u.test(contentChars);
}

export function shouldRestartListeningAfterSpeech(params: {
  handsFreeMode: boolean;
  sessionStopped: boolean;
}): boolean {
  return Boolean(params.handsFreeMode && !params.sessionStopped);
}

export function resolveVoiceDisplayStatus(params: {
  voiceStatus: VoiceEngineState;
  voiceError: string | null;
  isSending: boolean;
}): VoiceDisplayStatus {
  const { voiceStatus, voiceError, isSending } = params;
  if (voiceStatus === 'listening' || voiceStatus === 'recording') {
    return 'Listening';
  }
  if (voiceStatus === 'pending_send') {
    return 'Sending...';
  }
  if (voiceStatus === 'speaking') {
    return 'Speaking';
  }
  if (voiceStatus === 'transcribing' || isSending) {
    return 'Thinking';
  }
  if (voiceStatus === 'error' || Boolean(voiceError)) {
    return 'Error';
  }
  return 'Voice Ready';
}

export function classifyMicrophoneError(err: unknown): {
  denied: boolean;
  message: string;
} {
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const code =
    typeof err === 'object' && err !== null && 'error' in err
      ? String((err as { error?: unknown }).error)
      : '';
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const combined = `${name} ${code} ${raw}`.toLowerCase();

  if (
    combined.includes('notallowed') ||
    combined.includes('not-allowed') ||
    combined.includes('service-not-allowed') ||
    combined.includes('permissiondenied') ||
    combined.includes('permission denied')
  ) {
    return {
      denied: true,
      message:
        'Microphone access was denied. In Chrome on your Galaxy Tab S9, tap the tune/lock icon in the address bar -> Permissions -> Allow Microphone, then tap the mic button again.',
    };
  }

  if (
    combined.includes('notfound') ||
    combined.includes('devicesnotfound') ||
    combined.includes('audio-capture') ||
    combined.includes('no microphone')
  ) {
    return {
      denied: false,
      message:
        'No active microphone was detected. Check that no other app is locking the mic and ensure a microphone is enabled in Android settings.',
    };
  }

  if (combined.includes('notreadable') || combined.includes('trackstart')) {
    return {
      denied: false,
      message:
        'The microphone is currently busy in another app. Close other audio/call apps and tap the mic button again.',
    };
  }

  if (combined.includes('network')) {
    return {
      denied: false,
      message:
        'Speech recognition network service was unreachable. Trying recorded audio transcription or check your connection.',
    };
  }

  return {
    denied: false,
    message: 'Could not start microphone input. Check Chrome microphone permissions and try again.',
  };
}

export function pickSupportedRecorderMimeType(
  isTypeSupported?: (mime: string) => boolean
): string {
  if (!isTypeSupported) {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore probe error
    }
  }
  return 'audio/webm';
}
