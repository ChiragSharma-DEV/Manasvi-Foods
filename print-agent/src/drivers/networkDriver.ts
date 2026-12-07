import net from 'node:net';
import { buildEscPosBuffer, CouponPrintPayload } from '../escpos.js';
import { PrinterDriver } from './printerDriver.js';

export class NetworkEscPosDriver implements PrinterDriver {
  readonly driverName = 'network';
  private readonly host: string;
  private readonly port: number;
  private readonly paperWidth: 58 | 80;
  private readonly timeoutMs: number;

  constructor(options: { host: string; port: number; paperWidth?: 58 | 80; timeoutMs?: number }) {
    this.host = options.host;
    this.port = options.port;
    this.paperWidth = options.paperWidth ?? 80;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  printCoupon(_jobId: string, payload: CouponPrintPayload): Promise<void> {
    const buffer = buildEscPosBuffer(payload, this.paperWidth);

    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let settled = false;

      const fail = (err: Error) => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(err);
        }
      };

      socket.setTimeout(this.timeoutMs);
      socket.once('timeout', () => fail(new Error(`Printer TCP timeout (${this.host}:${this.port})`)));
      socket.once('error', (err) => fail(err));

      socket.connect(this.port, this.host, () => {
        socket.write(buffer, (writeErr) => {
          if (writeErr) {
            fail(writeErr);
            return;
          }
          socket.end(() => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
        });
      });
    });
  }
}
