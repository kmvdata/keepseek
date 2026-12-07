import * as path from 'node:path';

/** Shared with scope preflight: execution must use these exact environment rules. */
export function createControlledEnvironment(entries: readonly { name: string; value: string }[]): NodeJS.ProcessEnv {
  const allowedNames = [
    'PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'WINDIR',
    'HOME', 'USERPROFILE', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'SHELL', 'TERM', 'COLORTERM'
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of allowedNames) {
    if (process.env[name] !== undefined) {
      env[name] = process.env[name];
    }
  }
  for (const entry of entries) {
    env[entry.name] = entry.value;
  }
  return env;
}

/** A verified Python launcher's environment, derived from its real prefix. */
export interface PythonRuntimeEnvironment {
  kind: 'venv' | 'conda';
  /** The virtualenv directory or conda environment prefix. */
  root: string;
  /** `base` for a conda distribution root, otherwise the environment name. */
  name?: string;
}

/** Keep the reviewed launch and its child processes on the same interpreter.
 * Only host-verified prefixes reach this function; the variables are derived
 * here and never accepted from DraftRun tool arguments. */
export function createPythonRuntimeEnvironment(env: NodeJS.ProcessEnv,
  runtime: PythonRuntimeEnvironment): NodeJS.ProcessEnv {
  const windows = process.platform === 'win32';
  const directories = runtime.kind === 'venv'
    ? [path.join(runtime.root, windows ? 'Scripts' : 'bin')]
    : windows
      ? [runtime.root, path.join(runtime.root, 'Scripts'), path.join(runtime.root, 'Library', 'bin')]
      : [path.join(runtime.root, 'bin')];
  const current = env.PATH ?? '';
  const entries = current.split(path.delimiter);
  const present = new Set(entries.map(entry => windows ? entry.toLowerCase() : entry));
  // Only prepend what is missing; the inherited PATH order is otherwise kept
  // exactly as reviewed so a launcher cannot shadow unrelated commands.
  const additions: string[] = [];
  for (const directory of directories) {
    const key = windows ? directory.toLowerCase() : directory;
    if (present.has(key) || additions.some(entry => (windows ? entry.toLowerCase() : entry) === key)) continue;
    additions.push(directory);
  }
  const environment: NodeJS.ProcessEnv = { ...env, PATH: [...additions, ...entries].join(path.delimiter) };
  if (runtime.kind === 'venv') {
    environment.VIRTUAL_ENV = runtime.root;
  } else {
    environment.CONDA_PREFIX = runtime.root;
    environment.CONDA_DEFAULT_ENV = runtime.name ?? 'base';
  }
  return environment;
}
