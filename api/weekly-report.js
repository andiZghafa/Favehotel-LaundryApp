'use strict';

const {
  buildWeeklyEmailHtml,
  buildWeeklyPdfBuffer,
  buildWeeklyXlsxBuffer,
  fetchWeeklyLogsFromSupabase,
  formatWibCompactDate,
  formatWibShortDate,
  getWeeklyWindowWib,
  sendReportEmail,
  verifySecret,
} = require('./_lib/report-builder');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return res
      .status(500)
      .json({ error: 'CRON_SECRET is not configured on server' });
  }

  const rawAuth = req.headers.authorization;
  const providedAuth = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (!verifySecret(providedAuth, `Bearer ${cronSecret}`)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const now = new Date();
    const { startDate, endDate } = getWeeklyWindowWib(now);
    const logs = await fetchWeeklyLogsFromSupabase({ startDate, endDate });

    const [pdfBuffer, xlsxBuffer] = await Promise.all([
      buildWeeklyPdfBuffer({ logs, startDate, endDate, printDate: now }),
      buildWeeklyXlsxBuffer({ logs, startDate, endDate, printDate: now }),
    ]);

    const periodLabel = `${formatWibShortDate(startDate)} - ${formatWibShortDate(endDate)}`;
    const fileTag = formatWibCompactDate(endDate);
    const baseName = `WEEKLY_LAUNDRY_RECAP_${fileTag}`;

    const mailResult = await sendReportEmail({
      subject: `[favehotel Laundry] Weekly Recap (${periodLabel})`,
      html: buildWeeklyEmailHtml({ logs, startDate, endDate }),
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
      logCount: logs.length,
      messageId: mailResult.messageId,
      recipient: mailResult.to,
    });
  } catch (err) {
    console.error('weekly-report failed:', err);
    return res.status(500).json({ error: err.message || 'Internal error' });
  }
};
