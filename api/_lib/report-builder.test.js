'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');

const {
  aggregateLogs,
  buildSubmitEmailHtml,
  buildSubmitPdfBuffer,
  buildSubmitXlsxBuffer,
  buildWeeklyEmailHtml,
  buildWeeklyPdfBuffer,
  buildWeeklyXlsxBuffer,
  escapeHtml,
  getWeeklyWindowWib,
  normalizeLogRow,
  verifyHotelPinWithSupabase,
  verifySecret,
} = require('./report-builder');

const submitHandler = require('../submit-report');
const weeklyHandler = require('../weekly-report');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      res.headers[name] = value;
    },
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

test('verifySecret and escapeHtml protect comparisons and markup', () => {
  assert.equal(verifySecret('abc123', 'abc123'), true);
  assert.equal(verifySecret(' abc123 \r\n', 'abc123 '), true);
  assert.equal(verifySecret('abc123', 'abc124'), false);
  assert.equal(verifySecret('abc', 'abcd'), false);
  assert.equal(verifySecret('   ', '   '), false);
  assert.equal(verifySecret('', ''), false);
  assert.equal(verifySecret(undefined, 'abc'), false);

  assert.equal(
    escapeHtml('<script>alert("x&\'y")</script>'),
    '&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;'
  );
});

test('getWeeklyWindowWib spans Monday 00:00 WIB to Sunday 21:00 WIB', () => {
  // Sunday 2026-12-06 21:00:00 WIB == 14:00:00 UTC
  const sunday21Wib = new Date('2026-12-06T14:00:00.000Z');
  const { startDate, endDate } = getWeeklyWindowWib(sunday21Wib);
  assert.equal(startDate.toISOString(), '2026-11-29T17:00:00.000Z'); // Mon 00:00 WIB
  assert.equal(endDate.toISOString(), '2026-12-06T14:00:00.000Z');
});

test('aggregateLogs separates clean, rewash, secondaryItems and sorts descending', () => {
  const logs = [
    normalizeLogRow({
      id: '1',
      created_at: '2026-12-04T02:00:00.000Z',
      category: 'FREN',
      handler_name: 'Pak Ilham',
      items: { Pillowcase: 30, Bathtowel: 5 },
      secondary_items: { Bathtowel: 2 },
    }),
    normalizeLogRow({
      id: '2',
      created_at: '2026-12-05T07:30:00.000Z',
      category: 'REWASH',
      handler_name: 'Siti',
      items: { Pillowcase: 4, 'Duvet Double': 40 },
    }),
  ];

  const { rows, totalClean, totalRewash, grandTotal, rewashRate } =
    aggregateLogs(logs);

  assert.deepEqual(
    rows.map((r) => r.name),
    ['Duvet Double', 'Pillowcase', 'Bathtowel']
  );
  assert.equal(totalClean, 35);
  assert.equal(totalRewash, 46);
  assert.equal(grandTotal, 81);
  assert.ok(Math.abs(rewashRate - (46 / 81) * 100) < 0.001);
});

test('PDF builders produce valid non-empty PDF documents for FREN, REWASH, and Weekly', async () => {
  const frenPdf = await buildSubmitPdfBuffer({
    created_at: '2026-12-08T01:55:00.000Z',
    category: 'FREN',
    handler_name: 'Pak Ilham',
    items: { 'Duvet Double': 12, Pillowcase: 24 },
    notes: { Pillowcase: 'Room 301-310' },
  });
  assert.equal(frenPdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(frenPdf.length > 1000);

  const rewashPdf = await buildSubmitPdfBuffer({
    created_at: '2026-12-08T02:30:00.000Z',
    category: 'REWASH',
    handler_name: 'Siti',
    items: { 'Sheet Double': 3 },
    secondary_items: { 'Bath Mat': 2 },
    notes: { 'Sheet Double': 'Coffee stain' },
  });
  assert.equal(rewashPdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(rewashPdf.length > 1000);

  const weeklyPdf = await buildWeeklyPdfBuffer({
    logs: [
      {
        created_at: '2026-12-05T03:00:00.000Z',
        category: 'FAST',
        handler_name: 'Andi',
        items: { 'Bath Mat': 10, Mukena: 4 },
      },
    ],
    startDate: new Date('2026-11-29T17:00:00.000Z'),
    endDate: new Date('2026-12-06T14:00:00.000Z'),
    printDate: new Date('2026-12-06T14:00:00.000Z'),
  });
  assert.equal(weeklyPdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(weeklyPdf.length > 1000);
});

test('XLSX builders round-trip cleanly with exact sheets and totals', async () => {
  const frenXlsx = await buildSubmitXlsxBuffer({
    created_at: '2026-12-08T01:55:00.000Z',
    category: 'FREN',
    handler_name: 'Pak Ilham',
    items: { 'Duvet Double': 12, Pillowcase: 24 },
    notes: {},
  });
  const wbFren = new ExcelJS.Workbook();
  await wbFren.xlsx.load(frenXlsx);
  assert.equal(wbFren.worksheets.length, 1);
  assert.equal(wbFren.worksheets[0].name, 'FREN');
  assert.equal(wbFren.worksheets[0].getCell('A6').value, 'TOTAL PIECES');
  assert.equal(wbFren.worksheets[0].getCell('B6').value, 36);

  const rewashXlsx = await buildSubmitXlsxBuffer({
    created_at: '2026-12-08T02:30:00.000Z',
    category: 'REWASH',
    handler_name: 'Siti',
    items: { 'Sheet Double': 3 },
    secondary_items: { 'Bath Mat': 2 },
    notes: {},
  });
  const wbRewash = new ExcelJS.Workbook();
  await wbRewash.xlsx.load(rewashXlsx);
  assert.deepEqual(
    wbRewash.worksheets.map((s) => s.name),
    ['FREN REWASH', 'FAST REWASH']
  );
  assert.equal(wbRewash.worksheets[0].getCell('B5').value, 3);
  assert.equal(wbRewash.worksheets[1].getCell('B5').value, 2);

  const weeklyXlsx = await buildWeeklyXlsxBuffer({
    logs: [
      {
        created_at: '2026-12-05T03:00:00.000Z',
        category: 'FREN',
        handler_name: 'Pak Ilham',
        items: { Bathtowel: 15 },
      },
      {
        created_at: '2026-12-06T04:00:00.000Z',
        category: 'REWASH',
        handler_name: 'Siti',
        items: { Bathtowel: 5 },
      },
    ],
    startDate: new Date('2026-11-29T17:00:00.000Z'),
    endDate: new Date('2026-12-06T14:00:00.000Z'),
    printDate: new Date('2026-12-06T14:00:00.000Z'),
  });
  const wbWeekly = new ExcelJS.Workbook();
  await wbWeekly.xlsx.load(weeklyXlsx);
  assert.deepEqual(
    wbWeekly.worksheets.map((s) => s.name),
    ['REKAP MINGGUAN', 'DETAIL LOG HARIAN']
  );
  const summarySheet = wbWeekly.getWorksheet('REKAP MINGGUAN');
  assert.equal(summarySheet.getCell('A7').value, 'GRAND TOTAL');
  assert.equal(summarySheet.getCell('B7').value, 15);
  assert.equal(summarySheet.getCell('C7').value, 5);
  assert.equal(summarySheet.getCell('D7').value, 20);
  const detailSheet = wbWeekly.getWorksheet('DETAIL LOG HARIAN');
  assert.equal(detailSheet.getCell('H4').value, 15);
  assert.equal(detailSheet.getCell('H5').value, 5);
});

test('Email HTML builders escape untrusted content', () => {
  const submitHtml = buildSubmitEmailHtml({
    category: 'FREN',
    handler_name: '<b>Test</b>',
    items: { '<img src=x>': 2 },
    notes: { '<img src=x>': '<script>1</script>' },
  });
  assert.ok(!submitHtml.includes('<script>'));
  assert.ok(submitHtml.includes('&lt;b&gt;Test&lt;/b&gt;'));

  const weeklyHtml = buildWeeklyEmailHtml({
    logs: [],
    startDate: new Date('2026-11-29T17:00:00.000Z'),
    endDate: new Date('2026-12-06T14:00:00.000Z'),
  });
  assert.ok(weeklyHtml.includes('No laundry logs recorded for this week.'));
});

test('API handlers enforce HTTP method and secret authentication', async () => {
  const prevWebhookSecret = process.env.WEBHOOK_SECRET;
  const prevCronSecret = process.env.CRON_SECRET;

  try {
    process.env.WEBHOOK_SECRET = 'hook-secret-123';
    process.env.CRON_SECRET = 'cron-secret-456';

    const wrongMethodSubmit = createMockRes();
    await submitHandler({ method: 'GET', headers: {} }, wrongMethodSubmit);
    assert.equal(wrongMethodSubmit.statusCode, 405);

    const badSecretSubmit = createMockRes();
    await submitHandler(
      { method: 'POST', headers: { 'x-webhook-secret': 'wrong' }, body: {} },
      badSecretSubmit
    );
    assert.equal(badSecretSubmit.statusCode, 401);

    const emptyItemsSubmit = createMockRes();
    await submitHandler(
      {
        method: 'POST',
        headers: { 'x-webhook-secret': 'hook-secret-123' },
        body: { record: { category: 'FREN', items: {} } },
      },
      emptyItemsSubmit
    );
    assert.equal(emptyItemsSubmit.statusCode, 200);
    assert.equal(emptyItemsSubmit.body.skipped, true);

    const wrongMethodWeekly = createMockRes();
    await weeklyHandler({ method: 'DELETE', headers: {} }, wrongMethodWeekly);
    assert.equal(wrongMethodWeekly.statusCode, 405);
    assert.equal(wrongMethodWeekly.headers.Allow, 'GET, POST');

    const badAuthWeekly = createMockRes();
    await weeklyHandler(
      { method: 'GET', headers: { authorization: 'Bearer wrong' } },
      badAuthWeekly
    );
    assert.equal(badAuthWeekly.statusCode, 401);

    const missingPinWeekly = createMockRes();
    await weeklyHandler(
      { method: 'POST', headers: {}, body: {} },
      missingPinWeekly
    );
    assert.equal(missingPinWeekly.statusCode, 401);

    const invalidJsonWeekly = createMockRes();
    await weeklyHandler(
      { method: 'POST', headers: {}, body: '{bad json' },
      invalidJsonWeekly
    );
    assert.equal(invalidJsonWeekly.statusCode, 400);
  } finally {
    if (prevWebhookSecret === undefined) delete process.env.WEBHOOK_SECRET;
    else process.env.WEBHOOK_SECRET = prevWebhookSecret;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  }
});

test('verifyHotelPinWithSupabase and POST /api/weekly-report validate PIN via Supabase RPC', async () => {
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  const prevFetch = globalThis.fetch;

  try {
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key';
    assert.equal(await verifyHotelPinWithSupabase(''), false);

    let capturedRequest = null;
    globalThis.fetch = async (url, init) => {
      capturedRequest = { url, init };
      const parsed = JSON.parse(init.body);
      if (parsed.pin === 'valid-pin') {
        return { ok: true, status: 200, async json() { return []; } };
      }
      return { ok: false, status: 400, async text() { return 'INVALID_PIN'; } };
    };

    assert.equal(await verifyHotelPinWithSupabase('valid-pin'), true);
    assert.ok(capturedRequest.url.endsWith('/rest/v1/rpc/get_hotel_logs?limit=1'));
    assert.equal(capturedRequest.init.headers.apikey, 'sb_secret_test_key');
    assert.equal(capturedRequest.init.headers.Authorization, undefined);
    assert.equal(await verifyHotelPinWithSupabase('wrong-pin'), false);

    const rejectedPost = createMockRes();
    await weeklyHandler(
      { method: 'POST', headers: {}, body: { pin: 'wrong-pin' } },
      rejectedPost
    );
    assert.equal(rejectedPost.statusCode, 401);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = prevSecret;
  }
});
