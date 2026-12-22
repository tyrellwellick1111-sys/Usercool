import { ArrowRight } from 'lucide-react';
import type { AgentConfig, AgentId, AgentRunRecord } from '../shared/types';

interface AgentsViewProps {
  agents: AgentConfig[];
  agentRuns: AgentRunRecord[];
  onUpdateAgent: (
    id: AgentId,
    patch: Partial<
      Pick<
        AgentConfig,
        | 'enabled'
        | 'thinkingLevel'
        | 'enableSearchGrounding'
        | 'enableMemoryTools'
        | 'enableTaskTools'
        | 'voiceName'
      >
    >
  ) => Promise<void>;
  onLaunchAgent: (id: AgentId) => void;
}

export function AgentsView({
  agents,
  agentRuns,
  onUpdateAgent,
  onLaunchAgent,
}: AgentsViewProps) {
  return (
    <section
      aria-label="Modular AI Agents"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-8">
        <div>
          <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
            Modular AI Agents
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Configure specialized Gemini 4 Hydrogen agents, reasoning depth, and tool permissions. Auto-Router delegates requests across enabled agents.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {agents.map((agent) => (
            <article
              key={agent.id}
              className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-col justify-between gap-5"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                      {agent.name}
                    </h2>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                      {agent.role} · {agent.model} · {agent.runCount} runs
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAgent(agent.id, { enabled: !agent.enabled })
                    }
                    aria-pressed={agent.enabled}
                    className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      agent.enabled
                        ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {agent.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>

                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {agent.description}
                </p>
              </div>

              <div className="space-y-4 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`thinking-${agent.id}`}
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Reasoning Depth
                    </label>
                    <select
                      id={`thinking-${agent.id}`}
                      value={agent.thinkingLevel}
                      onChange={(e) =>
                        onUpdateAgent(agent.id, {
                          thinkingLevel: e.target.value as AgentConfig['thinkingLevel'],
                        })
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs font-medium text-slate-900 dark:text-slate-100"
                    >
                      <option value="LOW">Low (Fastest)</option>
                      <option value="MEDIUM">Medium (Balanced)</option>
                      <option value="HIGH">High (Deep)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`voice-${agent.id}`}
                      className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
                    >
                      Assigned Voice
                    </label>
                    <select
                      id={`voice-${agent.id}`}
                      value={agent.voiceName}
                      onChange={(e) =>
                        onUpdateAgent(agent.id, {
                          voiceName: e.target.value as AgentConfig['voiceName'],
                        })
                      }
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs font-medium text-slate-900 dark:text-slate-100"
                    >
                      <option value="Charon">Charon</option>
                      <option value="Kore">Kore</option>
                      <option value="Zephyr">Zephyr</option>
                      <option value="Fenrir">Fenrir</option>
                      <option value="Puck">Puck</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAgent(agent.id, {
                        enableSearchGrounding: !agent.enableSearchGrounding,
                      })
                    }
                    aria-pressed={agent.enableSearchGrounding}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                      agent.enableSearchGrounding
                        ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Web Search: {agent.enableSearchGrounding ? 'On' : 'Off'}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAgent(agent.id, {
                        enableMemoryTools: !agent.enableMemoryTools,
                      })
                    }
                    aria-pressed={agent.enableMemoryTools}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                      agent.enableMemoryTools
                        ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Memory Tools: {agent.enableMemoryTools ? 'On' : 'Off'}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAgent(agent.id, {
                        enableTaskTools: !agent.enableTaskTools,
                      })
                    }
                    aria-pressed={agent.enableTaskTools}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                      agent.enableTaskTools
                        ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Task Tools: {agent.enableTaskTools ? 'On' : 'Off'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onLaunchAgent(agent.id)}
                  className="w-full min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <span>Use {agent.name} in Command</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </article>
          ))}
        </div>

        {/* Recent Real Agent Executions */}
        <div className="space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Recent Agent Runs
          </h2>
          {agentRuns.length === 0 ? (
            <div className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-sm text-slate-500 dark:text-slate-400">
              No agent executions recorded yet in this workspace. Run a command to see routing and execution metrics here.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4 font-medium">Agent</th>
                    <th className="py-3 px-4 font-medium">Routing Reason</th>
                    <th className="py-3 px-4 font-medium">Delegated</th>
                    <th className="py-3 px-4 font-medium">Tools Executed</th>
                    <th className="py-3 px-4 font-medium">Model</th>
                    <th className="py-3 px-4 font-medium text-right">Duration</th>
                    <th className="py-3 px-4 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {agentRuns.slice(0, 12).map((run) => (
                    <tr
                      key={run.id}
                      className="text-slate-700 dark:text-slate-300"
                    >
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        {run.agentName}
                      </td>
                      <td className="py-3 px-4">{run.routingReason}</td>
                      <td className="py-3 px-4 font-mono whitespace-nowrap">
                        {run.delegatedAgents && run.delegatedAgents.length > 0
                          ? run.delegatedAgents.join(', ')
                          : 'None'}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {run.toolsUsed.length > 0
                          ? run.toolsUsed.join(', ')
                          : 'Direct response'}
                      </td>
                      <td className="py-3 px-4 font-mono whitespace-nowrap">
                        {run.modelUsed ?? 'gemini-4-hydrogen'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        {run.durationMs} ms
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-500 dark:text-slate-400">
                        {new Date(run.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
