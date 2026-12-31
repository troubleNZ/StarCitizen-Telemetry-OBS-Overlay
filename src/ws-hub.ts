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
import type { Look } from './look.ts';
import type { Theme } from './theme.ts';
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
  /** Colours and a look pinned in the same URL, or null for the app's current ones. */
  theme: Theme | null;
  look: Look | null;
  /** Why a colour or look pin was refused, or null. A bad look pin is as visible as a bad layout. */
  pinError: string | null;
  /** What this client asked for, as one key — a look pinned on one wall is not that wall. */
  pinKey: string;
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
  /**
   * Compose the live snapshot against a wall, colours and look pinned by an overlay URL.
   *
   * `null` means "this client asked for none of that — paint what the app has now". All three
   * belong to one wall document, so they belong to one seam: the page may pin any of them
   * together (`?layout=deck&wallrgb=…&look=…`), and a renderer that read one and not the next
   * would draw the player's saved wall in the app's colours.
   */
  getWallForLayout?: (layout: Layout, theme: Theme | null, look: Look | null) => Wall;
  /** Look up and validate a saved wall for an overlay URL; the file owner supplies this. */
  resolveLayout?: (name: string) => { ok: true; layout: Layout } | { ok: false; error: string };
  /** The layout the app is on now — what a colours-only pin composes against. */
  currentLayout?: () => Layout;
  /**
   * Read a `&wallrgb=` pin against the colours the app paints now, and a `&look=` pin against the
   * look it paints now — the owner of that state supplies both, the way `resolveLayout` is the
   * file owner's, so a hub that only moves frames never opens a palette.
   */
  resolveTheme?: (text: string) => { ok: true; theme: Theme } | { ok: false; error: string };
  resolveLook?: (text: string) => { ok: true; look: Look } | { ok: false; error: string };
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
    this.wss.on('connection', (ws: WebSocket, _req: IncomingMessage, role: WsRole, layout: Layout | null, layoutError: string | null, theme: Theme | null, look: Look | null, pinError: string | null, pinKey: string) => {
      this.registerConnection(ws, role, layout, layoutError, theme, look, pinError, pinKey);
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
    let boundTheme: Theme | null = null;
    let boundLook: Look | null = null;
    let pinError: string | null = null;
    let layoutName = '';
    let themeText = '';
    let lookText = '';
    if (role === 'overlay') {
      layoutName = url.searchParams.get('layout') ?? '';
      if (layoutName !== '') {
        const resolved = this.opts.resolveLayout?.(layoutName);
        if (resolved === undefined) layoutError = 'saved layouts are not available on this server';
        else if (resolved.ok) boundLayout = resolved.layout;
        else layoutError = resolved.error;
        if (layoutError !== null) {
          this.log?.warn(`Overlay requested layout "${layoutName}": ${layoutError}; painting the active wall instead`);
        }
      }
      // Colours and a look belong to the same wall as the layout, so they are resolved the same
      // way and refused into the same visible answer as a bad layout name — one URL is one ask.
      themeText = url.searchParams.get('wallrgb') ?? '';
      if (themeText !== '') {
        const resolved = this.opts.resolveTheme?.(themeText);
        if (resolved === undefined) pinError = 'this server has no colours to pin — painting the current palette';
        else if (resolved.ok) boundTheme = resolved.theme;
        else pinError = resolved.error;
        if (pinError !== null) {
          this.log?.warn(`Overlay requested colours "${themeText}": ${pinError}; painting the current palette`);
        }
      }
      lookText = url.searchParams.get('look') ?? '';
      if (lookText !== '' && pinError === null) {
        const resolved = this.opts.resolveLook?.(lookText);
        if (resolved === undefined) pinError = 'this server has no look to pin — painting the current look';
        else if (resolved.ok) boundLook = resolved.look;
        else pinError = resolved.error;
        if (pinError !== null) {
          this.log?.warn(`Overlay requested look "${lookText}": ${pinError}; painting the current look`);
        }
      }
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      // A pinned look belongs to the wall the player pinned it on, never to every wall: the key is
      // what the URL asked for, so two clients asking the same thing share one composition and two
      // asking for different colours on one saved layout get two of their own.
      const pinKey = `${layoutName}@${themeText}@${lookText}`;
      this.wss.emit('connection', ws, req, role, boundLayout, layoutError, boundTheme, boundLook, pinError, pinKey);
    });
  }

  /** Called by the 'connection' listener registered in the constructor. */
  private registerConnection(
    ws: WebSocket,
    role: WsRole,
    layout: Layout | null,
    layoutError: string | null,
    theme: Theme | null,
    look: Look | null,
    pinError: string | null,
    pinKey: string,
  ): void {
    const client: WsClient = { role, alive: true, layout, layoutError, theme, look, pinError, pinKey };
    this.clients.set(ws, client);

    try {
      const hello = role === 'overlay'
        ? { type: 'hello', role, snapshot: this.opts.getSnapshot(), wall: this.wallFor(client), layoutError, pinError }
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

  /**
   * The wall this connection should paint — the live one when nothing was pinned, the pinned
   * document otherwise. A client that pinned colours or a look but no layout gets the live
   * layout in the player's colours, which is what a card that moved colours and kept the layout
   * asks for; that needs the layout the app is on, which is why `currentLayout` is the seam.
   */
  private wallFor(client: WsClient): Wall | undefined {
    const customised = client.theme !== null || client.look !== null;
    if (this.opts.getWallForLayout !== undefined) {
      if (client.layout !== null) {
        return this.opts.getWallForLayout(client.layout, client.theme, client.look);
      }
      if (customised) {
        const live = this.opts.currentLayout?.();
        if (live !== undefined) {
          return this.opts.getWallForLayout(live, client.theme, client.look);
        }
      }
    }
    return this.opts.getWall?.();
  }

  /** Send the current snapshot, and the wall composed from it, to the overlay pages only. */
  broadcast(snapshot: Snapshot): void {
    let livePayload: string | null = null;
    // One composition per thing a client actually asked for — a layout, colours and a look pinned
    // together are one wall, so the key is all three, and two clients that asked alike share one.
    const pinnedPayloads = new Map<string, string>();
    for (const [ws, client] of this.clients) {
      if (client.role !== 'overlay') continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      let payload: string;
      const pinned = client.layout !== null || client.theme !== null || client.look !== null;
      if (!pinned || this.opts.getWallForLayout === undefined) {
        if (livePayload === null) livePayload = JSON.stringify({ type: 'snapshot', snapshot, wall: this.opts.getWall?.() });
        payload = livePayload;
      } else {
        let text = pinnedPayloads.get(client.pinKey);
        if (text === undefined) {
          text = JSON.stringify({ type: 'snapshot', snapshot, wall: this.wallFor(client) });
          pinnedPayloads.set(client.pinKey, text);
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
