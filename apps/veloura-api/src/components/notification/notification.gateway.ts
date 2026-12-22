import { WebSocketGateway, OnGatewayConnection, OnGatewayDisconnect } from '@nestjs/websockets';
import { WebSocket, RawData } from 'ws';
import { AuthService } from '../auth/auth.service';
import { verifyWebSocketOrigin } from '../../libs/api-origin-policy';

const AUTH_TIMEOUT_MS = 5000;
const MAX_PAYLOAD_BYTES = 16 * 1024;
const MAX_CONNECTIONS_PER_MEMBER = 5;
type Session = {
  timer: ReturnType<typeof setTimeout>;
  memberId?: string;
  expiresAt?: number;
  pending: boolean;
  listener: (data: RawData) => void;
};

// The browser cannot supply an Authorization header to WebSocket. Authenticate
// the first message instead; URL query tokens and arbitrary userId claims are never used.
@WebSocketGateway({ path: '/ws', maxPayload: MAX_PAYLOAD_BYTES, verifyClient: verifyWebSocketOrigin })
export class NotificationGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly sessions = new Map<WebSocket, Session>();
  private readonly clients = new Map<string, Set<WebSocket>>();

  constructor(private readonly authService: AuthService) {}

  handleConnection(client: WebSocket) {
    const listener = (data: RawData) => { void this.handleMessage(client, data); };
    const session: Session = {
      timer: setTimeout(() => this.reject(client), AUTH_TIMEOUT_MS),
      pending: false,
      listener,
    };
    this.sessions.set(client, session);
    client.on('message', listener);
  }

  handleDisconnect(client: WebSocket) {
    const session = this.sessions.get(client);
    if (!session) return;
    clearTimeout(session.timer);
    client.removeListener('message', session.listener);
    this.sessions.delete(client);
    if (session.memberId) {
      const clients = this.clients.get(session.memberId);
      clients?.delete(client);
      if (!clients?.size) this.clients.delete(session.memberId);
    }
  }

  private reject(client: WebSocket) {
    this.handleDisconnect(client);
    if (client.readyState === WebSocket.OPEN) client.close(1008, 'Authentication required');
  }

  private async handleMessage(client: WebSocket, data: RawData) {
    const session = this.sessions.get(client);
    if (!session || client.readyState !== WebSocket.OPEN) return;
    try {
      const message = JSON.parse(data.toString());
      if (session.memberId) {
        if (session.expiresAt! <= Date.now() || message?.kind !== 'ping') return this.reject(client);
        client.send(JSON.stringify({ kind: 'pong' }));
        return;
      }
      if (session.pending || message?.kind !== 'authenticate' || typeof message.token !== 'string' || !message.token) {
        return this.reject(client);
      }
      session.pending = true;
      const { member, expiresAt } = await this.authService.verifySessionToken(message.token);
      if (this.sessions.get(client) !== session || client.readyState !== WebSocket.OPEN) return;
      if (expiresAt <= Date.now()) return this.reject(client);

      const memberId = String(member._id);
      const clients = this.clients.get(memberId) ?? new Set<WebSocket>();
      if (clients.size >= MAX_CONNECTIONS_PER_MEMBER) return this.reject(client);
      clearTimeout(session.timer);
      session.memberId = memberId;
      session.expiresAt = expiresAt;
      session.timer = setTimeout(() => this.reject(client), expiresAt - Date.now());
      clients.add(client);
      this.clients.set(memberId, clients);
      client.send(JSON.stringify({ kind: 'authenticated' }));
    } catch {
      this.reject(client);
    }
  }

  // Recheck account status before sending personal notifications, including for
  // sockets whose owners were blocked or removed after connecting.
  async sendNotification(receiverId: string, payload: unknown): Promise<void> {
    const clients = this.clients.get(receiverId);
    if (!clients?.size) return;
    try {
      await this.authService.verifyActiveMember(receiverId);
    } catch {
      for (const client of [...clients]) this.reject(client);
      return;
    }
    const data = JSON.stringify(payload);
    for (const client of [...clients]) {
      const session = this.sessions.get(client);
      if (session?.memberId !== receiverId || session.expiresAt! <= Date.now()) {
        this.reject(client);
      } else if (client.readyState === WebSocket.OPEN) {
        try { client.send(data); } catch { this.reject(client); }
      }
    }
  }
}
