import { invoke, isTauri } from '@tauri-apps/api/core';
import type { RpcArgs, RpcCommand, RpcError, RpcResult } from './contracts';

export const IN_TAURI = isTauri();
export const DEV_BRIDGE = 'http://127.0.0.1:1421';

export class CoreError extends Error {
  code: string;
  detail?: unknown;
  constructor(e: RpcError) {
    super(e.message);
    this.name = 'CoreError';
    this.code = e.code;
    this.detail = e.detail;
  }
}

const toError = (e: unknown): CoreError =>
  e && typeof e === 'object' && 'code' in e
    ? new CoreError(e as RpcError)
    : new CoreError({ code: 'unknown', message: e instanceof Error ? e.message : String(e) });

export interface RpcOptions {
  /**
   * Die Anfrage soll das Entladen der Seite überdauern (Speichern bei `pagehide`). Wirkt nur im Browser (`fetch` mit
   * `keepalive`); einen normalen `fetch` bricht der Browser beim Neuladen ab. Was nicht mehr ins Budget passt, geht normal.
   */
  keepalive?: boolean;
}

/** Chromium lässt je Seite höchstens 64 KiB an `keepalive`-Anfragen gleichzeitig zu; darüber scheitert `fetch` sofort. */
export const KEEPALIVE_BUDGET = 64 * 1024;
let keepaliveBytes = 0;

/** Einziger Zugang zum Rust-Kern. */
export async function rpc<K extends RpcCommand>(cmd: K, args: RpcArgs<K>, opts: RpcOptions = {}): Promise<RpcResult<K>> {
  if (IN_TAURI) {
    try {
      return await invoke<RpcResult<K>>('rpc', { cmd, args });
    } catch (e) {
      throw toError(e);
    }
  }
  const body = JSON.stringify({ cmd, args });
  const size = opts.keepalive ? new TextEncoder().encode(body).length : 0;
  const keepalive = !!opts.keepalive && keepaliveBytes + size <= KEEPALIVE_BUDGET;
  if (keepalive) keepaliveBytes += size;
  try {
    let res: Response;
    try {
      res = await fetch(`${DEV_BRIDGE}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        ...(keepalive ? { keepalive: true } : {}),
      });
    } catch {
      throw new CoreError({ code: 'network', message: 'Dev-Core nicht erreichbar (npm run dev:core)' });
    }
    const data = await res.json();
    if (!data.ok) throw toError(data.error);
    return data.result;
  } finally {
    if (keepalive) keepaliveBytes -= size;
  }
}

/** Desktop-Befehle der Tauri-Hülle; im Browser ohne Wirkung. */
export async function shellCall<T = void>(cmd: string, args: Record<string, unknown> = {}): Promise<T | null> {
  if (!IN_TAURI) return null;
  return invoke<T>(cmd, args);
}
