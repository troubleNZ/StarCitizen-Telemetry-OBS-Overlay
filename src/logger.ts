// Logging, with one hard rule: a secret never reaches a log line.
//
// The passphrase and the tokens are handed to the process by the player, and the console prints
// instructions that name them ("copy the passphrase from the game's options"). A log line that
// echoed one would end up in a journal, pasted into a forum, or committed by accident. So every
// level funnels through one writer that scrubs the registered secrets from the finished line, and
// `registerSecret` is called once per secret at boot.

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Values that must never appear in a log line. Registered at boot, checked on every write. */
const secrets = new Set<string>();

export function registerSecret(value: string): void {
  if (value.length >= 4) secrets.add(value);
}

function scrub(line: string): string {
  let out = line;
  for (const secret of secrets) out = out.replaceAll(secret, '[redacted]');
  return out;
}

const configuredLevel = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
const threshold = LEVELS[configuredLevel as LogLevel] ?? LEVELS.info;

function write(level: LogLevel, scope: string, args: unknown[]): void {
  if (LEVELS[level] < threshold) return;
  const stamp = new Date().toISOString();
  const prefix = `${stamp} ${level.toUpperCase().padEnd(5)} ${scope.padEnd(10)}`;
  const line = args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.stack ?? arg.message;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
  const stream = level === 'error' || level === 'warn' ? console.error : console.log;
  stream(scrub(`${prefix} ${line}`));
}

/** A scoped logger. `child` keeps the scrubbing and the level, and names where a line came from. */
export interface Logger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  child: (scope: string) => Logger;
}

export function createLogger(scope: string): Logger {
  const bind = (name: string): Logger => ({
    debug: (...args: unknown[]) => write('debug', name, args),
    info: (...args: unknown[]) => write('info', name, args),
    warn: (...args: unknown[]) => write('warn', name, args),
    error: (...args: unknown[]) => write('error', name, args),
    child: (sub: string) => bind(`${name}.${sub}`),
  });
  return bind(scope);
}
