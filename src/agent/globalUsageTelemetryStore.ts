import * as vscode from 'vscode';
import { writeJsonAtomic } from '../shared/atomicStorage';
import { withAssociatedStoreGate } from '../sessions/sessionAssociatedPersistence';
import {
  normalizeUsageTelemetryPersistedSnapshot,
  USAGE_TELEMETRY_MIN_AGGREGATION_INTERVAL_MS,
  USAGE_TELEMETRY_STORE_VERSION,
  type UsageTelemetryPersistedSnapshot,
  type UsageTelemetrySnapshotPersistence
} from './globalUsageStats';

/**
 * Display cache for the usage telemetry panel plus the global aggregation
 * throttle clock.
 *
 * There is exactly one document for every project and window, because the
 * aggregation itself is global: `usage-telemetry/v1/snapshot.json` under the
 * shared storage root. Nothing here reads or writes a session ledger, and a
 * damaged or unknown-version file is simply ignored so the next scan rewrites
 * it. The file is a cache, never an accounting authority.
 */
export class UsageTelemetrySnapshotStore implements UsageTelemetrySnapshotPersistence {
  private readonly decoder = new TextDecoder();

  public constructor(private readonly globalStorageUri?: vscode.Uri) {}

  public async load(): Promise<UsageTelemetryPersistedSnapshot | undefined> {
    if (!this.globalStorageUri) return undefined;
    return await this.read();
  }

  /**
   * Reserves the global throttle window before a scan starts, keeping the
   * previous results readable for every window while it runs. `force` bypasses
   * the window only when there is no usable stored result to show.
   */
  public async claim(nowMs: number, options: { force?: boolean } = {}): Promise<{
    claimed: boolean;
    previous?: UsageTelemetryPersistedSnapshot;
  }> {
    if (!this.globalStorageUri) return { claimed: true };
    return await this.withGate(async () => {
      const previous = await this.read();
      const elapsed = previous ? nowMs - previous.lastAggregatedAt : Number.POSITIVE_INFINITY;
      // A clock that jumped backwards must not freeze the panel for good, so a
      // negative elapsed only counts as throttled inside a sane one-minute band.
      if (options.force !== true && elapsed >= 0
        && elapsed < USAGE_TELEMETRY_MIN_AGGREGATION_INTERVAL_MS) {
        return { claimed: false, previous };
      }
      const reservation: UsageTelemetryPersistedSnapshot = {
        version: USAGE_TELEMETRY_STORE_VERSION,
        lastAggregatedAt: nowMs,
        generatedAt: previous?.generatedAt ?? new Date(nowMs).toISOString(),
        ranges: previous?.ranges ?? {}
      };
      try {
        await this.write(reservation);
      } catch {
        // Without a durable reservation the cross-window limit degrades to the
        // in-process one; the scan itself must still produce a result.
      }
      return { claimed: true, previous };
    });
  }

  public async save(snapshot: UsageTelemetryPersistedSnapshot): Promise<void> {
    if (!this.globalStorageUri) return;
    await this.withGate(() => this.write(snapshot));
  }

  private async read(): Promise<UsageTelemetryPersistedSnapshot | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(this.snapshotUri());
      return normalizeUsageTelemetryPersistedSnapshot(JSON.parse(this.decoder.decode(bytes)));
    } catch {
      return undefined;
    }
  }

  private async write(snapshot: UsageTelemetryPersistedSnapshot): Promise<void> {
    await writeJsonAtomic(this.snapshotUri(), snapshot);
  }

  private withGate<T>(work: () => Promise<T>): Promise<T> {
    return withAssociatedStoreGate(this.globalStorageUri!, 'usage-telemetry', 'snapshot', work);
  }

  private snapshotUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.globalStorageUri!, 'usage-telemetry', 'v1', 'snapshot.json');
  }
}
