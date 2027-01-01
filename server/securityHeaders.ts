import type { NextFunction, Request, Response } from 'express';

const PLACEHOLDER_URL_VALUES = new Set(['MY_APP_URL', 'undefined', 'null']);

export function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_URL_VALUES.has(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildAllowedOrigins(params: {
  requestProtocol?: string;
  requestHost?: string;
  env?: NodeJS.ProcessEnv;
}): Set<string> {
  const { requestProtocol = 'http', requestHost = '', env = process.env } = params;
  const allowed = new Set<string>();

  const cleanHost = requestHost.trim();
  if (cleanHost && /^[A-Za-z0-9.\-:\[\]]+$/.test(cleanHost)) {
    const proto = requestProtocol === 'https' ? 'https' : 'http';
    const selfOrigin = normalizeOrigin(`${proto}://${cleanHost}`);
    if (selfOrigin) allowed.add(selfOrigin);
    // Behind reverse proxies in dev or prod, allow both schemes ONLY for the exact request host
    const altProto = proto === 'https' ? 'http' : 'https';
    const altOrigin = normalizeOrigin(`${altProto}://${cleanHost}`);
    if (altOrigin) allowed.add(altOrigin);
  }

  for (const envVar of [env.APP_URL, env.RENDER_EXTERNAL_URL]) {
    const origin = normalizeOrigin(envVar);
    if (origin) allowed.add(origin);
  }

  if (typeof env.ALLOWED_ORIGINS === 'string' && env.ALLOWED_ORIGINS.trim()) {
    for (const entry of env.ALLOWED_ORIGINS.split(',')) {
      const origin = normalizeOrigin(entry);
      if (origin) allowed.add(origin);
    }
  }

  return allowed;
}

export function buildCspHeaderValue(opts: { isProd: boolean }): string {
  const { isProd } = opts;
  const scriptPolicy = isProd
    ? "script-src 'self' https://apis.google.com"
    : "script-src 'self' 'unsafe-inline' https://apis.google.com";
  const firebaseConnectOrigins = [
    'https://firestore.googleapis.com',
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://firebase.googleapis.com',
    'https://firebaseinstallations.googleapis.com',
    'https://apis.google.com',
    'https://www.googleapis.com',
  ].join(' ');
  const connectPolicy = isProd
    ? `connect-src 'self' ${firebaseConnectOrigins}`
    : `connect-src 'self' ws: wss: ${firebaseConnectOrigins}`;

  const directives = [
    "default-src 'self'",
    scriptPolicy,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "media-src 'self' data: blob:",
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
    connectPolicy,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];

  // Block clickjacking via iframe framing in production (keep AI Studio dev preview iframe working when !isProd)
  if (isProd) {
    directives.push("frame-ancestors 'none'");
  }

  return directives.join('; ');
}

export function applySecurityHeaders(
  req: Pick<Request, 'secure' | 'headers'>,
  res: { setHeader(name: string, value: string): unknown },
  opts: { isProd: boolean }
): void {
  const { isProd } = opts;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', buildCspHeaderValue({ isProd }));

  if (isProd) {
    res.setHeader('X-Frame-Options', 'DENY');
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (isProd || req.secure || forwardedProto === 'https') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }
}

export interface CorsCsrfDecision {
  allowed: boolean;
  statusCode?: 403;
  error?: string;
  allowOriginHeader?: string;
  isPreflight?: boolean;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function evaluateCorsAndCsrf(params: {
  method: string;
  originHeader?: string;
  refererHeader?: string;
  secFetchSiteHeader?: string;
  allowedOrigins: Set<string>;
}): CorsCsrfDecision {
  const method = params.method.toUpperCase();
  const isPreflight = method === 'OPTIONS';
  const isMutating = STATE_CHANGING_METHODS.has(method);

  const rawOrigin = params.originHeader?.trim() ?? '';
  if (rawOrigin) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!normalized || !params.allowedOrigins.has(normalized)) {
      return {
        allowed: false,
        statusCode: 403,
        error: 'Cross-origin request blocked by CORS policy.',
      };
    }
    return {
      allowed: true,
      allowOriginHeader: normalized,
      isPreflight,
    };
  }

  // No Origin header (e.g. non-browser client, same-origin GET, or preflight): still enforce Sec-Fetch-Site / Referer on mutating routes
  const secFetchSite = params.secFetchSiteHeader?.trim().toLowerCase() ?? '';
  if (isMutating && secFetchSite === 'cross-site') {
    return {
      allowed: false,
      statusCode: 403,
      error: 'Cross-site request blocked by CSRF policy.',
    };
  }

  if (isMutating && params.refererHeader?.trim()) {
    const refOrigin = normalizeOrigin(params.refererHeader);
    if (!refOrigin || !params.allowedOrigins.has(refOrigin)) {
      return {
        allowed: false,
        statusCode: 403,
        error: 'Cross-origin referer blocked by CSRF policy.',
      };
    }
  }

  return {
    allowed: true,
    isPreflight,
  };
}

export function createApiCorsAndCsrfMiddleware(opts?: { env?: NodeJS.ProcessEnv }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const host = req.get('x-forwarded-host') || req.get('host') || '';
    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const protocol = forwardedProto === 'https' || req.secure ? 'https' : 'http';

    const allowedOrigins = buildAllowedOrigins({
      requestProtocol: protocol,
      requestHost: host,
      env: opts?.env ?? process.env,
    });

    const decision = evaluateCorsAndCsrf({
      method: req.method,
      originHeader:
        typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      refererHeader:
        typeof req.headers.referer === 'string' ? req.headers.referer : undefined,
      secFetchSiteHeader:
        typeof req.headers['sec-fetch-site'] === 'string'
          ? req.headers['sec-fetch-site']
          : undefined,
      allowedOrigins,
    });

    if (!decision.allowed) {
      res.status(decision.statusCode ?? 403).json({
        error: decision.error ?? 'Request blocked by origin policy.',
      });
      return;
    }

    if (decision.allowOriginHeader) {
      res.setHeader('Access-Control-Allow-Origin', decision.allowOriginHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET, POST, PATCH, DELETE, OPTIONS'
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Jarvis-Private'
      );
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (decision.isPreflight) {
      res.status(204).end();
      return;
    }

    next();
  };
}
