// The WebSocket hub: one upgrade endpoint, two roles, two tokens.
//
// The overlay and the console connect to `/ws?role=…&token=…`. The token is in a query string, so
// the comparison is constant-time (`timingSafeEqual` on equal-length buffers, and a same-buffer
// compare on mismatch so the length check does not leak the token's length by timing).
//
// Frames go to one role only: the overlay gets snapshots, the console gets status. Sending the
// snapshot to both would double the traffic for a page that ignores it.

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { Logger } from './logger.ts';
import type { Snapshot } from './snapshot.ts';
import type { StatusPayload } from './status.ts';
import type { Wall } from './wall.ts';
import type { Layout } from './layout.ts';

export type WsRole = 'overlay' | 'control';

interface WsClient {
  role: WsRole;
  alive: boolean;
  /** A saved wall pinned to this overlay connection, or null for the live active wall. */
  layout: Layout | null;
  layoutError: string | null;
}

export interface WsHubOptions {
  overlayToken: string;
  controlToken: string;
  getSnapshot: () => Snapshot;
  getStatus: () => StatusPayload;
  /**
   * The composed wall, sent with the snapshot.
   *
   * The overlay paints this rather than the raw snapshot: composition, formatting and the ship
   * projection live in `src/`, and a browser cannot import them, so a second renderer in the page
   * would be a second source of truth for the same readings. Sending the composition keeps the
   * page a painter and the server the only thing that decides what a panel says.
   */
  getWall?: () => Wall;
  /** Compose the live snapshot against a saved wall pinned by `?layout=<name>`. */
  getWallForLayout?: (layout: Layout) => Wall;
  /** Look up and validate a saved wall for an overlay URL; the file owner supplies this. */
  resolveLayout?: (name: string) => { ok: true; layout: Layout } | { ok: false; error: string };
  logger?: Logger;
  heartbeatMs?: number;
}

export function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided ?? '', 'utf8');
  const b = Buffer.from(expected ?? '', 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export class WsHub {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly clients = new Map<WebSocket, WsClient>();
  private readonly opts: WsHubOptions;
  private readonly log?: Logger;
  private heartbeat: NodeJS.Timeout | null = null;
  private attached = false;

  constructor(options: WsHubOptions) {
    this.opts = options;
    this.log = options.logger;
    this.wss.on('connection', (ws: WebSocket, _req: IncomingMessage, role: WsRole, layout: Layout | null, layoutError: string | null) => {
      this.registerConnection(ws, role, layout, layoutError);
    });
  }

  attach(server: HttpServer): void {
    if (this.attached) return;
    this.attached = true;
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.handleUpgrade(req, socket, head);
    });
    const interval = this.opts.heartbeatMs ?? 30_000;
    this.heartbeat = setInterval(() => this.pingClients(), interval);
    if (typeof this.heartbeat.unref === 'function') this.heartbeat.unref();
  }

  private reject(socket: Duplex, code: number, text: string): void {
    try {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
      // ignore
    }
    socket.destroy();
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      this.reject(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/ws') {
      this.reject(socket, 404, 'Not Found');
      return;
    }
    const role = url.searchParams.get('role');
    const token = url.searchParams.get('token') ?? '';
    if (role !== 'overlay' && role !== 'control') {
      this.reject(socket, 401, 'Unauthorized');
      return;
    }
    const expected = role === 'overlay' ? this.opts.overlayToken : this.opts.controlToken;
    if (!safeTokenEqual(token, expected)) {
      this.reject(socket, 401, 'Unauthorized');
      return;
    }

    let boundLayout: Layout | null = null;
    let layoutError: string | null = null;
    if (role === 'overlay') {
      const layoutName = url.searchParams.get('layout');
      if (layoutName !== null && layoutName !== '') {
        const resolved = this.opts.resolveLayout?.(layoutName);
        if (resolved === undefined) layoutError = 'saved layouts are not available on this server';
        else if (resolved.ok) boundLayout = resolved.layout;
        else layoutError = resolved.error;
        if (layoutError !== null) {
          this.log?.warn(`Overlay requested layout "${layoutName}": ${layoutError}; painting the active wall instead`);
        }
      }
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req, role, boundLayout, layoutError);
    });
  }

  /** Called by the 'connection' listener registered in the constructor. */
  private registerConnection(ws: WebSocket, role: WsRole, layout: Layout | null, layoutError: string | null): void {
    const client: WsClient = { role, alive: true, layout, layoutError };
    this.clients.set(ws, client);

    try {
      const hello = role === 'overlay'
        ? { type: 'hello', role, snapshot: this.opts.getSnapshot(), wall: this.wallFor(client), layoutError }
        : { type: 'hello', role, status: this.opts.getStatus() };
      ws.send(JSON.stringify(hello));
    } catch {
      // ignore
    }

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('close', () => {
      this.clients.delete(ws);
    });
    ws.on('error', (error) => {
      this.log?.debug('WS client error:', error.message);
      this.clients.delete(ws);
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });
  }

  private pingClients(): void {
    for (const [ws, client] of this.clients) {
      if (!client.alive) {
        this.clients.delete(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      client.alive = false;
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }

  private wallFor(client: WsClient): Wall | undefined {
    if (client.layout !== null && this.opts.getWallForLayout !== undefined) {
      return this.opts.getWallForLayout(client.layout);
    }
    return this.opts.getWall?.();
  }

  /** Send the current snapshot, and the wall composed from it, to the overlay pages only. */
  broadcast(snapshot: Snapshot): void {
    let livePayload: string | null = null;
    const pinnedPayloads = new Map<Layout, string>();
    for (const [ws, client] of this.clients) {
      if (client.role !== 'overlay') continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      let payload: string;
      if (client.layout === null || this.opts.getWallForLayout === undefined) {
        if (livePayload === null) livePayload = JSON.stringify({ type: 'snapshot', snapshot, wall: this.opts.getWall?.() });
        payload = livePayload;
      } else {
        let text = pinnedPayloads.get(client.layout);
        if (text === undefined) {
          text = JSON.stringify({ type: 'snapshot', snapshot, wall: this.opts.getWallForLayout(client.layout) });
          pinnedPayloads.set(client.layout, text);
        }
        payload = text;
      }
      try {
        ws.send(payload);
      } catch {
        // the close handler cleans up
      }
    }
  }

  /** Send the current status to the console pages only. */
  broadcastStatus(status: StatusPayload): void {
    const payload = JSON.stringify({ type: 'status', status });
    for (const [ws, client] of this.clients) {
      if (client.role !== 'control') continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(payload);
      } catch {
        // the close handler cleans up
      }
    }
  }

  getClientCounts(): { overlay: number; control: number } {
    let overlay = 0;
    let control = 0;
    for (const client of this.clients.values()) {
      if (client.role === 'overlay') overlay += 1;
      else control += 1;
    }
    return { overlay, control };
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const [ws] of this.clients) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    try {
      this.wss.close();
    } catch {
      // ignore
    }
  }
}
