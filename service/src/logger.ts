import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LogEntry, LogLevel } from './types.ts';

const REDACTED_KEYS = new Set([
  'privatekey',
  'privatekeypkcs8',
  'secret',
  'token',
  'signature',
  'sessionkey',
  'ct',
  'iv',
  'pairingcode',
  'password',
]);

function sanitizeMeta(
  meta?: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = '[redacted]';
    } else if (typeof value === 'string' && value.length > 180) {
      clean[key] = `${value.slice(0, 180)}...`;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

export class DiagnosticLogger {
  private readonly maxEntries: number;
  private readonly entries: LogEntry[] = [];
  private readonly listeners = new Set<(entry: LogEntry) => void>();
  private readonly logFilePath: string;

  constructor(dataDir: string, maxEntries = 300) {
    this.maxEntries = maxEntries;
    this.logFilePath = path.join(dataDir, 'service.log.jsonl');
    fs.mkdirSync(dataDir, { recursive: true });
    this.loadTail();
  }

  private loadTail(): void {
    try {
      if (!fs.existsSync(this.logFilePath)) return;
      const raw = fs.readFileSync(this.logFilePath, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      const tail = lines.slice(-this.maxEntries);
      for (const line of tail) {
        try {
          const parsed = JSON.parse(line) as LogEntry;
          if (parsed && parsed.id && parsed.timestamp && parsed.message) {
            this.entries.push(parsed);
          }
        } catch {
          // Skip malformed log line
        }
      }
    } catch {
      // Non-fatal: continue with empty in-memory buffer
    }
  }

  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  log(
    level: LogLevel,
    component: string,
    event: string,
    message: string,
    meta?: Record<string, string | number | boolean | null>,
  ): LogEntry {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      component,
      event,
      message,
      meta: sanitizeMeta(meta),
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    try {
      fs.appendFileSync(this.logFilePath, `${JSON.stringify(entry)}\n`, 'utf8');
      this.rotateIfOversized();
    } catch {
      // Non-fatal file write error
    }

    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Isolate subscriber errors
      }
    }

    return entry;
  }

  private rotateIfOversized(): void {
    try {
      const stat = fs.statSync(this.logFilePath);
      if (stat.size > 2 * 1024 * 1024) {
        const rotated = `${this.logFilePath}.1`;
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(this.logFilePath, rotated);
      }
    } catch {
      // Ignore rotation failures
    }
  }

  info(
    component: string,
    event: string,
    message: string,
    meta?: Record<string, string | number | boolean | null>,
  ): LogEntry {
    return this.log('info', component, event, message, meta);
  }

  warn(
    component: string,
    event: string,
    message: string,
    meta?: Record<string, string | number | boolean | null>,
  ): LogEntry {
    return this.log('warn', component, event, message, meta);
  }

  error(
    component: string,
    event: string,
    message: string,
    meta?: Record<string, string | number | boolean | null>,
  ): LogEntry {
    return this.log('error', component, event, message, meta);
  }

  getEntries(): LogEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries.length = 0;
    try {
      if (fs.existsSync(this.logFilePath)) {
        fs.writeFileSync(this.logFilePath, '', 'utf8');
      }
    } catch {
      // Ignore clear failure
    }
  }
}
