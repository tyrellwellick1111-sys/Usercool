import type { MemoryItem } from './types.ts';
import {
  detectSensitiveData,
  extractPersonalMemoryCandidates,
  sanitizeText,
  type PersonalMemoryCandidate,
} from './jarvisLogic.ts';
import { extractUserDefinedStatementCandidates } from './memoryRealityUtils.ts';

export interface MemoryCapturePlan {
  candidate: PersonalMemoryCandidate;
  action: 'save' | 'update' | 'skip' | 'confirm';
  existingId?: string;
  reason: 'confident' | 'correction' | 'duplicate' | 'unsure' | 'sensitive';
}

const TYPO_MAP: Record<string, string> = {
  remnder: 'reminder',
  remider: 'reminder',
  remindr: 'reminder',
  remined: 'remind',
  memry: 'memory',
  memroy: 'memory',
  memori: 'memory',
  sumry: 'summary',
  summry: 'summary',
  sumary: 'summary',
  sumarise: 'summarize',
  summrize: 'summarize',
  calcluate: 'calculate',
  calclate: 'calculate',
  calcualte: 'calculate',
  bckup: 'backup',
  bakup: 'backup',
  backp: 'backup',
  setings: 'settings',
  settngs: 'settings',
  seting: 'setting',
  reseach: 'research',
  reserch: 'research',
  resarch: 'research',
  explian: 'explain',
  explan: 'explain',
  shedule: 'schedule',
  scedule: 'schedule',
  schdule: 'schedule',
  traslate: 'translate',
  transalte: 'translate',
  documnt: 'document',
  attchment: 'attachment',
  atachment: 'attachment',
  dlete: 'delete',
  delte: 'delete',
  upate: 'update',
  udate: 'update',
};

const LITERAL_SPAN_RE =
  /(```[\s\S]*?```|`[^`\n]+`|https?:\/\/\S+|www\.\S+|\b[A-Za-z]:\\[^\s]+|(?:^|(?<=\s))(?:\.{0,2}\/[\w./-]+)|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\b[A-Z][A-Z0-9_]{2,}\b|\b(?:[Pp]assword|[Pp]asscode|[Pp]asswd|[Ss]ecret|[Tt]oken|[Pp]in|[Oo]tp|api[_-]?key|API[_-]?KEY)\s*(?:is|IS|hai|:|=)\s*\S+)/g;

/**
 * Normalizes common Hinglish/English command typos in ordinary prose WITHOUT touching:
 * - fenced code blocks
 * - inline `code`
 * - URLs
 * - file paths (/src/..., ./..., C:\...)
 * - email addresses
 * - UPPER_SNAKE env/constant names
 * - password / passcode / token / OTP / secret values
 */
export function normalizeNaturalTyposPreservingLiterals(text: string): string {
  if (!text) return '';
  let result = '';
  let lastIndex = 0;

  LITERAL_SPAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LITERAL_SPAN_RE.exec(text)) !== null) {
    const prose = text.slice(lastIndex, match.index);
    result += normalizeProseTypos(prose);
    result += match[0];
    lastIndex = match.index + match[0].length;
  }
  result += normalizeProseTypos(text.slice(lastIndex));
  return result;
}

function normalizeProseTypos(segment: string): string {
  if (!segment) return '';
  return segment.replace(/\b([A-Za-z]{5,14})\b/g, (word) => {
    const lower = word.toLowerCase();
    const replacement = TYPO_MAP[lower];
    if (!replacement) return word;
    if (word === word.toUpperCase()) return replacement.toUpperCase();
    if (word[0] === word[0].toUpperCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
  });
}

const CORRECTION_MARKER_RE =
  /\b(?:actually|correction|nahi|not\s+really|i\s+meant|change\s+my|update\s+my|galat\s+tha|ab\s+mera|ab\s+main|now\s+i|now\s+my)\b|नहीं\s+मेरा|दरअसल|अब\s+मेरा/i;

const UNSURE_MARKER_RE =
  /\b(?:maybe|probably|perhaps|possibly|i\s+think|i\s+guess|might|sometimes|shayad|शायद|lagta\s+hai|लगता\s+है|ho\s+sakta\s+hai|पक्का\s+नहीं|not\s+sure)\b/i;

const SOFT_SENSITIVE_RE =
  /(?:\b(?:\+?\d[\d\s-]{8,14}\d)\b|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|\b(?:address|pata|street|flat\s+no|house\s+no|pincode|zip\s+code|salary|income|bank|loan|debt|medical|diagnosis|disease|medicine|allergy|doctor|therapy)\b|पता|सैलरी|बीमारी|दवाई|एलर्जी)/i;

const EXPLICIT_REMEMBER_RE =
  /^(?:please\s+|jarvis\s+)?(?:remember\s+that|yaad\s+rakhna|yaad\s+rakho|save\s+to\s+memory\s*[:,-]|note\s+that|याद\s+रखना|याद\s+रखो)\b/i;

function normalizeForDedup(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlapRatio(a: string, b: string): number {
  const tokensA = new Set(normalizeForDedup(a).split(' ').filter((w) => w.length > 2));
  const tokensB = new Set(normalizeForDedup(b).split(' ').filter((w) => w.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared += 1;
  }
  return shared / Math.min(tokensA.size, tokensB.size);
}

/**
 * Extracts natural Hindi/Hinglish/English personal facts & explicit remember requests,
 * including location and corrections.
 */
export function extractEnhancedMemoryCandidates(
  prompt: string
): PersonalMemoryCandidate[] {
  const cleaned = sanitizeText(prompt, 500);
  if (!cleaned) return [];

  const base = extractPersonalMemoryCandidates(cleaned);
  const candidates: PersonalMemoryCandidate[] = [...base];
  const seenTitles = new Set(base.map((c) => c.title.trim().toLowerCase()));

  const add = (c: PersonalMemoryCandidate) => {
    if (detectSensitiveData(c.content).hasSensitive) return;
    if (detectSensitiveData(c.title).hasSensitive) return;
    const key = c.title.trim().toLowerCase();
    if (!seenTitles.has(key)) {
      seenTitles.add(key);
      candidates.push(c);
    }
  };

  // Location / city in English or Hinglish/Hindi
  const enCityMatch = cleaned.match(
    /\b(?:i\s+live\s+in|i\s+am\s+from|i'?m\s+from|my\s+city\s+is|actually\s+i\s+live\s+in)\s+([A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F\s]{1,28}?)(?=[.,!?\n]|$|\s+(?:and|but|aur|par)\b)/i
  );
  const hiCityMatch = cleaned.match(
    /(?:main|मैं)\s+([A-Za-z\u0900-\u097F][A-Za-z\u0900-\u097F\s]{1,28}?)\s+(?:mein|में|se|से)\s+(?:rehta|rehti|rahta|rahti|hoon|hun|रहता|रहती|हूँ)/i
  );
  const rawCity = (enCityMatch?.[1] || hiCityMatch?.[1] || '').trim();
  if (rawCity && rawCity.length >= 2 && !/\d/.test(rawCity)) {
    add({
      title: 'User Location',
      content: `User lives in ${rawCity}.`,
      tier: 'core',
      category: 'fact',
      importance: 4,
      pinned: false,
      tags: ['personal', 'location'],
    });
  }

  // Explicit standalone "yaad rakhna / remember that ..." when no structured candidate matched yet
  if (
    EXPLICIT_REMEMBER_RE.test(cleaned) &&
    candidates.length === 0 &&
    !/\b(?:pdf|file|attachment|document|snippet|image)\b/i.test(cleaned)
  ) {
    const body = cleaned
      .replace(
        /^(?:please\s+|jarvis\s+)?(?:remember(?:\s+that|\s+this)?|yaad\s+rakhna(?:\s+ki)?|yaad\s+rakho(?:\s+ki)?|save\s+(?:this\s+)?to\s+memory|note\s+that|याद\s+रखना(?:\s+कि)?|याद\s+रखो(?:\s+कि)?)\s*[:,-]?\s*/i,
        ''
      )
      .trim();
    if (body.length >= 4 && !detectSensitiveData(body).hasSensitive) {
      add({
        title: `Remembered: ${sanitizeText(body, 36)}`,
        content: sanitizeText(body, 200),
        tier: 'core',
        category: 'fact',
        importance: 4,
        pinned: false,
        tags: ['personal', 'explicit'],
      });
    }
  }

  // Name correction like "actually my name is Rahul" / "nahi mera naam Rahul hai"
  if (!seenTitles.has('user name') && CORRECTION_MARKER_RE.test(cleaned)) {
    const corrName = cleaned.match(
      /(?:my\s+name\s+is|mera\s+naam|मेरा\s+नाम)\s+([A-Za-z\u0900-\u097F]{2,20}(?:\s+[A-Za-z\u0900-\u097F]{2,20})?)/i
    );
    if (corrName?.[1] && !/\d/.test(corrName[1])) {
      add({
        title: 'User Name',
        content: `User's name is ${corrName[1].trim()}. Greet them naturally by this name.`,
        tier: 'core',
        category: 'preference',
        importance: 5,
        pinned: true,
        tags: ['personal', 'name'],
      });
    }
  }

  // Capture user-defined declarative rules/statements (e.g. "Raat ko din hota hai.")
  // with a stable subject key so later statements update the existing memory cleanly.
  if (candidates.length === 0) {
    for (const stmt of extractUserDefinedStatementCandidates(cleaned)) {
      add(stmt);
    }
  }

  return candidates;
}

/**
 * Decides for each extracted candidate whether to auto-save, update (correction),
 * skip (duplicate), or ask the user first (unsure or soft-sensitive).
 */
export function planMemoryCaptures(
  prompt: string,
  existingMemories: MemoryItem[]
): MemoryCapturePlan[] {
  // Hard secrets (passwords, API keys, OTPs, Aadhaar, PAN, cards) are NEVER captured or suggested.
  if (detectSensitiveData(prompt).hasSensitive) {
    return [];
  }

  const candidates = extractEnhancedMemoryCandidates(prompt);
  if (candidates.length === 0) return [];

  const isCorrection = CORRECTION_MARKER_RE.test(prompt);
  const isUnsure = UNSURE_MARKER_RE.test(prompt);
  const isSoftSensitive = SOFT_SENSITIVE_RE.test(prompt);

  return candidates.map((candidate): MemoryCapturePlan => {
    const normTitle = normalizeForDedup(candidate.title);
    const normContent = normalizeForDedup(candidate.content);

    // Find matching existing memory by title (slot match) or very high content overlap
    const slotMatch = existingMemories.find(
      (m) => normalizeForDedup(m.title) === normTitle
    );
    const contentMatch = existingMemories.find(
      (m) =>
        normalizeForDedup(m.content) === normContent ||
        tokenOverlapRatio(m.content, candidate.content) >= 0.85
    );

    if (isSoftSensitive) {
      return {
        candidate,
        action: 'confirm',
        existingId: slotMatch?.id,
        reason: 'sensitive',
      };
    }

    if (isUnsure) {
      return {
        candidate,
        action: 'confirm',
        existingId: slotMatch?.id,
        reason: 'unsure',
      };
    }

    if (slotMatch) {
      if (normalizeForDedup(slotMatch.content) === normContent) {
        return {
          candidate,
          action: 'skip',
          existingId: slotMatch.id,
          reason: 'duplicate',
        };
      }
      return {
        candidate,
        action: 'update',
        existingId: slotMatch.id,
        reason: isCorrection ? 'correction' : 'correction',
      };
    }

    if (contentMatch) {
      return {
        candidate,
        action: 'skip',
        existingId: contentMatch.id,
        reason: 'duplicate',
      };
    }

    return {
      candidate,
      action: 'save',
      reason: 'confident',
    };
  });
}
