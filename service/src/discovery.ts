import dgram from 'node:dgram';
import type { DiagnosticLogger } from './logger.ts';

export const DISCOVERY_PORT = 44701;
const DISCOVERY_QUERY = 'DESK_OX_DISCOVER_V1';

export interface DiscoveryResponder {
  stop: () => void;
}

/**
 * Responds to LAN UDP discovery broadcasts from the Desk Ox Android app.
 * Returns null gracefully in restricted cloud/container environments.
 */
export function startDiscoveryResponder(options: {
  hostId: string;
  hostName: string;
  hostFingerprint: string;
  wsPort: number;
  logger: DiagnosticLogger;
}): DiscoveryResponder {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  socket.on('error', (err) => {
    options.logger.warn('discovery', 'udp_error', `LAN discovery socket unavailable: ${err.message}`);
    try {
      socket.close();
    } catch {
      // Ignore close error
    }
  });

  socket.on('message', (msg, rinfo) => {
    const text = msg.toString('utf8').trim();
    if (text !== DISCOVERY_QUERY) return;
    const response = JSON.stringify({
      type: 'DESK_OX_HOST_V1',
      hostId: options.hostId,
      hostName: options.hostName,
      fingerprint: options.hostFingerprint,
      port: options.wsPort,
      path: '/ws/device',
    });
    socket.send(Buffer.from(response, 'utf8'), rinfo.port, rinfo.address, () => {});
  });

  try {
    socket.bind(DISCOVERY_PORT, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // Ignore broadcast flag errors
      }
      options.logger.info('discovery', 'udp_listening', `LAN discovery responder listening on UDP ${DISCOVERY_PORT}`);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    options.logger.warn('discovery', 'udp_bind_failed', `Could not bind UDP ${DISCOVERY_PORT}: ${message}`);
  }

  return {
    stop: () => {
      try {
        socket.close();
      } catch {
        // Already closed
      }
    },
  };
}
