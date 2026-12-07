import { CouponPrintPayload } from '../escpos.js';

export interface PrinterDriver {
  readonly driverName: string;
  printCoupon(jobId: string, payload: CouponPrintPayload): Promise<void>;
}
