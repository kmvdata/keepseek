import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as vscode from 'vscode';

/** Local `reinstall:vsix` builds carry out/buildStamp.json; market VSIX never does. */
export function readLocalBuildStamp(extensionUri: vscode.Uri): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(extensionUri.fsPath, 'out', 'buildStamp.json'), 'utf8')) as { packagedAt?: unknown };
    return typeof raw.packagedAt === 'string' ? formatBuildStamp(raw.packagedAt) : undefined;
  } catch {
    return undefined;
  }
}

/** `YYYY-MM-DD HH:mm` in the local timezone; undefined for an unusable timestamp. */
export function formatBuildStamp(packagedAt: string): string | undefined {
  const time = Date.parse(packagedAt);
  if (!Number.isFinite(time)) return undefined;
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
