'use strict';

const {
  buildSubmitEmailHtml,
  buildSubmitPdfBuffer,
  buildSubmitXlsxBuffer,
  formatWibDate,
  normalizeLogRow,
  sanitizeFileToken,
  sendReportEmail,
  verifySecret,
} = require('./_lib/report-builder');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const expectedSecret = process.env.WEBHOOK_SECRET;
  if (!expectedSecret) {
    return res
      .status(500)
      .json({ error: 'WEBHOOK_SECRET is not configured on server' });
  }

  const rawHeader = req.headers['x-webhook-secret'];
  const providedSecret = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!verifySecret(providedSecret, expectedSecret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
  }

  const record = body && typeof body === 'object' ? (body.record ?? body) : null;
  if (!record || typeof record !== 'object') {
    return res.status(400).json({ error: 'Missing log record payload' });
  }

  const log = normalizeLogRow(record);
  if (
    Object.keys(log.items).length === 0 &&
    Object.keys(log.secondaryItems).length === 0
  ) {
    return res.status(200).json({
      ok: true,
      skipped: true,
      reason: 'No items in log',
    });
  }

  try {
    const [pdfBuffer, xlsxBuffer] = await Promise.all([
      buildSubmitPdfBuffer(log),
      buildSubmitXlsxBuffer(log),
    ]);

    const dateStr = formatWibDate(log.createdAt);
    const handlerToken = sanitizeFileToken(log.handlerName);
    const baseName = `${log.category}_${handlerToken}_${dateStr}`;

    const mailResult = await sendReportEmail({
      subject: `[favehotel Laundry] ${log.category} Handover - ${log.handlerName} (${dateStr})`,
      html: buildSubmitEmailHtml(log),
      attachments: [
        {
          filename: `${baseName}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf',
        },
        {
          filename: `${baseName}.xlsx`,
          content: xlsxBuffer,
          contentType:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      ],
    });

    return res.status(200).json({
      ok: true,
      messageId: mailResult.messageId,
      recipient: mailResult.to,
    });
  } catch (err) {
    console.error('submit-report failed:', err);
    return res.status(500).json({ error: err.message || 'Internal error' });
  }
};
