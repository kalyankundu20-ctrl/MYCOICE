import { formatINRWhole } from '../engine/calculations';
import { SellerBillRow } from '../types/ledger';

export interface BillReceiptPayload {
  bill: SellerBillRow;
  dateStr: string;
  agencyName?: string;
}

let cachedLogoImg: HTMLImageElement | null = null;
let logoLoadPromise: Promise<HTMLImageElement | null> | null = null;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (src === '/kk-logo.png' && cachedLogoImg) {
    return Promise.resolve(cachedLogoImg);
  }
  if (src === '/kk-logo.png' && logoLoadPromise) {
    return logoLoadPromise;
  }
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (src === '/kk-logo.png') cachedLogoImg = img;
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
  if (src === '/kk-logo.png') {
    logoLoadPromise = p;
  }
  return p;
}

if (typeof window !== 'undefined') {
  void loadImage('/kk-logo.png');
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatSignedCurrency(val: number, signMode: 'none' | 'minus' | 'plus' | 'auto'): string {
  const absStr = formatINRWhole(Math.abs(val));
  if (signMode === 'minus') return `-₹${absStr}`;
  if (signMode === 'plus') return `+₹${absStr}`;
  if (signMode === 'auto') {
    if (val < 0) return `-₹${absStr}`;
    return `₹${absStr}`;
  }
  return `₹${absStr}`;
}

/**
 * Renders a crisp 2x Retina executive digital bill receipt PNG on an offscreen canvas.
 * Zero external dependencies; works offline on iOS Safari, Android Chrome, and Desktop.
 */
export async function renderBillReceiptPngBlob(payload: BillReceiptPayload): Promise<Blob> {
  const { bill, dateStr, agencyName = 'KK AGENCY' } = payload;

  const scale = 2;
  const W = 440;
  const pad = 22;
  const cardX = 16;
  const cardY = 16;
  const cardW = W - cardX * 2;
  const innerX = cardX + pad;
  const innerW = cardW - pad * 2;

  const ledgerRows: Array<{
    label: string;
    value: string;
    color: string;
    bold?: boolean;
  }> = [
    {
      label: 'Gross Ticket Bill',
      value: formatSignedCurrency(bill.bill, 'auto'),
      color: '#0F172A',
      bold: true,
    },
  ];
  if (bill.prizeTotal > 0) {
    ledgerRows.push({
      label: 'Winning Prize Less (-)',
      value: formatSignedCurrency(bill.prizeTotal, 'minus'),
      color: '#047857',
      bold: true,
    });
  }
  ledgerRows.push({
    label: 'Fresh Bill Net (=)',
    value: formatSignedCurrency(bill.fresh, 'auto'),
    color: bill.fresh < 0 ? '#BE123C' : '#0F172A',
    bold: true,
  });
  if (bill.joma !== 0) {
    ledgerRows.push({
      label: 'Joma Received (-)',
      value: formatSignedCurrency(Math.abs(bill.joma), 'minus'),
      color: '#0369A1',
    });
  }
  if (bill.due !== 0) {
    ledgerRows.push({
      label: 'Previous Due (+)',
      value: formatSignedCurrency(Math.abs(bill.due), 'plus'),
      color: '#B45309',
    });
  }

  // Dynamic height calculation (Photo 1 ends cleanly after Net Payable Amount + Footer)
  const headerH = 126;
  const metaH = 62;
  const sessionsH = 98;
  const ledgerHeaderH = 26;
  const ledgerBodyH = ledgerRows.length * 32 + 12;
  const netBoxH = 74;
  const footerH = 48;

  const cardH =
    headerH +
    metaH +
    sessionsH +
    ledgerHeaderH +
    ledgerBodyH +
    netBoxH +
    footerH;
  const H = cardH + cardY * 2;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.scale(scale, scale);

  const fontSans = '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const fontMono = fontSans;

  // Soft outer backdrop
  ctx.fillStyle = '#E8EEF8';
  ctx.fillRect(0, 0, W, H);

  // Main card with subtle drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(11, 30, 71, 0.16)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Clip inside card
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.clip();

  // 1. Deep Sapphire Executive Header
  const headerGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + headerH);
  headerGrad.addColorStop(0, '#0B1E47');
  headerGrad.addColorStop(0.58, '#133170');
  headerGrad.addColorStop(1, '#1D469E');
  ctx.fillStyle = headerGrad;
  ctx.fillRect(cardX, cardY, cardW, headerH);

  // Subtle decorative geometric accent rings (top-right corner)
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.16)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(cardX + cardW - 22, cardY + 26, 56, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cardX + cardW - 22, cardY + 26, 86, 0, Math.PI * 2);
  ctx.stroke();

  // Gold hairline accent along header bottom
  const goldGrad = ctx.createLinearGradient(cardX, 0, cardX + cardW, 0);
  goldGrad.addColorStop(0, '#B88928');
  goldGrad.addColorStop(0.5, '#F2D06B');
  goldGrad.addColorStop(1, '#B88928');
  ctx.fillStyle = goldGrad;
  ctx.fillRect(cardX, cardY + headerH - 3, cardW, 3);

  // Brand logo or monogram emblem
  const logoImg = await loadImage('/kk-logo.png');
  const logoSize = 46;
  const logoX = innerX;
  const logoY = cardY + 22;
  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.clip();
    ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize);
    ctx.restore();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.strokeStyle = 'rgba(242, 208, 107, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else {
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(242, 208, 107, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#F2D06B';
    ctx.font = `800 18px ${fontSans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KK', logoX + logoSize / 2, logoY + logoSize / 2 + 1);
  }

  // Brand Title & Subtitle
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 20px ${fontSans}`;
  ctx.fillText(agencyName, logoX + logoSize + 13, cardY + 24);

  ctx.fillStyle = '#F2D06B';
  ctx.font = `700 10.5px ${fontSans}`;
  ctx.fillText('OFFICIAL DAILY BILL STATEMENT', logoX + logoSize + 13, cardY + 50);

  // Subtle status caption inside header bottom row
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = `600 11px ${fontMono}`;
  ctx.fillText(`BILL DATE : ${dateStr}`, innerX, cardY + 86);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `700 11px ${fontMono}`;
  ctx.fillText(`SOLD : ${formatINRWhole(bill.sold)} PCS`, innerX + innerW, cardY + 86);

  let y = cardY + headerH;

  // 2. Party Name Bar
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(cardX, y, cardW, metaH);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardX, y + metaH);
  ctx.lineTo(cardX + cardW, y + metaH);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText('PARTY / SELLER NAME', innerX, y + 13);

  ctx.fillStyle = '#0B1E47';
  ctx.font = `800 20px ${fontSans}`;
  ctx.fillText(bill.name.toUpperCase(), innerX, y + 29);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748B';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText('STATUS', innerX + innerW, y + 13);

  const statusText = bill.total < 0 ? 'ADVANCE / CR' : bill.total === 0 ? 'SETTLED' : 'PAYABLE';
  ctx.fillStyle = bill.total < 0 ? '#047857' : bill.total === 0 ? '#334155' : '#1D4ED8';
  ctx.font = `800 13px ${fontSans}`;
  ctx.fillText(statusText, innerX + innerW, y + 33);

  y += metaH;

  // 3. Session Summary 4-Box Strip
  const boxGap = 8;
  const boxW = (innerW - boxGap * 3) / 4;
  const boxY = y + 14;
  const boxH = 68;
  const sessionBoxes = [
    { label: '1PM MOR', qty: bill.mor, prize: bill.amt1pm, accent: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
    { label: '6PM DAY', qty: bill.day, prize: bill.amt6pm, accent: '#0369A1', bg: '#F0F9FF', border: '#BAE6FD' },
    { label: '8PM EVE', qty: bill.eve, prize: bill.amt8pm, accent: '#6D28D9', bg: '#F5F3FF', border: '#DDD6FE' },
    { label: 'TOTAL', qty: bill.sold, prize: bill.prizeTotal, accent: '#0B1E47', bg: '#EEF4FF', border: '#C7D7FE' },
  ];

  sessionBoxes.forEach((sb, i) => {
    const bx = innerX + i * (boxW + boxGap);
    drawRoundedRect(ctx, bx, boxY, boxW, boxH, 10);
    ctx.fillStyle = sb.bg;
    ctx.fill();
    ctx.strokeStyle = sb.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = sb.accent;
    ctx.font = `800 9.5px ${fontSans}`;
    ctx.fillText(sb.label, bx + boxW / 2, boxY + 10);

    ctx.fillStyle = '#0F172A';
    ctx.font = `800 15px ${fontMono}`;
    ctx.fillText(formatINRWhole(sb.qty), bx + boxW / 2, boxY + 26);

    ctx.fillStyle = sb.prize > 0 ? '#047857' : '#94A3B8';
    ctx.font = `700 9.5px ${fontMono}`;
    ctx.fillText(sb.prize > 0 ? `₹${formatINRWhole(sb.prize)}` : '—', bx + boxW / 2, boxY + 48);
  });

  y += sessionsH;

  // 4. Account Ledger Section
  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = `800 10.5px ${fontSans}`;
  ctx.fillText('ACCOUNT SETTLEMENT', innerX, y + 6);

  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerX, y + 22);
  ctx.lineTo(innerX + innerW, y + 22);
  ctx.stroke();

  y += ledgerHeaderH;

  ledgerRows.forEach((lr, idx) => {
    const rowY = y + idx * 32;
    ctx.textAlign = 'left';
    ctx.fillStyle = lr.bold ? '#0F172A' : '#475569';
    ctx.font = `${lr.bold ? 700 : 600} 13px ${fontSans}`;
    ctx.fillText(lr.label, innerX, rowY + 8);

    ctx.textAlign = 'right';
    ctx.fillStyle = lr.color;
    ctx.font = `800 13.5px ${fontMono}`;
    ctx.fillText(lr.value, innerX + innerW, rowY + 7);

    if (idx < ledgerRows.length - 1) {
      ctx.strokeStyle = '#F1F5F9';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(innerX, rowY + 31);
      ctx.lineTo(innerX + innerW, rowY + 31);
      ctx.stroke();
    }
  });

  y += ledgerBodyH;

  // 5. Net Payable Executive Banner
  const netGrad = ctx.createLinearGradient(innerX, y, innerX + innerW, y + 58);
  if (bill.total < 0) {
    netGrad.addColorStop(0, '#065F46');
    netGrad.addColorStop(1, '#047857');
  } else {
    netGrad.addColorStop(0, '#0B1E47');
    netGrad.addColorStop(1, '#1B449C');
  }
  drawRoundedRect(ctx, innerX, y, innerW, 58, 14);
  ctx.fillStyle = netGrad;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText(
    bill.total < 0 ? 'NET ADVANCE BALANCE' : bill.total === 0 ? 'ACCOUNT SETTLED' : 'NET PAYABLE AMOUNT',
    innerX + 16,
    y + 13
  );

  ctx.fillStyle = '#F2D06B';
  ctx.font = `700 10.5px ${fontSans}`;
  ctx.fillText(dateStr, innerX + 16, y + 31);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 22px ${fontMono}`;
  ctx.fillText(formatSignedCurrency(bill.total, 'auto'), innerX + innerW - 16, y + 17);

  y += netBoxH;

  // 6. Footer Stamp
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(cardX, y, cardW, footerH);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardX, y);
  ctx.lineTo(cardX + cardW, y);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748B';
  ctx.font = `600 10.5px ${fontSans}`;
  ctx.fillText(`Thank you for your business · ${agencyName}`, cardX + cardW / 2, y + 18);

  ctx.restore();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to generate PNG'));
    }, 'image/png');
  });
}

/**
 * Photo 2: Renders the COMPLETE Winning Prize List PNG (ALL entries — zero truncation).
 * Automatically switches to a crisp 2-column grid when there are > 45 entries so WhatsApp keeps text razor-sharp.
 */
export async function renderPrizeListReceiptPngBlob(
  payload: BillReceiptPayload
): Promise<Blob> {
  const { bill, dateStr, agencyName = 'KK AGENCY' } = payload;

  const sessionOrder: Record<string, number> = { '1PM': 0, '6PM': 1, '8PM': 2 };
  const allPrizes = [...bill.prizes].sort((a, b) => {
    const oa = sessionOrder[a.time] ?? 9;
    const ob = sessionOrder[b.time] ?? 9;
    return oa - ob;
  });

  const count1pm = allPrizes.filter((p) => p.time === '1PM').length;
  const count6pm = allPrizes.filter((p) => p.time === '6PM').length;
  const count8pm = allPrizes.filter((p) => p.time === '8PM').length;

  const twoCol = allPrizes.length > 45;
  const scale = 2;
  const W = twoCol ? 780 : 440;
  const pad = 22;
  const cardX = 16;
  const cardY = 16;
  const cardW = W - cardX * 2;
  const innerX = cardX + pad;
  const innerW = cardW - pad * 2;

  const headerH = 122;
  const metaH = 62;
  const summaryH = 82;
  const listHeaderH = 30;
  const rowH = 25;
  const rowsPerCol = twoCol ? Math.ceil(allPrizes.length / 2) : allPrizes.length;
  const listBodyH = Math.max(1, rowsPerCol) * rowH + 14;
  const totalBannerH = 74;
  const footerH = 46;

  const cardH =
    headerH +
    metaH +
    summaryH +
    listHeaderH +
    listBodyH +
    totalBannerH +
    footerH;
  const H = cardH + cardY * 2;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.scale(scale, scale);

  const fontSans = '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const fontMono = fontSans;

  // Soft outer backdrop
  ctx.fillStyle = '#E6F4EE';
  ctx.fillRect(0, 0, W, H);

  // Card drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(6, 78, 59, 0.16)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Clip inside card
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20);
  ctx.clip();

  // 1. Deep Emerald Executive Header
  const headerGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + headerH);
  headerGrad.addColorStop(0, '#053B2F');
  headerGrad.addColorStop(0.58, '#065F46');
  headerGrad.addColorStop(1, '#047857');
  ctx.fillStyle = headerGrad;
  ctx.fillRect(cardX, cardY, cardW, headerH);

  // Subtle decorative rings
  ctx.strokeStyle = 'rgba(242, 208, 107, 0.16)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(cardX + cardW - 22, cardY + 26, 56, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cardX + cardW - 22, cardY + 26, 86, 0, Math.PI * 2);
  ctx.stroke();

  // Gold hairline accent along header bottom
  const goldGrad = ctx.createLinearGradient(cardX, 0, cardX + cardW, 0);
  goldGrad.addColorStop(0, '#B88928');
  goldGrad.addColorStop(0.5, '#F2D06B');
  goldGrad.addColorStop(1, '#B88928');
  ctx.fillStyle = goldGrad;
  ctx.fillRect(cardX, cardY + headerH - 3, cardW, 3);

  // Logo
  const logoImg = await loadImage('/kk-logo.png');
  const logoSize = 44;
  const logoX = innerX;
  const logoY = cardY + 20;
  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.clip();
    ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize);
    ctx.restore();
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.strokeStyle = 'rgba(242, 208, 107, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else {
    drawRoundedRect(ctx, logoX, logoY, logoSize, logoSize, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(242, 208, 107, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#F2D06B';
    ctx.font = `800 17px ${fontSans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KK', logoX + logoSize / 2, logoY + logoSize / 2 + 1);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 19.5px ${fontSans}`;
  ctx.fillText(agencyName, logoX + logoSize + 13, cardY + 22);

  ctx.fillStyle = '#F2D06B';
  ctx.font = `700 10.5px ${fontSans}`;
  ctx.fillText('OFFICIAL WINNING PRIZE LIST', logoX + logoSize + 13, cardY + 47);

  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = `600 11px ${fontMono}`;
  ctx.fillText(`DATE : ${dateStr}`, innerX, cardY + 83);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#D1FAE5';
  ctx.font = `700 11px ${fontMono}`;
  ctx.fillText(`TOTAL WIN : ${allPrizes.length} ENTRIES`, innerX + innerW, cardY + 83);

  let y = cardY + headerH;

  // 2. Party Name Bar
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(cardX, y, cardW, metaH);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardX, y + metaH);
  ctx.lineTo(cardX + cardW, y + metaH);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText('PARTY / SELLER NAME', innerX, y + 13);

  ctx.fillStyle = '#0B1E47';
  ctx.font = `800 20px ${fontSans}`;
  ctx.fillText(bill.name.toUpperCase(), innerX, y + 29);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748B';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText('TOTAL WINNING PRIZE', innerX + innerW, y + 13);

  ctx.fillStyle = '#047857';
  ctx.font = `800 18px ${fontMono}`;
  ctx.fillText(`₹${formatINRWhole(bill.prizeTotal)}`, innerX + innerW, y + 29);

  y += metaH;

  // 3. 3-Session Prize Strip
  const boxGap = 8;
  const boxW = (innerW - boxGap * 2) / 3;
  const boxY = y + 12;
  const boxH = 58;
  const sessPrizes = [
    { label: '1PM MOR', amt: bill.amt1pm, count: count1pm, accent: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
    { label: '6PM DAY', amt: bill.amt6pm, count: count6pm, accent: '#0369A1', bg: '#F0F9FF', border: '#BAE6FD' },
    { label: '8PM EVE', amt: bill.amt8pm, count: count8pm, accent: '#6D28D9', bg: '#F5F3FF', border: '#DDD6FE' },
  ];

  sessPrizes.forEach((sp, i) => {
    const bx = innerX + i * (boxW + boxGap);
    drawRoundedRect(ctx, bx, boxY, boxW, boxH, 10);
    ctx.fillStyle = sp.bg;
    ctx.fill();
    ctx.strokeStyle = sp.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = sp.accent;
    ctx.font = `800 9.5px ${fontSans}`;
    ctx.fillText(`${sp.label} (${sp.count})`, bx + boxW / 2, boxY + 9);

    ctx.fillStyle = sp.amt > 0 ? '#047857' : '#94A3B8';
    ctx.font = `800 14.5px ${fontMono}`;
    ctx.fillText(sp.amt > 0 ? `₹${formatINRWhole(sp.amt)}` : '₹0', bx + boxW / 2, boxY + 28);
  });

  y += summaryH;

  // 4. Complete Winning Prize List Header
  ctx.textAlign = 'left';
  ctx.fillStyle = '#047857';
  ctx.font = `800 10.5px ${fontSans}`;
  ctx.fillText(`COMPLETE WINNING PRIZE LIST (${allPrizes.length})`, innerX, y + 6);

  ctx.strokeStyle = '#A7F3D0';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(innerX, y + 23);
  ctx.lineTo(innerX + innerW, y + 23);
  ctx.stroke();

  y += listHeaderH;

  // 5. Render ALL Winning Entries (no truncation)
  const sessColorMap: Record<string, string> = {
    '1PM': '#B45309',
    '6PM': '#0369A1',
    '8PM': '#6D28D9',
  };

  const colGap = 24;
  const colW = twoCol ? (innerW - colGap) / 2 : innerW;

  if (twoCol) {
    // Center divider between columns
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX + colW + colGap / 2, y);
    ctx.lineTo(innerX + colW + colGap / 2, y + rowsPerCol * rowH);
    ctx.stroke();
  }

  allPrizes.forEach((p, idx) => {
    const colIdx = twoCol ? Math.floor(idx / rowsPerCol) : 0;
    const rowIdx = twoCol ? idx % rowsPerCol : idx;
    const colX = innerX + colIdx * (colW + colGap);
    const ry = y + rowIdx * rowH;

    // Subtle alternating row stripe for effortless scanning
    if (rowIdx % 2 === 0) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(colX - 4, ry, colW + 8, rowH - 1);
    }

    const textY = ry + 6;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    // Serial number
    ctx.fillStyle = '#94A3B8';
    ctx.font = `700 10px ${fontMono}`;
    const serialStr = `${idx + 1}.`;
    ctx.fillText(serialStr, colX, textY + 1);

    // Session tag
    const sessX = colX + (allPrizes.length >= 100 ? 27 : 22);
    ctx.fillStyle = sessColorMap[p.time] || '#334155';
    ctx.font = `800 11px ${fontMono}`;
    ctx.fillText(p.time, sessX, textY);

    // Ticket number
    const numX = sessX + 34;
    ctx.fillStyle = '#0F172A';
    ctx.font = `800 12px ${fontMono}`;
    ctx.fillText(p.number, numX, textY);

    // Rank & Item
    const rankX = numX + 52;
    ctx.fillStyle = '#475569';
    ctx.font = `700 11px ${fontMono}`;
    const rankTag = p.item ? `${p.rank} · ${p.item}` : p.rank;
    ctx.fillText(rankTag, rankX, textY + 0.5);

    // Prize Amount (right-aligned)
    ctx.textAlign = 'right';
    ctx.fillStyle = '#047857';
    ctx.font = `800 12px ${fontMono}`;
    ctx.fillText(`₹${formatINRWhole(p.total)}`, colX + colW, textY);
  });

  y += listBodyH;

  // 6. Grand Total Winning Prize Banner
  const totalGrad = ctx.createLinearGradient(innerX, y, innerX + innerW, y + 58);
  totalGrad.addColorStop(0, '#065F46');
  totalGrad.addColorStop(1, '#047857');
  drawRoundedRect(ctx, innerX, y, innerW, 58, 14);
  ctx.fillStyle = totalGrad;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  ctx.font = `700 10px ${fontSans}`;
  ctx.fillText(`TOTAL WINNING PRIZE (${allPrizes.length} ENTRIES)`, innerX + 16, y + 13);

  ctx.fillStyle = '#F2D06B';
  ctx.font = `700 10.5px ${fontSans}`;
  ctx.fillText(`${bill.name.toUpperCase()} · ${dateStr}`, innerX + 16, y + 31);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 22px ${fontMono}`;
  ctx.fillText(`₹${formatINRWhole(bill.prizeTotal)}`, innerX + innerW - 16, y + 17);

  y += totalBannerH;

  // 7. Footer Stamp
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(cardX, y, cardW, footerH);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cardX, y);
  ctx.lineTo(cardX + cardW, y);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748B';
  ctx.font = `600 10.5px ${fontSans}`;
  ctx.fillText(`Thank you for your business · ${agencyName}`, cardX + cardW / 2, y + 17);

  ctx.restore();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to generate Prize List PNG'));
    }, 'image/png');
  });
}

export function buildBillImageFilename(sellerName: string, dateStr: string): string {
  const safeName = sellerName.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-') || 'SELLER';
  const safeDate = dateStr.replace(/[^0-9-]+/g, '-');
  return `KK-Bill-${safeName}-${safeDate}.png`;
}

export function buildPrizeListImageFilename(sellerName: string, dateStr: string): string {
  const safeName = sellerName.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-') || 'SELLER';
  const safeDate = dateStr.replace(/[^0-9-]+/g, '-');
  return `KK-PrizeList-${safeName}-${safeDate}.png`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function canNativeShareImageFiles(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    canShare?: (data?: ShareData) => boolean;
  };
  if (typeof nav.share !== 'function') return false;
  if (typeof nav.canShare !== 'function') return true;
  try {
    const probe = new File([new Uint8Array([137, 80, 78, 71])], 'probe.png', {
      type: 'image/png',
    });
    return nav.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function buildDirectWhatsAppNumberUrl(mobile?: string): {
  url: string;
  deepLinkUrl: string;
  hasNumber: boolean;
  cleanNumber: string;
} {
  const digits = String(mobile || '').replace(/\D/g, '');
  let full = '';
  if (digits.length === 10) {
    full = `91${digits}`;
  } else if (digits.length >= 11) {
    full = digits;
  }
  if (full) {
    return {
      url: `https://wa.me/${full}`,
      deepLinkUrl: `whatsapp://send?phone=${full}`,
      hasNumber: true,
      cleanNumber: full,
    };
  }
  return {
    url: 'https://api.whatsapp.com/send',
    deepLinkUrl: 'whatsapp://send',
    hasNumber: false,
    cleanNumber: '',
  };
}

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

function openExternalLinkSafe(url: string, sameWindow = false): void {
  const a = document.createElement('a');
  a.href = url;
  if (!sameWindow) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function copyBlobToClipboardOrDownload(
  blobPromise: Promise<Blob>,
  filename: string
): Promise<'copied' | 'downloaded'> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
      return 'copied';
    } catch {
      try {
        const resolvedBlob = await blobPromise;
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': resolvedBlob })]);
        return 'copied';
      } catch {
        // Fallback to direct PNG download if clipboard image write is blocked
      }
    }
  }
  const blob = await blobPromise;
  triggerBlobDownload(blob, filename);
  return 'downloaded';
}

export async function copyBillCardImage(
  payload: BillReceiptPayload
): Promise<'copied' | 'downloaded'> {
  const filename = buildBillImageFilename(payload.bill.name, payload.dateStr);
  return copyBlobToClipboardOrDownload(renderBillReceiptPngBlob(payload), filename);
}

export async function copyPrizeListCardImage(
  payload: BillReceiptPayload
): Promise<'copied' | 'downloaded'> {
  const filename = buildPrizeListImageFilename(payload.bill.name, payload.dateStr);
  return copyBlobToClipboardOrDownload(renderPrizeListReceiptPngBlob(payload), filename);
}

export async function downloadBillAndPrizeImages(
  payload: BillReceiptPayload
): Promise<1 | 2> {
  const hasPrizes = payload.bill.prizes.length > 0;
  const billBlob = await renderBillReceiptPngBlob(payload);
  triggerBlobDownload(billBlob, buildBillImageFilename(payload.bill.name, payload.dateStr));
  if (!hasPrizes) return 1;

  const prizeBlob = await renderPrizeListReceiptPngBlob(payload);
  await new Promise((r) => window.setTimeout(r, 240));
  triggerBlobDownload(
    prizeBlob,
    buildPrizeListImageFilename(payload.bill.name, payload.dateStr)
  );
  return 2;
}

export interface DirectWhatsAppCardResult {
  method:
    | 'shared_both'
    | 'copied_direct'
    | 'downloaded_both'
    | 'downloaded_direct'
    | 'cancelled';
  photoCount: 1 | 2;
  waUrl: string;
  hasNumber: boolean;
  sellerName: string;
}

/**
 * When the seller has winning prizes, generates BOTH Photo 1 (Bill up to Net Payable)
 * and Photo 2 (Complete Winning Prize List) and sends BOTH together via native Share Sheet
 * (iOS/Android WhatsApp 2-photo delivery), or downloads both + opens WhatsApp on desktop.
 * When there are no winning prizes (or single-photo mode), sends the single Bill Card directly.
 */
export async function sendBillCardDirectToWhatsApp(
  payload: BillReceiptPayload,
  mode: 'auto' | 'bill_only' | 'prize_only' = 'auto'
): Promise<DirectWhatsAppCardResult> {
  const wa = buildDirectWhatsAppNumberUrl(payload.bill.mobile);
  const hasPrizes = payload.bill.prizes.length > 0;

  // 2-photo flow when prizes exist
  if (mode === 'auto' && hasPrizes) {
    const [billBlob, prizeBlob] = await Promise.all([
      renderBillReceiptPngBlob(payload),
      renderPrizeListReceiptPngBlob(payload),
    ]);
    const billFile = new File(
      [billBlob],
      buildBillImageFilename(payload.bill.name, payload.dateStr),
      { type: 'image/png' }
    );
    const prizeFile = new File(
      [prizeBlob],
      buildPrizeListImageFilename(payload.bill.name, payload.dateStr),
      { type: 'image/png' }
    );

    const nav = navigator as Navigator & {
      canShare?: (data?: ShareData) => boolean;
    };

    if (
      typeof nav.share === 'function' &&
      (!nav.canShare || nav.canShare({ files: [billFile, prizeFile] }))
    ) {
      try {
        await nav.share({ files: [billFile, prizeFile] });
        return {
          method: 'shared_both',
          photoCount: 2,
          waUrl: wa.url,
          hasNumber: wa.hasNumber,
          sellerName: payload.bill.name,
        };
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'AbortError') {
          return {
            method: 'cancelled',
            photoCount: 2,
            waUrl: wa.url,
            hasNumber: wa.hasNumber,
            sellerName: payload.bill.name,
          };
        }
      }
    }

    // Desktop / non-multi-share fallback: download BOTH PNGs cleanly & open WhatsApp chat
    triggerBlobDownload(
      billBlob,
      buildBillImageFilename(payload.bill.name, payload.dateStr)
    );
    window.setTimeout(() => {
      triggerBlobDownload(
        prizeBlob,
        buildPrizeListImageFilename(payload.bill.name, payload.dateStr)
      );
    }, 240);

    if (isMobileDevice()) {
      openExternalLinkSafe(wa.deepLinkUrl, true);
    } else {
      openExternalLinkSafe(wa.url, false);
    }

    return {
      method: 'downloaded_both',
      photoCount: 2,
      waUrl: wa.url,
      hasNumber: wa.hasNumber,
      sellerName: payload.bill.name,
    };
  }

  // Single-photo flow (no prizes, or user explicitly chose Bill-only / Prize-only)
  const isPrizeOnly = mode === 'prize_only' && hasPrizes;
  const filename = isPrizeOnly
    ? buildPrizeListImageFilename(payload.bill.name, payload.dateStr)
    : buildBillImageFilename(payload.bill.name, payload.dateStr);
  const blobPromise = isPrizeOnly
    ? renderPrizeListReceiptPngBlob(payload)
    : renderBillReceiptPngBlob(payload);

  const copyOutcome = await copyBlobToClipboardOrDownload(blobPromise, filename);

  if (isMobileDevice()) {
    openExternalLinkSafe(wa.deepLinkUrl, true);
  } else {
    openExternalLinkSafe(wa.url, false);
  }

  return {
    method: copyOutcome === 'copied' ? 'copied_direct' : 'downloaded_direct',
    photoCount: 1,
    waUrl: wa.url,
    hasNumber: wa.hasNumber,
    sellerName: payload.bill.name,
  };
}

export type ShareBillCardResult =
  | 'shared'
  | 'cancelled'
  | 'copied_and_saved'
  | 'downloaded';

/**
 * Shares Bill Card (+ Prize List Card if prizes exist) via native Share Sheet.
 */
export async function shareBillCardImage(
  payload: BillReceiptPayload
): Promise<ShareBillCardResult> {
  const hasPrizes = payload.bill.prizes.length > 0;
  const billBlob = await renderBillReceiptPngBlob(payload);
  const billFilename = buildBillImageFilename(payload.bill.name, payload.dateStr);
  const files: File[] = [new File([billBlob], billFilename, { type: 'image/png' })];

  let prizeBlob: Blob | null = null;
  if (hasPrizes) {
    prizeBlob = await renderPrizeListReceiptPngBlob(payload);
    files.push(
      new File(
        [prizeBlob],
        buildPrizeListImageFilename(payload.bill.name, payload.dateStr),
        { type: 'image/png' }
      )
    );
  }

  const nav = navigator as Navigator & {
    canShare?: (data?: ShareData) => boolean;
  };

  if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files }))) {
    try {
      await nav.share({ files });
      return 'shared';
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') return 'cancelled';
    }
  }

  let copiedToClipboard = false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': billBlob })]);
      copiedToClipboard = true;
    }
  } catch {
    copiedToClipboard = false;
  }
  triggerBlobDownload(billBlob, billFilename);
  if (prizeBlob) {
    window.setTimeout(() => {
      triggerBlobDownload(
        prizeBlob!,
        buildPrizeListImageFilename(payload.bill.name, payload.dateStr)
      );
    }, 240);
  }
  return copiedToClipboard ? 'copied_and_saved' : 'downloaded';
}
