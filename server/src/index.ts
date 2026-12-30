// Entry point: node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning server/src/index.ts [--port 4850]
import type { Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { lanAddresses, qrTerminal } from './network.ts';
import { INTERNAL_USE_NOTICE } from './routes/core.ts';

function parsePort(argv: string[]): number {
  let raw: string | undefined = process.env.FORGE_PORT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') raw = argv[i + 1];
    else if (a.startsWith('--port=')) raw = a.slice('--port='.length);
  }
  if (raw === undefined || raw === '') return 4850;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    console.error(`The port "${raw}" is not a number between 0 and 65535. Start again with, for example, --port 4850.`);
    process.exit(2);
  }
  return n;
}

/** --data <dir> (or FORGE_DATA / FORGE_DATA_DIR) puts the database, uploads and secrets in another folder. */
function parseDataDir(argv: string[]): string | undefined {
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') raw = argv[i + 1];
    else if (a.startsWith('--data=')) raw = a.slice('--data='.length);
  }
  return raw ? resolve(raw) : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const port = parsePort(argv);
  const { app, ctx, close } = await createApp({ port, dataDir: parseDataDir(argv) });

  const server: Server = app.listen(port, '0.0.0.0');
  // Node 22.6 closes an idle connection after exactly 5 seconds, so a browser or proxy that reuses one at that moment gets a
  // reset (later versions add a grace period). Outlast the usual 60 second idle limit of a proxy instead.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Stop the other program, or start Document Forge on another port with --port <number>.`);
    else console.error(`The server could not start: ${err.message}`);
    close();
    process.exit(1);
  });
  server.on('listening', () => {
    const addr = server.address();
    const actual = typeof addr === 'object' && addr ? addr.port : port;
    ctx.port = actual;
    const lan = lanAddresses();
    const out: string[] = [];
    out.push('');
    out.push(`  Document Forge ${ctx.version}`);
    out.push(`  ${INTERNAL_USE_NOTICE}`);
    out.push('');
    out.push(`  This computer:  http://localhost:${actual}`);
    if (lan.length) {
      lan.forEach((a, i) => out.push(`  ${i === 0 ? 'On your network:' : '                '} http://${a.address}:${actual}   (${a.name}${a.virtual ? ', virtual adapter' : ''})`));
    } else {
      out.push('  On your network: no network adapter found. Teammates cannot reach this computer until it joins a network.');
    }
    out.push('');
    if (lan.length) {
      out.push(`  Scan to open http://${lan[0].address}:${actual} on a phone or tablet on the same network:`);
      out.push('');
      out.push(qrTerminal(`http://${lan[0].address}:${actual}`).split('\n').map((l) => '  ' + l).join('\n'));
      out.push('');
    }
    if (ctx.firstRun) {
      // Shown on this first start only. Later starts never print passwords.
      out.push('  First run: four accounts were created. Their passwords are shown once here and saved in');
      out.push(`  ${ctx.firstRun.path}`);
      for (const a of ctx.firstRun.accounts) out.push(`    ${a.username.padEnd(10)} ${a.password}`);
      if (ctx.firstRun.accounts.some((a) => ctx.users.byUsername(a.username)?.mustChangePassword)) {
        out.push('  Each account must choose a new password at its first sign-in. The file is deleted when the admin does.');
      }
    } else if (existsSync(join(ctx.dataDir, 'first-run-credentials.txt'))) {
      out.push(`  Accounts: the first-run passwords file is still at ${join(ctx.dataDir, 'first-run-credentials.txt')}.`);
      out.push('  Sign in as admin and change the admin password to delete it.');
    }
    const mounted = ctx.areas.filter((a) => a.state === 'mounted');
    if (mounted.length) out.push(`  Feature areas loaded: core, ${mounted.map((a) => a.name).join(', ')}.`);
    const failed = ctx.areas.filter((a) => a.state === 'failed');
    if (failed.length) out.push(`  Some features did not load: ${failed.map((a) => a.name).join(', ')}. See the messages above.`);
    out.push('');
    out.push('  Press Ctrl+C to stop.');
    out.push('');
    console.log(out.join('\n'));
  });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n  Stopping Document Forge (${signal})...`);
    const force = setTimeout(() => { close(); process.exit(0); }, 5000);
    force.unref();
    server.close(() => { close(); process.exit(0); });
    server.closeAllConnections?.();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGBREAK', () => shutdown('SIGBREAK'));
}

main().catch((err) => {
  console.error(`Document Forge could not start: ${(err as Error)?.message ?? String(err)}`);
  process.exit(1);
});
