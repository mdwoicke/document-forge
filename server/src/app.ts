// Builds the Express app and the shared Ctx. Does not listen: index.ts (or a test) does that.
import express from 'express';
import type { Express, Request, Response, NextFunction, RequestHandler } from 'express';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from './context.ts';
import type { Role, User, Project } from '../../shared/types.ts';
import type { ProviderHub } from './providers/types.ts';
import { openDb } from './db/open.ts';
import { createRepo, type CoreRepo } from './db/repo.ts';
import { loadSecretKey } from './auth/crypto.ts';
import { createUserStore, createLoginLimiter, bootstrapUsers, SESSION_COOKIE, SESSION_TTL_MS, type UserStore, type LoginLimiter, type FirstRun } from './auth/users.ts';
import { register as registerCore } from './routes/core.ts';

export const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));
export const DEFAULT_AREAS = ['intake', 'pipeline', 'documents', 'plan', 'jira', 'automation', 'results', 'governance', 'sample', 'assume', 'share', 'share-replies', 'pins', 'generations', 'wall', 'longpoles', 'split', 'flowedit', 'storyboard', 'refresh', 'decisions', 'changes', 'tracelinks', 'tracematrix', 'gates', 'objectives', 'holds', 'questionqueue', 'waitmap', 'flow-export', 'reqregister', 'reqcheck', 'reqfeatures', 'reqjira', 'reqforms', 'reqflows', 'reqplan', 'reqwriteback', 'reqbaseline', 'ask', 'hometiles', 'rewind', 'ruleplay', 'tradedesk', 'lasso', 'quickfire'];

export type ApiCode = Parameters<Ctx['fail']>[1];
const STATUS: Record<ApiCode, number> = {
  unauthenticated: 401, forbidden: 403, 'not-found': 404, invalid: 400, conflict: 409,
  'provider-unavailable': 503, 'jira-unreachable': 502, internal: 500,
};

export interface AreaStatus { name: string; state: 'mounted' | 'missing' | 'failed'; error?: string }

/** Ctx plus the core-only pieces the core routes use. Other areas see plain Ctx. */
export interface CoreCtx extends Ctx {
  repo: CoreRepo;
  users: UserStore;
  limiter: LoginLimiter;
  version: string;
  areas: AreaStatus[];
  firstRun?: FirstRun;
  /** The provider hub, when server/src/providers/index.ts loaded. */
  providers?: ProviderHub;
  /** The user for a request with a valid session cookie, or undefined. Never responds. */
  currentUser(req: Request): User | undefined;
  /** The caller's address: CF-Connecting-IP when the request comes through the local tunnel, else the socket address. */
  clientAddress(req: Request): string;
  /** True when a local proxy (the tunnel) says the browser connected over HTTPS. */
  viaHttps(req: Request): boolean;
  setSessionCookie(res: Response, token: string): void;
  clearSessionCookie(res: Response): void;
  log(line: string): void;
}

export interface CreateAppOptions {
  dataDir?: string;
  port?: number;
  /** Area route files to mount from ./routes (default: every area). Pass [] in core tests. */
  areas?: string[];
  /** Load the provider hub from ./providers/index.ts (default true). */
  providers?: boolean;
  /** Suppress request and area logging (default: true under vitest). */
  quiet?: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const isLoopback = (addr: string | undefined) => !!addr && LOOPBACK.has(addr);
const header = (req: Request, name: string) => { const v = req.headers[name]; return (Array.isArray(v) ? v[0] : v)?.trim() || undefined; };

/** Paths a session that must change its password may still use. */
const PASSWORD_CHANGE_PATHS = new Set(['/api/auth/password', '/api/auth/me']);

/** The built web app to serve: FORGE_WEB_DIST when it is set to a folder with an index.html (a test build), else web/dist. */
export function webDistDir(log: (line: string) => void = () => undefined): string {
  const fallback = join(ROOT_DIR, 'web', 'dist');
  const custom = process.env.FORGE_WEB_DIST?.trim();
  if (!custom) return fallback;
  if (existsSync(join(custom, 'index.html'))) return resolve(custom);
  log(`FORGE_WEB_DIST has no index.html (${custom}), so the web app is served from ${fallback}.`);
  return fallback;
}

/** sha256 CSP sources for every inline <script> in the built index.html (the pre-paint theme script). */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    out.push(`'sha256-${createHash('sha256').update(m[1].replace(/\r\n?/g, '\n'), 'utf8').digest('base64')}'`);
  }
  return out;
}

/** The Content-Security-Policy for the app. Styles allow inline: diagrams and the QR code are SVG with style attributes. */
export function contentSecurityPolicy(scriptHashes: string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self'${scriptHashes.length ? ' ' + scriptHashes.join(' ') : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

/** Import each ./routes/<name>.ts that exists and call its register(app, ctx). A broken area is logged and skipped. */
export async function mountAreas(app: Express, ctx: Ctx, dir: URL, names: string[], log: (line: string) => void, ext = '.ts'): Promise<AreaStatus[]> {
  const out: AreaStatus[] = [];
  for (const name of names) {
    const url = new URL(`${name}${ext}`, dir);
    if (!existsSync(fileURLToPath(url))) { out.push({ name, state: 'missing' }); continue; }
    let mod: Record<string, unknown>;
    try {
      mod = await import(url.href);
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      log(`[areas] routes/${name}${ext} could not be loaded and is skipped: ${msg}`);
      out.push({ name, state: 'failed', error: msg });
      continue;
    }
    const reg = (mod.register ?? mod.default) as ((app: Express, ctx: Ctx) => unknown) | undefined;
    if (typeof reg !== 'function') {
      log(`[areas] routes/${name}${ext} does not export register(app, ctx) and is skipped.`);
      out.push({ name, state: 'failed', error: 'No register export.' });
      continue;
    }
    try {
      await reg(app, ctx);
      out.push({ name, state: 'mounted' });
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      log(`[areas] routes/${name}${ext} failed while registering and is skipped: ${msg}`);
      out.push({ name, state: 'failed', error: msg });
    }
  }
  return out;
}

export async function createApp(opts: CreateAppOptions = {}): Promise<{ app: Express; ctx: CoreCtx; close: () => void }> {
  const quiet = opts.quiet ?? !!process.env.VITEST;
  const log = (line: string) => { if (!quiet) console.log(line); };
  const dataDir = opts.dataDir ?? (process.env.FORGE_DATA_DIR || process.env.FORGE_DATA || join(ROOT_DIR, 'data'));
  const db: DatabaseSync = openDb(dataDir);
  const repo = createRepo(db, { secretKey: loadSecretKey(dataDir) });
  const users = createUserStore(db);
  users.purgeExpired();
  const firstRun = bootstrapUsers(users, dataDir, process.env.FORGE_DEMO_PASSWORD || undefined);
  let version = '0.0.0';
  try { version = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8')).version ?? version; } catch { /* keep default */ }

  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const reqUsers = new WeakMap<Request, User | null>();

  const cookieAttrs = (res: Response) => `Path=/; HttpOnly; SameSite=Lax${res.req && ctx.viaHttps(res.req) ? '; Secure' : ''}`;
  const ctx: CoreCtx = {
    db, repo, dataDir, rootDir: ROOT_DIR, port: opts.port ?? 4850,
    users, limiter: createLoginLimiter(), version, areas: [], log,
    currentUser(req) {
      if (reqUsers.has(req)) return reqUsers.get(req) ?? undefined;
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const u = users.session(token) ?? null;
      reqUsers.set(req, u);
      return u ?? undefined;
    },
    clientAddress(req) {
      const peer = req.socket?.remoteAddress ?? '';
      const cf = isLoopback(peer) ? header(req, 'cf-connecting-ip') : undefined;
      return (cf ?? peer ?? 'unknown').slice(0, 64) || 'unknown';
    },
    viaHttps(req) {
      return isLoopback(req.socket?.remoteAddress) && (header(req, 'x-forwarded-proto') ?? '').toLowerCase() === 'https';
    },
    setSessionCookie(res, token) {
      res.append('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttrs(res)}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
    },
    clearSessionCookie(res) {
      res.append('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttrs(res)}; Max-Age=0`);
    },
    requireRole(...roles: Role[]): RequestHandler {
      return (req, res, next) => {
        const u = ctx.currentUser(req);
        if (!u) return ctx.fail(res, 'unauthenticated', 'Sign in to continue. Your session may have expired.');
        if (u.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(req.path)) {
          return ctx.fail(res, 'forbidden', 'Choose a new password before you continue. This account still has its first-run password.', { passwordChangeRequired: true });
        }
        if (roles.length && !roles.includes(u.role)) {
          return ctx.fail(res, 'forbidden', `Your role (${u.role}) cannot do this. It needs one of: ${roles.join(', ')}.`);
        }
        // Sliding session: re-issue the cookie with a fresh 12-hour lifetime.
        const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        if (token && !res.headersSent) ctx.setSessionCookie(res, token);
        next();
      };
    },
    user(req) {
      const u = ctx.currentUser(req);
      if (!u) throw Object.assign(new Error('No signed-in user on this request.'), { code: 'unauthenticated' });
      return u;
    },
    fail(res, code, message, detail) {
      if (res.headersSent) return;
      const body: { error: { code: ApiCode; message: string; detail?: unknown } } = { error: { code, message } };
      if (detail !== undefined) body.error.detail = detail;
      res.status(STATUS[code] ?? 500).json(body);
    },
    project(req: Request, res: Response): Project | undefined {
      const key = String(req.params.p ?? '');
      const p = key ? repo.getProject(key) : undefined;
      if (!p) { ctx.fail(res, 'not-found', `There is no project called ${key || '(blank)'}.`); return undefined; }
      return p;
    },
    h(fn) {
      return (req, res, next) => {
        let out: unknown;
        try { out = fn(req, res, next); } catch (err) { return handleError(err, req, res); }
        if (out && typeof (out as Promise<unknown>).then === 'function') (out as Promise<unknown>).catch((err) => handleError(err, req, res));
      };
    },
    emit(topic, payload) { bus.emit(topic, payload); },
    on(topic, fn) { bus.on(topic, fn); return () => { bus.off(topic, fn); }; },
  };
  if (firstRun) ctx.firstRun = firstRun;

  const KNOWN = new Set(Object.keys(STATUS));
  function handleError(err: unknown, req: Request, res: Response) {
    const e = err as { code?: string; message?: string; detail?: unknown; status?: number; type?: string };
    if (e?.type === 'entity.parse.failed') return ctx.fail(res, 'invalid', 'The request body is not valid JSON.');
    if (e?.type === 'entity.too.large') return ctx.fail(res, 'invalid', 'The request body is larger than the 25 MB limit.');
    if (e?.code && KNOWN.has(e.code) && e.code !== 'internal') return ctx.fail(res, e.code as ApiCode, e.message ?? 'The request failed.', e.detail);
    console.error(`[error] ${req.method} ${req.path}: ${e?.message ?? String(err)}`);
    ctx.fail(res, 'internal', 'Something went wrong on the server. The error has been logged; try again, and tell an admin if it keeps happening.');
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  // Security headers on every response. The CSP allows the built index.html's inline theme script by
  // hash; the hash is recomputed when the file changes (a rebuild while the server runs).
  const dist = webDistDir(log);
  const indexHtml = join(dist, 'index.html');
  let csp = { mtime: -1, value: contentSecurityPolicy([]) };
  const currentCsp = () => {
    let mtime = 0;
    try { mtime = statSync(indexHtml).mtimeMs; } catch { mtime = 0; }
    if (mtime !== csp.mtime) {
      let hashes: string[] = [];
      try { if (mtime) hashes = inlineScriptHashes(readFileSync(indexHtml, 'utf8')); } catch { hashes = []; }
      csp = { mtime, value: contentSecurityPolicy(hashes) };
    }
    return csp.value;
  };
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', currentCsp());
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (ctx.viaHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // API answers (project data, exports, downloads) are never kept in a browser or proxy cache
    if (req.path === '/api' || req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Cross-site request check: an API call that changes something must come from this site's own pages.
  // A request without an Origin header (scripts, tests, same-origin GETs) passes; cookies are SameSite=Lax too.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = header(req, 'origin');
    if (origin === undefined) return next();
    let host = '';
    try { host = new URL(origin).host.toLowerCase(); } catch { host = ''; }
    const allowed = [header(req, 'host'), isLoopback(req.socket?.remoteAddress) ? header(req, 'x-forwarded-host') : undefined]
      .filter((h): h is string => !!h).map((h) => h.toLowerCase());
    if (host && allowed.includes(host)) return next();
    ctx.fail(res, 'forbidden', 'This request came from another website, so it was refused. Open Document Forge directly and try again.');
  });
  app.use((req, res, next) => {
    // Request log: method, path, status, time and user. Never bodies, cookies, query strings or headers.
    if (!req.path.startsWith('/api/')) return next();
    const t0 = performance.now();
    const path = req.path;
    res.on('finish', () => {
      const u = reqUsers.get(req);
      log(`${req.method} ${path} ${res.statusCode} ${Math.round(performance.now() - t0)}ms${u ? ` ${u.username}` : ''}`);
    });
    next();
  });
  app.use(express.json({ limit: '25mb' }));

  registerCore(app, ctx);

  if (opts.providers !== false && existsSync(fileURLToPath(new URL('./providers/index.ts', import.meta.url)))) {
    try {
      const mod = await import(new URL('./providers/index.ts', import.meta.url).href);
      const make = mod.makeProviderHub ?? mod.createProviderHub ?? mod.default;
      if (typeof make === 'function') ctx.providers = make(ctx) as ProviderHub;
      if (ctx.providers && existsSync(fileURLToPath(new URL('./providers/routes.ts', import.meta.url)))) {
        const routes = await import(new URL('./providers/routes.ts', import.meta.url).href);
        if (typeof routes.providerRoutes === 'function') routes.providerRoutes(app, ctx, ctx.providers);
      }
    } catch (err) {
      log(`[areas] the provider hub could not be loaded and model stages will be unavailable: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  ctx.areas = await mountAreas(app, ctx, new URL('./routes/', import.meta.url), opts.areas ?? DEFAULT_AREAS, log);

  app.use('/api', (req, res) => ctx.fail(res, 'not-found', `There is no API endpoint ${req.method} ${req.baseUrl}${req.path}.`));

  if (existsSync(join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-cache');
      // With root, only 'index.html' is checked for dot segments, so the app still serves from a checkout under a dot-folder (e.g. .claude/worktrees).
      res.sendFile('index.html', { root: dist });
    });
  } else {
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.status(200).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Document Forge</title></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;line-height:1.5">
<h1>Document Forge</h1>
<p>The server is running, but the web app has not been built yet.</p>
<p>Stop the server, run <code>npm run build</code> in the project folder, then start it again with <code>npm start</code> (or <code>start.cmd</code>).</p>
</body></html>`);
    });
  }

  // Errors thrown by middleware, including malformed JSON bodies.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => handleError(err, req, res));

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    bus.removeAllListeners();
    try { db.close(); } catch { /* already closed */ }
  };
  return { app, ctx, close };
}

