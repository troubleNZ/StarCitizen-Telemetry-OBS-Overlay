import {test} from 'node:test';
import assert from 'node:assert';
import {askedFor, browserProgram, launchBrowser, notLaunched, type LaunchAnswer, type PageTarget} from '../src/browser.ts';
import type {BrowserOptions} from '../src/browser.ts';

/*
 * The opener layer's unit test. What this file proves is the choice of program per machine, which
 * pages a mode asks for and where their tokens go, the fact that a token is never passed as a
 * separate argument, and what a spawn failure answers. Which program actually opens a window
 * belongs to a player's machine: `cmd /c start` is not parseable here, and `xdg-open` is reached
 * but never flown.
 */

test('the opener program is chosen per platform', () => {
  const win = browserProgram('', 'win32');
  assert.equal(win.command, 'cmd.exe', 'Windows opens through its own launcher, not a bundled browser');
  assert.deepEqual(
    win.args,
    ['/c', 'start', '""', '/b'],
    'empty title, then /b, with no /d to swallow the URL as a starting directory',
  );
  assert.equal(win.windowsVerbatim, true, 'the quoted title and URL are passed to cmd.exe verbatim');
  assert.equal(win.args.includes('/d'), false, '/d takes a directory, so it must never precede the URL');

  const mac = browserProgram('', 'darwin');
  assert.equal(mac.command, 'open', 'and macOS gets its own word for the same');

  const linux = browserProgram('', 'linux');
  assert.equal(linux.command, 'xdg-open', 'a Linux desktop gets the one program that finds the default browser');
  assert.deepEqual(linux.args, [], 'and it is called with nothing but the address');

  const freebsd = browserProgram('', 'freebsd');
  assert.equal(freebsd.command, 'xdg-open', 'an unknown desktop still gets the standard launcher, not no opener at all');
});

test('the Windows launcher receives the quoted URL after the empty start title', async () => {
  const asked = askedFor('control', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  const calls: {command: string; args: string[]; options: unknown}[] = [];
  const answer: LaunchAnswer = await launchBrowser(asked.targets, {
    platform: 'win32',
    spawn: async (command: string, args: string[], options?: unknown) => {
      calls.push({command, args, options});
    },
  });
  assert.equal(answer.started, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'cmd.exe');
  assert.deepEqual(
    calls[0].args,
    ['/c', 'start', '""', '/b', '"http://127.0.0.1:3500/control?token=abcdef"'],
    'the URL is quoted and follows the empty window title; /d is absent',
  );
  assert.deepEqual(calls[0].options, {windowsVerbatim: true});
});

test('a player named opener is used exactly as typed', () => {
  const typed = browserProgram('/opt/my-browser', 'linux');
  assert.equal(typed.command, '/opt/my-browser', 'the path is used as it was written, on every machine');
  assert.deepEqual(typed.args, [], 'and it is called with nothing but the address');
});

/* The addresses carry each page's own token from `.env` now, because the opened address is the only
   the only thing that has to be true for a browser: `/control` and `/overlay` would be a lie to an app whose
   page needs a token to answer at all. So the invariant here is narrower and more honest than
   "no token in argv" — the token travels inside the address, never as a second argument, and
   `src/logger.ts` keeps it out of the log because both page tokens are registered as secrets at
   boot. A page with no token has no address at all, and is named by the key the player adds. */
test('a mode asks only the pages it names, each with its own token', () => {
  const both = askedFor('both', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  assert.deepEqual(
    both.targets,
    [
      {label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'},
      {label: 'the wall', url: 'http://127.0.0.1:3500/overlay?token=ghijkl'},
    ],
    'both pages, in the order the app asks for them, each named in the words the card uses',
  );
  assert.deepEqual(both.missing, [], 'with two tokens nothing is missing');

  const control = askedFor('control', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  assert.deepEqual(
    control.targets,
    [{label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'}],
    'the console only',
  );
  assert.deepEqual(control.missing, []);

  const wall = askedFor('overlay', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  assert.deepEqual(
    wall.targets,
    [{label: 'the wall', url: 'http://127.0.0.1:3500/overlay?token=ghijkl'}],
    'the wall only',
  );
  assert.deepEqual(wall.missing, []);

  const none = askedFor('none', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  assert.deepEqual(none.targets, [], 'and nothing at all');
  assert.deepEqual(none.missing, [], 'a mode that asks for nothing has nothing missing either');
});

test('a page with no token has no address, and names the key that gives it one', () => {
  const half = askedFor('both', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: ''});
  assert.deepEqual(
    half.targets,
    [{label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'}],
    'the page that has a token is still asked for',
  );
  assert.deepEqual(half.missing, ['OVERLAY_TOKEN'], 'and the one that has none names the key to add');

  const empty = askedFor('both', 'http://127.0.0.1:3500', {control: '', overlay: ''});
  assert.deepEqual(empty.targets, [], 'with neither token there is nothing to ask for');
  assert.deepEqual(empty.missing, ['CONTROL_TOKEN', 'OVERLAY_TOKEN'], 'both keys are named');
});

test('a token belongs to the address, never a second argument', async () => {
  const asked = askedFor('both', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  const targets: PageTarget[] = asked.targets;
  const calls: {command: string; args: string[]}[] = [];
  const answer: LaunchAnswer = await launchBrowser(
    targets,
    {
      spawn: async (command: string, args: string[]) => {
        calls.push({command, args});
      },
    } as BrowserOptions,
  );

  assert.equal(answer.started, true);
  assert.equal(answer.opened.length, 2, 'each page was asked for');
  assert.equal(answer.note.includes('Opened 2 of 2'), true, 'and the answer counts what it opened, which is what the card prints');
  assert.equal(answer.program, 'xdg-open', 'the answer names what it ran, so the card can say the same');
  assert.equal(calls.length, 2, 'one call per page, not one call for both');
  for (const call of calls) {
    assert.equal(call.command, 'xdg-open');
    assert.equal(call.args.length, 1, 'the address is the only argument, so no token is a separate one');
    assert.equal(call.args[0].includes('token='), true, 'the token belongs to the address the page needs it in');
  }
});

test('a mode opens only its own page', async () => {
  const asked = askedFor('overlay', 'http://127.0.0.1:3500', {control: 'abcdef', overlay: 'ghijkl'});
  const seen: string[] = [];
  const answer: LaunchAnswer = await launchBrowser(
    asked.targets,
    {
      spawn: async (_command: string, args: string[]) => {
        seen.push(args[0]);
      },
    } as BrowserOptions,
  );
  assert.equal(answer.opened.length, 1, 'one page only — the wall');
  assert.deepEqual(answer.opened, ['http://127.0.0.1:3500/overlay?token=ghijkl']);
  assert.equal(seen.length, 1, 'and the opener was asked once, not twice');
});

test('a program this machine lacks stops the launch, and the reason names it', async () => {
  let calls = 0;
  const answer: LaunchAnswer = await launchBrowser(
    [
      {label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'},
      {label: 'the wall', url: 'http://127.0.0.1:3500/overlay?token=ghijkl'},
    ],
    {
      opener: 'nothing-a-browser-here',
      spawn: async (command: string, _args: string[]) => {
        calls += 1;
        /* Node's own `error` event hands an object with `code` and `message`, not an `Error`
           instance, which is why the seam's failure is written in those two fields. */
        throw {code: 'ENOENT', message: `spawn ${command} ENOENT`} as unknown as Error;
      },
    } as BrowserOptions,
  );

  assert.equal(calls, 1, 'the launch stops at the page that could not be opened rather than asking again');
  assert.equal(answer.started, false);
  assert.deepEqual(answer.opened, [], 'nothing opened');
  assert.equal(answer.program, 'nothing-a-browser-here', 'the answer names the program the player has to fix');
  assert.equal(answer.note.includes('nothing-a-browser-here'), true, 'the reason names the program');
  assert.equal(answer.note.includes('no nothing-a-browser-here on this machine'), true, 'and says what is wrong about this machine, not a stack');
  assert.equal(answer.note.includes('the console'), true, 'and which page it failed on, in words rather than an address');
});

test('a launched program that exits non-zero is a failure, not a success', async () => {
  const answer: LaunchAnswer = await launchBrowser(
    [{label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'}],
    {opener: process.execPath},
  );
  assert.equal(answer.started, false, 'the process exited badly, so no page may be claimed opened');
  assert.deepEqual(answer.opened, []);
  assert.equal(answer.program, process.execPath);
  assert.equal(answer.note.includes('could not open the console'), true);
  assert.match(answer.note, /exited with code [1-9]/);
  assert.equal(answer.note.includes('token='), false, 'the reason never prints the address or token');
});

test('a partial launch reports the page that failed and how many already opened', async () => {
  let calls = 0;
  const answer: LaunchAnswer = await launchBrowser(
    [
      {label: 'the console', url: 'http://127.0.0.1:3500/control?token=abcdef'},
      {label: 'the wall', url: 'http://127.0.0.1:3500/overlay?token=ghijkl'},
    ],
    {
      spawn: async () => {
        calls += 1;
        if (calls === 2) throw new Error('exited with code 1: no default browser');
      },
    },
  );
  assert.equal(answer.started, true, 'the first page really was opened');
  assert.equal(answer.opened.length, 1);
  assert.equal(answer.note.includes('could not open the wall'), true);
  assert.equal(answer.note.includes('1 of 2 page(s) had already opened'), true);
  assert.equal(answer.note.includes('token='), false, 'the reason never prints an address');
});

test('a launch with nothing to ask is honest about doing nothing', async () => {
  const answer: LaunchAnswer = await launchBrowser([], {spawn: async () => {}} as BrowserOptions);
  assert.equal(answer.started, false, 'nothing was opened, so nothing may be claimed');
  assert.deepEqual(answer.opened, []);
  assert.equal(answer.note.includes('No page was asked for'), true, 'and the answer says so');
});

test('an unattempted launch is its own answer, and keeps no program', () => {
  const refused = notLaunched('no page token is in .env.');
  assert.equal(refused.started, false, 'a refusal is not a launch');
  assert.deepEqual(refused.opened, []);
  assert.equal(refused.program, '', 'nothing was run, so no program may be named');
  assert.equal(refused.note, 'no page token is in .env.', 'the reason is the sentence the card and the boot log print');
});
