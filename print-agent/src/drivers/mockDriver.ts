import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import {
  buildAsciiReceipt,
  CouponPrintPayload,
  formatRupees,
  formatTimeLocal,
  sanitizePayloadForThermal,
} from '../escpos.js';
import { PrinterDriver } from './printerDriver.js';

export class MockPrinterDriver implements PrinterDriver {
  readonly driverName = 'mock';
  private readonly outputDir: string;
  private readonly paperWidth: 58 | 80;
  private readonly quiet: boolean;

  constructor(options: { outputDir: string; paperWidth?: 58 | 80; quiet?: boolean }) {
    this.outputDir = options.outputDir;
    this.paperWidth = options.paperWidth ?? 80;
    this.quiet = options.quiet ?? false;
    fs.mkdirSync(this.outputDir, { recursive: true });
  }

  async printCoupon(jobId: string, rawPayload: CouponPrintPayload): Promise<void> {
    const payload = sanitizePayloadForThermal(rawPayload);
    const ascii = buildAsciiReceipt(payload, this.paperWidth);
    if (!this.quiet) {
      console.log(`\n[MockPrinter] Printing job ${jobId}\n${ascii}\n`);
    }

    const baseName = `${payload.tokenDate}_token-${String(payload.tokenNo).padStart(3, '0')}_${payload.couponType}_${jobId.slice(0, 8)}`;
    const htmlPath = path.join(this.outputDir, `${baseName}.html`);
    const pdfPath = path.join(this.outputDir, `${baseName}.pdf`);

    const qrSvg = await QRCode.toString(payload.qrCode, { type: 'svg', margin: 1, width: 140 });
    const qrPngBuffer = await QRCode.toBuffer(payload.qrCode, { margin: 1, width: 140 });

    const html = this.renderHtml(payload, qrSvg);
    await fs.promises.writeFile(htmlPath, html, 'utf8');
    await this.writePdf(pdfPath, payload, qrPngBuffer);
  }

  private renderHtml(payload: CouponPrintPayload, qrSvg: string): string {
    const widthPx = this.paperWidth === 58 ? 228 : 320;
    const isKitchen = payload.couponType === 'ORDER';
    const brandName = (payload.canteenName || 'MANASVI FOODS').toUpperCase();

    const itemRows = payload.items
      .map(
        (item) => `
        <tr>
          <td style="font-weight:${isKitchen ? 'bold' : 'normal'};font-size:${isKitchen ? '14px' : '12.5px'}">${item.quantity}x ${escapeHtml(item.name)}</td>
          ${!isKitchen ? `<td style="text-align:right">${formatRupees(item.lineTotalPaise)}</td>` : ''}
        </tr>`
      )
      .join('');

    const taxSection =
      !isKitchen && (payload.taxPaise ?? 0) > 0
        ? `
        <div class="meta-row"><span>Subtotal</span><span>${formatRupees(payload.subtotalPaise ?? payload.totalPaise)}</span></div>
        <div class="meta-row"><span>CGST</span><span>${formatRupees(payload.cgstPaise ?? 0)}</span></div>
        <div class="meta-row"><span>SGST</span><span>${formatRupees(payload.sgstPaise ?? 0)}</span></div>
      `
        : '';

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Token #${payload.tokenNo} - ${payload.copyLabel} | Manasvi Foods</title>
  <style>
    body { font-family: "Courier New", monospace; background: #f4f4f5; padding: 16px; }
    .ticket { width: ${widthPx}px; margin: 0 auto; background: #fff; padding: 14px; border: ${isKitchen ? '2px solid #111' : '2px dashed #b45309'}; }
    .center { text-align: center; }
    .brand { font-size: 15px; font-weight: 900; letter-spacing: 0.06em; }
    .badge-kitchen { display: block; padding: 6px 10px; background: #111; color: #fff; font-weight: 900; margin: 6px 0; letter-spacing: 0.08em; }
    .badge-student { display: inline-block; padding: 4px 10px; border: 2px solid #15803d; color: #15803d; font-weight: 900; margin: 6px 0; border-radius: 4px; }
    .token { font-size: 38px; font-weight: 900; margin: 6px 0; line-height: 1; }
    table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 13px; }
    td { padding: 3px 0; vertical-align: top; }
    .divider { border-top: 1px dashed #555; margin: 8px 0; }
    .meta-row { display: flex; justify-content: space-between; font-size: 11px; color: #333; margin: 2px 0; }
    .qr { margin: 8px auto; text-align: center; }
    .small { font-size: 11px; color: #444; }
  </style>
</head>
<body>
  <div class="ticket">
    <div class="center brand">${escapeHtml(brandName)}</div>
    ${payload.gstNumber && !isKitchen ? `<div class="center small">GSTIN: ${escapeHtml(payload.gstNumber)}</div>` : ''}
    <div class="center">
      <span class="${isKitchen ? 'badge-kitchen' : 'badge-student'}">${escapeHtml(payload.copyLabel)}</span>
    </div>
    <div class="center token">TOKEN #${payload.tokenNo}</div>
    <div class="divider"></div>
    <div class="meta-row"><span>Date:</span><span>${escapeHtml(payload.tokenDate)}</span></div>
    <div class="meta-row"><span>Time:</span><span>${escapeHtml(formatTimeLocal(payload.orderTime))}</span></div>
    <div class="meta-row"><span>Name:</span><span>${escapeHtml(payload.studentName)}</span></div>
    ${payload.pickupSlotLabel ? `<div class="meta-row"><span>Slot:</span><span>${escapeHtml(payload.pickupSlotLabel)}</span></div>` : ''}
    <div class="divider"></div>
    <table>${itemRows}</table>
    ${
      !isKitchen
        ? `<div class="divider"></div>${taxSection}<div style="display:flex;justify-content:space-between;font-weight:900;font-size:14px;margin-top:4px"><span>TOTAL PAID</span><span>${formatRupees(payload.totalPaise)}</span></div>`
        : ''
    }
    <div class="divider"></div>
    <div class="qr">${qrSvg}</div>
    <div class="center small">${escapeHtml(payload.qrCode)}</div>
    <div class="center small" style="margin-top:6px;font-weight:bold">
      ${isKitchen ? 'KITCHEN PREP SLIP - CALL TOKEN WHEN READY' : 'Show at Manasvi Foods Counter to Collect'}
    </div>
  </div>
</body>
</html>`;
  }

  private writePdf(filePath: string, payload: CouponPrintPayload, qrPngBuffer: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const isKitchen = payload.couponType === 'ORDER';
      const pageWidthPt = this.paperWidth === 58 ? 164 : 226;
      const estimatedHeight = 350 + payload.items.length * 16;
      const doc = new PDFDocument({
        size: [pageWidthPt, estimatedHeight],
        margin: 12,
      });

      const stream = fs.createWriteStream(filePath);
      stream.on('finish', resolve);
      stream.on('error', reject);
      doc.on('error', reject);
      doc.pipe(stream);

      const brand = (payload.canteenName || 'MANASVI FOODS').toUpperCase();
      doc.font('Courier-Bold').fontSize(10).text(brand, { align: 'center' });
      if (payload.gstNumber && !isKitchen) {
        doc.font('Courier').fontSize(7).text(`GSTIN: ${payload.gstNumber}`, { align: 'center' });
      }
      doc.moveDown(0.2);

      if (isKitchen) {
        const y = doc.y;
        doc.rect(12, y, pageWidthPt - 24, 14).fill('#111111');
        doc.fillColor('#ffffff').font('Courier-Bold').fontSize(9).text(`*** ${payload.copyLabel} ***`, 12, y + 3, {
          width: pageWidthPt - 24,
          align: 'center',
        });
        doc.fillColor('#000000');
        doc.y = y + 18;
      } else {
        doc.font('Courier-Bold').fontSize(9).text(`[ ${payload.copyLabel} ]`, { align: 'center' });
      }

      doc.moveDown(0.25);
      doc.font('Courier-Bold').fontSize(22).text(`TOKEN #${payload.tokenNo}`, { align: 'center' });
      doc.moveDown(0.25);

      doc.font('Courier').fontSize(8);
      doc.text('-'.repeat(this.paperWidth === 58 ? 24 : 34));
      doc.text(`Date: ${payload.tokenDate}`);
      doc.text(`Time: ${formatTimeLocal(payload.orderTime)}`);
      doc.text(`Name: ${payload.studentName}`);
      if (payload.pickupSlotLabel) {
        doc.text(`Slot: ${payload.pickupSlotLabel}`);
      }
      doc.text('-'.repeat(this.paperWidth === 58 ? 24 : 34));

      for (const item of payload.items) {
        if (isKitchen) {
          doc.font('Courier-Bold').fontSize(9).text(`>> ${item.quantity}x ${item.name}`);
        } else {
          doc.font('Courier').fontSize(8).text(`${item.quantity}x ${item.name}  (${formatRupees(item.lineTotalPaise)})`);
        }
      }

      if (!isKitchen) {
        doc.font('Courier').fontSize(8).text('-'.repeat(this.paperWidth === 58 ? 24 : 34));
        if ((payload.taxPaise ?? 0) > 0) {
          doc.text(`Subtotal: ${formatRupees(payload.subtotalPaise ?? payload.totalPaise)}`);
          doc.text(`CGST: ${formatRupees(payload.cgstPaise ?? 0)} | SGST: ${formatRupees(payload.sgstPaise ?? 0)}`);
        }
        doc.font('Courier-Bold').text(`TOTAL PAID: ${formatRupees(payload.totalPaise)}`);
        doc.font('Courier');
      }

      doc.text('-'.repeat(this.paperWidth === 58 ? 24 : 34));
      const qrSize = 88;
      const x = (pageWidthPt - qrSize) / 2;
      doc.image(qrPngBuffer, x, doc.y + 4, { width: qrSize, height: qrSize });
      doc.y += qrSize + 10;
      doc.fontSize(7).text(payload.qrCode, { align: 'center' });
      doc.moveDown(0.3);
      doc.text(
        isKitchen ? 'Kitchen Prep Slip' : 'Show at Manasvi Foods Counter',
        { align: 'center' }
      );

      doc.end();
    });
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
