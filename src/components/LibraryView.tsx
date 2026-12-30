import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  FileText,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useAttachmentUpload } from '../hooks/useAttachmentUpload';
import {
  classifyClientAttachmentFile,
  formatFileSize,
} from '../shared/jarvisLogic';
import {
  EXAM_COURSES,
  EXAM_MATERIAL_TYPES,
  EXAM_YEARS,
  filterLibraryDocumentsByExamMeta,
  formatExamMetaBadge,
} from '../shared/examPrepUtils';
import type {
  ExamCourse,
  ExamMaterialType,
  LibraryChunk,
  LibraryCitation,
  LibraryDocKind,
  LibraryDocument,
  SensitiveDataMatch,
} from '../shared/types';
import type { AuthFetchFn } from '../utils/chunkedUploader';
import { deleteRemoteGeminiFile } from '../utils/chunkedUploader';
import { releaseLocalAttachment } from '../utils/attachmentStore';
import { UploadProgressCard } from './UploadProgressCard';

export interface LibraryStatsSummary {
  documentCount: number;
  chunkCount: number;
  totalBytes: number;
  embeddedChunkCount: number;
}

export interface LibrarySearchMatch {
  chunk: Omit<LibraryChunk, 'embedding'> & { hasEmbedding?: boolean };
  score: number;
  keywordScore: number;
  semanticScore: number;
  matchedTerms: string[];
}

export interface AddLibraryDocResponse {
  ok: boolean;
  error?: string;
  warning?: boolean;
  sensitiveMatches?: SensitiveDataMatch[];
  document?: LibraryDocument;
  remoteFileDeleteWarning?: string;
}

interface LibraryViewProps {
  documents: LibraryDocument[];
  stats: LibraryStatsSummary;
  privateMode?: boolean;
  loading?: boolean;
  authFetch: AuthFetchFn;
  onAddDocument: (payload: {
    kind: LibraryDocKind;
    title: string;
    uploadId?: string;
    textContent?: string;
    dataBase64?: string;
    fileUri?: string;
    geminiFileName?: string;
    expiresAt?: string;
    mimeType?: string;
    fileName?: string;
    sizeBytes?: number;
    tags?: string[];
    examCourse?: ExamCourse;
    examYear?: string;
    examSubject?: string;
    examMaterialType?: ExamMaterialType;
    allowSensitive?: boolean;
  }) => Promise<AddLibraryDocResponse>;
  onDeleteDocument: (id: string) => Promise<{ ok: boolean; error?: string }>;
  onSearchLibrary: (query: string) => Promise<{
    ok: boolean;
    error?: string;
    usedEmbeddings?: boolean;
    citations?: LibraryCitation[];
    results?: LibrarySearchMatch[];
  }>;
  onFetchChunks: (docId: string) => Promise<Array<Omit<LibraryChunk, 'embedding'>> | null>;
  onAskInChat: (promptStarter: string, agentId?: 'exam_prep') => void;
}

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function LibraryView({
  documents,
  stats,
  privateMode = false,
  loading = false,
  authFetch,
  onAddDocument,
  onDeleteDocument,
  onSearchLibrary,
  onFetchChunks,
  onAskInChat,
}: LibraryViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [showNoteForm, setShowNoteForm] = useState(false);
  const [title, setTitle] = useState('');
  const [textContent, setTextContent] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pendingSensitive, setPendingSensitive] = useState<{
    payload: Parameters<LibraryViewProps['onAddDocument']>[0];
    matches: SensitiveDataMatch[];
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchOutcome, setSearchOutcome] = useState<{
    query: string;
    usedEmbeddings: boolean;
    results: LibrarySearchMatch[];
  } | null>(null);

  const [expandedDocId, setExpandedDocId] = useState<string | null>(null);
  const [chunksByDocId, setChunksByDocId] = useState<
    Record<string, Array<Omit<LibraryChunk, 'embedding'>>>
  >({});
  const [loadingChunksId, setLoadingChunksId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Optional Exam Prep metadata for organizing BA & Veterinary AHDP uploads separately
  const [examCourse, setExamCourse] = useState<ExamCourse | ''>('');
  const [examYear, setExamYear] = useState<string>('');
  const [examSubject, setExamSubject] = useState<string>('');
  const [examMaterialType, setExamMaterialType] = useState<ExamMaterialType | ''>('');

  // Library list filters by course, year, subject, and material type
  const [filterCourse, setFilterCourse] = useState<ExamCourse | ''>('');
  const [filterYear, setFilterYear] = useState<string>('');
  const [filterType, setFilterType] = useState<ExamMaterialType | ''>('');
  const [filterSubject, setFilterSubject] = useState<string>('');

  const buildCurrentExamMeta = () => ({
    ...(examCourse ? { examCourse } : {}),
    ...(examYear.trim() ? { examYear: examYear.trim() } : {}),
    ...(examSubject.trim() ? { examSubject: examSubject.trim() } : {}),
    ...(examMaterialType ? { examMaterialType } : {}),
  });

  const visibleDocuments = filterLibraryDocumentsByExamMeta(documents, {
    ...(filterCourse ? { examCourse: filterCourse } : {}),
    ...(filterYear ? { examYear: filterYear } : {}),
    ...(filterType ? { examMaterialType: filterType } : {}),
    ...(filterSubject.trim() ? { examSubject: filterSubject.trim() } : {}),
  });

  const hasActiveExamFilter = Boolean(
    filterCourse || filterYear || filterType || filterSubject.trim()
  );

  const commitAddDocument = async (
    payload: Parameters<LibraryViewProps['onAddDocument']>[0]
  ) => {
    setSubmitting(true);
    setFormError(null);
    setNotice(null);
    const res = await onAddDocument(payload);
    setSubmitting(false);

    if (res.ok && res.document) {
      setPendingSensitive(null);
      setTitle('');
      setTextContent('');
      setTagsRaw('');
      setShowNoteForm(false);
      setNotice(
        `Added "${res.document.title}" (${res.document.chunkCount} section${res.document.chunkCount === 1 ? '' : 's'} indexed${res.document.embeddingModel ? ` · ${res.document.embeddingModel}` : ' · keyword index'}).`
      );
      if (res.remoteFileDeleteWarning) {
        setFormError(res.remoteFileDeleteWarning);
      }
      return;
    }

    if (res.warning && res.sensitiveMatches) {
      setPendingSensitive({
        payload,
        matches: res.sensitiveMatches,
      });
      return;
    }

    const baseErr = res.error || 'Could not add document to Library.';
    setFormError(
      res.remoteFileDeleteWarning
        ? `${baseErr} (${res.remoteFileDeleteWarning})`
        : baseErr
    );
  };

  const handleSubmitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (privateMode || submitting) return;

    const cleanTitle = title.trim();
    const cleanText = textContent.trim();
    if (!cleanTitle || !cleanText) {
      setFormError('Both a title and content are required.');
      return;
    }

    const tags = tagsRaw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 6);

    await commitAddDocument({
      kind: 'note',
      title: cleanTitle,
      textContent: cleanText,
      tags,
      ...buildCurrentExamMeta(),
    });
  };

  const {
    uploadProgress,
    isUploading,
    selectFile,
    resumeUpload,
    cancelUpload,
  } = useAttachmentUpload({
    authFetch,
    onSuccess: (att) => {
      const cleanBaseTitle =
        (att.name || 'Document').replace(/\.[^/.]+$/, '').slice(0, 120) || 'Document';
      void commitAddDocument({
        kind: att.kind === 'pdf' ? 'pdf' : 'text',
        title: cleanBaseTitle,
        fileName: att.name,
        uploadId: att.uploadId,
        fileUri: att.fileUri,
        geminiFileName: att.geminiFileName,
        expiresAt: att.expiresAt,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        tags: [att.kind === 'pdf' ? 'pdf' : att.kind],
        ...buildCurrentExamMeta(),
      });
    },
    onError: (msg) => {
      setFormError(msg);
    },
  });

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    setFormError(null);
    setNotice(null);

    if (privateMode) {
      setFormError('Private Mode is ON: documents cannot be added.');
      return;
    }

    const classified = classifyClientAttachmentFile({
      name: file.name || 'document',
      type: file.type || '',
      size: file.size,
    });

    if (!classified.ok) {
      setFormError(classified.error);
      return;
    }

    if (classified.kind === 'image') {
      setFormError('Images are analyzed directly in Command chat. Personal Library accepts PDFs, notes, and text/code files.');
      return;
    }

    selectFile(file);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchOutcome(null);
      setSearchError(null);
      return;
    }

    setSearching(true);
    setSearchError(null);
    const res = await onSearchLibrary(q);
    setSearching(false);

    if (!res.ok) {
      setSearchError(res.error || 'Could not search your Library.');
      return;
    }

    setSearchOutcome({
      query: q,
      usedEmbeddings: Boolean(res.usedEmbeddings),
      results: res.results ?? [],
    });
  };

  const toggleInspectChunks = async (docId: string) => {
    if (expandedDocId === docId) {
      setExpandedDocId(null);
      return;
    }
    setExpandedDocId(docId);
    if (chunksByDocId[docId]) {
      return;
    }
    setLoadingChunksId(docId);
    const loaded = await onFetchChunks(docId);
    setLoadingChunksId(null);
    if (loaded) {
      setChunksByDocId((prev) => ({ ...prev, [docId]: loaded }));
    }
  };

  const handleConfirmDelete = async (doc: LibraryDocument) => {
    if (privateMode || deletingId) return;
    setDeletingId(doc.id);
    setFormError(null);
    const res = await onDeleteDocument(doc.id);
    setDeletingId(null);
    setConfirmDeleteId(null);

    if (!res.ok) {
      setFormError(res.error || 'Could not delete document.');
      return;
    }

    setExpandedDocId((curr) => (curr === doc.id ? null : curr));
    setChunksByDocId((prev) => {
      const next = { ...prev };
      delete next[doc.id];
      return next;
    });
    if (searchOutcome) {
      setSearchOutcome((prev) =>
        prev
          ? {
              ...prev,
              results: prev.results.filter((r) => r.chunk.documentId !== doc.id),
            }
          : null
      );
    }
    setNotice(`Removed "${doc.title}" and all of its indexed chunks.`);
  };

  return (
    <section
      aria-label="Personal Knowledge Base Library"
      data-testid="library-view"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <BookOpen className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>Personal Library</span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Add notes, PDFs, or text files for Jarvis to reference. Nothing is added automatically, and only the top 3 matching chunks are sent per question.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              data-testid="library-file-input"
              accept=".pdf,.txt,.md,.markdown,.csv,.log,.json,.ts,.tsx,.js,.py"
              className="hidden"
              onChange={(e) => {
                const selected = e.target.files?.[0];
                e.target.value = '';
                handleFileChange(selected);
              }}
            />

            <button
              type="button"
              disabled={privateMode || submitting || isUploading}
              onClick={() => fileInputRef.current?.click()}
              title="Upload PDF (up to 150 MB) or text/code file (up to 10 MB)"
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] hover:border-blue-500/60 disabled:opacity-45 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              <span>
                {isUploading ? 'Uploading...' : submitting ? 'Indexing...' : 'Upload PDF / Text'}
              </span>
            </button>

            <button
              type="button"
              disabled={privateMode || submitting || isUploading}
              onClick={() => {
                setShowNoteForm((v) => !v);
                setFormError(null);
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{showNoteForm ? 'Close Note Editor' : 'Add Note'}</span>
            </button>
          </div>
        </div>

        {/* Summary Metrics Strip (3 core numbers) */}
        <div className="grid grid-cols-3 gap-3">
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Documents
            </div>
            <div
              data-testid="library-doc-count"
              className="mt-1 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white"
            >
              {stats.documentCount}
            </div>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Indexed Sections
            </div>
            <div
              data-testid="library-chunk-count"
              className="mt-1 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white"
            >
              {stats.chunkCount}
            </div>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Library Size
            </div>
            <div className="mt-1 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
              {formatFileSize(stats.totalBytes)}
            </div>
          </div>
        </div>

        {/* Exam Prep Tagging for BA & Veterinary AHDP uploads */}
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-slate-900 dark:text-white">
                Exam Material Folder (Optional — applied to next upload or note)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Separate syllabus, notes, and old question papers by course (BA / Veterinary AHDP), year, and subject.
              </p>
            </div>
            {(examCourse || examYear || examSubject || examMaterialType) && (
              <button
                type="button"
                onClick={() => {
                  setExamCourse('');
                  setExamYear('');
                  setExamSubject('');
                  setExamMaterialType('');
                }}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              >
                Clear tags
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <select
              aria-label="Exam course for upload"
              value={examCourse}
              onChange={(e) => setExamCourse(e.target.value as ExamCourse | '')}
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">General (No Course)</option>
              {EXAM_COURSES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              aria-label="Exam year for upload"
              value={examYear}
              onChange={(e) => setExamYear(e.target.value)}
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">Any Year</option>
              {EXAM_YEARS.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <input
              type="text"
              aria-label="Exam subject for upload"
              value={examSubject}
              onChange={(e) => setExamSubject(e.target.value)}
              maxLength={60}
              placeholder="Subject (e.g. Anatomy, History)"
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-900 dark:text-slate-100"
            />

            <select
              aria-label="Exam material type for upload"
              value={examMaterialType}
              onChange={(e) => setExamMaterialType(e.target.value as ExamMaterialType | '')}
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="">General Type</option>
              {EXAM_MATERIAL_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {privateMode && (
          <div
            data-testid="library-private-notice"
            className="px-4 py-3 rounded-xl border border-purple-500/40 bg-purple-500/10 text-xs text-purple-800 dark:text-purple-200"
          >
            <strong>Private Mode ON</strong> — You can search existing Library documents, but adding or deleting documents is disabled.
          </div>
        )}

        {notice && (
          <div
            role="status"
            data-testid="library-notice"
            className="px-4 py-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300"
          >
            {notice}
          </div>
        )}

        {uploadProgress && (
          <UploadProgressCard
            progress={uploadProgress}
            onCancel={cancelUpload}
            onResume={resumeUpload}
          />
        )}

        {formError && (
          <div
            role="alert"
            className="px-4 py-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300"
          >
            {formError}
          </div>
        )}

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
                  Are you sure you want to index “{pendingSensitive.payload.title}” inside your Personal Library?
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() =>
                  void commitAddDocument({
                    ...pendingSensitive.payload,
                    allowSensitive: true,
                  })
                }
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                Confirm & Add Anyway
              </button>
              <button
                type="button"
                onClick={() => {
                  const cancelled = pendingSensitive.payload;
                  releaseLocalAttachment(cancelled.uploadId);
                  setPendingSensitive(null);
                  if (cancelled.fileUri || cancelled.geminiFileName) {
                    void deleteRemoteGeminiFile(authFetch, {
                      geminiFileName: cancelled.geminiFileName,
                      fileUri: cancelled.fileUri,
                      name: cancelled.fileName || cancelled.title,
                    }).then((del) => {
                      if (del.warning) setFormError(del.warning);
                    });
                  }
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {showNoteForm && !privateMode && (
          <form
            onSubmit={(e) => void handleSubmitNote(e)}
            data-testid="library-note-form"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Document Title
                </span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="e.g. Semester Physics Formula Sheet"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </label>
              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Tags (optional, comma-separated)
                </span>
                <input
                  type="text"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  maxLength={120}
                  placeholder="study, formulas, reference"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                />
              </label>
            </div>

            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                Reference Content (use headings like “# Chapter 1” or “Section 2” for clear section citations)
              </span>
              <textarea
                value={textContent}
                onChange={(e) => setTextContent(e.target.value)}
                rows={6}
                placeholder={'# Overview\nWrite or paste reference notes here...\n\n# Key Rules\nAdd specific facts Jarvis should cite.'}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white leading-relaxed focus:outline-none focus:border-blue-500"
              />
            </label>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowNoteForm(false);
                  setFormError(null);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium"
              >
                {submitting ? 'Indexing Sections...' : 'Save & Index to Library'}
              </button>
            </div>
          </form>
        )}

        {/* Search & Test Top-3 Retrieval */}
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3">
          <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search your Library chunks (returns top 3 matches)..."
                aria-label="Search Personal Library"
                className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 bg-slate-50 dark:bg-[#0E131D] text-sm font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap"
            >
              {searching ? 'Searching...' : 'Search Library'}
            </button>
            {searchQuery.trim() && (
              <button
                type="button"
                onClick={() => onAskInChat(`Check my library: ${searchQuery.trim()}`)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <MessageSquare className="w-4 h-4" aria-hidden="true" />
                <span>Ask Jarvis</span>
              </button>
            )}
          </form>

          {searchError && (
            <div className="text-xs text-red-600 dark:text-red-400">{searchError}</div>
          )}

          {searchOutcome && (
            <div
              data-testid="library-search-results"
              className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Top {searchOutcome.results.length} matching chunk
                  {searchOutcome.results.length === 1 ? '' : 's'} for “{searchOutcome.query}”
                </span>
                <span className="font-mono">
                  {searchOutcome.usedEmbeddings ? 'Hybrid: keyword + embedding' : 'Keyword match'}
                </span>
              </div>

              {searchOutcome.results.length === 0 ? (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  No relevant sections found in your Personal Library for this query.
                </p>
              ) : (
                <div className="space-y-2">
                  {searchOutcome.results.map((match) => (
                    <div
                      key={match.chunk.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] space-y-1 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-white">
                          {match.chunk.documentTitle} · Section: {match.chunk.sectionTitle}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          Chunk #{match.chunk.chunkIndex + 1} · Score {match.score.toFixed(2)}
                        </span>
                      </div>
                      <p className="text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                        {match.chunk.text}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Indexed Documents List */}
        {loading && documents.length === 0 ? (
          <div className="p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center text-sm text-slate-500 dark:text-slate-400">
            Loading Personal Library...
          </div>
        ) : documents.length === 0 ? (
          <div
            data-testid="library-empty-state"
            className="p-8 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-[#121822]/60 text-center space-y-2"
          >
            <FileText className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
            <h2 className="text-base font-medium text-slate-900 dark:text-white">
              Your Personal Library is empty
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              Nothing is added unless you add it. Upload a PDF or text file, or click Add Note to create reference knowledge Jarvis can cite by file and section.
            </p>
          </div>
        ) : (
          <div className="space-y-3" data-testid="library-document-list">
            {/* Filter uploaded materials separately by course, year, subject, and type */}
            <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D]/70">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Filter:
              </span>
              <select
                aria-label="Filter library by course"
                value={filterCourse}
                onChange={(e) => setFilterCourse(e.target.value as ExamCourse | '')}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">All Courses</option>
                {EXAM_COURSES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter library by year"
                value={filterYear}
                onChange={(e) => setFilterYear(e.target.value)}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">All Years</option>
                {EXAM_YEARS.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter library by material type"
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as ExamMaterialType | '')}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs text-slate-800 dark:text-slate-100"
              >
                <option value="">All Types</option>
                {EXAM_MATERIAL_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label="Filter library by subject"
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                placeholder="Subject..."
                className="min-h-[34px] w-36 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs text-slate-800 dark:text-slate-100"
              />
              {hasActiveExamFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterCourse('');
                    setFilterYear('');
                    setFilterType('');
                    setFilterSubject('');
                  }}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Reset
                </button>
              )}
              <span className="ml-auto text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {visibleDocuments.length}/{documents.length}
              </span>
            </div>

            {visibleDocuments.length === 0 ? (
              <div className="p-6 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
                No documents match the selected Course / Year / Subject / Type filter.
              </div>
            ) : (
              visibleDocuments.map((doc) => {
                const isExpanded = expandedDocId === doc.id;
                const docChunks = chunksByDocId[doc.id] ?? [];
                const isConfirmingDelete = confirmDeleteId === doc.id;
                const examBadge = formatExamMetaBadge(doc);

                return (
                  <article
                    key={doc.id}
                    data-testid={`library-doc-${doc.id}`}
                    className="p-4 md:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <h2 className="font-medium text-base text-slate-900 dark:text-white truncate">
                          {doc.title}
                        </h2>
                        {examBadge && (
                          <div className="text-[11px] font-medium text-blue-700 dark:text-blue-300">
                            {examBadge}
                          </div>
                        )}
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                          <span className="uppercase">{doc.kind}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {doc.chunkCount} {doc.chunkCount === 1 ? 'section' : 'sections'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatFileSize(doc.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {doc.embeddingModel ? doc.embeddingModel : 'keyword index'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortDate(doc.createdAt)}</span>
                        </div>
                        {doc.tags.length > 0 && (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            Tags: {doc.tags.join(', ')}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void toggleInspectChunks(doc.id)}
                          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{isExpanded ? 'Hide Sections' : 'View Sections'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            onAskInChat(
                              examBadge
                                ? `From "${doc.fileName || doc.title}" (${examBadge}), explain simply in Hinglish: `
                                : `Check my library "${doc.title}" and answer: `,
                              examBadge ? 'exam_prep' : undefined
                            )
                          }
                          className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-xs font-medium text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5"
                      >
                        <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Ask Jarvis</span>
                      </button>

                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={privateMode || deletingId === doc.id}
                            onClick={() => void handleConfirmDelete(doc)}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold"
                          >
                            {deletingId === doc.id ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={privateMode}
                          onClick={() => setConfirmDeleteId(doc.id)}
                          title={
                            privateMode
                              ? 'Disabled in Private Mode'
                              : `Delete ${doc.title} and all indexed chunks`
                          }
                          aria-label={`Delete ${doc.title}`}
                          className="min-h-[40px] min-w-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-red-500/60 text-slate-600 hover:text-red-600 dark:text-slate-300 dark:hover:text-red-400 disabled:opacity-40 text-xs font-medium inline-flex items-center justify-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      {loadingChunksId === doc.id ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Loading indexed chunks...
                        </p>
                      ) : docChunks.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          No sections available.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                          {docChunks.map((chunk) => (
                            <div
                              key={chunk.id}
                              className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] text-xs space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                <span className="font-semibold text-slate-800 dark:text-slate-200">
                                  Section: {chunk.sectionTitle}
                                </span>
                                <span>Chunk #{chunk.chunkIndex + 1}</span>
                              </div>
                              <p className="text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                                {chunk.text}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
            )}
          </div>
        )}
      </div>
    </section>
  );
}
