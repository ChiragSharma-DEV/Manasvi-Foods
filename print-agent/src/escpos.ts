export interface CouponPrintPayload {
  canteenName: string;
  gstNumber?: string;
  couponType: 'ORDER' | 'COLLECT';
  copyLabel: 'KITCHEN COPY' | 'STUDENT COPY';
  orderId: string;
  tokenDate: string;
  tokenNo: number;
  qrCode: string;
  studentName: string;
  pickupSlotLabel?: string | null;
  items: Array<{
    name: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
  }>;
  subtotalPaise?: number;
  cgstPaise?: number;
  sgstPaise?: number;
  taxPaise?: number;
  gstRateBps?: number;
  totalPaise: number;
  orderTime: string;
}

export function sanitizeThermalAscii(text: string | undefined | null, fallback = ''): string {
  const cleaned = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\u0020-\u007e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

export function sanitizePayloadForThermal(payload: CouponPrintPayload): CouponPrintPayload {
  return {
    ...payload,
    canteenName: sanitizeThermalAscii(payload.canteenName, 'MANASVI FOODS'),
    gstNumber: payload.gstNumber ? sanitizeThermalAscii(payload.gstNumber) : undefined,
    copyLabel: payload.couponType === 'ORDER' ? 'KITCHEN COPY' : 'STUDENT COPY',
    tokenDate: sanitizeThermalAscii(payload.tokenDate, '1970-01-01'),
    qrCode: sanitizeThermalAscii(payload.qrCode, payload.orderId),
    studentName: sanitizeThermalAscii(payload.studentName, 'Guest'),
    pickupSlotLabel: payload.pickupSlotLabel ? sanitizeThermalAscii(payload.pickupSlotLabel) : null,
    items: payload.items.map((item, idx) => ({
      ...item,
      name: sanitizeThermalAscii(item.name, `Menu Item ${idx + 1}`),
    })),
    orderTime: sanitizeThermalAscii(payload.orderTime),
  };
}

export function formatRupees(paise: number): string {
  return `Rs. ${(paise / 100).toFixed(2)}`;
}

export function formatTimeLocal(iso: string, timeZone = 'Asia/Kolkata'): string {
  try {
    return sanitizeThermalAscii(
      new Intl.DateTimeFormat('en-IN', {
        timeZone,
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(iso)),
      iso
    );
  } catch {
    return sanitizeThermalAscii(iso);
  }
}

export function buildAsciiReceipt(rawPayload: CouponPrintPayload, paperWidth: 58 | 80 = 80): string {
  const payload = sanitizePayloadForThermal(rawPayload);
  const cols = paperWidth === 58 ? 32 : 48;
  const line = '-'.repeat(cols);
  const eqLine = '='.repeat(cols);
  const starLine = '*'.repeat(cols);
  const isKitchen = payload.couponType === 'ORDER';

  const center = (text: string) => {
    if (text.length >= cols) return text.slice(0, cols);
    const pad = Math.floor((cols - text.length) / 2);
    return ' '.repeat(pad) + text;
  };

  const leftRight = (left: string, right: string) => {
    const space = cols - left.length - right.length;
    if (space >= 1) return left + ' '.repeat(space) + right;
    return `${left.slice(0, Math.max(1, cols - right.length - 1))} ${right}`;
  };

  const brand = (payload.canteenName || 'MANASVI FOODS').toUpperCase();
  const out: string[] = [
    isKitchen ? starLine : eqLine,
    center(brand),
    ...(payload.gstNumber && !isKitchen ? [center(`GSTIN: ${payload.gstNumber}`)] : []),
    center(isKitchen ? '### KITCHEN COPY (PREP) ###' : '[ STUDENT COPY - COLLECT ]'),
    isKitchen ? starLine : eqLine,
    center(`TOKEN #${payload.tokenNo}`),
    line,
    leftRight('Date:', payload.tokenDate),
    leftRight('Time:', formatTimeLocal(payload.orderTime)),
    leftRight('Name:', payload.studentName.slice(0, cols - 7)),
    ...(payload.pickupSlotLabel ? [leftRight('Slot:', payload.pickupSlotLabel.slice(0, cols - 7))] : []),
    line,
  ];

  for (const item of payload.items) {
    const qtyName = `${item.quantity}x ${item.name}`;
    if (isKitchen) {
      out.push(`>> ${qtyName}`.slice(0, cols));
    } else {
      out.push(leftRight(qtyName, formatRupees(item.lineTotalPaise)));
    }
  }

  out.push(line);
  if (!isKitchen) {
    if ((payload.taxPaise ?? 0) > 0) {
      out.push(leftRight('Subtotal:', formatRupees(payload.subtotalPaise ?? payload.totalPaise)));
      out.push(leftRight('CGST:', formatRupees(payload.cgstPaise ?? 0)));
      out.push(leftRight('SGST:', formatRupees(payload.sgstPaise ?? 0)));
    }
    out.push(leftRight('TOTAL PAID:', formatRupees(payload.totalPaise)));
    out.push(line);
  }
  out.push(center(`QR: ${payload.qrCode}`));
  out.push(
    center(
      isKitchen
        ? 'Prepare items & call Token #' + payload.tokenNo
        : 'Show at Manasvi Foods counter!'
    )
  );
  out.push(isKitchen ? starLine : eqLine);

  return out.join('\n');
}

/**
 * Generates raw ESC/POS command buffer for 58mm/80mm thermal printers.
 * Uses inverted black-background banner for KITCHEN COPY vs framed STUDENT COPY.
 */
export function buildEscPosBuffer(rawPayload: CouponPrintPayload, paperWidth: 58 | 80 = 80): Buffer {
  const payload = sanitizePayloadForThermal(rawPayload);
  const chunks: Buffer[] = [];
  const cols = paperWidth === 58 ? 32 : 48;
  const line = '-'.repeat(cols) + '\n';
  const isKitchen = payload.couponType === 'ORDER';

  const ESC = 0x1b;
  const GS = 0x1d;

  chunks.push(Buffer.from([ESC, 0x40])); // Initialize
  chunks.push(Buffer.from([ESC, 0x61, 0x01])); // Center
  chunks.push(Buffer.from([ESC, 0x45, 0x01])); // Bold on
  chunks.push(Buffer.from(`${(payload.canteenName || 'MANASVI FOODS').toUpperCase()}\n`, 'ascii'));

  if (isKitchen) {
    // White-on-black inverted header for Kitchen Copy so cooks distinguish it instantly
    chunks.push(Buffer.from([GS, 0x42, 0x01]));
    chunks.push(Buffer.from('  *** KITCHEN COPY (PREP) ***  \n', 'ascii'));
    chunks.push(Buffer.from([GS, 0x42, 0x00]));
  } else {
    if (payload.gstNumber) {
      chunks.push(Buffer.from([ESC, 0x45, 0x00]));
      chunks.push(Buffer.from(`GSTIN: ${payload.gstNumber}\n`, 'ascii'));
      chunks.push(Buffer.from([ESC, 0x45, 0x01]));
    }
    chunks.push(Buffer.from('[ STUDENT COPY - COLLECT ]\n', 'ascii'));
  }
  chunks.push(Buffer.from([ESC, 0x45, 0x00]));

  // Huge double width + double height for Token Number
  chunks.push(Buffer.from([GS, 0x21, 0x11]));
  chunks.push(Buffer.from(`TOKEN #${payload.tokenNo}\n`, 'ascii'));
  chunks.push(Buffer.from([GS, 0x21, 0x00]));

  chunks.push(Buffer.from([ESC, 0x61, 0x00])); // Align left
  chunks.push(Buffer.from(line, 'ascii'));
  chunks.push(Buffer.from(`Date: ${payload.tokenDate}\n`, 'ascii'));
  chunks.push(Buffer.from(`Time: ${formatTimeLocal(payload.orderTime)}\n`, 'ascii'));
  chunks.push(Buffer.from(`Name: ${payload.studentName}\n`, 'ascii'));
  if (payload.pickupSlotLabel) {
    chunks.push(Buffer.from(`Slot: ${payload.pickupSlotLabel}\n`, 'ascii'));
  }
  chunks.push(Buffer.from(line, 'ascii'));

  for (const item of payload.items) {
    const qtyLabel = `${item.quantity}x ${item.name}`;
    if (isKitchen) {
      chunks.push(Buffer.from([ESC, 0x45, 0x01]));
      chunks.push(Buffer.from(`>> ${qtyLabel}\n`, 'ascii'));
      chunks.push(Buffer.from([ESC, 0x45, 0x00]));
    } else {
      const price = formatRupees(item.lineTotalPaise);
      const spaces = Math.max(1, cols - qtyLabel.length - price.length);
      chunks.push(Buffer.from(`${qtyLabel}${' '.repeat(spaces)}${price}\n`, 'ascii'));
    }
  }

  chunks.push(Buffer.from(line, 'ascii'));
  if (!isKitchen) {
    if ((payload.taxPaise ?? 0) > 0) {
      const subStr = formatRupees(payload.subtotalPaise ?? payload.totalPaise);
      chunks.push(Buffer.from(`Subtotal:${' '.repeat(Math.max(1, cols - 9 - subStr.length))}${subStr}\n`, 'ascii'));
      const cgstStr = formatRupees(payload.cgstPaise ?? 0);
      chunks.push(Buffer.from(`CGST:${' '.repeat(Math.max(1, cols - 5 - cgstStr.length))}${cgstStr}\n`, 'ascii'));
      const sgstStr = formatRupees(payload.sgstPaise ?? 0);
      chunks.push(Buffer.from(`SGST:${' '.repeat(Math.max(1, cols - 5 - sgstStr.length))}${sgstStr}\n`, 'ascii'));
    }
    chunks.push(Buffer.from([ESC, 0x45, 0x01]));
    const totalStr = formatRupees(payload.totalPaise);
    const label = 'TOTAL PAID:';
    const spaces = Math.max(1, cols - label.length - totalStr.length);
    chunks.push(Buffer.from(`${label}${' '.repeat(spaces)}${totalStr}\n`, 'ascii'));
    chunks.push(Buffer.from([ESC, 0x45, 0x00]));
    chunks.push(Buffer.from(line, 'ascii'));
  }

  // Center QR code
  chunks.push(Buffer.from([ESC, 0x61, 0x01]));
  const qrBytes = Buffer.from(payload.qrCode, 'ascii');
  const storeLen = qrBytes.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;

  chunks.push(Buffer.from([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]));
  chunks.push(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06]));
  chunks.push(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31]));
  chunks.push(Buffer.from([GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]));
  chunks.push(qrBytes);
  chunks.push(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]));

  chunks.push(Buffer.from(`\n${payload.qrCode}\n`, 'ascii'));
  chunks.push(
    Buffer.from(
      isKitchen ? 'Kitchen Prep Slip - Do Not Give to Student\n\n\n' : 'Thank you! Show at Manasvi Foods Counter\n\n\n',
      'ascii'
    )
  );

  chunks.push(Buffer.from([GS, 0x56, 0x42, 0x00])); // Partial cut
  return Buffer.concat(chunks);
}
