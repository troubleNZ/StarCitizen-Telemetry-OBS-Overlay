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
    // `start` opens the address in the registered browser. `/d` means "do not set a window title",
    // and the empty title keeps `start` from reading the address as one.
    return {command: 'cmd', args: ['/c', 'start', '', '/d']};
  }
  if (platform === 'darwin') return {command: 'open', args: []};
  return {command: 'xdg-open', args: []};
}

/** The process starter. Tests hand a sink instead, so a unit test starts no real browser. */
export type SpawnProcess = (command: string, args: string[]) => Promise<void>;

export interface BrowserOptions {
  /** The program to run with the address as its single argument (`BROWSER_OPENER`). */
  opener?: string;
  /** The seam a test hands instead of starting a real process. */
  spawn?: SpawnProcess;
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
 * Ask the browser and do not wait for it: a browser the player is looking at keeps running, so the
 * child is detached and its output ignored. The only thing waited for is the spawn itself — a
 * program this machine does not have reports `error` there, before any process exists.
 */
function defaultSpawn(command: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {detached: true, stdio: 'ignore'});
    child.once('error', (error: Error) => reject(error));
    child.once('spawn', () => resolve());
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
  const program = browserProgram(options.opener ?? '', process.platform);
  const start = options.spawn ?? defaultSpawn;
  const opened: string[] = [];
  for (const target of targets) {
    try {
      await start(program.command, [...program.args, target.url]);
      opened.push(target.url);
    } catch (error) {
      return {
        started: opened.length > 0,
        opened,
        program: program.command,
        note: `${program.command} could not open ${target.label}: ${failureReason(error, program.command)}.`,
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
