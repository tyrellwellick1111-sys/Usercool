import { AlertTriangle, Download, Pencil, Pin, Plus, Search, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { detectSensitiveData, searchMemoriesScored } from '../shared/jarvisLogic';
import type {
  MemoryCategory,
  MemoryItem,
  MemorySearchResult,
  MemoryTier,
  SensitiveDataMatch,
} from '../shared/types';

interface MemoryPayload {
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  pinned: boolean;
  tags: string[];
  allowSensitive?: boolean;
}

interface MemoryViewProps {
  memories: MemoryItem[];
  privateMode?: boolean;
  onCreateMemory: (payload: MemoryPayload) => Promise<boolean>;
  onUpdateMemory: (id: string, payload: Partial<MemoryPayload>) => Promise<boolean>;
  onImportMemories: (
    items: unknown[]
  ) => Promise<{
    ok: boolean;
    count: number;
    skippedSensitiveCount?: number;
    error?: string;
  }>;
  onTogglePin: (memory: MemoryItem) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onSearchMemories?: (
    query: string,
    tier: 'all' | MemoryTier,
    category: 'all' | MemoryCategory
  ) => Promise<MemorySearchResult[] | null>;
}

const TIERS: Array<{ id: 'all' | MemoryTier; label: string }> = [
  { id: 'all', label: 'All Tiers' },
  { id: 'core', label: 'Core' },
  { id: 'episodic', label: 'Episodic' },
  { id: 'procedural', label: 'Procedural' },
  { id: 'working', label: 'Working' },
];

const CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All Categories' },
  { id: 'preference', label: 'Preference' },
  { id: 'fact', label: 'Fact' },
  { id: 'project', label: 'Project' },
  { id: 'device', label: 'Device' },
  { id: 'workflow', label: 'Workflow' },
];

export function MemoryView({
  memories,
  privateMode = false,
  onCreateMemory,
  onUpdateMemory,
  onImportMemories,
  onTogglePin,
  onDeleteMemory,
  onSearchMemories,
}: MemoryViewProps) {
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'all' | MemoryTier>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | MemoryCategory>('all');
  const [remoteResults, setRemoteResults] = useState<MemorySearchResult[] | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tier, setTier] = useState<MemoryTier>('core');
  const [category, setCategory] = useState<MemoryCategory>('fact');
  const [importance, setImportance] = useState<1 | 2 | 3 | 4 | 5>(4);
  const [pinned, setPinned] = useState(true);
  const [tagsRaw, setTagsRaw] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmForgetId, setConfirmForgetId] = useState<string | null>(null);
  const [pendingSensitiveSave, setPendingSensitiveSave] = useState<{
    payload: MemoryPayload;
    matches: SensitiveDataMatch[];
  } | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const q = search.trim();
    if (!q || !onSearchMemories) {
      setRemoteResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void onSearchMemories(q, tierFilter, categoryFilter).then((hits) => {
        if (!cancelled && hits) {
          setRemoteResults(hits);
        }
      });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, tierFilter, categoryFilter, memories, onSearchMemories]);

  const scoredResults = useMemo<MemorySearchResult[]>(() => {
    const q = search.trim();
    if (!q) {
      return memories
        .filter(
          (m) =>
            (tierFilter === 'all' || m.tier === tierFilter) &&
            (categoryFilter === 'all' || m.category === categoryFilter)
        )
        .map((memory) => ({ memory, score: 0, matchedTerms: [] }));
    }
    if (remoteResults) {
      return remoteResults.filter(
        ({ memory: m }) =>
          (tierFilter === 'all' || m.tier === tierFilter) &&
          (categoryFilter === 'all' || m.category === categoryFilter)
      );
    }
    return searchMemoriesScored(memories, q, {
      tier: tierFilter,
      category: categoryFilter,
      limit: 40,
    });
  }, [memories, search, tierFilter, categoryFilter, remoteResults]);

  const totalRecalls = useMemo(
    () => memories.reduce((sum, m) => sum + m.accessCount, 0),
    [memories]
  );

  const pinnedCount = useMemo(
    () => memories.filter((m) => m.pinned).length,
    [memories]
  );

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setContent('');
    setTier('core');
    setCategory('fact');
    setImportance(4);
    setPinned(true);
    setTagsRaw('');
    setFormError(null);
    setPendingSensitiveSave(null);
  };

  const openCreateForm = () => {
    if (showForm && !editingId) {
      setShowForm(false);
      return;
    }
    resetForm();
    setShowForm(true);
  };

  const openEditForm = (mem: MemoryItem) => {
    setEditingId(mem.id);
    setTitle(mem.title);
    setContent(mem.content);
    setTier(mem.tier);
    setCategory(mem.category);
    setImportance(mem.importance);
    setPinned(mem.pinned);
    setTagsRaw(mem.tags.join(', '));
    setFormError(null);
    setPendingSensitiveSave(null);
    setShowForm(true);
  };

  const commitSave = async (payload: MemoryPayload) => {
    setSubmitting(true);
    const ok = editingId
      ? await onUpdateMemory(editingId, payload)
      : await onCreateMemory(payload);
    setSubmitting(false);

    if (ok) {
      setVaultNotice(
        editingId ? `Updated "${payload.title}".` : `Saved "${payload.title}".`
      );
      resetForm();
      setShowForm(false);
    } else {
      setFormError('Could not save memory. Please check your entries.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (privateMode) {
      setFormError('Private Mode is ON: memories cannot be created or edited.');
      return;
    }
    if (!title.trim() || !content.trim()) {
      setFormError('Title and memory details are both required.');
      return;
    }

    const payload: MemoryPayload = {
      title: title.trim(),
      content: content.trim(),
      tier,
      category,
      importance,
      pinned,
      tags: tagsRaw
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 6),
    };

    const sensitive = detectSensitiveData(`${payload.title} ${payload.content}`);
    if (sensitive.hasSensitive) {
      setPendingSensitiveSave({ payload, matches: sensitive.matches });
      return;
    }

    await commitSave(payload);
  };

  const handleExport = () => {
    // Export strictly memory records only — never API keys, passcodes, or auth state
    const cleanMemories = memories.map((m) => ({
      title: m.title,
      content: m.content,
      tier: m.tier,
      category: m.category,
      importance: m.importance,
      pinned: m.pinned,
      tags: m.tags,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));
    const payload = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        memories: cleanMemories,
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jarvis-memory-vault.json';
    link.click();
    URL.revokeObjectURL(url);
    setVaultNotice(`Exported ${cleanMemories.length} memory records (no API keys or passcode included).`);
  };

  const handleImportFile = async (file: File) => {
    if (privateMode) {
      setVaultNotice('Private Mode is ON: cannot import records into persistent memory.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { memories?: unknown[] } | unknown[];
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.memories)
        ? parsed.memories
        : null;
      if (!items) {
        setVaultNotice('Invalid JSON format. Expected a memories array.');
        return;
      }
      const res = await onImportMemories(items);
      if (res.ok) {
        const skippedMsg =
          res.skippedSensitiveCount && res.skippedSensitiveCount > 0
            ? ` Skipped ${res.skippedSensitiveCount} sensitive/secret item(s).`
            : '';
        setVaultNotice(`Imported ${res.count} new memory record(s).${skippedMsg}`);
      } else {
        setVaultNotice(res.error || 'Could not import memories from that file.');
      }
    } catch {
      setVaultNotice('Unable to parse JSON backup file.');
    }
  };

  return (
    <section
      aria-label="Persistent Memory Vault"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
              Persistent Memory Vault
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Long-term facts, preferences, and device context recalled automatically by Gemini agents.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              ref={importInputRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={handleExport}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] hover:border-slate-400 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Export</span>
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] hover:border-slate-400 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              <span>Import</span>
            </button>
            <button
              type="button"
              onClick={openCreateForm}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{showForm && !editingId ? 'Close Form' : 'Add Memory'}</span>
            </button>
          </div>
        </div>

        {vaultNotice && (
          <div className="px-4 py-2.5 rounded-xl border border-blue-500/30 bg-blue-500/10 text-xs text-blue-700 dark:text-blue-300 flex items-center justify-between gap-3">
            <span>{vaultNotice}</span>
            <button
              type="button"
              onClick={() => setVaultNotice(null)}
              className="font-medium underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Clean Summary Row */}
        <div className="grid grid-cols-3 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Stored Records
            </div>
            <div className="mt-1 font-display text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
              {memories.length}
            </div>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Pinned Core
            </div>
            <div className="mt-1 font-display text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
              {pinnedCount}
            </div>
          </div>
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Context Recalls
            </div>
            <div className="mt-1 font-display text-2xl font-semibold text-slate-900 dark:text-white tabular-nums">
              {totalRecalls}
            </div>
          </div>
        </div>

        {/* Create / Edit Memory Form */}
        {showForm && (
          <form
            onSubmit={handleSubmit}
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                {editingId ? 'Edit Memory' : 'Store New Memory'}
              </h2>
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setShowForm(false);
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  Cancel
                </button>
              )}
            </div>

            {formError && (
              <div
                role="alert"
                className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
              >
                {formError}
              </div>
            )}

            {pendingSensitiveSave && (
              <div
                data-testid="sensitive-data-warning"
                role="alert"
                className="p-3.5 rounded-xl border border-amber-500/50 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-100 space-y-2.5"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <div className="font-semibold">
                      Sensitive data detected:{' '}
                      {pendingSensitiveSave.matches.map((m) => m.label).join(', ')}
                    </div>
                    <p className="mt-0.5 text-amber-800 dark:text-amber-200">
                      This looks like a password, OTP, card number, Aadhaar, or PAN. Are you sure you want to save it to long-term memory?
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() =>
                      void commitSave({
                        ...pendingSensitiveSave.payload,
                        allowSensitive: true,
                      })
                    }
                    className="min-h-[36px] px-3.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-medium"
                  >
                    Save Anyway
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setPendingSensitiveSave(null)}
                    className="min-h-[36px] px-3.5 py-1 rounded-lg border border-amber-500/40 text-amber-900 dark:text-amber-100 font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="mem-title"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Title
                </label>
                <input
                  id="mem-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Galaxy Tab S9 Charging Routine"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="mem-tier"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Memory Tier
                  </label>
                  <select
                    id="mem-tier"
                    value={tier}
                    onChange={(e) => setTier(e.target.value as MemoryTier)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="core">Core</option>
                    <option value="procedural">Procedural</option>
                    <option value="episodic">Episodic</option>
                    <option value="working">Working</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="mem-category"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Category
                  </label>
                  <select
                    id="mem-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="fact">Fact</option>
                    <option value="preference">Preference</option>
                    <option value="device">Device</option>
                    <option value="project">Project</option>
                    <option value="workflow">Workflow</option>
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="mem-content"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Memory Details
              </label>
              <textarea
                id="mem-content"
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Describe the context Jarvis should recall..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              <div>
                <label
                  htmlFor="mem-tags"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Tags (comma-separated)
                </label>
                <input
                  id="mem-tags"
                  type="text"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                  placeholder="tablet, focus, morning"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="mem-importance"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Importance
                </label>
                <select
                  id="mem-importance"
                  value={importance}
                  onChange={(e) =>
                    setImportance(Number(e.target.value) as 1 | 2 | 3 | 4 | 5)
                  }
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value={5}>5 - Critical</option>
                  <option value={4}>4 - High</option>
                  <option value={3}>3 - Standard</option>
                  <option value={2}>2 - Low</option>
                  <option value={1}>1 - Minor</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 min-h-[44px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(e) => setPinned(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-400 text-blue-600"
                  />
                  <span>Pin to Core</span>
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
                >
                  {submitting
                    ? 'Saving...'
                    : editingId
                    ? 'Update Memory'
                    : 'Save Memory'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Search, Tier & Category Filters */}
        <div className="space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <label htmlFor="memory-search" className="sr-only">
                Search persistent memories
              </label>
              <input
                id="memory-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search memories by keyword or tag..."
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800"
              role="group"
              aria-label="Filter memories by tier"
            >
              {TIERS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTierFilter(t.id)}
                  aria-pressed={tierFilter === t.id}
                  className={`min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    tierFilter === t.id
                      ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800"
              role="group"
              aria-label="Filter memories by category"
            >
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryFilter(c.id)}
                  aria-pressed={categoryFilter === c.id}
                  className={`min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === c.id
                      ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {(search.trim() || tierFilter !== 'all' || categoryFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTierFilter('all');
                  setCategoryFilter('all');
                }}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap"
              >
                Clear filters
              </button>
            )}
          </div>
        </div>

        {/* Memory Records List */}
        {scoredResults.length === 0 ? (
          <div className="p-10 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No memories match your current filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setTierFilter('all');
                setCategoryFilter('all');
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-200"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {scoredResults.map(({ memory: mem, score, matchedTerms }) => (
              <article
                key={mem.id}
                className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white leading-snug">
                      {mem.title}
                    </h3>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditForm(mem)}
                        aria-label={`Edit memory ${mem.title}`}
                        className="min-h-[40px] min-w-[40px] rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 inline-flex items-center justify-center transition-colors"
                      >
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onTogglePin(mem)}
                        aria-label={
                          mem.pinned
                            ? `Unpin ${mem.title}`
                            : `Pin ${mem.title}`
                        }
                        aria-pressed={mem.pinned}
                        className={`min-h-[40px] min-w-[40px] rounded-lg inline-flex items-center justify-center transition-colors ${
                          mem.pinned
                            ? 'text-amber-600 dark:text-amber-400 bg-amber-500/10'
                            : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                      >
                        <Pin className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmForgetId(mem.id)}
                        aria-label={`Forget memory ${mem.title}`}
                        className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-red-500/60 text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400 text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Forget this</span>
                      </button>
                    </div>
                  </div>

                  {confirmForgetId === mem.id && (
                    <div
                      data-testid={`confirm-forget-${mem.id}`}
                      className="p-2.5 rounded-xl border border-red-500/40 bg-red-500/10 text-xs flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="text-red-800 dark:text-red-200">
                        Permanently forget &ldquo;{mem.title}&rdquo;?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteMemory(mem.id);
                            setConfirmForgetId(null);
                            setVaultNotice(`Forgot "${mem.title}" and removed it from storage.`);
                          }}
                          className="min-h-[32px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium"
                        >
                          Confirm Forget
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmForgetId(null)}
                          className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {mem.content}
                  </p>
                  {search.trim() && score > 0 && (
                    <div className="text-[11px] font-mono text-blue-600 dark:text-blue-400">
                      {matchedTerms.length > 0
                        ? `Matched: ${matchedTerms.join(', ')} · `
                        : ''}
                      Score {score.toFixed(1)}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div className="flex items-center gap-1.5 font-mono tabular-nums">
                    <span className="capitalize">{mem.tier}</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize">{mem.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>Imp {mem.importance}/5</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {mem.accessCount}{' '}
                      {mem.accessCount === 1 ? 'recall' : 'recalls'}
                    </span>
                  </div>
                  {mem.tags.length > 0 && (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {mem.tags.join(' · ')}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
