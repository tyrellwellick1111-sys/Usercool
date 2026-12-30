import {
  Headphones,
  Moon,
  Play,
  SlidersHorizontal,
  Square,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import type { MicPermissionState, VoiceStatus } from '../hooks/useVoiceEngine';
import type { VoiceLanguage, VoiceSettings, VoiceStyle } from '../shared/types';
import {
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  getVoiceStyleDefaults,
  normalizeVoiceStyle,
  resolveVoiceDisplayStatus,
  VOICE_SILENCE_WAIT_DEFAULT_SEC,
  VOICE_SILENCE_WAIT_MAX_SEC,
  VOICE_SILENCE_WAIT_MIN_SEC,
} from '../shared/voiceUtils';
import { formatElapsedListeningTime } from '../shared/conversationUtils';

interface VoiceOrbBarProps {
  status: VoiceStatus;
  listeningElapsedSec?: number;
  isSending?: boolean;
  voiceError?: string | null;
  micPermission?: MicPermissionState;
  ttsFallbackActive?: boolean;
  audioLevel: number;
  voiceSettings: VoiceSettings;
  isDark: boolean;
  onToggleTheme: () => void;
  onUpdateVoiceSettings: (patch: Partial<VoiceSettings>) => void;
  onPreviewVoice?: () => void;
  onStopSpeaking: () => void;
  onStopVoiceSession?: () => void;
}

const BAR_FACTORS = [0.45, 0.78, 1.0, 0.65, 0.9, 0.52, 0.72];

export function VoiceOrbBar({
  status,
  listeningElapsedSec = 0,
  isSending = false,
  voiceError = null,
  micPermission = 'unknown',
  ttsFallbackActive = false,
  audioLevel,
  voiceSettings,
  isDark,
  onToggleTheme,
  onUpdateVoiceSettings,
  onPreviewVoice,
  onStopSpeaking,
  onStopVoiceSession,
}: VoiceOrbBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);

  const activeStyle = normalizeVoiceStyle(voiceSettings.voiceStyle);
  const activePitch = clampSpeechPitch(
    voiceSettings.speechPitch,
    activeStyle === 'tyler' ? 0.7 : 1.0
  );
  const activeRate = clampSpeechRate(
    voiceSettings.speechRate,
    activeStyle === 'tyler' ? 0.9 : 1.0
  );

  const displayStatus = resolveVoiceDisplayStatus({
    voiceStatus: status,
    voiceError,
    isSending,
  });

  const statusTextColor =
    displayStatus === 'Listening'
      ? 'text-amber-700 dark:text-amber-300'
      : displayStatus === 'Sending...'
        ? 'text-indigo-700 dark:text-indigo-300'
        : displayStatus === 'Thinking'
          ? 'text-blue-700 dark:text-blue-300'
          : displayStatus === 'Speaking'
            ? 'text-emerald-700 dark:text-emerald-300'
            : displayStatus === 'Error'
              ? 'text-red-700 dark:text-red-300'
              : 'text-slate-700 dark:text-slate-300';

  const activeLanguage: VoiceLanguage = voiceSettings.recognitionLang ?? 'bilingual';
  const voiceSessionActive =
    displayStatus === 'Listening' ||
    displayStatus === 'Sending...' ||
    displayStatus === 'Speaking' ||
    voiceSettings.handsFreeMode;

  return (
    <div className="border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/80 dark:bg-[#0D121B]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 md:px-4 py-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="flex items-center gap-1 h-6 px-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shrink-0"
            aria-hidden="true"
          >
            {BAR_FACTORS.map((factor, idx) => {
              const activeAmplitude =
                displayStatus === 'Listening'
                  ? Math.max(0.25, Math.min(1, audioLevel * factor * 1.45 || 0.35 + (idx % 3) * 0.18))
                  : displayStatus === 'Sending...'
                    ? 0.4 + (idx % 2) * 0.25
                    : displayStatus === 'Speaking'
                      ? 0.45 + (idx % 3) * 0.22
                      : displayStatus === 'Thinking'
                        ? 0.32 + (idx % 2) * 0.22
                        : 0.2;

              return (
                <span
                  key={idx}
                  className={`w-0.5 rounded-full transition-transform duration-150 ${
                    displayStatus === 'Listening'
                      ? 'bg-amber-500'
                      : displayStatus === 'Sending...'
                        ? 'bg-indigo-500'
                        : displayStatus === 'Speaking'
                          ? 'bg-emerald-500'
                          : displayStatus === 'Thinking'
                            ? 'bg-blue-500'
                            : displayStatus === 'Error'
                              ? 'bg-red-500'
                              : 'bg-slate-400 dark:bg-slate-600'
                  }`}
                  style={{
                    height: '16px',
                    transform: `scaleY(${activeAmplitude})`,
                  }}
                />
              );
            })}
          </div>

          <span
            data-testid="voice-status-label"
            aria-live="polite"
            className={`text-xs font-semibold whitespace-nowrap truncate inline-flex items-center gap-1.5 ${statusTextColor}`}
          >
            {displayStatus === 'Listening' && (
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0"
              />
            )}
            <span>
              {displayStatus}
              {displayStatus === 'Listening' && listeningElapsedSec > 0
                ? ` · ${formatElapsedListeningTime(listeningElapsedSec)}`
                : ''}
              {displayStatus === 'Speaking' && ttsFallbackActive ? ' (Browser)' : ''}
              {activeStyle === 'tyler'
                ? ' · Tyler'
                : activeStyle === 'professional'
                  ? ' · Pro'
                  : ''}
            </span>
          </span>

          {micPermission === 'denied' && displayStatus !== 'Error' && (
            <span className="hidden md:inline text-[11px] font-mono text-red-600 dark:text-red-400 whitespace-nowrap">
              · Mic blocked
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 md:gap-2 min-w-0 max-w-full">
          <label className="sr-only" htmlFor="voice-lang-select">
            Voice Language
          </label>
          <select
            id="voice-lang-select"
            aria-label="Voice language"
            value={activeLanguage}
            onChange={(e) =>
              onUpdateVoiceSettings({
                recognitionLang: e.target.value as VoiceLanguage,
              })
            }
            className="min-h-[36px] px-2 md:px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-xs font-medium text-slate-700 dark:text-slate-200 focus-visible:outline-2 focus-visible:outline-blue-500"
          >
            <option value="bilingual">EN + हिन्दी</option>
            <option value="en-IN">English (IN)</option>
            <option value="en-US">English (US)</option>
            <option value="hi-IN">हिन्दी (HI)</option>
          </select>

          <button
            type="button"
            onClick={() =>
              onUpdateVoiceSettings({ ttsEnabled: !voiceSettings.ttsEnabled })
            }
            aria-pressed={voiceSettings.ttsEnabled}
            aria-label={voiceSettings.ttsEnabled ? 'Speaker ON' : 'Speaker OFF'}
            className={`min-h-[36px] px-2.5 md:px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              voiceSettings.ttsEnabled
                ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {voiceSettings.ttsEnabled ? (
              <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{voiceSettings.ttsEnabled ? 'Speaker ON' : 'Speaker OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !voiceSettings.handsFreeMode;
              onUpdateVoiceSettings({
                handsFreeMode: next,
                ...(next ? { autoSendVoice: true } : {}),
              });
            }}
            aria-pressed={voiceSettings.handsFreeMode}
            aria-label={voiceSettings.handsFreeMode ? 'Hands-Free ON' : 'Hands-Free OFF'}
            className={`min-h-[36px] px-2.5 md:px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
              voiceSettings.handsFreeMode
                ? 'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Headphones className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{voiceSettings.handsFreeMode ? 'Hands-Free ON' : 'Hands-Free OFF'}</span>
          </button>

          <button
            type="button"
            onClick={onStopSpeaking}
            disabled={displayStatus !== 'Speaking'}
            aria-label="Stop speaking"
            className={`min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              displayStatus === 'Speaking'
                ? 'border-red-600 bg-red-600 hover:bg-red-700 text-white'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-400 dark:text-slate-500 cursor-not-allowed'
            }`}
          >
            <Square className="w-3 h-3 fill-current shrink-0" aria-hidden="true" />
            <span>Stop Speaking</span>
          </button>

          {onStopVoiceSession && (
            <button
              type="button"
              onClick={onStopVoiceSession}
              disabled={!voiceSessionActive}
              aria-label="Stop voice session"
              className={`min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                voiceSessionActive
                  ? 'border-red-600/80 bg-red-600/10 hover:bg-red-600 hover:text-white text-red-700 dark:text-red-300'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-400 dark:text-slate-500 cursor-not-allowed'
              }`}
            >
              <Square className="w-3 h-3 fill-current shrink-0" aria-hidden="true" />
              <span>Stop Voice</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen}
            aria-label="Toggle voice options"
            className={`min-h-[36px] min-w-[36px] px-2 py-1.5 rounded-lg border inline-flex items-center justify-center transition-colors shrink-0 ${
              settingsOpen
                ? 'border-blue-600/40 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-h-[36px] min-w-[36px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white inline-flex items-center justify-center transition-colors shrink-0"
          >
            {isDark ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {settingsOpen && (
        <div className="px-3 md:px-4 py-3 border-t border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#111722] flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2">
            <label
              htmlFor="voice-style-select"
              className="font-medium text-slate-600 dark:text-slate-400"
            >
              Voice style
            </label>
            <select
              id="voice-style-select"
              aria-label="Voice style"
              value={activeStyle}
              onChange={(e) => {
                const nextStyle = e.target.value as VoiceStyle;
                const preset = getVoiceStyleDefaults(nextStyle);
                onUpdateVoiceSettings({
                  voiceStyle: preset.voiceStyle,
                  speechPitch: preset.speechPitch,
                  speechRate: preset.speechRate,
                  voiceName: preset.geminiVoiceName,
                });
              }}
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D121B] text-slate-800 dark:text-slate-200"
            >
              <option value="friendly">Friendly (Default)</option>
              <option value="professional">Professional</option>
              <option value="tyler">Tyler</option>
              <option value="default">Standard</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="tts-engine-select"
              className="font-medium text-slate-600 dark:text-slate-400"
            >
              Speech Engine
            </label>
            <select
              id="tts-engine-select"
              value={voiceSettings.ttsEngine}
              onChange={(e) =>
                onUpdateVoiceSettings({
                  ttsEngine: e.target.value as VoiceSettings['ttsEngine'],
                })
              }
              className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D121B] text-slate-800 dark:text-slate-200"
            >
              <option value="browser">Browser Web Speech (Free, No Key)</option>
              <option value="gemini">Gemini Neural TTS (Server)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="voice-pitch-slider"
              className="font-medium text-slate-600 dark:text-slate-400 font-mono tabular-nums"
            >
              Pitch {activePitch.toFixed(2)}
            </label>
            <input
              id="voice-pitch-slider"
              type="range"
              min="0.5"
              max="1.5"
              step="0.05"
              value={activePitch}
              onChange={(e) =>
                onUpdateVoiceSettings({
                  speechPitch: clampSpeechPitch(Number(e.target.value), activePitch),
                })
              }
              className="w-24 accent-blue-600 cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="speech-rate-slider"
              className="font-medium text-slate-600 dark:text-slate-400 font-mono tabular-nums"
            >
              Rate {activeRate.toFixed(2)}x
            </label>
            <input
              id="speech-rate-slider"
              type="range"
              min="0.7"
              max="1.5"
              step="0.05"
              value={activeRate}
              onChange={(e) =>
                onUpdateVoiceSettings({
                  speechRate: clampSpeechRate(Number(e.target.value), activeRate),
                })
              }
              className="w-24 accent-blue-600 cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="voice-silence-wait-slider"
              className="font-medium text-slate-600 dark:text-slate-400 font-mono tabular-nums"
            >
              Wait{' '}
              {clampVoiceSilenceWaitSec(
                voiceSettings.silenceWaitSec,
                VOICE_SILENCE_WAIT_DEFAULT_SEC
              )}
              s
            </label>
            <input
              id="voice-silence-wait-slider"
              aria-label="Mic silence wait time in seconds"
              type="range"
              min={VOICE_SILENCE_WAIT_MIN_SEC}
              max={VOICE_SILENCE_WAIT_MAX_SEC}
              step="1"
              value={clampVoiceSilenceWaitSec(
                voiceSettings.silenceWaitSec,
                VOICE_SILENCE_WAIT_DEFAULT_SEC
              )}
              onChange={(e) =>
                onUpdateVoiceSettings({
                  silenceWaitSec: clampVoiceSilenceWaitSec(
                    Number(e.target.value),
                    VOICE_SILENCE_WAIT_DEFAULT_SEC
                  ),
                })
              }
              className="w-24 accent-blue-600 cursor-pointer"
            />
          </div>

          {onPreviewVoice && (
            <button
              type="button"
              onClick={onPreviewVoice}
              aria-label="Preview voice style"
              className="min-h-[34px] px-2.5 py-1 rounded-lg border border-blue-600/40 bg-blue-600/10 hover:bg-blue-600/20 text-blue-700 dark:text-blue-300 font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Play className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>Preview</span>
            </button>
          )}

          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={voiceSettings.autoSendVoice}
              onChange={(e) =>
                onUpdateVoiceSettings({ autoSendVoice: e.target.checked })
              }
              className="w-4 h-4 rounded border-slate-400 text-blue-600"
            />
            <span>Auto-send after voice</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={voiceSettings.handsFreeMode}
              onChange={(e) =>
                onUpdateVoiceSettings({
                  handsFreeMode: e.target.checked,
                  ...(e.target.checked ? { autoSendVoice: true } : {}),
                })
              }
              className="w-4 h-4 rounded border-slate-400 text-blue-600"
            />
            <span>Hands-free conversation mode</span>
          </label>
        </div>
      )}
    </div>
  );
}
