import type { WorkspaceTab } from '../components/TopBar.tsx';

export type LocalAppCommand =
  | { type: 'navigate'; tab: WorkspaceTab; label: string }
  | { type: 'set_theme'; dark: boolean }
  | { type: 'set_lite_mode'; enabled: boolean }
  | { type: 'set_private_mode'; enabled: boolean }
  | { type: 'download_backup' }
  | { type: 'confirm_destructive'; actionLabel: string; message: string };

const TAB_PATTERNS: ReadonlyArray<{ tab: WorkspaceTab; label: string; re: RegExp }> = [
  {
    tab: 'settings',
    label: 'Settings',
    re: /\b(?:settings?|preferences?)\b|सेटिंग/i,
  },
  {
    tab: 'memory',
    label: 'Memory Vault',
    re: /\b(?:memory|memories|memory\s+vault)\b|मेमोरी/i,
  },
  {
    tab: 'tasks',
    label: 'Tasks & Reminders',
    re: /\b(?:tasks?|reminders?|todo)\b|टास्क|रिमाइंडर/i,
  },
  {
    tab: 'health',
    label: 'System Health',
    re: /\b(?:health|system\s+health|usage\s+meter|quota\s+meter)\b|हेल्थ/i,
  },
  {
    tab: 'library',
    label: 'Personal Library',
    re: /\b(?:library|documents?)\b|लाइब्रेरी/i,
  },
  {
    tab: 'study',
    label: 'Study Center',
    re: /\b(?:study|study\s+pack|quiz)\b|स्टडी/i,
  },
  {
    tab: 'routines',
    label: 'Routines',
    re: /\b(?:routines?|automations?)\b|रूटीन/i,
  },
  {
    tab: 'focus',
    label: 'Focus Timer',
    re: /\b(?:focus|pomodoro|focus\s+timer)\b|फोकस/i,
  },
  {
    tab: 'agents',
    label: 'Agents',
    re: /\b(?:agents?)\b|एजेंट/i,
  },
  {
    tab: 'command',
    label: 'Command Chat',
    re: /\b(?:command|chat|home)\b|चैट/i,
  },
];

const OPEN_VERB_RE =
  /\b(?:open|go\s+to|show|switch\s+to|navigate\s+to|kholo|khol\s+do|dikhao|chalo)\b|खोलो|दिखाओ/i;

const DESTRUCTIVE_RE =
  /\b(?:clear\s+(?:all\s+)?(?:chat|history|sessions|memories|tasks)|delete\s+(?:all|every)\s+(?:chat|history|sessions|memories|tasks)|reset\s+(?:everything|workspace|all\s+data)|wipe\s+data)\b|(?:sab|saara|puri|poori)\s+(?:chat|history|memory|tasks?)\s+(?:delete|clear|hata)/i;

const BACKUP_RE =
  /^(?:please\s+|jarvis\s+)?(?:(?:download|export|create|take|save)\s+(?:my\s+|a\s+|full\s+)?backup|backup\s+(?:download|export|lo|le\s+lo|bana\s+do|karo))\b|बैकअप\s*(?:डाउनलोड|ले\s*लो|बना)/i;

function parseOnOff(text: string): boolean | null {
  if (/\b(?:on|enable|activate|start|chalu|lagao)\b|चालू|ऑन/i.test(text)) return true;
  if (/\b(?:off|disable|deactivate|stop|band|hatao)\b|बंद|ऑफ/i.test(text)) return false;
  return null;
}

/**
 * Parses clear, unambiguous in-app commands that can execute locally with 0 AI calls
 * and report real outcomes. Never executes destructive actions silently.
 */
export function parseLocalAppCommand(prompt: string): LocalAppCommand | null {
  const cleaned = prompt.trim();
  if (!cleaned || cleaned.length > 90) return null;

  // Destructive requests ALWAYS require explicit confirmation in the UI
  if (DESTRUCTIVE_RE.test(cleaned)) {
    return {
      type: 'confirm_destructive',
      actionLabel: 'Bulk delete / clear',
      message:
        'Safety check: main chat, memory, ya tasks ek saath delete nahi karunga. Please UI button se manually confirm karein.',
    };
  }

  // Backup download
  if (BACKUP_RE.test(cleaned)) {
    return { type: 'download_backup' };
  }

  // Lite mode toggle
  if (/\blite\s+mode\b|लाइट\s+मोड/i.test(cleaned)) {
    const val = parseOnOff(cleaned);
    if (val !== null) {
      return { type: 'set_lite_mode', enabled: val };
    }
  }

  // Private mode toggle
  if (/\bprivate\s+mode\b|प्राइवेट\s+मोड/i.test(cleaned)) {
    const val = parseOnOff(cleaned);
    if (val !== null) {
      return { type: 'set_private_mode', enabled: val };
    }
  }

  // Theme toggle
  if (/\blight\s+mode\b|light\s+theme/i.test(cleaned)) {
    if (parseOnOff(cleaned) === false) return { type: 'set_theme', dark: true };
    return { type: 'set_theme', dark: false };
  }
  if (/\bdark\s+mode\b|dark\s+theme|डार्क\s+मोड/i.test(cleaned)) {
    const val = parseOnOff(cleaned);
    return { type: 'set_theme', dark: val === null ? true : val };
  }

  // Navigation (short clear command with an open/show/kholo verb)
  if (OPEN_VERB_RE.test(cleaned) && cleaned.split(/\s+/).length <= 7) {
    for (const entry of TAB_PATTERNS) {
      if (entry.re.test(cleaned)) {
        return { type: 'navigate', tab: entry.tab, label: entry.label };
      }
    }
  }

  return null;
}

export interface ReferenceResolutionInput {
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  activeAttachmentName?: string | null;
  noteTitles?: string[];
}

/**
 * Resolves follow-up pronouns and references ("last answer", "uska example", "this file",
 * "that note") into an explicit concise hint for the agent without hallucinating content.
 */
export function resolvePromptReference(
  input: ReferenceResolutionInput
): string | null {
  const cleaned = input.prompt.trim();
  if (!cleaned) return null;

  if (
    input.activeAttachmentName &&
    /\b(?:this\s+(?:file|pdf|doc|code|image|attachment)|attached\s+file|is\s+(?:file|pdf|code))\b/i.test(
      cleaned
    )
  ) {
    return `Reference points to the currently attached file: "${input.activeAttachmentName}".`;
  }

  if (
    /\b(?:that\s+note|last\s+note|my\s+note|woh\s+note|is\s+note)\b/i.test(cleaned) &&
    input.noteTitles?.length
  ) {
    return `Reference likely points to recent note: "${input.noteTitles[0]}".`;
  }

  if (
    /\b(?:last\s+(?:answer|reply|message|code|snippet)|previous\s+(?:answer|reply|code)|uska\s+example|iska\s+example|fix\s+(?:that|it|this)|explain\s+(?:that|it|this)|simplify\s+(?:that|it|this))\b/i.test(
      cleaned
    )
  ) {
    const lastAssistant = [...input.history]
      .reverse()
      .find((m) => m.role === 'assistant' && m.content.trim().length > 10);
    if (lastAssistant) {
      const snippet = lastAssistant.content
        .replace(/```[\s\S]*?```/g, '[code block]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      return `Reference points to the previous assistant reply starting with: "${snippet}${lastAssistant.content.length > 140 ? '…' : ''}".`;
    }
  }

  return null;
}
