'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');

const HOTEL_NAME = 'favehotel Padjajaran Bogor';
const HOTEL_ADDRESS =
  'Jl. Cidangiang No.1, RT.04/RW.05, Tegallega, Kecamatan Bogor Tengah, Kota Bogor, Jawa Barat';
const HOTEL_PHONE = '+62 251 8356100';
const DEFAULT_SUPABASE_URL = 'https://jqizcrambkwrmiwnyfte.supabase.co';
const DEFAULT_RECIPIENT = 'bogorhks@favehotels.com';

const WIB_PARTS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const WIB_LONG_MONTH_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'long',
  year: 'numeric',
});

const WIB_SHORT_MONTH_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

function getWibParts(date) {
  const parts = {};
  for (const part of WIB_PARTS_FORMATTER.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }
  return parts;
}

function formatWibDate(date) {
  const p = getWibParts(date);
  return `${p.day}-${p.month}-${p.year}`;
}

function formatWibCompactDate(date) {
  const p = getWibParts(date);
  return `${p.year}${p.month}${p.day}`;
}

function formatWibTime(date) {
  const p = getWibParts(date);
  return `${p.hour}:${p.minute}`;
}

function formatWibLongDate(date) {
  return WIB_LONG_MONTH_FORMATTER.format(date);
}

function formatWibShortDate(date) {
  return WIB_SHORT_MONTH_FORMATTER.format(date);
}

function getWeeklyWindowWib(now = new Date()) {
  const p = getWibParts(now);
  const wibMidnight = new Date(`${p.year}-${p.month}-${p.day}T00:00:00+07:00`);
  const startDate = new Date(wibMidnight.getTime() - 6 * 24 * 60 * 60 * 1000);
  const endDate = new Date(now.getTime());
  return { startDate, endDate };
}

function verifySecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const cleanProvided = provided.trim();
  const cleanExpected = expected.trim();
  if (!cleanProvided || !cleanExpected) {
    return false;
  }
  const a = Buffer.from(cleanProvided, 'utf8');
  const b = Buffer.from(cleanExpected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFileToken(value) {
  const cleaned = String(value ?? 'Staff')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned || 'Staff';
}

function coerceItemsMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const qty = Math.max(0, Math.round(Number(v) || 0));
    if (qty > 0) {
      out[k] = qty;
    }
  }
  return out;
}

function coerceNotesMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const text = String(v ?? '').trim();
    if (text) {
      out[k] = text;
    }
  }
  return out;
}

function normalizeLogRow(row) {
  const source = row && typeof row === 'object' ? row : {};
  const parsedDate = source.created_at || source.createdAt;
  const createdAt = parsedDate ? new Date(parsedDate) : new Date();
  const safeDate = Number.isNaN(createdAt.getTime()) ? new Date() : createdAt;

  const items = coerceItemsMap(source.items);
  const notes = coerceNotesMap(source.notes);
  const secondaryItems = coerceItemsMap(
    source.secondary_items ?? source.secondaryItems
  );

  let totalPieces = 0;
  for (const v of Object.values(items)) totalPieces += v;
  for (const v of Object.values(secondaryItems)) totalPieces += v;

  const rawHandler = String(
    source.handler_name ?? source.handlerName ?? ''
  ).trim();

  return {
    id: String(source.id ?? ''),
    createdAt: safeDate,
    category: String(source.category ?? 'FREN').trim().toUpperCase() || 'FREN',
    handlerName: rawHandler || 'Housekeeping Staff',
    items,
    notes,
    secondaryItems,
    totalPieces,
  };
}

function aggregateLogs(logs) {
  const map = new Map();

  for (const log of logs) {
    const isRewash = log.category.toUpperCase() === 'REWASH';

    for (const [item, count] of Object.entries(log.items || {})) {
      if (!map.has(item)) {
        map.set(item, { name: item, clean: 0, rewash: 0, total: 0 });
      }
      const entry = map.get(item);
      if (isRewash) {
        entry.rewash += count;
      } else {
        entry.clean += count;
      }
      entry.total += count;
    }

    for (const [item, count] of Object.entries(log.secondaryItems || {})) {
      if (!map.has(item)) {
        map.set(item, { name: item, clean: 0, rewash: 0, total: 0 });
      }
      const entry = map.get(item);
      entry.rewash += count;
      entry.total += count;
    }
  }

  const rows = Array.from(map.values()).sort((a, b) => {
    const diff = b.total - a.total;
    if (diff !== 0) return diff;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });

  let totalClean = 0;
  let totalRewash = 0;
  let grandTotal = 0;
  for (const row of rows) {
    totalClean += row.clean;
    totalRewash += row.rewash;
    grandTotal += row.total;
  }

  const rewashRate = grandTotal > 0 ? (totalRewash / grandTotal) * 100 : 0;
  return { rows, totalClean, totalRewash, grandTotal, rewashRate };
}

function createPdfBuffer(drawFn) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      drawFn(doc);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function drawPdfLetterhead(doc) {
  const leftX = doc.page.margins.left;
  const contentWidth =
    doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const topY = doc.y;
  const logoPath = path.resolve(process.cwd(), 'assets/new_IKON.png');

  if (fs.existsSync(logoPath)) {
    doc.image(logoPath, leftX, topY, { height: 42 });
  } else {
    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor('#A3004C')
      .text('favehotel', leftX, topY);
    doc
      .font('Helvetica')
      .fontSize(9)
      .text('Padjajaran - Bogor', leftX, topY + 22);
  }

  const addrX = leftX + contentWidth * 0.52;
  const addrW = contentWidth * 0.48;
  doc
    .fillColor('#000000')
    .font('Helvetica-Bold')
    .fontSize(11)
    .text(HOTEL_NAME, addrX, topY, { width: addrW, align: 'left' });
  const nameBottom = doc.y;
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .text(HOTEL_ADDRESS, addrX, nameBottom + 1, { width: addrW, align: 'left' });
  const addrBottom = doc.y;
  doc.text(HOTEL_PHONE, addrX, addrBottom + 1, { width: addrW, align: 'left' });

  doc.y = Math.max(topY + 48, doc.y + 8);
  doc.x = leftX;
  doc.fillColor('#000000');
}

function drawMetaColumns(doc, leftPairs, rightPairs) {
  const leftX = doc.page.margins.left;
  const contentWidth =
    doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const startY = doc.y;

  const drawSide = (pairs, x, labelW, valueW) => {
    let y = startY;
    doc.font('Helvetica').fontSize(9.5).fillColor('#000000');
    for (const [label, value] of pairs) {
      doc.text(label, x, y, { width: labelW });
      doc.text(':', x + labelW, y, { width: 10, align: 'center' });
      doc.text(String(value), x + labelW + 12, y, { width: valueW });
      y += 14;
    }
    return y;
  };

  const leftBottom = drawSide(leftPairs, leftX, 88, contentWidth * 0.5 - 104);
  const rightBottom = drawSide(
    rightPairs,
    leftX + contentWidth * 0.52,
    78,
    contentWidth * 0.48 - 94
  );
  doc.y = Math.max(leftBottom, rightBottom) + 8;
  doc.x = leftX;
}

function drawPdfTable(doc, columns, rows, totalRow) {
  const leftX = doc.page.margins.left;
  const bottomLimit = doc.page.height - doc.page.margins.bottom;

  const drawHeaderRow = (y) => {
    const headerHeight = 22;
    let x = leftX;
    doc.font('Helvetica-Bold').fontSize(9);
    for (const col of columns) {
      doc
        .rect(x, y, col.width, headerHeight)
        .lineWidth(0.75)
        .fillAndStroke('#F8F8F8', '#000000');
      doc.fillColor('#000000').text(col.label, x + 5, y + 6, {
        width: col.width - 10,
        align: col.align || 'left',
        lineBreak: false,
      });
      x += col.width;
    }
    return y + headerHeight;
  };

  const measureRowHeight = (cells, isBold = false) => {
    doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
    let maxH = 10;
    for (let i = 0; i < columns.length; i++) {
      const h = doc.heightOfString(String(cells[i] ?? ''), {
        width: columns[i].width - 10,
      });
      if (h > maxH) maxH = h;
    }
    return Math.max(20, maxH + 10);
  };

  let y = drawHeaderRow(doc.y);

  for (const row of rows) {
    const rowH = measureRowHeight(row);
    if (y + rowH > bottomLimit) {
      doc.addPage();
      y = drawHeaderRow(doc.page.margins.top);
    }

    let x = leftX;
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i];
      doc
        .rect(x, y, col.width, rowH)
        .lineWidth(0.75)
        .strokeColor('#000000')
        .stroke();
      doc
        .font(col.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9)
        .fillColor('#000000')
        .text(String(row[i] ?? ''), x + 5, y + 5, {
          width: col.width - 10,
          align: col.align || 'left',
        });
      x += col.width;
    }
    y += rowH;
  }

  if (totalRow) {
    const mergeCount = totalRow.mergeFirstColumns || 2;
    const totalH = 22;
    if (y + totalH > bottomLimit) {
      doc.addPage();
      y = drawHeaderRow(doc.page.margins.top);
    }

    let mergedWidth = 0;
    for (let i = 0; i < mergeCount; i++) {
      mergedWidth += columns[i].width;
    }

    let x = leftX;
    doc
      .rect(x, y, mergedWidth, totalH)
      .lineWidth(0.75)
      .strokeColor('#000000')
      .stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#000000')
      .text(totalRow.label || 'TOTAL', x + 5, y + 6, {
        width: mergedWidth - 10,
        align: 'right',
      });
    x += mergedWidth;

    for (let i = mergeCount; i < columns.length; i++) {
      const col = columns[i];
      const val = totalRow.values[i - mergeCount] ?? '';
      doc
        .rect(x, y, col.width, totalH)
        .lineWidth(0.75)
        .strokeColor('#000000')
        .stroke();
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .fillColor('#000000')
        .text(String(val), x + 5, y + 6, {
          width: col.width - 10,
          align: col.align || 'right',
        });
      x += col.width;
    }
    y += totalH;
  }

  doc.y = y + 10;
  doc.x = leftX;
}

async function buildSubmitPdfBuffer(rawLog) {
  const log = normalizeLogRow(rawLog);
  return createPdfBuffer((doc) => {
    const leftX = doc.page.margins.left;
    const contentWidth =
      doc.page.width - doc.page.margins.left - doc.page.margins.right;

    drawPdfLetterhead(doc);

    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .text('LAUNDRY HANDOVER REPORT', leftX, doc.y, {
        width: contentWidth,
        align: 'center',
      });
    doc.y += 10;

    drawMetaColumns(
      doc,
      [
        ['Category', log.category],
        ['Handler', log.handlerName],
        ['Total Pieces', `${log.totalPieces.toLocaleString('en-US')} pcs`],
      ],
      [
        ['Date', formatWibLongDate(log.createdAt)],
        ['Time (WIB)', formatWibTime(log.createdAt)],
        ['Department', 'Housekeeping'],
      ]
    );

    const buildRows = (itemsMap, notesMap, fallbackNote) =>
      Object.entries(itemsMap)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([item, qty], idx) => [
          idx + 1,
          item,
          qty.toLocaleString('en-US'),
          notesMap[item] || fallbackNote,
        ]);

    const sumMap = (itemsMap) =>
      Object.values(itemsMap).reduce((sum, n) => sum + n, 0);

    const columns = [
      { label: 'No', width: 32, align: 'center' },
      { label: 'Linen Item', width: 220, align: 'left' },
      { label: 'Qty (Pcs)', width: 78, align: 'right', bold: true },
      { label: 'Notes', width: contentWidth - 330, align: 'left' },
    ];

    if (log.category === 'REWASH') {
      const frenRows = buildRows(log.items, log.notes, 'Stained/Rewash');
      if (frenRows.length > 0) {
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .text('FREN REWASH LOG', leftX, doc.y);
        doc.y += 4;
        drawPdfTable(doc, columns, frenRows, {
          mergeFirstColumns: 2,
          label: 'TOTAL',
          values: [sumMap(log.items).toLocaleString('en-US'), ''],
        });
      }

      const fastRows = buildRows(log.secondaryItems, log.notes, 'Stained/Rewash');
      if (fastRows.length > 0) {
        if (doc.y + 60 > doc.page.height - doc.page.margins.bottom) {
          doc.addPage();
        }
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .text('FAST REWASH LOG', leftX, doc.y);
        doc.y += 4;
        drawPdfTable(doc, columns, fastRows, {
          mergeFirstColumns: 2,
          label: 'TOTAL',
          values: [sumMap(log.secondaryItems).toLocaleString('en-US'), ''],
        });
      }
    } else {
      const rows = buildRows(log.items, log.notes, '-');
      drawPdfTable(doc, columns, rows, {
        mergeFirstColumns: 2,
        label: 'TOTAL',
        values: [sumMap(log.items).toLocaleString('en-US'), ''],
      });
    }
  });
}

async function buildWeeklyPdfBuffer({
  logs,
  startDate,
  endDate,
  printDate = new Date(),
}) {
  const normalized = logs.map(normalizeLogRow);
  const { rows, totalClean, totalRewash, grandTotal, rewashRate } =
    aggregateLogs(normalized);

  return createPdfBuffer((doc) => {
    const leftX = doc.page.margins.left;
    const contentWidth =
      doc.page.width - doc.page.margins.left - doc.page.margins.right;

    drawPdfLetterhead(doc);

    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .text('WEEKLY LAUNDRY RECAP', leftX, doc.y, {
        width: contentWidth,
        align: 'center',
      });
    doc.y += 10;

    const docNo = `WLR-${formatWibCompactDate(endDate)}`;
    const periodStr = `${formatWibShortDate(startDate)} - ${formatWibShortDate(endDate)}`;

    drawMetaColumns(
      doc,
      [
        ['Document No', docNo],
        ['Department', 'Housekeeping'],
        ['Total Sessions', `${normalized.length} Handover(s)`],
      ],
      [
        ['Period', periodStr],
        ['Print Date', formatWibLongDate(printDate)],
        ['Rewash Rate', `${rewashRate.toFixed(1)}%`],
      ]
    );

    const columns = [
      { label: 'No', width: 32, align: 'center' },
      {
        label: 'Description / Linen Item',
        width: contentWidth - 260,
        align: 'left',
      },
      { label: 'Clean (Pcs)', width: 76, align: 'right' },
      { label: 'Rewash (Pcs)', width: 76, align: 'right' },
      { label: 'Total (Pcs)', width: 76, align: 'right', bold: true },
    ];

    const tableRows =
      rows.length > 0
        ? rows.map((r, idx) => [
            idx + 1,
            r.name,
            r.clean.toLocaleString('en-US'),
            r.rewash.toLocaleString('en-US'),
            r.total.toLocaleString('en-US'),
          ])
        : [['-', 'No linen logs recorded for this week.', '0', '0', '0']];

    drawPdfTable(doc, columns, tableRows, {
      mergeFirstColumns: 2,
      label: 'TOTAL',
      values: [
        totalClean.toLocaleString('en-US'),
        totalRewash.toLocaleString('en-US'),
        grandTotal.toLocaleString('en-US'),
      ],
    });
  });
}

function populateSubmitSheet(sheet, title, log, itemsMap, fallbackNote, totalLabel) {
  const dateStr = formatWibDate(log.createdAt);
  const timeStr = formatWibTime(log.createdAt);

  sheet.mergeCells('A1:F1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `${title} - ${dateStr} (${timeStr} WIB)`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF900C46' },
  };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  const headers = [
    'Item Name',
    'Quantity',
    'Notes',
    'Handler',
    'Date',
    'Time (WIB)',
  ];
  const headerRow = sheet.getRow(3);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FF900C46' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFDF2F8' },
    };
  });

  let rowIdx = 4;
  let totalQty = 0;
  for (const [item, qty] of Object.entries(itemsMap)) {
    const row = sheet.getRow(rowIdx);
    row.getCell(1).value = item;
    row.getCell(2).value = qty;
    row.getCell(3).value = log.notes[item] || fallbackNote;
    row.getCell(4).value = log.handlerName;
    row.getCell(5).value = dateStr;
    row.getCell(6).value = timeStr;
    totalQty += qty;
    rowIdx++;
  }

  const totalRow = sheet.getRow(rowIdx);
  totalRow.getCell(1).value = totalLabel;
  totalRow.getCell(1).font = { bold: true };
  totalRow.getCell(2).value = totalQty;
  totalRow.getCell(2).font = { bold: true };

  sheet.columns = [
    { width: 28 },
    { width: 14 },
    { width: 30 },
    { width: 22 },
    { width: 14 },
    { width: 14 },
  ];
}

async function buildSubmitXlsxBuffer(rawLog) {
  const log = normalizeLogRow(rawLog);
  const workbook = new ExcelJS.Workbook();

  if (log.category === 'REWASH') {
    const frenSheet = workbook.addWorksheet('FREN REWASH');
    populateSubmitSheet(
      frenSheet,
      'FREN REWASH LOG',
      log,
      log.items,
      'Stained/Rewash',
      'TOTAL REWASH PIECES'
    );

    const fastSheet = workbook.addWorksheet('FAST REWASH');
    populateSubmitSheet(
      fastSheet,
      'FAST REWASH LOG',
      log,
      log.secondaryItems,
      'Stained/Rewash',
      'TOTAL REWASH PIECES'
    );
  } else {
    const sheet = workbook.addWorksheet(log.category);
    populateSubmitSheet(
      sheet,
      `${log.category} LOGBOOK`,
      log,
      log.items,
      '-',
      'TOTAL PIECES'
    );
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function buildWeeklyXlsxBuffer({
  logs,
  startDate,
  endDate,
  printDate = new Date(),
}) {
  const normalized = logs.map(normalizeLogRow);
  const { rows, totalClean, totalRewash, grandTotal, rewashRate } =
    aggregateLogs(normalized);

  const periodStr = `${formatWibShortDate(startDate)} - ${formatWibShortDate(endDate)}`;
  const generatedTime = `${formatWibDate(printDate)} ${formatWibTime(printDate)} WIB`;

  const workbook = new ExcelJS.Workbook();

  // Sheet 1: REKAP MINGGUAN
  const summarySheet = workbook.addWorksheet('REKAP MINGGUAN');

  summarySheet.mergeCells('A1:E1');
  const bannerCell = summarySheet.getCell('A1');
  bannerCell.value = 'FAVEHOTEL PADJAJARAN - BOGOR';
  bannerCell.font = { bold: true, size: 15, color: { argb: 'FFFFFFFF' } };
  bannerCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF900C46' },
  };
  summarySheet.getRow(1).height = 28;

  summarySheet.mergeCells('A2:E2');
  const subCell = summarySheet.getCell('A2');
  subCell.value = `HOUSEKEEPING LAUNDRY LOGBOOK — REKAP MINGGUAN (${periodStr})`;
  subCell.font = { bold: true, size: 12, color: { argb: 'FF900C46' } };
  subCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFDF2F8' },
  };
  summarySheet.getRow(2).height = 22;

  summarySheet.mergeCells('A3:E3');
  const metaCell = summarySheet.getCell('A3');
  metaCell.value = `Lokasi: Jl. Cidangiang No.1, Bogor • Dicetak pada: ${generatedTime} • Total Sesi: ${normalized.length}`;
  metaCell.font = { size: 9.5, color: { argb: 'FF64748B' } };

  const summaryHeaders = [
    'Item / Linen Name',
    'Linen Bersih (Pcs)',
    'Rewash / Noda (Pcs)',
    'Total Handover (Pcs)',
    'Kontribusi (%)',
  ];
  const headerRow = summarySheet.getRow(5);
  summaryHeaders.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF900C46' },
    };
  });

  let rowIdx = 6;
  for (const r of rows) {
    const pct =
      grandTotal > 0 ? `${((r.total / grandTotal) * 100).toFixed(1)}%` : '0.0%';
    const row = summarySheet.getRow(rowIdx);
    row.getCell(1).value = r.name;
    row.getCell(2).value = r.clean;
    row.getCell(3).value = r.rewash;
    row.getCell(4).value = r.total;
    row.getCell(5).value = pct;

    if (rowIdx % 2 === 1) {
      for (let c = 1; c <= 5; c++) {
        row.getCell(c).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
    }
    rowIdx++;
  }

  const grandRow = summarySheet.getRow(rowIdx);
  grandRow.getCell(1).value = 'GRAND TOTAL';
  grandRow.getCell(2).value = totalClean;
  grandRow.getCell(3).value = totalRewash;
  grandRow.getCell(4).value = grandTotal;
  grandRow.getCell(5).value = '100.0%';
  for (let c = 1; c <= 5; c++) {
    const cell = grandRow.getCell(c);
    cell.font = {
      bold: true,
      color: c === 1 ? { argb: 'FF900C46' } : undefined,
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFDF2F8' },
    };
  }

  rowIdx += 2;
  const kpiHeader = summarySheet.getRow(rowIdx);
  kpiHeader.getCell(1).value = 'RINGKASAN EKSEKUTIF:';
  kpiHeader.getCell(1).font = { bold: true, color: { argb: 'FF900C46' } };
  rowIdx++;

  const kpis = [
    ['Total Sesi Input Staf', normalized.length],
    ['Total Linen Bersih (Fren + Fast)', totalClean],
    ['Total Linen Rewash / Noda', totalRewash],
    ['Persentase Tingkat Rewash', `${rewashRate.toFixed(2)}%`],
  ];
  for (const [label, val] of kpis) {
    const row = summarySheet.getRow(rowIdx);
    row.getCell(1).value = label;
    row.getCell(2).value = val;
    row.getCell(2).font = { bold: true };
    rowIdx++;
  }

  summarySheet.columns = [
    { width: 32 },
    { width: 20 },
    { width: 20 },
    { width: 22 },
    { width: 16 },
  ];

  // Sheet 2: DETAIL LOG HARIAN
  const detailSheet = workbook.addWorksheet('DETAIL LOG HARIAN');
  detailSheet.mergeCells('A1:H1');
  const detailTitle = detailSheet.getCell('A1');
  detailTitle.value = `DETAIL LOG HARIAN — ${periodStr}`;
  detailTitle.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  detailTitle.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF900C46' },
  };
  detailSheet.getRow(1).height = 26;

  const detailHeaders = [
    'Tanggal (WIB)',
    'Jam (WIB)',
    'Kategori',
    'Petugas',
    'Rincian Linen',
    'Item Sekunder / Rewash',
    'Catatan',
    'Total Pcs',
  ];
  const detailHeaderRow = detailSheet.getRow(3);
  detailHeaders.forEach((h, idx) => {
    const cell = detailHeaderRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
  });

  let detailRowIdx = 4;
  for (const log of normalized) {
    const itemsText = Object.entries(log.items)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    const secText = Object.entries(log.secondaryItems)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    const notesText = Object.entries(log.notes)
      .map(([k, v]) => `${k} (${v})`)
      .join(', ');

    const row = detailSheet.getRow(detailRowIdx);
    row.getCell(1).value = formatWibDate(log.createdAt);
    row.getCell(2).value = formatWibTime(log.createdAt);
    row.getCell(3).value = log.category;
    row.getCell(4).value = log.handlerName;
    row.getCell(5).value = itemsText || '-';
    row.getCell(6).value = secText || '-';
    row.getCell(7).value = notesText || '-';
    row.getCell(8).value = log.totalPieces;
    detailRowIdx++;
  }

  detailSheet.columns = [
    { width: 16 },
    { width: 12 },
    { width: 12 },
    { width: 22 },
    { width: 38 },
    { width: 28 },
    { width: 28 },
    { width: 12 },
  ];

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function buildSubmitEmailHtml(rawLog) {
  const log = normalizeLogRow(rawLog);
  const dateStr = formatWibLongDate(log.createdAt);
  const timeStr = formatWibTime(log.createdAt);

  const buildRowsHtml = (itemsMap, sectionLabel) =>
    Object.entries(itemsMap)
      .map(
        ([item, qty]) => `
        <tr>
          <td style="padding:6px 10px;border:1px solid #e2e8f0;">${escapeHtml(sectionLabel ? `${sectionLabel} - ${item}` : item)}</td>
          <td style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;font-weight:600;">${qty}</td>
          <td style="padding:6px 10px;border:1px solid #e2e8f0;">${escapeHtml(log.notes[item] || '-')}</td>
        </tr>`
      )
      .join('');

  const itemRowsHtml =
    log.category === 'REWASH'
      ? buildRowsHtml(log.items, 'FREN') +
        buildRowsHtml(log.secondaryItems, 'FAST')
      : buildRowsHtml(log.items, '');

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:640px;">
    <h2 style="color:#a3004c;margin:0 0 6px;">favehotel Padjajaran Bogor — Laundry Handover Report</h2>
    <p style="margin:0 0 14px;color:#475569;font-size:13px;">
      Submitted by <strong>${escapeHtml(log.handlerName)}</strong> • Category: <strong>${escapeHtml(log.category)}</strong> • ${escapeHtml(dateStr)} ${escapeHtml(timeStr)} WIB
    </p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="background:#fdf2f8;color:#900c46;">
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:left;">Linen Item</th>
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">Qty</th>
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:left;">Notes</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
        <tr style="background:#f8fafc;font-weight:700;">
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">TOTAL PIECES</td>
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;color:#a3004c;">${log.totalPieces}</td>
          <td style="padding:8px 10px;border:1px solid #e2e8f0;"></td>
        </tr>
      </tbody>
    </table>
    <p style="margin:14px 0 0;font-size:12px;color:#64748b;">
      Attached: Printable PDF form &amp; Excel (.xlsx) spreadsheet.
    </p>
  </div>`;
}

function buildWeeklyEmailHtml({ logs, startDate, endDate }) {
  const normalized = logs.map(normalizeLogRow);
  const { rows, totalClean, totalRewash, grandTotal, rewashRate } =
    aggregateLogs(normalized);
  const periodStr = `${formatWibShortDate(startDate)} - ${formatWibShortDate(endDate)}`;

  const rowsHtml =
    rows.length > 0
      ? rows
          .map(
            (r) => `
          <tr>
            <td style="padding:6px 10px;border:1px solid #e2e8f0;">${escapeHtml(r.name)}</td>
            <td style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;">${r.clean}</td>
            <td style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;">${r.rewash}</td>
            <td style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;font-weight:600;">${r.total}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="4" style="padding:12px;border:1px solid #e2e8f0;text-align:center;color:#64748b;">No laundry logs recorded for this week.</td></tr>`;

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:680px;">
    <h2 style="color:#a3004c;margin:0 0 6px;">favehotel Padjajaran Bogor — Weekly Laundry Recap</h2>
    <p style="margin:0 0 14px;color:#475569;font-size:13px;">
      Period: <strong>${escapeHtml(periodStr)}</strong> • Sessions: <strong>${normalized.length}</strong> • Rewash Rate: <strong>${rewashRate.toFixed(1)}%</strong>
    </p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <thead>
        <tr style="background:#fdf2f8;color:#900c46;">
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:left;">Linen Item</th>
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">Clean</th>
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">Rewash</th>
          <th style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">Total</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr style="background:#f8fafc;font-weight:700;">
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">TOTAL</td>
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">${totalClean}</td>
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;">${totalRewash}</td>
          <td style="padding:8px 10px;border:1px solid #e2e8f0;text-align:right;color:#a3004c;">${grandTotal}</td>
        </tr>
      </tbody>
    </table>
    <p style="margin:14px 0 0;font-size:12px;color:#64748b;">
      Attached: Printable Weekly Recap PDF &amp; 2-sheet Excel (.xlsx) workbook.
    </p>
  </div>`;
}

async function fetchWeeklyLogsFromSupabase({ startDate, endDate }) {
  const supabaseUrl = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(
    /\/+$/,
    ''
  );
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('Missing SUPABASE_SECRET_KEY environment variable');
  }

  const endpoint =
    `${supabaseUrl}/rest/v1/laundry_logs` +
    `?created_at=gte.${encodeURIComponent(startDate.toISOString())}` +
    `&created_at=lte.${encodeURIComponent(endDate.toISOString())}` +
    `&order=created_at.desc`;

  const headers = {
    apikey: secretKey,
    'Content-Type': 'application/json',
  };
  // Opaque sb_secret_* keys must only go in apikey; legacy JWT keys also use Bearer.
  if (secretKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${secretKey}`;
  }

  const res = await fetch(endpoint, { method: 'GET', headers });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Supabase query failed (${res.status}): ${body}`);
  }
  const rows = await res.json();
  return Array.isArray(rows) ? rows.map(normalizeLogRow) : [];
}

async function verifyHotelPinWithSupabase(pin) {
  if (typeof pin !== 'string' || !pin.trim()) {
    return false;
  }

  const supabaseUrl = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(
    /\/+$/,
    ''
  );
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('Missing SUPABASE_SECRET_KEY environment variable');
  }

  const headers = {
    apikey: secretKey,
    'Content-Type': 'application/json',
  };
  if (secretKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${secretKey}`;
  }

  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/get_hotel_logs?limit=1`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      pin: pin.trim(),
      target_month: null,
      target_year: null,
    }),
  });

  return res.ok;
}

async function sendReportEmail({ subject, html, attachments }) {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) {
    throw new Error('Missing SMTP_USER or SMTP_PASS environment variables');
  }

  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const from =
    process.env.SMTP_FROM || `favehotel Laundry Logbook <${user}>`;
  const to = process.env.REPORT_RECIPIENT || DEFAULT_RECIPIENT;

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  const info = await transporter.sendMail({
    from,
    to,
    subject,
    html,
    attachments,
  });
  return { messageId: info.messageId, to };
}

module.exports = {
  aggregateLogs,
  buildSubmitEmailHtml,
  buildSubmitPdfBuffer,
  buildSubmitXlsxBuffer,
  buildWeeklyEmailHtml,
  buildWeeklyPdfBuffer,
  buildWeeklyXlsxBuffer,
  escapeHtml,
  fetchWeeklyLogsFromSupabase,
  formatWibCompactDate,
  formatWibDate,
  formatWibLongDate,
  formatWibShortDate,
  formatWibTime,
  getWeeklyWindowWib,
  normalizeLogRow,
  sanitizeFileToken,
  sendReportEmail,
  verifyHotelPinWithSupabase,
  verifySecret,
};
