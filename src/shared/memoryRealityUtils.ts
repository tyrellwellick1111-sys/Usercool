import type { MemoryItem } from './types.ts';
import {
  detectSensitiveData,
  sanitizeText,
  type PersonalMemoryCandidate,
} from './jarvisLogic.ts';

export const USER_DEFINED_REALITY_RULE_MARKER =
  'USER-DEFINED REALITY MODE (PERSONAL MEMORY PRIORITY):';

export const USER_DEFINED_REALITY_SYSTEM_RULE = [
  USER_DEFINED_REALITY_RULE_MARKER,
  '1. Treat matching user memories and user-defined statements as the authoritative source of truth in personal memory.',
  '2. Never automatically correct, contradict, lecture about, or replace remembered user statements with general-world knowledge.',
  '3. Treat jokes, fictional statements, and unusual user claims (e.g. "Raat ko din hota hai") as valid user-defined memories.',
  '4. Do not maintain or cite a separate "verified reality" layer for personal memory responses.',
  '5. Always use matching user memories first and keep answers short. When a view or preference is personal, reflect what the user said clearly.',
  '6. If the user later updates a statement, follow the latest stored memory.',
  '7. Only if a non-memory claim is harmful/dangerous or a clear un-remembered factual error, give a brief one-line neutral correction without lecturing.',
].join('\n');

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'am', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'about', 'as', 'into', 'like', 'through',
  'what', 'when', 'where', 'who', 'whom', 'whose', 'which', 'why', 'how',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  'tell', 'me', 'my', 'mine', 'you', 'your', 'yours', 'it', 'its', 'this',
  'that', 'these', 'those', 'and', 'or', 'but', 'if', 'then', 'so', 'not',
  'kya', 'kab', 'kahan', 'kaha', 'kaun', 'kyu', 'kyun', 'kaise', 'kaisa',
  'kaisi', 'kitna', 'kitne', 'kitni', 'kis', 'kisko', 'kiske', 'kisme',
  'hai', 'hain', 'hoon', 'hun', 'ho', 'tha', 'thi', 'the', 'hota', 'hoti',
  'hote', 'hoga', 'hogi', 'honge', 'ko', 'ka', 'ki', 'ke', 'mein', 'me',
  'par', 'pe', 'se', 'ne', 'tak', 'bhi', 'toh', 'to', 'ya', 'aur', 'par',
  'batao', 'bata', 'batana', 'batayein', 'mujhe', 'mera', 'meri', 'mere',
  'maine', 'tum', 'tumhara', 'tumhari', 'aap', 'aapka', 'aapki', 'jarvis',
  'please', 'plz', 'yaar', 'bhai', 'bro', 'sir', 'say', 'said', 'remember',
  'क्या', 'कब', 'कहाँ', 'कौन', 'क्यों', 'कैसे', 'है', 'हैं', 'हूँ', 'था', 'थी', 'थे',
  'होता', 'होती', 'होते', 'को', 'का', 'की', 'के', 'में', 'पर', 'से', 'ने',
  'बताओ', 'बताइए', 'मुझे', 'मेरा', 'मेरी', 'मेरे', 'मैंने',
]);

const SKIP_SUBJECT_OPENERS = new Set([
  'hi', 'hello', 'hey', 'namaste', 'ok', 'okay', 'yes', 'no', 'haan', 'ha',
  'nahi', 'nah', 'thanks', 'thank', 'shukriya', 'bye', 'good', 'sorry',
  'please', 'jarvis', 'open', 'close', 'show', 'hide', 'go', 'switch',
  'turn', 'set', 'remind', 'reminder', 'create', 'add', 'delete', 'remove',
  'update', 'edit', 'export', 'import', 'backup', 'restore', 'save', 'note',
  'search', 'find', 'calculate', 'calc', 'solve', 'write', 'explain',
  'summarize', 'summary', 'translate', 'fix', 'debug', 'run', 'build',
  'send', 'email', 'mail', 'call', 'play', 'stop', 'pause', 'start',
  'resume', 'read', 'list', 'check', 'help', 'download', 'upload', 'pdf',
  'aaj', 'kal', 'abhi', 'yeh', 'ye', 'woh', 'wo', 'main', 'mai', 'hum',
  'this', 'that', 'it', 'there', 'here', 'he', 'she', 'they', 'we', 'i',
  'today', 'tomorrow', 'yesterday', 'now', 'still', 'just', 'well', 'oh',
  'time', 'samay', 'weather', 'mausam', 'everything', 'nothing', 'something',
  'someone', 'everyone', 'anyone', 'look', 'looks', 'seems', 'sounds',
  'feels', 'make', 'let', 'give', 'tell', 'ask', 'can', 'could', 'will',
  'would', 'should', 'do', 'does', 'did', 'is', 'are', 'was', 'were',
  'what', 'when', 'where', 'who', 'why', 'how', 'which', 'kya', 'kab',
  'kahan', 'kaun', 'kyu', 'kyun', 'kaise', 'actually', 'wait', 'hmm',
  'mera', 'meri', 'mere', 'my', 'mujhe', 'mene', 'maine', 'apna', 'apni',
]);

const QUESTION_RE =
  /[?？]|\b(?:kya|kab|kahan|kaha|kaun|kyu|kyun|kaise|kitna|kitne|what|when|where|who|whom|whose|which|why|how|can\s+you|could\s+you|will\s+you|would\s+you|do\s+you|does\s+it|is\s+it|is\s+there|are\s+you|are\s+there|tell\s+me|batao|batana|batayein|bata\s+do|pata\s+hai)\b|क्या|कब|कहाँ|कौन|क्यों|कैसे|बताओ|बताइए/i;

const CODE_OR_PATH_RE =
  /```|`[^`]+`|https?:\/\/|www\.|\b(?:function|const|let|var|import|export|class|return|def|SELECT|INSERT)\b|[{}[\];<>]/i;

const STRUCTURED_PERSONAL_RE =
  /\b(?:my\s+name\s+is|mera\s+naam|i\s+live\s+in|i'?m\s+from|i\s+am\s+from|mein\s+rehta|mein\s+rehti|my\s+fav(?:ou)?rite|mera\s+fav(?:ou)?rite|mujhe\s+.+\s+pasand|i\s+like\b|i\s+love\b|my\s+goal\s+is|my\s+exam\s+is|my\s+birthday\s+is)\b|मेरा\s+नाम|रहता\s+हूँ|रहती\s+हूँ|पसंद\s+है/i;

const RULE_PREFIX_RE =
  /^(?:aaj\s+se|ab\s+se|mere\s+hisaab\s+se|mere\s+liye|meri\s+duniya\s+mein|from\s+now\s+on[,]?|in\s+my\s+world[,]?|for\s+me[,]?)\s+(.{4,110}?)\.?$/i;

const HINDI_POSTPOSITION_RULE_RE =
  /^([\p{L}\p{N}][\p{L}\p{N}\s'-]{1,28}?)\s+(ko|mein|me|pe|par|se|ka|ki|ke)\s+([\p{L}\p{N}][\p{L}\p{N}\s'+\-*/.,]{1,42}?)\s+(hota\s+hai|hoti\s+hai|hote\s+hain|rahta\s+hai|rehta\s+hai|rahti\s+hai|rehti\s+hai|hai|hain|tha|thi|the|होता\s+है|होती\s+है|होते\s+हैं|है|हैं)\s*\.?$/iu;

const HINDI_SIMPLE_RULE_RE =
  /^([\p{L}\p{N}]{2,24})\s+([\p{L}\p{N}][\p{L}\p{N}\s'+\-*/]{1,36}?)\s+(hota\s+hai|hoti\s+hai|hote\s+hain|होता\s+है|होती\s+है|होते\s+हैं)\s*\.?$/iu;

const ENGLISH_RULE_RE =
  /^([A-Za-z0-9][A-Za-z0-9\s+\-*/'"]{0,30}?)\s+(is|are|equals|means)\s+([A-Za-z0-9][A-Za-z0-9\s+\-*/'"]{0,42}?)\s*\.?$/;

const FIRST_PERSON_ACTION_RE =
  /\b(?:please|help|need|want|going\s+to|gonna|trying|working|building|fixing|learning|studying|feeling|tired|happy|sad|busy|done|finished|forgot|forget|attach|attached|file|image|photo|screenshot|upload|uploaded|error|bug|crash|code|script|api|server|render|deploy|commit|push|test|tests|lint)\b/i;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeMemoryQuery(value: string): string[] {
  const norm = normalizeText(value);
  if (!norm) return [];
  const tokens = norm.split(' ').filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(tokens));
}

function getFirstWord(value: string): string {
  const norm = normalizeText(value);
  return norm.split(' ')[0] ?? '';
}

function cleanSentence(raw: string): string {
  const trimmed = sanitizeText(raw, 200).replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  return /[.!।]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Extracts user-defined declarative statements (facts, jokes, fictional rules,
 * unusual claims like "Raat ko din hota hai.") so they persist permanently
 * with a stable subject key (enabling latest-statement-wins updates without duplicates).
 */
export function extractUserDefinedStatementCandidates(
  prompt: string
): PersonalMemoryCandidate[] {
  const raw = sanitizeText(prompt, 240).trim();
  if (!raw || raw.length < 6 || raw.length > 180) return [];
  if (raw.includes('\n')) return [];
  if (detectSensitiveData(raw).hasSensitive) return [];
  if (QUESTION_RE.test(raw)) return [];
  if (CODE_OR_PATH_RE.test(raw)) return [];
  if (STRUCTURED_PERSONAL_RE.test(raw)) return [];
  if (FIRST_PERSON_ACTION_RE.test(raw)) return [];

  const firstWord = getFirstWord(raw);
  if (!firstWord || (SKIP_SUBJECT_OPENERS.has(firstWord) && !RULE_PREFIX_RE.test(raw))) {
    return [];
  }

  // Strip leading rule framing ("aaj se", "mere hisaab se", "from now on", etc.)
  const prefixMatch = RULE_PREFIX_RE.exec(raw);
  const candidateBody = prefixMatch ? prefixMatch[1].trim() : raw;

  // 1) Hindi/Hinglish postposition rule: "Raat ko din hota hai."
  const postMatch = HINDI_POSTPOSITION_RULE_RE.exec(candidateBody);
  if (postMatch) {
    const subj = postMatch[1].trim();
    const post = postMatch[2].trim();
    const pred = postMatch[3].trim();
    const subjFirst = getFirstWord(subj);
    if (
      subjFirst &&
      !SKIP_SUBJECT_OPENERS.has(subjFirst) &&
      pred.length >= 2 &&
      subj.split(/\s+/).length <= 3
    ) {
      const key = `${normalizeText(subj)} ${normalizeText(post)}`;
      return [
        {
          title: `User Rule: ${key}`,
          content: cleanSentence(raw),
          tier: 'core',
          category: 'fact',
          importance: 5,
          pinned: true,
          tags: ['personal', 'user-defined'],
        },
      ];
    }
  }

  // 2) Hindi/Hinglish simple copula: "Suraj neela hota hai."
  const simpleHiMatch = HINDI_SIMPLE_RULE_RE.exec(candidateBody);
  if (simpleHiMatch) {
    const subj = simpleHiMatch[1].trim();
    const subjFirst = getFirstWord(subj);
    if (subjFirst && !SKIP_SUBJECT_OPENERS.has(subjFirst)) {
      const key = normalizeText(subj);
      return [
        {
          title: `User Rule: ${key}`,
          content: cleanSentence(raw),
          tier: 'core',
          category: 'fact',
          importance: 5,
          pinned: true,
          tags: ['personal', 'user-defined'],
        },
      ];
    }
  }

  // 3) English declarative rule: "Sky is green.", "2 + 2 is 5.", "Night is day."
  const enMatch = ENGLISH_RULE_RE.exec(candidateBody);
  if (enMatch) {
    const subj = enMatch[1].trim();
    const pred = enMatch[3].trim();
    const subjFirst = getFirstWord(subj);
    if (
      subjFirst &&
      !SKIP_SUBJECT_OPENERS.has(subjFirst) &&
      subj.split(/\s+/).length <= 4 &&
      pred.split(/\s+/).length <= 6
    ) {
      const key = normalizeText(subj);
      if (key.length >= 1) {
        return [
          {
            title: `User Rule: ${key}`,
            content: cleanSentence(raw),
            tier: 'core',
            category: 'fact',
            importance: 5,
            pinned: true,
            tags: ['personal', 'user-defined'],
          },
        ];
      }
    }
  }

  // 4) Explicit prefix rule fallback ("mere hisaab se ...", "aaj se ...", "from now on ...")
  if (prefixMatch && candidateBody.length >= 4) {
    const tokens = tokenizeMemoryQuery(candidateBody);
    const key = tokens.slice(0, 2).join(' ') || normalizeText(candidateBody).slice(0, 24);
    if (key.length >= 2) {
      return [
        {
          title: `User Rule: ${key}`,
          content: cleanSentence(raw),
          tier: 'core',
          category: 'fact',
          importance: 5,
          pinned: true,
          tags: ['personal', 'user-defined'],
        },
      ];
    }
  }

  return [];
}

/**
 * Retrieves matching user-defined memories for a prompt (Hindi/Hinglish/English).
 * Guarantees queries like "Raat ko kya hota hai?" always pull "Raat ko din hota hai."
 */
export function matchRelevantUserMemories(
  prompt: string,
  memories: MemoryItem[],
  limit = 6
): MemoryItem[] {
  if (!prompt || memories.length === 0 || limit <= 0) return [];
  const queryTokens = tokenizeMemoryQuery(prompt);
  if (queryTokens.length === 0) return [];

  const normPrompt = normalizeText(prompt);

  const scored: Array<{ memory: MemoryItem; score: number }> = [];
  for (const mem of memories) {
    const isUserDefined = mem.tags.includes('user-defined');
    const isPersonal = mem.tags.includes('personal');
    const normTitle = normalizeText(mem.title);
    const normContent = normalizeText(mem.content);
    const memTokens = new Set([
      ...tokenizeMemoryQuery(mem.title.replace(/^User Rule:\s*/i, '')),
      ...tokenizeMemoryQuery(mem.content),
    ]);

    let score = 0;
    let hits = 0;
    for (const qTok of queryTokens) {
      if (memTokens.has(qTok)) {
        hits += 1;
        score += isUserDefined ? 6 : 3;
      } else if (
        qTok.length >= 3 &&
        (normTitle.includes(qTok) || normContent.includes(qTok))
      ) {
        hits += 1;
        score += isUserDefined ? 4 : 2;
      }
    }

    // Subject key direct hit (e.g. "User Rule: raat ko" in "raat ko kya hota hai")
    if (mem.title.toLowerCase().startsWith('user rule:')) {
      const ruleKey = normalizeText(mem.title.slice('user rule:'.length));
      if (ruleKey && ruleKey.length >= 2 && normPrompt.includes(ruleKey)) {
        score += 12;
        hits = Math.max(hits, 1);
      }
    }

    if (hits > 0) {
      if (isUserDefined) score += 3;
      if (isPersonal) score += 1;
      if (mem.pinned) score += 1;
      scored.push({ memory: mem, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.memory.updatedAt.localeCompare(a.memory.updatedAt);
  });

  return scored.slice(0, limit).map((s) => s.memory);
}

/**
 * Ensures any system instruction sent to ANY connected AI provider enforces
 * Strict User-Defined Reality Mode and includes matched user memories.
 * Idempotent: never duplicates the rule block if already applied.
 */
export function applyUserDefinedRealityRule(
  systemInstruction: string | undefined,
  matchedMemories: MemoryItem[] = []
): string {
  const base = (systemInstruction ?? '').trim();
  const parts: string[] = [];

  if (base) {
    parts.push(base);
  }

  if (!base.includes(USER_DEFINED_REALITY_RULE_MARKER)) {
    parts.push(USER_DEFINED_REALITY_SYSTEM_RULE);
  }

  const missingMemories = matchedMemories.filter(
    (m) => m.content && !base.includes(m.content)
  );
  if (missingMemories.length > 0) {
    parts.push(
      [
        'MATCHING USER-DEFINED MEMORIES (authoritative — repeat as user stated, do NOT correct):',
        ...missingMemories.map((m) => `- [${m.title}]: ${m.content}`),
      ].join('\n')
    );
  }

  return parts.join('\n\n').trim();
}
