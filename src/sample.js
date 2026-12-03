import { crc32 } from './vendor/exif/index.js';

function asciiBytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function makePngChunk(type, payload) {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)), false);
  return out;
}

/**
 * Build a realistic TIFF payload containing Make, Software, GPS IFD, and IFD1 thumbnail
 * so the synthetic sample triggers GPS + THUMB + EXIF audit flags on ingest.
 */
export function buildSampleExifTiff() {
  const buf = new ArrayBuffer(176);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // Little-endian TIFF header: "II", 42, IFD0 at offset 8
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 0x002a, true);
  view.setUint32(4, 8, true);

  // IFD0: 4 entries (8 .. 60)
  view.setUint16(8, 4, true);
  let offset = 10;

  // 0x010F Make = "Apple\0" (6 bytes @ 64)
  view.setUint16(offset, 0x010f, true);
  view.setUint16(offset + 2, 2, true);
  view.setUint32(offset + 4, 6, true);
  view.setUint32(offset + 8, 64, true);
  offset += 12;

  // 0x0112 Orientation = 1
  view.setUint16(offset, 0x0112, true);
  view.setUint16(offset + 2, 3, true);
  view.setUint32(offset + 4, 1, true);
  view.setUint16(offset + 8, 1, true);
  offset += 12;

  // 0x0131 Software = "macOS Screenshot\0" (17 bytes @ 70)
  view.setUint16(offset, 0x0131, true);
  view.setUint16(offset + 2, 2, true);
  view.setUint32(offset + 4, 17, true);
  view.setUint32(offset + 8, 70, true);
  offset += 12;

  // 0x8825 GPSInfoIFDPointer = 92
  view.setUint16(offset, 0x8825, true);
  view.setUint16(offset + 2, 4, true);
  view.setUint32(offset + 4, 1, true);
  view.setUint32(offset + 8, 92, true);
  offset += 12;

  // Next IFD -> IFD1 @ 116
  view.setUint32(offset, 116, true);

  bytes.set(asciiBytes('Apple\0'), 64);
  bytes.set(asciiBytes('macOS Screenshot\0'), 70);

  // GPS IFD @ 92 (1 entry: GPSLatitudeRef 'N\0')
  view.setUint16(92, 1, true);
  view.setUint16(94, 0x0001, true);
  view.setUint16(96, 2, true);
  view.setUint32(98, 2, true);
  bytes.set(asciiBytes('N\0\0\0'), 102);
  view.setUint32(106, 0, true);

  // IFD1 @ 116 (2 entries: thumbnail offset 152, thumbnail length 24)
  view.setUint16(116, 2, true);
  view.setUint16(118, 0x0201, true);
  view.setUint16(120, 4, true);
  view.setUint32(122, 1, true);
  view.setUint32(126, 152, true);

  view.setUint16(130, 0x0202, true);
  view.setUint16(132, 4, true);
  view.setUint32(134, 1, true);
  view.setUint32(138, 24, true);
  view.setUint32(142, 0, true);

  // Fake embedded JPEG thumbnail marker bytes
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 152);
  bytes.fill(0x7f, 156, 174);
  bytes.set([0xff, 0xd9], 174);

  return bytes;
}

/**
 * Inject synthetic eXIf (GPS + Thumbnail + Camera) and tEXt chunks before PNG IEND.
 * @param {Uint8Array} pngBytes
 * @returns {Uint8Array}
 */
export function injectSyntheticPngMetadata(pngBytes) {
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let iendOffset = -1;
  let pos = 8;

  while (pos + 12 <= pngBytes.length) {
    const len = view.getUint32(pos, false);
    const type =
      String.fromCharCode(pngBytes[pos + 4]) +
      String.fromCharCode(pngBytes[pos + 5]) +
      String.fromCharCode(pngBytes[pos + 6]) +
      String.fromCharCode(pngBytes[pos + 7]);
    if (type === 'IEND') {
      iendOffset = pos;
      break;
    }
    pos += 12 + len;
  }

  if (iendOffset < 0) {
    return pngBytes;
  }

  const exifChunk = makePngChunk('eXIf', buildSampleExifTiff());
  const textChunk = makePngChunk('tEXt', asciiBytes('Author\0sarah.chen@example.com'));

  const before = pngBytes.subarray(0, iendOffset);
  const after = pngBytes.subarray(iendOffset);
  const out = new Uint8Array(before.length + exifChunk.length + textChunk.length + after.length);

  let writePos = 0;
  out.set(before, writePos);
  writePos += before.length;
  out.set(exifChunk, writePos);
  writePos += exifChunk.length;
  out.set(textChunk, writePos);
  writePos += textChunk.length;
  out.set(after, writePos);

  return out;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function paintSampleScene(ctx, width, height) {
  const mono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';
  const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  // Desktop studio background
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#12161C');
  bgGrad.addColorStop(1, '#1C222B');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle grid lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 1;
  for (let x = 0; x < width; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
    ctx.stroke();
  }
  for (let y = 0; y < height; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
    ctx.stroke();
  }

  // Window 1: Light SaaS Billing & API Settings Panel
  const cardX = 48;
  const cardY = 44;
  const cardW = 680;
  const cardH = 440;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
  drawRoundedRect(ctx, cardX + 6, cardY + 12, cardW, cardH, 10);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
  ctx.fill();
  ctx.strokeStyle = '#D0D7DE';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // SaaS window header
  ctx.fillStyle = '#F6F8FA';
  drawRoundedRect(ctx, cardX + 1, cardY + 1, cardW - 2, 42, 9);
  ctx.fill();
  ctx.fillRect(cardX + 1, cardY + 24, cardW - 2, 19);
  ctx.strokeStyle = '#E5E7EB';
  ctx.beginPath();
  ctx.moveTo(cardX, cardY + 43);
  ctx.lineTo(cardX + cardW, cardY + 43);
  ctx.stroke();

  // Window traffic dots
  const dots = ['#FF5F56', '#FFBD2E', '#27C93F'];
  for (let i = 0; i < 3; i += 1) {
    ctx.fillStyle = dots[i];
    ctx.beginPath();
    ctx.arc(cardX + 20 + i * 18, cardY + 22, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#57606A';
  ctx.font = `600 12px ${mono}`;
  ctx.fillText('https://console.acmecloud.io/settings/billing-and-keys', cardX + 86, cardY + 26);

  // SaaS Billing Body
  ctx.fillStyle = '#0D1117';
  ctx.font = `700 19px ${sans}`;
  ctx.fillText('Workspace Billing & Production API Credentials', cardX + 28, cardY + 82);

  ctx.fillStyle = '#2EA043';
  ctx.fillRect(cardX + 538, cardY + 65, 112, 22);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 11px ${mono}`;
  ctx.fillText('PLAN: ENTERPRISE', cardX + 546, cardY + 80);

  const rows = [
    ['BILLING CONTACT', 'sarah.chen@example.com', '#0D1117'],
    ['LIVE SECRET KEY', 'sk_live_9f8a7b6c5d4e', '#B91C1C'],
    ['PAYMENT METHOD', 'VISA •••• 4242   EXP 09/29   CVC 841', '#0D1117'],
    ['CUSTOMER / VAT ID', 'cus_9fL3mP8xQ2vK  ·  DE319402881', '#0D1117'],
    ['WEBHOOK SECRET', 'whsec_4a7c9e2b1d8f6035a9c4e1b2', '#9A3412']
  ];

  let rowY = cardY + 112;
  for (const [label, value, valColor] of rows) {
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(cardX + 28, rowY, cardW - 56, 52);
    ctx.strokeStyle = '#E2E8F0';
    ctx.strokeRect(cardX + 28, rowY, cardW - 56, 52);

    ctx.fillStyle = '#64748B';
    ctx.font = `600 11px ${mono}`;
    ctx.fillText(label, cardX + 44, rowY + 30);

    ctx.fillStyle = valColor;
    ctx.font = `600 14px ${mono}`;
    ctx.fillText(value, cardX + 230, rowY + 31);

    rowY += 62;
  }

  // Window 2: Overlapping Dark Production Terminal
  const termX = 430;
  const termY = 368;
  const termW = 722;
  const termH = 326;

  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  drawRoundedRect(ctx, termX + 8, termY + 14, termW, termH, 10);
  ctx.fill();

  ctx.fillStyle = '#0D0F12';
  drawRoundedRect(ctx, termX, termY, termW, termH, 10);
  ctx.fill();
  ctx.strokeStyle = '#30363D';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#161B22';
  drawRoundedRect(ctx, termX + 1, termY + 1, termW - 2, 36, 9);
  ctx.fill();
  ctx.fillRect(termX + 1, termY + 20, termW - 2, 17);

  for (let i = 0; i < 3; i += 1) {
    ctx.fillStyle = dots[i];
    ctx.beginPath();
    ctx.arc(termX + 18 + i * 17, termY + 19, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#8B949E';
  ctx.font = `600 11.5px ${mono}`;
  ctx.fillText('zsh — deploy@prod-eu-central-1 (185.220.101.44)', termX + 82, termY + 23);

  const termLines = [
    ['#3FB950', '$ ', '#ECEFF4', 'export STRIPE_SECRET_KEY="sk_live_9f8a7b6c5d4e"'],
    ['#3FB950', '$ ', '#ECEFF4', 'acli billing inspect --owner sarah.chen@example.com'],
    ['#8B949E', '', '#8B949E', '{'],
    ['#8B949E', '', '#79C0FF', '  "account_email": "sarah.chen@example.com",'],
    ['#8B949E', '', '#FFA657', '  "api_key_active": "sk_live_9f8a7b6c5d4e",'],
    ['#8B949E', '', '#A5D6FF', '  "billing_address": "742 Evergreen Terrace, Suite 4B",'],
    ['#8B949E', '', '#7EE787', '  "invoice_total_usd": 4280.00,'],
    ['#8B949E', '', '#D2A8FF', '  "ssh_Bastion_host": "10.42.19.88:2222"'],
    ['#8B949E', '', '#8B949E', '}'],
    ['#3FB950', '$ ', '#ECEFF4', '█']
  ];

  let ty = termY + 66;
  ctx.font = `500 13.5px ${mono}`;
  for (const [pColor, prompt, bodyColor, body] of termLines) {
    let tx = termX + 24;
    if (prompt) {
      ctx.fillStyle = pColor;
      ctx.fillText(prompt, tx, ty);
      tx += ctx.measureText(prompt).width;
    }
    ctx.fillStyle = bodyColor;
    ctx.fillText(body, tx, ty);
    ty += 24;
  }
}

function canvasToPngBlob(canvas) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode sample screenshot canvas'));
    }, 'image/png');
  });
}

/**
 * Synthesize a crisp 1200x740 mock terminal + SaaS billing screenshot Blob
 * containing PII (`sarah.chen@example.com`, `sk_live_9f8a7b6c5d4e`) and embedded EXIF tags.
 * @returns {Promise<File>}
 */
export async function generateSyntheticSampleFile() {
  const width = 1200;
  const height = 740;
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });

  const ctx = canvas.getContext('2d');
  paintSampleScene(ctx, width, height);

  const cleanBlob = await canvasToPngBlob(canvas);
  const cleanBytes = new Uint8Array(await cleanBlob.arrayBuffer());
  const dirtyBytes = injectSyntheticPngMetadata(cleanBytes);

  if (typeof File !== 'undefined') {
    return new File([dirtyBytes], 'sample-billing-screenshot.png', { type: 'image/png' });
  }
  return new Blob([dirtyBytes], { type: 'image/png' });
}
