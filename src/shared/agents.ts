import type { AgentConfig, AgentId } from './types.ts';

export const DEFAULT_AGENTS: AgentConfig[] = [
  {
    id: 'orchestrator',
    name: 'Jarvis Core',
    role: 'General Assistant & Orchestrator',
    description:
      'Breaks down multi-step goals, delegates to specialist agents, recalls persistent context, and safeguards external actions.',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'LOW',
    enableSearchGrounding: false,
    enableMemoryTools: true,
    enableTaskTools: true,
    voiceName: 'Charon',
    enabled: true,
    runCount: 4,
    lastRunAt: null,
  },
  {
    id: 'research',
    name: 'Research Analyst',
    role: 'Live Web & Synthesis',
    description:
      'Grounds answers in live Google Search results and cited web sources for current events, technical specs, and fact verification.',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'LOW',
    enableSearchGrounding: true,
    enableMemoryTools: true,
    enableTaskTools: false,
    voiceName: 'Kore',
    enabled: true,
    runCount: 2,
    lastRunAt: null,
  },
  {
    id: 'architect',
    name: 'Coding & Systems',
    role: 'Coding & Technical Reasoning',
    description:
      'Uses extended reasoning depth for software engineering, TypeScript/Node debugging, calculator math, and file/code analysis.',
    model: 'gemini-4-hydrogen',
    thinkingLevel: 'MEDIUM',
    enableSearchGrounding: false,
    enableMemoryTools: true,
    enableTaskTools: true,
    voiceName: 'Fenrir',
    enabled: true,
    runCount: 1,
    lastRunAt: null,
  },
  {
    id: 'planner',
    name: 'Task & Focus Planner',
    role: 'Planning & Execution',
    description:
      'Decomposes objectives into prioritized subtasks, persistent tasks, daily schedules, and actionable focus blocks.',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'LOW',
    enableSearchGrounding: false,
    enableMemoryTools: true,
    enableTaskTools: true,
    voiceName: 'Zephyr',
    enabled: true,
    runCount: 3,
    lastRunAt: null,
  },
  {
    id: 'writer',
    name: 'Writing Specialist',
    role: 'Writing, Notes & Drafts',
    description:
      'Drafts structured notes, executive briefs, documentation, and outbound message drafts that require explicit user approval before sending.',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'LOW',
    enableSearchGrounding: false,
    enableMemoryTools: true,
    enableTaskTools: false,
    voiceName: 'Kore',
    enabled: true,
    runCount: 1,
    lastRunAt: null,
  },
  {
    id: 'curator',
    name: 'Memory Curator',
    role: 'Long-Term Knowledge',
    description:
      'Extracts, organizes, and retrieves structured core facts, user-approved preferences, and episodic context from the vault.',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'LOW',
    enableSearchGrounding: false,
    enableMemoryTools: true,
    enableTaskTools: false,
    voiceName: 'Puck',
    enabled: true,
    runCount: 2,
    lastRunAt: null,
  },
  {
    id: 'exam_prep',
    name: 'Exam Prep',
    role: 'BA & Veterinary AHDP Tutor',
    description:
      'Prepares BA and Veterinary AHDP students using uploaded Library syllabus, notes, and old question papers first, plus Study quizzes/flashcards. Modes: Hinglish explanation, short/long answers, MCQ quiz, revision notes, and study plan.',
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'LOW',
    enableSearchGrounding: true,
    enableMemoryTools: true,
    enableTaskTools: false,
    voiceName: 'Puck',
    enabled: true,
    runCount: 0,
    lastRunAt: null,
  },
];

export function getAgentDisplayName(agentId: AgentId): string {
  if (agentId === 'coding') return 'Coding & Systems';
  if (agentId === 'exam_prep') return 'Exam Prep';
  const found = DEFAULT_AGENTS.find((a) => a.id === agentId);
  return found ? found.name : 'Jarvis Core';
}
