import { ArrowUp, Mic, Paperclip, Radio, Square, X } from 'lucide-react';
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useAttachmentUpload } from '../hooks/useAttachmentUpload';
import type { VoiceStatus } from '../hooks/useVoiceEngine';
import { formatFileSize } from '../shared/jarvisLogic';
import type { FileAttachment } from '../shared/types';
import {
  canRenderImageThumbnail,
  formatRemainingFileLifetime,
} from '../shared/uploadUtils';
import type { AuthFetchFn } from '../utils/chunkedUploader';
import { UploadProgressCard } from './UploadProgressCard';

export interface ChatComposerHandle {
  getText: () => string;
  setText: (next: string) => void;
  appendText: (chunk: string) => void;
  clear: () => void;
  focus: () => void;
}

interface ChatComposerProps {
  initialDraft?: string | null;
  onConsumeInitialDraft?: () => void;
  fileAttachment: FileAttachment | null;
  isSending: boolean;
  voiceStatus: VoiceStatus;
  authFetch: AuthFetchFn;
  onAttachFile: (file: FileAttachment | null) => void;
  onAttachmentError: (msg: string) => void;
  onInputClearedByUser?: () => void;
  onSubmitPrompt: (text: string) => void;
  onStartDictation: () => void;
  onStartAudioCapture: () => void;
  onStopSpeaking: () => void;
  onStopListening: () => void;
  onStopVoiceSession: () => void;
}

const ChatComposerInner = forwardRef<ChatComposerHandle, ChatComposerProps>(
  function ChatComposerInner(
    {
      initialDraft = null,
      onConsumeInitialDraft,
      fileAttachment,
      isSending,
      voiceStatus,
      authFetch,
      onAttachFile,
      onAttachmentError,
      onInputClearedByUser,
      onSubmitPrompt,
      onStartDictation,
      onStartAudioCapture,
      onStopSpeaking,
      onStopListening,
      onStopVoiceSession,
    },
    ref
  ) {
    const [draftText, setDraftText] = useState(() => initialDraft ?? '');
    const [isDragOver, setIsDragOver] = useState(false);
    const draftRef = useRef(draftText);
    draftRef.current = draftText;

    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
      if (initialDraft !== null && initialDraft !== undefined) {
        draftRef.current = initialDraft;
        setDraftText(initialDraft);
        onConsumeInitialDraft?.();
      }
    }, [initialDraft, onConsumeInitialDraft]);

    useImperativeHandle(
      ref,
      () => ({
        getText: () => draftRef.current,
        setText: (next: string) => {
          draftRef.current = next;
          setDraftText(next);
        },
        appendText: (chunk: string) => {
          const prev = draftRef.current;
          const next = prev ? `${prev} ${chunk}` : chunk;
          draftRef.current = next;
          setDraftText(next);
        },
        clear: () => {
          draftRef.current = '';
          setDraftText('');
        },
        focus: () => {
          textareaRef.current?.focus();
        },
      }),
      []
    );

    // Quick "/" keyboard focus shortcut for Samsung DeX / desktop keyboards
    useEffect(() => {
      const handleGlobalKey = (e: KeyboardEvent) => {
        if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        textareaRef.current?.focus();
      };
      window.addEventListener('keydown', handleGlobalKey);
      return () => window.removeEventListener('keydown', handleGlobalKey);
    }, []);

    const {
      uploadProgress,
      isUploading,
      selectFile,
      resumeUpload,
      cancelUpload,
    } = useAttachmentUpload({
      authFetch,
      onSuccess: (att) => {
        onAttachFile(att);
      },
      onError: (msg) => {
        onAttachmentError(msg);
      },
    });

    const readSelectedFile = (file: File) => {
      if (!isUploading) {
        onAttachFile(null);
      }
      selectFile(file);
    };

    const submitCurrentDraft = () => {
      const current = draftRef.current;
      onSubmitPrompt(current);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitCurrentDraft();
      }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            readSelectedFile(file);
            return;
          }
        }
      }
    };

    const showThumbnail = canRenderImageThumbnail(fileAttachment);

    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          const droppedFile = e.dataTransfer?.files?.[0];
          if (droppedFile) {
            readSelectedFile(droppedFile);
          }
        }}
        className={`shrink-0 px-3 md:px-6 py-3 border-t transition-colors ${
          isDragOver
            ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E131D]'
        }`}
      >
        <div className="max-w-3xl mx-auto space-y-2">
          {uploadProgress && (
            <UploadProgressCard
              progress={uploadProgress}
              onCancel={cancelUpload}
              onResume={resumeUpload}
            />
          )}

          {fileAttachment && (
            <div
              data-testid="attachment-preview-bar"
              className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#121822] text-xs"
            >
              <div className="min-w-0 flex items-center gap-2 flex-1">
                {showThumbnail && fileAttachment.thumbnailUrl ? (
                  <img
                    src={fileAttachment.thumbnailUrl}
                    alt={`Preview of ${fileAttachment.name}`}
                    className="w-8 h-8 rounded-md object-cover border border-slate-300 dark:border-slate-700 shrink-0"
                  />
                ) : (
                  <span className="px-1.5 py-0.5 rounded bg-blue-600/15 text-blue-700 dark:text-blue-300 font-mono text-[10px] font-semibold uppercase shrink-0">
                    {fileAttachment.kind}
                  </span>
                )}
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                  {fileAttachment.name}
                </span>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                  ({formatFileSize(fileAttachment.sizeBytes)})
                </span>
                <span className="hidden md:inline text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  ·{' '}
                  {fileAttachment.expiresAt
                    ? formatRemainingFileLifetime(fileAttachment.expiresAt)
                    : 'Not saved to memory unless you say “remember this”'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onAttachFile(null)}
                aria-label={`Remove attachment ${fileAttachment.name}`}
                className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 hover:border-red-400/50 inline-flex items-center gap-1 font-medium shrink-0 transition-colors"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Remove</span>
              </button>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitCurrentDraft();
            }}
            className="flex items-end gap-2"
          >
            <input
              ref={fileInputRef}
              data-testid="attachment-file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf,.pdf,.txt,.md,.markdown,.csv,.log,.json,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.java,.kt,.kts,.c,.cpp,.cc,.h,.hpp,.cs,.go,.rs,.rb,.php,.swift,.sql,.sh,.bash,.html,.htm,.css,.scss,.xml,.yaml,.yml,.toml,.ini,.cfg,.env,.tex,.rtf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) readSelectedFile(file);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isSending || isUploading}
              aria-label="Attach file, PDF, code, or image"
              title="Attach PDF (up to 150 MB), image (up to 50 MB), or text/code file (up to 10 MB)"
              className="min-h-[48px] min-w-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#121822] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center transition-colors shrink-0 disabled:opacity-50"
            >
              <Paperclip className="w-5 h-5" aria-hidden="true" />
            </button>

            <div className="flex-1 min-w-0">
              <label htmlFor="jarvis-command-input" className="sr-only">
                Command or message for Project Jarvis
              </label>
              <textarea
                ref={textareaRef}
                id="jarvis-command-input"
                rows={1}
                value={draftText}
                onChange={(e) => {
                  const val = e.target.value;
                  draftRef.current = val;
                  setDraftText(val);
                  if (!val.trim()) {
                    onInputClearedByUser?.();
                  }
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder="Ask Jarvis..."
                className="w-full min-h-[48px] max-h-36 px-3.5 py-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#121822] text-[15px] leading-snug text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 resize-y focus-visible:outline-2 focus-visible:outline-blue-500"
              />
            </div>

            {voiceStatus === 'speaking' && (
              <button
                type="button"
                onClick={onStopSpeaking}
                aria-label="Interrupt and stop speaking"
                title="Stop Jarvis speaking"
                className="min-h-[48px] px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
              >
                <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                <span className="hidden sm:inline">Stop Speaking</span>
              </button>
            )}

            {voiceStatus === 'recording' ? (
              <button
                type="button"
                onClick={onStopListening}
                aria-label="Finish and transcribe recording"
                title="Finish recording and transcribe with Gemini"
                className="min-h-[48px] min-w-[48px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors shrink-0"
              >
                <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                <span className="hidden sm:inline">Done</span>
              </button>
            ) : voiceStatus === 'listening' ? (
              <button
                type="button"
                onClick={onStopVoiceSession}
                aria-label="Stop voice input"
                title="Stop voice session"
                className="min-h-[48px] min-w-[48px] px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white inline-flex items-center justify-center gap-1.5 text-xs font-medium transition-colors shrink-0"
              >
                <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                <span className="hidden sm:inline">Stop</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onStartDictation}
                  disabled={isSending || voiceStatus === 'transcribing'}
                  aria-label="Start live voice dictation"
                  title="Live voice dictation (Hindi & English)"
                  className="min-h-[48px] min-w-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#121822] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center transition-colors shrink-0 disabled:opacity-50"
                >
                  <Mic className="w-5 h-5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onStartAudioCapture}
                  disabled={isSending || voiceStatus === 'transcribing'}
                  aria-label="Record audio clip for Gemini transcription"
                  title="Record clip with Gemini transcription"
                  className="hidden sm:inline-flex min-h-[48px] min-w-[48px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#121822] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 items-center justify-center transition-colors shrink-0 disabled:opacity-50"
                >
                  <Radio className="w-5 h-5" aria-hidden="true" />
                </button>
              </>
            )}

            <button
              type="submit"
              disabled={isSending || isUploading || (!draftText.trim() && !fileAttachment)}
              aria-label="Send command"
              className="min-h-[48px] min-w-[48px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white font-medium text-sm inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
            >
              <ArrowUp className="w-5 h-5" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </div>
      </div>
    );
  }
);

export const ChatComposer = memo(ChatComposerInner);
