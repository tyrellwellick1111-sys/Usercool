import { redactSecretPatterns } from '../src/shared/providerUtils.ts';
import { isValidHttpUrl, sanitizeText } from '../src/shared/jarvisLogic.ts';
import type { GroundingSource } from '../src/shared/types.ts';

export const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
export const DEFAULT_TAVILY_TIMEOUT_MS = 15_000;

export interface TavilySearchResult {
  title: string;
  url: string;
  content: string;
  score?: number;
  publishedDate?: string;
}

export interface TavilySearchResponse {
  ok: true;
  query: string;
  answer?: string;
  results: TavilySearchResult[];
  sources: GroundingSource[];
  formattedContext: string;
}

export interface TavilySearchError {
  ok: false;
  query: string;
  error: string;
  statusCode?: number;
  notConfigured?: boolean;
}

export type TavilySearchOutcome = TavilySearchResponse | TavilySearchError;

export function readEnvTavilyKey(): string {
  const raw = process.env.TAVILY_API_KEY?.trim() ?? '';
  if (!raw || raw === 'MY_TAVILY_API_KEY') return '';
  return raw;
}

export function isTavilyConfigured(apiKey?: string): boolean {
  const key = (apiKey ?? readEnvTavilyKey()).trim();
  return Boolean(key && key !== 'MY_TAVILY_API_KEY');
}

export function formatTavilyResultsForPrompt(
  query: string,
  results: TavilySearchResult[],
  answer?: string
): string {
  const lines: string[] = [
    `LIVE WEB SEARCH RESULTS (provider: Tavily, query: "${sanitizeText(query, 140)}"):`,
  ];
  if (answer) {
    lines.push(`Tavily summary: ${sanitizeText(answer, 600)}`);
  }
  results.forEach((r, idx) => {
    lines.push(
      `[${idx + 1}] ${r.title}${r.publishedDate ? ` (${r.publishedDate})` : ''}\nURL: ${r.url}\nSnippet: ${r.content}`
    );
  });
  lines.push(
    'GROUNDING RULE: Answer strictly using the live Tavily search results above. Include a Sources section listing only these exact URLs. Never invent URLs or present older training knowledge as live results.'
  );
  return lines.join('\n\n');
}

export async function searchTavily(params: {
  query: string;
  maxResults?: number;
  searchDepth?: 'basic' | 'advanced';
  includeAnswer?: boolean;
  timeoutMs?: number;
  apiKey?: string;
  fetchFn?: typeof fetch;
}): Promise<TavilySearchOutcome> {
  const query = sanitizeText(params.query, 400);
  if (!query) {
    return { ok: false, query: '', error: 'Search query is empty.' };
  }

  const apiKey = (params.apiKey ?? readEnvTavilyKey()).trim();
  if (!apiKey || apiKey === 'MY_TAVILY_API_KEY') {
    return {
      ok: false,
      query,
      notConfigured: true,
      error: 'TAVILY_API_KEY is not configured in server environment secrets.',
    };
  }

  const maxResults = Math.min(8, Math.max(1, params.maxResults ?? 5));
  const searchDepth = params.searchDepth === 'advanced' ? 'advanced' : 'basic';
  const timeoutMs = params.timeoutMs ?? DEFAULT_TAVILY_TIMEOUT_MS;
  const fetchFn = params.fetchFn ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(TAVILY_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: searchDepth,
        max_results: maxResults,
        include_answer: params.includeAnswer !== false,
      }),
      signal: controller.signal,
    });

    const payload = (await res.json().catch(() => ({}))) as {
      answer?: unknown;
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        score?: unknown;
        published_date?: unknown;
      }>;
      detail?: { error?: unknown } | unknown;
      error?: unknown;
    };

    if (!res.ok) {
      const rawMsg =
        typeof payload?.error === 'string'
          ? payload.error
          : typeof (payload?.detail as { error?: unknown } | undefined)?.error === 'string'
            ? String((payload.detail as { error?: unknown }).error)
            : typeof payload?.detail === 'string'
              ? payload.detail
              : `HTTP ${res.status}`;
      const safeMsg = redactSecretPatterns(sanitizeText(rawMsg, 200));
      return {
        ok: false,
        query,
        statusCode: res.status,
        error:
          res.status === 429
            ? `Tavily free monthly credit limit reached (HTTP 429): ${safeMsg}`
            : res.status === 401 || res.status === 403
              ? `Tavily API key rejected (HTTP ${res.status}): ${safeMsg}`
              : `Tavily search failed (HTTP ${res.status}): ${safeMsg}`,
      };
    }

    const rawResults = Array.isArray(payload.results) ? payload.results : [];
    const results: TavilySearchResult[] = [];
    const seenUrls = new Set<string>();

    for (const item of rawResults) {
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!url || !isValidHttpUrl(url) || seenUrls.has(url)) continue;
      seenUrls.add(url);
      results.push({
        title: sanitizeText(item.title || url, 140) || url,
        url,
        content: sanitizeText(item.content || '', 600),
        ...(typeof item.score === 'number' ? { score: item.score } : {}),
        ...(typeof item.published_date === 'string' && item.published_date.trim()
          ? { publishedDate: sanitizeText(item.published_date, 40) }
          : {}),
      });
      if (results.length >= maxResults) break;
    }

    const sources: GroundingSource[] = results.map((r) => ({
      title: r.title,
      uri: r.url,
    }));
    const answer =
      typeof payload.answer === 'string' && payload.answer.trim()
        ? sanitizeText(payload.answer, 600)
        : undefined;

    if (results.length === 0) {
      return {
        ok: false,
        query,
        error: 'Tavily returned no live web results for this query.',
      };
    }

    return {
      ok: true,
      query,
      ...(answer ? { answer } : {}),
      results,
      sources,
      formattedContext: formatTavilyResultsForPrompt(query, results, answer),
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      query,
      error: isAbort
        ? `Tavily search timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : `Tavily search network error: ${redactSecretPatterns(sanitizeText(raw, 180))}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
