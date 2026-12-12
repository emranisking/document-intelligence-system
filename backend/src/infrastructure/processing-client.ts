import { Injectable } from '@nestjs/common';
import { config } from '../config';

export class ProcessingFailure extends Error {
  constructor(readonly code: string, message: string, readonly transient: boolean) {
    super(message);
  }
}

/** HTTP client for the Python processing service. */
@Injectable()
export class ProcessingClient {
  private async call<T>(route: string, body: FormData | string, timeoutMs: number): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${config.processingUrl}${route}`, {
        method: 'POST',
        body,
        headers: {
          'X-Internal-Token': config.internalToken,
          ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: any) {
      throw new ProcessingFailure('PROCESSING_UNAVAILABLE', `Processing service unreachable (${error.name})`, true);
    }
    if (!response.ok) {
      const detail: any = await response.json().catch(() => ({}));
      throw new ProcessingFailure(
        detail.code ?? 'PROCESSING_ERROR',
        detail.message ?? `Processing service returned HTTP ${response.status}`,
        detail.transient ?? response.status >= 500,
      );
    }
    return response.json() as Promise<T>;
  }

  parse(filename: string, data: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(data)]), filename);
    return this.call<any>('/internal/parse', form, 30 * 60_000);
  }

  extract(parsed: unknown) {
    return this.call<{ records: any[] }>('/internal/extract', JSON.stringify(parsed), 60 * 60_000);
  }

  async validate(records: unknown[]) {
    return (await this.call<{ results: any[][] }>('/internal/validate', JSON.stringify({ records }), 60_000)).results;
  }

  compare(a: unknown, b: unknown) {
    return this.call<{ status: string; fields: any[] }>('/internal/compare', JSON.stringify({ a, b }), 30_000);
  }

  embed(texts: string[], chunk = false) {
    return this.call<{ texts: string[]; vectors: number[][] }>('/internal/embed', JSON.stringify({ texts, chunk }), 120_000);
  }
}
