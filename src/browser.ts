// The browser opener: a player who has just started the app wants to look at the wall, not type an
// address into a browser, so once the server is listening the app asks this machine's browser to
// open the console and the wall. Whether that worked is a fact the console reports rather than a
// line the player may have run with `LOG_LEVEL=error` — one answer, two places that print it.
//
// The addresses it opens carry that page's own token from `.env`, because the opened address is
// what a browser has to be able to reach on its own: `askedFor` writes the same `?token=` the
// player copies off the console, and no page needs a redirect to find itself. A page with no token
// in `.env` is still never opened — there is nothing to ask a browser for until that file gives the
// page an address — and the refusal names the key to add first. Both tokens are registered as
// secrets, so neither one reaches the log or a commit; the token is inside the address the opener
// is handed rather than beside it, which is what the card and the docs call it — a token travels
// inside the address, never as a second argument.
//
// Which pages are opened at all is the player's choice — `both`, the console, the wall, or
// neither — and `askedFor` is the only thing that turns a choice into addresses, so the app, the
// boot log and the card cannot describe three different launches.

import { spawn } from 'node:child_process';

/**
 * What the launch did. The boot log and the console card both print `note`, so the wording the
 * player reads is the same in both places, and `opened`/`program` are the parts a card answers
 * row by row.
 */
export interface LaunchAnswer {
  /** Whether any page was started. */
  started: boolean;
  /** The addresses a browser was started for, in the order they were asked. */
  opened: string[];
  /** The program this machine was asked to run, or `''` when no program was chosen. */
  program: string;
  /** What happened, in the player's words. */
  note: string;
}

/**
 * One launch, both halves: the switch (which pages the app opens at launch) and the answer for the
 * launch that already happened. The console card prints both, so the page cannot say one thing
 * about the option and another about what happened.
 */
export interface LaunchDetail {
  mode: LaunchMode;
  answer: LaunchAnswer;
}

/** A page to open: named in words so a failure can be reported in prose, and addressed so the
 * browser can reach it. */
export interface PageTarget {
  label: string;
  url: string;
}

/**
 * Which pages a launch opens. The list is the one the choice is checked against, and the words
 * below are the console card's, so a card cannot offer a mode the app would read differently.
 * `none` is the answer for a player who runs the app on a machine with no browser in front of
 * them — a streaming box, where the wall is composed by the other box's camera.
 */
export type LaunchMode = 'both' | 'control' | 'overlay' | 'none';
/** The choices, in the order the console card shows them. */
export const LAUNCH_MODES: LaunchMode[] = ['both', 'control', 'overlay', 'none'];

/**
 * A mode in words, for the boot log and anything else that has to name the choice to a player.
 * The card spells the same choice in its button labels; one vocabulary is what keeps an option and a
 * result from ever being read as two different things.
 */
export function modeWords(mode: LaunchMode): string {
  return mode === 'both'
    ? 'both pages'
    : mode === 'control'
      ? 'the console only'
      : mode === 'overlay'
        ? 'the wall only'
        : 'neither page';
}

interface BrowserProgram {
  command: string;
  /** The arguments that come before the address. */
  args: string[];
  /** Windows `cmd.exe` needs the empty title and the URL passed verbatim, quotes included. */
  windowsVerbatim?: boolean;
}

/**
 * The one place that decides what program answers "open this address". A player's own program wins:
 * `BROWSER_OPENER` is the program to run with the address as its single argument, which is the
 * shape every one of these takes. Otherwise the machine's own launcher does the job — and a
 * Windows player's browser is whatever the registered `start` hands over, so the app never picks a
 * browser the player did not.
 */
export function browserProgram(opener: string, platform: string): BrowserProgram {
  if (opener) return {command: opener, args: []};
  if (platform === 'win32') {
    // `start` opens the address in the registered browser. The empty quoted title keeps `start`
    // from reading the address as the window title, and `/b` avoids a console window. `/d` is
    // NOT a title flag — it takes a directory argument and would consume the URL as that path.
    return {command: 'cmd.exe', args: ['/c', 'start', '""', '/b'], windowsVerbatim: true};
  }
  if (platform === 'darwin') return {command: 'open', args: []};
  return {command: 'xdg-open', args: []};
}

/** Optional spawn settings the platform launcher needs (Windows `cmd.exe` verbatim quoting). */
export interface LaunchSpawnOptions {
  windowsVerbatim?: boolean;
}

/** The process starter. Tests hand a sink instead, so a unit test starts no real browser. */
export type SpawnProcess = (command: string, args: string[], options?: LaunchSpawnOptions) => Promise<void>;

export interface BrowserOptions {
  /** The program to run with the address as its single argument (`BROWSER_OPENER`). */
  opener?: string;
  /** The seam a test hands instead of starting a real process. */
  spawn?: SpawnProcess;
  /** The platform to choose the opener for; tests pass `win32` to inspect the Windows invocation. */
  platform?: string;
  /** How long a still-running opener is given to exit before it is treated as launched. */
  settleMs?: number;
}

/** Why a spawn failed, in the words a player can act on. gRPC's own status text never belongs here. */
function failureReason(error: unknown, command: string): string {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const record = error as {code?: string; message?: string};
    if (record.code === 'ENOENT') return `there is no ${command} on this machine's path`;
    if (record.message) return record.message;
  }
  return `the launch stopped and this machine gave no reason (${command})`;
}

/**
 * The answer for a launch that was never attempted: the reason is what the player has to change
 * before proceeding — a switch off in `.env`, or a page token the app would have had to put in the
 * address — so the boot log and the console card print the same sentence rather than two wording.
 */
export function notLaunched(reason: string): LaunchAnswer {
  return {started: false, opened: [], program: '', note: reason};
}

/**
 * The pages a launch mode asks a browser for, in the order it asks. A page is named in words
 * (`the console`, `the wall`) — the same names the console card's rows use — and addressed by the
 * address that carries that page's own token from `.env`, which is the only address a browser can
 * reach on its own and the same one the card hands over. A page whose token is empty has no
 * address: it is left out of `targets` and named in `missing` by the key the player adds to `.env`,
 * because a refusal the card and the boot log both print has to name something actionable. The
 * token is written into the address the way a URL is written, which is why it needs no quoting by
 * a shell; it is still the player's own token, registered as a secret before anything prints it.
 */
export function askedFor(
  mode: LaunchMode,
  base: string,
  tokens: {control: string; overlay: string},
): {targets: PageTarget[]; missing: string[]} {
  const wanted: {label: string; page: 'control' | 'overlay'}[] =
    mode === 'both'
      ? [{label: 'the console', page: 'control'}, {label: 'the wall', page: 'overlay'}]
      : mode === 'control'
        ? [{label: 'the console', page: 'control'}]
        : mode === 'overlay'
          ? [{label: 'the wall', page: 'overlay'}]
          : [];
  const targets: PageTarget[] = [];
  const missing: string[] = [];
  for (const want of wanted) {
    const token = want.page === 'control' ? tokens.control : tokens.overlay;
    if (token === '') {
      missing.push(want.page === 'control' ? 'CONTROL_TOKEN' : 'OVERLAY_TOKEN');
      continue;
    }
    targets.push({label: want.label, url: `${base}/${want.page}?token=${encodeURIComponent(token)}`});
  }
  return {targets, missing};
}

/**
 * Ask the browser, wait for the launcher to finish, and only call it success when the program
 * exited cleanly. A launcher that cannot find a browser or gets a bad argument exits non-zero with
 * the reason on stderr; previously the spawn event alone was treated as success, so Windows `cmd
 * start` reported pages open even when nothing reached a browser. A browser started directly stays
 * running, so a child still alive after `settleMs` is detached and treated as launched rather than
 * holding the app's boot hostage.
 */
function defaultSpawn(command: string, args: string[], options: LaunchSpawnOptions = {}, settleMs = 2000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: options.windowsVerbatim === true,
    });
    let stderr = '';
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== undefined) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      // Still alive: likely a browser that keeps its window open. Let it live without holding
      // this process's event loop open, and treat the launch as started.
      child.stderr?.destroy();
      child.unref();
      finish();
    }, settleMs);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 2048) stderr += chunk.slice(0, 2048 - stderr.length);
    });
    child.once('error', (error: Error) => finish(error));
    // Wait for `close`, not `exit`: stderr's last chunk can arrive after the process exits, and
    // the reason a launcher failed is often the last line it printed.
    child.once('close', (code, signal) => {
      if (settled) return;
      if (code === 0) {
        finish();
        return;
      }
      const detail = stderr.trim().split(/\r?\n/).filter((line) => line !== '').pop() ?? '';
      const status = code !== null ? `exited with code ${code}` : `was stopped by ${signal ?? 'a signal'}`;
      finish(new Error(detail === '' ? status : `${status}: ${detail}`));
    });
  });
}

/**
 * Open the pages, one at a time, and stop at the first one that could not be started: the reason
 * names the program and which page failed, so a player who has no `xdg-open` is reading an
 * instruction, not a stack. A page is named in words in the note and by its address in `opened`,
 * because the note is printed as prose by the boot log and the card alike — a token belongs in an
 * address, never in a sentence.
 */
export async function launchBrowser(targets: PageTarget[], options: BrowserOptions): Promise<LaunchAnswer> {
  const program = browserProgram(options.opener ?? '', options.platform ?? process.platform);
  const start = options.spawn ?? ((command: string, args: string[], spawnOptions?: LaunchSpawnOptions) =>
    defaultSpawn(command, args, spawnOptions, options.settleMs));
  const opened: string[] = [];
  for (const target of targets) {
    try {
      const url = program.windowsVerbatim === true ? `"${target.url.replaceAll('"', '')}"` : target.url;
      const spawnOptions: LaunchSpawnOptions | undefined = program.windowsVerbatim === true
        ? {windowsVerbatim: true}
        : undefined;
      await start(program.command, [...program.args, url], spawnOptions);
      opened.push(target.url);
    } catch (error) {
      const already = opened.length === 0 ? '' : ` ${opened.length} of ${targets.length} page(s) had already opened.`;
      return {
        started: opened.length > 0,
        opened,
        program: program.command,
        note: `${program.command} could not open ${target.label}: ${failureReason(error, program.command)}.${already}`,
      };
    }
  }
  return {
    started: opened.length > 0,
    opened,
    program: program.command,
    note: opened.length === 0
      ? 'No page was asked for, so nothing was opened.'
      : `Opened ${opened.length} of ${targets.length} page(s) through ${program.command}.`,
  };
}
