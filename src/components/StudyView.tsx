import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  GraduationCap,
  Layers,
  Paperclip,
  RotateCcw,
  Save,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useAttachmentUpload } from '../hooks/useAttachmentUpload';
import {
  formatFileSize,
} from '../shared/jarvisLogic';
import {
  formatRemainingFileLifetime,
  stripHeavyAttachmentState,
} from '../shared/uploadUtils';
import {
  buildStudyMemoryPayload,
  formatStudyPackAsMarkdown,
  scoreStudyQuizAttempt,
} from '../shared/studyUtils';
import {
  EXAM_COURSES,
  EXAM_MATERIAL_TYPES,
  EXAM_YEARS,
} from '../shared/examPrepUtils';
import type {
  ExamCourse,
  ExamMaterialType,
  FileAttachment,
  LibraryDocKind,
  MemoryCategory,
  MemoryTier,
  SensitiveDataMatch,
  StudyPack,
} from '../shared/types';
import { releaseLocalAttachment } from '../utils/attachmentStore';
import {
  type AuthFetchFn,
  deleteRemoteGeminiFile,
} from '../utils/chunkedUploader';
import type { AddLibraryDocResponse } from './LibraryView';
import { UploadProgressCard } from './UploadProgressCard';

export interface GenerateStudyPackApiResponse {
  ok: boolean;
  studyPack?: StudyPack;
  fallbackUsed?: boolean;
  warning?: boolean;
  sensitiveMatches?: SensitiveDataMatch[];
  error?: string;
  remoteFileDeleteWarning?: string;
}

interface StudyViewProps {
  studyPack: StudyPack | null;
  privateMode?: boolean;
  authFetch: AuthFetchFn;
  onGenerateStudyPack: (payload: {
    topic: string;
    fileAttachment: FileAttachment | null;
    allowSensitive?: boolean;
  }) => Promise<GenerateStudyPackApiResponse>;
  onSetStudyPack: (pack: StudyPack | null) => void;
  onSaveToLibrary: (payload: {
    kind: LibraryDocKind;
    title: string;
    textContent: string;
    tags: string[];
    examCourse?: ExamCourse;
    examYear?: string;
    examSubject?: string;
    examMaterialType?: ExamMaterialType;
  }) => Promise<AddLibraryDocResponse>;
  onOpenExamPrep?: () => void;
  onSaveToNotes: (payload: {
    title: string;
    content: string;
    tags: string[];
  }) => Promise<boolean>;
  onSaveToMemory: (payload: {
    title: string;
    content: string;
    tier: MemoryTier;
    category: MemoryCategory;
    importance: 1 | 2 | 3 | 4 | 5;
    pinned: boolean;
    tags: string[];
  }) => Promise<boolean>;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

export function StudyView({
  studyPack,
  privateMode = false,
  authFetch,
  onGenerateStudyPack,
  onSetStudyPack,
  onSaveToLibrary,
  onOpenExamPrep,
  onSaveToNotes,
  onSaveToMemory,
}: StudyViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [topic, setTopic] = useState('');
  const [attachedFile, setAttachedFile] = useState<FileAttachment | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [pendingSensitive, setPendingSensitive] = useState<{
    topic: string;
    fileAttachment: FileAttachment | null;
    matches: SensitiveDataMatch[];
  } | null>(null);

  const [studySection, setStudySection] = useState<'quiz' | 'flashcards'>('quiz');
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);
  const [showAllCards, setShowAllCards] = useState(false);
  const [cardOrder, setCardOrder] = useState<number[]>([]);
  const [examCourse, setExamCourse] = useState<ExamCourse | ''>('');
  const [examYear, setExamYear] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examMaterialType, setExamMaterialType] = useState<ExamMaterialType | ''>('notes');

  const orderedFlashcards = useMemo(() => {
    if (!studyPack) return [];
    if (cardOrder.length !== studyPack.flashcards.length) {
      return studyPack.flashcards;
    }
    return cardOrder
      .map((idx) => studyPack.flashcards[idx])
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
  }, [cardOrder, studyPack]);

  const activeCard = orderedFlashcards[cardIndex] ?? orderedFlashcards[0] ?? null;

  const quizScore = useMemo(() => {
    if (!studyPack) {
      return { answeredCount: 0, correctCount: 0, totalCount: 0 };
    }
    return scoreStudyQuizAttempt(studyPack.quiz, quizAnswers);
  }, [quizAnswers, studyPack]);

  const {
    uploadProgress,
    isUploading,
    selectFile,
    resumeUpload,
    cancelUpload,
  } = useAttachmentUpload({
    authFetch,
    onSuccess: (att) => {
      setError(null);
      setAttachedFile(stripHeavyAttachmentState(att));
    },
    onError: (msg) => {
      setError(msg);
    },
  });

  const cleanupRemoteStudyFile = (att: FileAttachment | null | undefined) => {
    if (!att || (!att.fileUri && !att.geminiFileName)) return;
    void deleteRemoteGeminiFile(authFetch, {
      geminiFileName: att.geminiFileName,
      fileUri: att.fileUri,
      name: att.name,
    }).then((del) => {
      if (del.warning) setError(del.warning);
    });
  };

  const handleFileSelected = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!isUploading && attachedFile) {
      const prev = attachedFile;
      if (prev.uploadId) releaseLocalAttachment(prev.uploadId);
      setAttachedFile(null);
      cleanupRemoteStudyFile(prev);
    }
    selectFile(file);
  };

  const runGeneration = async (payload: {
    topic: string;
    fileAttachment: FileAttachment | null;
    allowSensitive?: boolean;
  }) => {
    setGenerating(true);
    setError(null);
    setSaveNotice(null);
    const res = await onGenerateStudyPack(payload);
    setGenerating(false);

    if (res.warning && res.sensitiveMatches) {
      setPendingSensitive({
        topic: payload.topic,
        fileAttachment: payload.fileAttachment,
        matches: res.sensitiveMatches,
      });
      return;
    }

    if (!res.ok || !res.studyPack) {
      setError(res.error || 'Could not generate study pack. Please try again.');
      return;
    }

    setPendingSensitive(null);
    if (payload.fileAttachment?.fileUri || payload.fileAttachment?.geminiFileName) {
      // Server already deleted the remote Gemini file once the study pack was built
      if (payload.fileAttachment.uploadId) {
        releaseLocalAttachment(payload.fileAttachment.uploadId);
      }
      setAttachedFile((prev) =>
        prev?.fileUri === payload.fileAttachment?.fileUri &&
        prev?.geminiFileName === payload.fileAttachment?.geminiFileName
          ? null
          : prev
      );
    }
    if (res.remoteFileDeleteWarning) {
      setError(res.remoteFileDeleteWarning);
    }
    onSetStudyPack(res.studyPack);
    setQuizAnswers({});
    setCardIndex(0);
    setCardFlipped(false);
    setShowAllCards(false);
    setCardOrder(res.studyPack.flashcards.map((_, idx) => idx));
    setStudySection('quiz');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (generating) return;
    if (!topic.trim() && !attachedFile) {
      setError('Enter a study topic or attach a PDF/text file first.');
      return;
    }
    await runGeneration({
      topic: topic.trim(),
      fileAttachment: attachedFile,
    });
  };

  const handleShuffleFlashcards = () => {
    if (!studyPack || studyPack.flashcards.length <= 1) return;
    const indices = studyPack.flashcards.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    setCardOrder(indices);
    setCardIndex(0);
    setCardFlipped(false);
  };

  const handleSavePackToLibrary = async () => {
    if (!studyPack || privateMode || savingTarget) return;
    setSavingTarget('library');
    setError(null);
    const res = await onSaveToLibrary({
      kind: 'note',
      title: `Study: ${studyPack.title}`.slice(0, 120),
      textContent: formatStudyPackAsMarkdown(studyPack),
      tags: ['study', 'quiz', 'flashcards'],
      ...(examCourse ? { examCourse } : {}),
      ...(examYear ? { examYear } : {}),
      ...(examSubject.trim() ? { examSubject: examSubject.trim() } : {}),
      ...(examMaterialType ? { examMaterialType } : {}),
    });
    setSavingTarget(null);
    if (res.ok) {
      setSaveNotice(`Saved "${studyPack.title}" to your Personal Library.`);
    } else {
      setError(res.error || 'Could not save Study Pack to Library.');
    }
  };

  const handleSavePackToNotes = async () => {
    if (!studyPack || privateMode || savingTarget) return;
    setSavingTarget('notes');
    setError(null);
    const ok = await onSaveToNotes({
      title: `Study: ${studyPack.title}`.slice(0, 120),
      content: formatStudyPackAsMarkdown(studyPack),
      tags: ['study', 'quiz'],
    });
    setSavingTarget(null);
    if (ok) {
      setSaveNotice(`Saved "${studyPack.title}" to Tasks & Notes.`);
    } else {
      setError('Could not save Study Pack to Notes.');
    }
  };

  const handleSaveTakeawaysToMemory = async () => {
    if (!studyPack || privateMode || savingTarget) return;
    setSavingTarget('memory');
    setError(null);
    const ok = await onSaveToMemory(buildStudyMemoryPayload(studyPack));
    setSavingTarget(null);
    if (ok) {
      setSaveNotice(`Saved key takeaways for "${studyPack.title}" to Memory Vault.`);
    } else {
      setError('Could not save takeaways to Memory Vault.');
    }
  };

  const handleDownloadMarkdown = () => {
    if (!studyPack) return;
    const md = formatStudyPackAsMarkdown(studyPack);
    const slug = studyPack.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    const filename = `jarvis-study-${slug || 'pack'}.md`;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setSaveNotice(`Downloaded ${filename} to your device.`);
  };

  return (
    <section
      aria-label="Study Mode"
      data-testid="study-view"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <GraduationCap className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>Study Mode</span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Turn any topic or attached file into a short summary, 10 quiz questions, and flashcards. Nothing is saved unless you ask.
            </p>
          </div>
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          data-testid="study-generator-form"
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
        >
          <div className="flex flex-col md:flex-row gap-3">
            <label className="flex-1 block">
              <span className="sr-only">Study topic or question</span>
              <input
                type="text"
                data-testid="study-topic-input"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={280}
                placeholder="Enter a topic (e.g. Newton's Laws, REST vs GraphQL, Photosynthesis)..."
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </label>

            <input
              ref={fileInputRef}
              type="file"
              data-testid="study-file-input"
              accept=".pdf,.txt,.md,.markdown,.csv,.log,.json,.ts,.tsx,.js,.py,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                handleFileSelected(file);
              }}
            />

            <button
              type="button"
              disabled={generating || isUploading}
              onClick={() => fileInputRef.current?.click()}
              title="Attach PDF (up to 150 MB), image (up to 50 MB), or text/code file (up to 10 MB)"
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] hover:border-blue-500/60 disabled:opacity-45 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Paperclip className="w-4 h-4" aria-hidden="true" />
              <span>Attach File</span>
            </button>

            <button
              type="submit"
              disabled={generating || isUploading || (!topic.trim() && !attachedFile)}
              data-testid="study-generate-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              <span>{generating ? 'Creating Study Pack...' : 'Generate Study Pack'}</span>
            </button>
          </div>

          {uploadProgress && (
            <UploadProgressCard
              progress={uploadProgress}
              onCancel={cancelUpload}
              onResume={resumeUpload}
            />
          )}

          {attachedFile && (
            <div
              data-testid="study-attached-file-chip"
              className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl border border-blue-500/40 bg-blue-500/10 text-xs text-blue-800 dark:text-blue-200"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="font-medium truncate max-w-[260px]">
                {attachedFile.name}
              </span>
              <span className="font-mono text-[11px] opacity-80">
                {formatFileSize(attachedFile.sizeBytes)}
              </span>
              {attachedFile.expiresAt && (
                <span className="text-[11px] opacity-80">
                  · {formatRemainingFileLifetime(attachedFile.expiresAt)}
                </span>
              )}
              <button
                type="button"
                aria-label="Remove attached study file"
                onClick={() => {
                  const prev = attachedFile;
                  setAttachedFile(null);
                  if (prev?.uploadId) releaseLocalAttachment(prev.uploadId);
                  cleanupRemoteStudyFile(prev);
                }}
                className="p-0.5 hover:text-red-500"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </form>

        {pendingSensitive && (
          <div
            role="alertdialog"
            aria-label="Sensitive Data Confirmation"
            className="p-4 rounded-2xl border border-amber-500/50 bg-amber-500/10 space-y-3 text-xs"
          >
            <div className="flex items-start gap-2.5 text-amber-900 dark:text-amber-100">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">
                  Sensitive data detected:{' '}
                  {pendingSensitive.matches.map((m) => m.label).join(', ')}
                </div>
                <p className="text-amber-800 dark:text-amber-200">
                  Confirm if you want to include this content in your Study Pack request.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={generating}
                onClick={() =>
                  void runGeneration({
                    topic: pendingSensitive.topic,
                    fileAttachment: pendingSensitive.fileAttachment,
                    allowSensitive: true,
                  })
                }
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                Confirm & Generate
              </button>
              <button
                type="button"
                onClick={() => {
                  const cancelledFile = pendingSensitive.fileAttachment;
                  setPendingSensitive(null);
                  if (cancelledFile) {
                    if (cancelledFile.uploadId) {
                      releaseLocalAttachment(cancelledFile.uploadId);
                    }
                    setAttachedFile((prev) =>
                      prev?.fileUri === cancelledFile.fileUri &&
                      prev?.geminiFileName === cancelledFile.geminiFileName
                        ? null
                        : prev
                    );
                    cleanupRemoteStudyFile(cancelledFile);
                  }
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="px-4 py-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {saveNotice && (
          <div
            role="status"
            data-testid="study-save-notice"
            className="px-4 py-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2"
          >
            <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{saveNotice}</span>
          </div>
        )}

        {!studyPack && !generating && (
          <div
            data-testid="study-empty-state"
            className="p-8 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-[#121822]/60 text-center space-y-2"
          >
            <GraduationCap className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
            <h2 className="text-base font-medium text-slate-900 dark:text-white">
              Ready to create a Study Pack
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-lg mx-auto">
              Type any topic or attach a PDF/text note above. Jarvis builds a concise summary, 10 interactive multiple-choice quiz questions, and flip flashcards — without auto-saving anything until you click Save.
            </p>
          </div>
        )}

        {generating && (
          <div
            data-testid="study-loading-state"
            className="p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center space-y-2"
          >
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
              Building your short summary, 10 quiz questions, and flashcards...
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Nothing is written to your Library, Notes, or Memory unless you ask to save.
            </p>
          </div>
        )}

        {studyPack && !generating && (
          <div data-testid="study-pack-result" className="space-y-5">
            {/* Short Summary & Key Takeaways */}
            <article className="p-5 md:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                    {studyPack.title}
                  </h2>
                  <div className="text-xs font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                    <span>Source: {studyPack.sourceLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{studyPack.quiz.length} Quiz Questions</span>
                    <span aria-hidden="true">·</span>
                    <span>{studyPack.flashcards.length} Flashcards</span>
                    <span aria-hidden="true">·</span>
                    <span>Model: {studyPack.modelUsed}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onSetStudyPack(null);
                    setSaveNotice(null);
                  }}
                  aria-label="Discard study pack"
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-red-500/50 text-xs font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  Short Summary
                </h3>
                <p
                  data-testid="study-summary-text"
                  className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed"
                >
                  {studyPack.summary}
                </p>
              </div>

              {studyPack.keyPoints.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Key Takeaways
                  </h3>
                  <ul className="space-y-1 text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                    {studyPack.keyPoints.map((kp, idx) => (
                      <li key={idx}>{kp}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Explicit Save-Only-When-Asked Strip */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                    <Save className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
                    <span>Save Results (only saved when you click below)</span>
                  </span>
                  {privateMode && (
                    <span className="text-purple-700 dark:text-purple-300">
                      Private Mode ON: workspace saving disabled (Markdown download still available).
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <select
                    aria-label="Exam course for study pack"
                    value={examCourse}
                    onChange={(e) => setExamCourse(e.target.value as ExamCourse | '')}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-800 dark:text-slate-100"
                  >
                    <option value="">Course (Optional)</option>
                    {EXAM_COURSES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Exam year for study pack"
                    value={examYear}
                    onChange={(e) => setExamYear(e.target.value)}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-800 dark:text-slate-100"
                  >
                    <option value="">Year (Optional)</option>
                    {EXAM_YEARS.map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label="Exam subject for study pack"
                    value={examSubject}
                    onChange={(e) => setExamSubject(e.target.value)}
                    maxLength={60}
                    placeholder="Subject..."
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-800 dark:text-slate-100"
                  />
                  <select
                    aria-label="Material type for study pack"
                    value={examMaterialType}
                    onChange={(e) => setExamMaterialType(e.target.value as ExamMaterialType | '')}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-800 dark:text-slate-100"
                  >
                    {EXAM_MATERIAL_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="study-save-library-btn"
                    disabled={privateMode || Boolean(savingTarget)}
                    onClick={() => void handleSavePackToLibrary()}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 bg-slate-50 dark:bg-[#0E131D] disabled:opacity-45 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
                    <span>
                      {savingTarget === 'library' ? 'Saving...' : 'Save to Library'}
                    </span>
                  </button>

                  {onOpenExamPrep && (
                    <button
                      type="button"
                      onClick={onOpenExamPrep}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-xs font-medium text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <GraduationCap className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Exam Prep Chat</span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="study-save-notes-btn"
                    disabled={privateMode || Boolean(savingTarget)}
                    onClick={() => void handleSavePackToNotes()}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 bg-slate-50 dark:bg-[#0E131D] disabled:opacity-45 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                    <span>
                      {savingTarget === 'notes' ? 'Saving...' : 'Save to Notes'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="study-save-memory-btn"
                    disabled={privateMode || Boolean(savingTarget)}
                    onClick={() => void handleSaveTakeawaysToMemory()}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 bg-slate-50 dark:bg-[#0E131D] disabled:opacity-45 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                    <span>
                      {savingTarget === 'memory'
                        ? 'Saving...'
                        : 'Save Takeaways to Memory'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="study-download-md-btn"
                    onClick={handleDownloadMarkdown}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-slate-400 bg-slate-50 dark:bg-[#0E131D] text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Download Markdown</span>
                  </button>
                </div>
              </div>
            </article>

            {/* Segmented Switcher: 10 Quiz Questions vs Flashcards */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Study practice tools"
                className="inline-flex items-center gap-1 p-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={studySection === 'quiz'}
                  data-testid="study-tab-quiz"
                  onClick={() => setStudySection('quiz')}
                  className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    studySection === 'quiz'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Quiz ({studyPack.quiz.length} Questions)
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={studySection === 'flashcards'}
                  data-testid="study-tab-flashcards"
                  onClick={() => setStudySection('flashcards')}
                  className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    studySection === 'flashcards'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Flashcards ({studyPack.flashcards.length})
                </button>
              </div>

              {studySection === 'quiz' && (
                <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                  <span data-testid="study-quiz-score" className="text-slate-700 dark:text-slate-200">
                    Score: {quizScore.correctCount} / {quizScore.totalCount} (
                    {quizScore.answeredCount} answered)
                  </span>
                  {quizScore.answeredCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setQuizAnswers({})}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 font-sans font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Retake Quiz</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Interactive 10-Question Quiz */}
            {studySection === 'quiz' && (
              <div data-testid="study-quiz-list" className="space-y-3">
                {studyPack.quiz.map((q, qIdx) => {
                  const chosen = quizAnswers[q.id];
                  const isAnswered = typeof chosen === 'number';
                  const isCorrect = isAnswered && chosen === q.correctIndex;

                  return (
                    <article
                      key={q.id}
                      data-testid={`study-quiz-q-${qIdx + 1}`}
                      className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                          <span className="font-mono text-blue-600 dark:text-blue-400 mr-2 tabular-nums">
                            {String(qIdx + 1).padStart(2, '0')}.
                          </span>
                          {q.question}
                        </h3>
                        {isAnswered && (
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              isCorrect
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {isCorrect ? 'Correct' : 'Incorrect'}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {q.options.map((opt, optIdx) => {
                          const selectedThis = chosen === optIdx;
                          const isRightOption = q.correctIndex === optIdx;
                          let styleClass =
                            'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-slate-800 dark:text-slate-200 hover:border-blue-500/60';
                          if (isAnswered) {
                            if (isRightOption) {
                              styleClass =
                                'border-emerald-500 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200 font-medium';
                            } else if (selectedThis) {
                              styleClass =
                                'border-red-500 bg-red-500/15 text-red-900 dark:text-red-200';
                            } else {
                              styleClass =
                                'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0E131D]/60 text-slate-500 dark:text-slate-400';
                            }
                          }

                          return (
                            <button
                              key={optIdx}
                              type="button"
                              onClick={() =>
                                setQuizAnswers((prev) => ({
                                  ...prev,
                                  [q.id]: optIdx,
                                }))
                              }
                              className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-left text-xs transition-colors flex items-start gap-2 ${styleClass}`}
                            >
                              <span className="font-mono font-semibold shrink-0">
                                {OPTION_LETTERS[optIdx]})
                              </span>
                              <span className="flex-1">{opt}</span>
                            </button>
                          );
                        })}
                      </div>

                      {isAnswered && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 pt-1">
                          <strong className="text-slate-900 dark:text-white">
                            Explanation:
                          </strong>{' '}
                          {q.explanation}
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            {/* Interactive Flashcards */}
            {studySection === 'flashcards' && (
              <div data-testid="study-flashcards-panel" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                    Card {Math.min(cardIndex + 1, orderedFlashcards.length)} of{' '}
                    {orderedFlashcards.length}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleShuffleFlashcards}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                    >
                      <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Shuffle</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAllCards((v) => !v)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                    >
                      <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{showAllCards ? 'Single Card View' : 'Show All Cards'}</span>
                    </button>
                  </div>
                </div>

                {!showAllCards && activeCard && (
                  <div className="p-6 md:p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-6">
                    <div className="min-h-[160px] flex flex-col items-center justify-center text-center space-y-3">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-blue-600 dark:text-blue-400">
                        {cardFlipped ? 'Back · Answer' : 'Front · Prompt'}
                      </span>
                      <p
                        data-testid="active-flashcard-text"
                        className="text-base md:text-lg font-medium text-slate-900 dark:text-white max-w-2xl leading-relaxed"
                      >
                        {cardFlipped ? activeCard.back : activeCard.front}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                      <button
                        type="button"
                        disabled={cardIndex <= 0}
                        onClick={() => {
                          setCardIndex((i) => Math.max(0, i - 1));
                          setCardFlipped(false);
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 disabled:opacity-40 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                      >
                        <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        <span>Previous</span>
                      </button>

                      <button
                        type="button"
                        data-testid="flip-flashcard-btn"
                        onClick={() => setCardFlipped((f) => !f)}
                        className="min-h-[42px] px-6 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                      >
                        {cardFlipped ? 'Show Front' : 'Flip Card'}
                      </button>

                      <button
                        type="button"
                        disabled={cardIndex >= orderedFlashcards.length - 1}
                        onClick={() => {
                          setCardIndex((i) =>
                            Math.min(orderedFlashcards.length - 1, i + 1)
                          );
                          setCardFlipped(false);
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 disabled:opacity-40 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                      >
                        <span>Next</span>
                        <ChevronRight className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}

                {showAllCards && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {orderedFlashcards.map((card, idx) => (
                      <article
                        key={card.id}
                        className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-2 text-xs"
                      >
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          Card #{idx + 1}
                        </div>
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {card.front}
                        </div>
                        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 leading-relaxed">
                          {card.back}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
