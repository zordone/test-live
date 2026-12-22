// Spawning FFmpeg, with a concurrency cap shared by all channels.
import { spawn } from 'node:child_process';

export class FfmpegError extends Error {
  readonly code: number | null;
  readonly stderr: string;
  constructor(message: string, code: number | null, stderr: string) {
    super(message);
    this.name = 'FfmpegError';
    this.code = code;
    this.stderr = stderr;
  }
}

/** Runs FFmpeg (or ffprobe) and resolves with stdout and stderr; rejects with FfmpegError on a non-zero exit. */
export function runBinary(binary: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    p.on('error', (e) => reject(new FfmpegError(`cannot run ${binary}: ${e.message}`, null, '')));
    p.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr });
      else
        reject(
          new FfmpegError(
            `${binary} exited with ${code}: ${stderr.trim().split('\n').slice(-6).join(' | ')}`,
            code,
            stderr,
          ),
        );
    });
  });
}

/** A small FIFO limiter: at most `max` tasks run at once. */
export class Limiter {
  private running = 0;
  private readonly queue: (() => void)[] = [];
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((r) => this.queue.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  get active(): number {
    return this.running;
  }
  get waiting(): number {
    return this.queue.length;
  }
}
