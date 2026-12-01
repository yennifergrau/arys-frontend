export interface ShareableReceiptRow {
  label: string;
  value: string;
}

export interface ShareableReceiptPayload {
  title: string;
  statusText: string;
  isSuccess?: boolean;
  amountFormatted: string;
  rows: ShareableReceiptRow[];
  fileNamePrefix?: string;
}

export type ShareReceiptOutcome = 'shared' | 'copied' | 'downloaded' | 'cancelled';

function buildPlainTextReceipt(payload: ShareableReceiptPayload): string {
  const lines = [
    `ARYS — ${payload.title}`,
    `${payload.statusText}: ${payload.amountFormatted}`,
    '--------------------------------',
    ...payload.rows
      .filter((r) => r.value && r.value.trim() && r.value.trim() !== '--' && r.value.trim() !== '—')
      .map((r) => `${r.label}: ${r.value}`),
  ];
  return lines.join('\n');
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

async function renderReceiptPngBlob(payload: ShareableReceiptPayload): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;

  const validRows = payload.rows.filter((r) => r.value && r.value.trim() !== '');
  const width = 760;
  const rowHeight = 62;
  const cardTop = 44;
  const cardPaddingX = 48;
  const headerBlockHeight = 320;
  const footerHeight = 76;
  const cardHeight = headerBlockHeight + validRows.length * rowHeight + footerHeight;
  const height = cardTop * 2 + cardHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Fondo exterior suave
  ctx.fillStyle = '#f6f6f8';
  ctx.fillRect(0, 0, width, height);

  const cardX = 36;
  const cardW = width - cardX * 2;

  // Sombra y tarjeta blanca con borde cálido ARYS
  ctx.save();
  ctx.shadowColor = 'rgba(19, 25, 33, 0.10)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  drawRoundedRect(ctx, cardX, cardTop, cardW, cardHeight, 32);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cardX, cardTop, cardW, cardHeight, 32);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 176, 0, 0.42)';
  ctx.stroke();

  // Franja superior corporativa Club ARYS (Navy #131921 + Dorado #ffb000)
  ctx.save();
  drawRoundedRect(ctx, cardX, cardTop, cardW, cardHeight, 32);
  ctx.clip();
  const navyGrad = ctx.createLinearGradient(cardX, cardTop, cardX + cardW, cardTop + 128);
  navyGrad.addColorStop(0, '#1d2633');
  navyGrad.addColorStop(1, '#131921');
  ctx.fillStyle = navyGrad;
  ctx.fillRect(cardX, cardTop, cardW, 126);

  ctx.fillStyle = '#ffb000';
  ctx.fillRect(cardX, cardTop + 126, cardW, 6);
  ctx.restore();

  const centerX = width / 2;
  let cursorY = cardTop + 62;

  // Marca Club ARYS
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffb000';
  ctx.font = '800 34px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Club ARYS', centerX, cursorY);

  cursorY += 34;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.font = '600 22px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(payload.title, centerX, cursorY);

  // Círculo de estado (Check verde)
  cursorY += 62;
  const isOk = payload.isSuccess !== false;
  ctx.beginPath();
  ctx.arc(centerX, cursorY, 38, 0, Math.PI * 2);
  ctx.fillStyle = isOk ? 'rgba(22, 163, 74, 0.12)' : 'rgba(243, 106, 33, 0.12)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = isOk ? '#16a34a' : '#f36a21';
  ctx.stroke();

  // Trazo del check
  ctx.beginPath();
  ctx.moveTo(centerX - 16, cursorY + 1);
  ctx.lineTo(centerX - 4, cursorY + 13);
  ctx.lineTo(centerX + 18, cursorY - 11);
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = isOk ? '#16a34a' : '#f36a21';
  ctx.stroke();

  cursorY += 68;
  ctx.fillStyle = isOk ? '#15803d' : '#c24a0f';
  ctx.font = '700 24px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(payload.statusText, centerX, cursorY);

  cursorY += 54;
  ctx.fillStyle = '#131921';
  ctx.font = '800 46px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(payload.amountFormatted, centerX, cursorY);

  // Línea separadora
  cursorY += 36;
  ctx.beginPath();
  ctx.moveTo(cardX + cardPaddingX, cursorY);
  ctx.lineTo(cardX + cardW - cardPaddingX, cursorY);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#ececf1';
  ctx.stroke();

  // Filas de datos
  const leftX = cardX + cardPaddingX;
  const rightX = cardX + cardW - cardPaddingX;

  for (let i = 0; i < validRows.length; i++) {
    const row = validRows[i];
    const rowY = cursorY + 40 + i * rowHeight;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#6b7280';
    ctx.font = '600 22px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(row.label, leftX, rowY);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#1f2937';
    ctx.font = '700 22px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const maxValWidth = cardW - cardPaddingX * 2 - 210;
    let valText = row.value;
    while (valText.length > 6 && ctx.measureText(valText).width > maxValWidth) {
      valText = `${valText.slice(0, -2)}…`;
    }
    ctx.fillText(valText, rightX, rowY);

    if (i < validRows.length - 1) {
      const sepY = rowY + 20;
      ctx.beginPath();
      ctx.moveTo(leftX, sepY);
      ctx.lineTo(rightX, sepY);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#f3f4f6';
      ctx.stroke();
    }
  }

  // Pie sutil
  ctx.textAlign = 'center';
  ctx.fillStyle = '#9ca3af';
  ctx.font = '600 18px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Comprobante digital Club ARYS', centerX, cardTop + cardHeight - 28);

  return new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png', 0.95);
    } catch {
      resolve(null);
    }
  });
}

export async function sharePaymentReceipt(
  payload: ShareableReceiptPayload
): Promise<ShareReceiptOutcome> {
  const plainText = buildPlainTextReceipt(payload);
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;

  try {
    const blob = await renderReceiptPngBlob(payload);
    const stamp = new Date().toISOString().slice(0, 10);
    const prefix = payload.fileNamePrefix || 'recibo-arys';
    const fileName = `${prefix}-${stamp}.png`;

    if (blob && typeof File !== 'undefined' && typeof nav?.share === 'function') {
      const file = new File([blob], fileName, { type: 'image/png' });
      const shareWithFile = {
        title: `ARYS - ${payload.title}`,
        text: plainText,
        files: [file],
      };
      if (typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
        await nav.share(shareWithFile);
        return 'shared';
      }
    }

    if (typeof nav?.share === 'function') {
      await nav.share({
        title: `ARYS - ${payload.title}`,
        text: plainText,
      });
      return 'shared';
    }

    if (blob && typeof document !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      return 'downloaded';
    }
  } catch (err: any) {
    const name = String(err?.name ?? '');
    if (name === 'AbortError') {
      return 'cancelled';
    }
  }

  if (nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(plainText);
      return 'copied';
    } catch {
      // noop
    }
  }

  return 'cancelled';
}
