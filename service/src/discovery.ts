import dgram from 'node:dgram';
import type { DiagnosticLogger } from './logger.ts';

export const DISCOVERY_PORT = 44701;
const DISCOVERY_QUERY = 'DESK_OX_DISCOVER_V1';

export interface DiscoveryResponder {
  port: number;
  isListening: () => boolean;
  stop: () => void;
}

/**
 * Responds to LAN UDP discovery broadcasts from the Desk Ox Android app.
 * Binds explicitly to 0.0.0.0 so IPv4 broadcasts are received reliably on Windows.
 */
export function startDiscoveryResponder(options: {
  hostId: string;
  getHostName: () => string;
  hostFingerprint: string;
  wsPort: number;
  discoveryPort?: number;
  logger: DiagnosticLogger;
}): DiscoveryResponder {
  const port = options.discoveryPort ?? DISCOVERY_PORT;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let listening = false;
  let closed = false;

  const safeClose = () => {
    if (closed) return;
    closed = true;
    listening = false;
    try {
      socket.close();
    } catch {
      // Already closed
    }
  };

  socket.on('error', (err) => {
    options.logger.warn('discovery', 'udp_error', `LAN discovery socket unavailable on UDP ${port}: ${err.message}`);
    safeClose();
  });

  socket.on('close', () => {
    listening = false;
    closed = true;
  });

  socket.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8').trim();
    if (text !== DISCOVERY_QUERY) return;

    const response = JSON.stringify({
      type: 'DESK_OX_HOST_V1',
      protocol: 'deskox/1',
      hostId: options.hostId,
      hostName: options.getHostName(),
      fingerprint: options.hostFingerprint,
      port: options.wsPort,
      path: '/ws/device',
    });

    socket.send(Buffer.from(response, 'utf8'), rinfo.port, rinfo.address, (err) => {
      if (err) {
        options.logger.warn(
          'discovery',
          'udp_reply_failed',
          `Failed to reply to discovery probe from ${rinfo.address}:${rinfo.port}: ${err.message}`,
        );
      }
    });
  });

  try {
    socket.bind(port, '0.0.0.0', () => {
      if (closed) return;
      listening = true;
      try {
        socket.setBroadcast(true);
      } catch {
        // Ignore broadcast flag errors in restricted environments
      }
      options.logger.info('discovery', 'udp_listening', `LAN discovery responder listening on UDP 0.0.0.0:${port}`);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    options.logger.warn('discovery', 'udp_bind_failed', `Could not bind UDP ${port}: ${message}`);
    safeClose();
  }

  return {
    port,
    isListening: () => listening,
    stop: safeClose,
  };
}
