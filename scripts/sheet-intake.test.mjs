import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('assessment delivery fills the nine cells on the registration row and is idempotent', () => {
  const requestId = randomUUID(), token = 'isolated-test-token'.padEnd(32, '0');
  let cells = Array(9).fill('');
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => 27, getMaxColumns: () => 27,
    setFrozenRows() {},
    getRange(row, column, height, width) {
      if (row === 1) {
        assert.equal(width, 27);
        return { getValues: () => [headers], setValues() {} };
      }
      if (column === 1) return { createTextFinder: value => ({
        matchEntireCell: () => ({ findNext: () => value === requestId ? { getRow: () => 2 } : null }),
      }) };
      assert.deepEqual([row, column, height, width], [2, 19, 1, 9]);
      return {
        getValues: () => [cells],
        setValues: ([values]) => { cells = Array.from(values); return { setWrap() {} }; },
        setValue(value) { cells[column - 19] = value; return { setWrap() {} }; },
        setWrap() {},
      };
    },
  };
  const context = {
    ContentService: { MimeType: { JSON: 'JSON' }, createTextOutput: value => ({ setMimeType: () => JSON.parse(value) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'INTAKE_TOKEN' ? token : key === 'SPREADSHEET_ID' ? 'staging' : null, setProperty() {} }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet, insertSheet: () => sheet }), flush() {} },
  };
  const script = readFileSync(new URL('./google-sheet-intake.gs', import.meta.url), 'utf8');
  const { doPost, headers } = runInNewContext(script + '\n({ doPost, headers: ALL_HEADERS })', context);
  assert.equal(headers[4], 'Follow-up note');
  assert.equal(headers[5], 'Email address');
  assert.deepEqual(Array.from(headers).slice(7, 9), ['Advisor call requested', 'Preferred call time']);
  assert.deepEqual(Array.from(headers).slice(18), Array(9).fill('Question and answer'));
  const responses = Array.from({ length: 9 }, (_, i) => ({ question: 'Prompt ' + i, answer: i % 2 ? 'Yes' : 'No' }));
  const send = overrides => doPost({ postData: { contents: JSON.stringify({ token, requestId, responses, action: 'assessment', ...overrides }) } });
  assert.equal(send({ token: 'bad' }).code, 'UNAUTHORIZED');
  assert.equal(send({ responses: responses.slice(0, 8) }).code, 'VALIDATION_FAILED');
  const missing = send({ requestId: randomUUID() });
  assert.equal(missing.code, 'REGISTRATION_REQUIRED', JSON.stringify(missing));
  assert.equal(send().duplicate, false);
  assert.deepEqual(cells, responses.map(item => 'Question: ' + item.question + '\nSelected answer: ' + item.answer));
  assert.equal(send().duplicate, true);
  assert.equal(send({ responses: responses.map(item => ({ ...item, answer: 'Different' })) }).code, 'IDEMPOTENCY_CONFLICT');
});

test('setup renames numbered headings and keeps the saved rows', () => {
  let written;
  let headings = [];
  const rows = [Array(27).fill(''), Array(27).fill('')];
  let moved = false;
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => headings.length, getMaxColumns: () => headings.length, getMaxRows: () => 100,
    insertColumnsAfter(after, count) { headings.splice(after, 0, ...Array(count).fill('')); rows.forEach(row => row.splice(after, 0, ...Array(count).fill(''))); },
    moveColumns(range, destination) {
      const from = range.getColumn() - 1, count = range.getNumColumns();
      const movedHeaders = headings.splice(from, count), movedValues = rows.map(row => row.splice(from, count));
      const target = destination - 1;
      headings.splice(target, 0, ...movedHeaders); rows.forEach((row, index) => row.splice(target, 0, ...movedValues[index])); moved = true;
    },
    setFrozenRows() {},
    getRange: (row, column, height, width) => {
      return {
        getColumn: () => column, getNumColumns: () => width,
        getValues: () => [row === 1 ? headings.slice(column - 1, column - 1 + width) : rows[row - 1].slice(column - 1, column - 1 + width)],
        setValues: ([values]) => { written = Array.from(values); headings.splice(column - 1, width, ...values); },
      };
    },
  };
  const script = readFileSync(new URL('./google-sheet-intake.gs', import.meta.url), 'utf8');
  const { setup, headers, previous } = runInNewContext(script + '\n({ setup, headers: ALL_HEADERS, previous: PREVIOUS_HEADERS })', {
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'SPREADSHEET_ID' ? 'staging' : null, setProperty() {} }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet, insertSheet: () => sheet }), flush() {} },
  });
  const oldLayout = Array.from(previous).concat(Array(9).fill('Question and answer'), ['Advisor call requested', 'Preferred call time']);
  headings = oldLayout.map((header, i) => header === 'Question and answer' ? 'Question ' + (i - 16 + 1) : header);
  headings[25] = 'Advisor call requested'; headings[26] = 'Preferred call time';
  rows[1][25] = 'Yes'; rows[1][26] = '1:00 PM - 2:00 PM';
  setup();
  assert.deepEqual(written, Array.from(headers));
  assert.equal(moved, true);
  assert.equal(rows[1][7], 'Yes'); assert.equal(rows[1][8], '1:00 PM - 2:00 PM');
  headings[5] = 'Something else';
  setup();
  assert.deepEqual(headings, Array.from(headers));
});

test('setup restores a blank Request ID header without shifting registration data', () => {
  const rows = [Array(27).fill(''), Array(27).fill('')];
  let headings = [];
  const sheet = {
    getLastRow: () => 2, getLastColumn: () => headings.length, getMaxColumns: () => headings.length, getMaxRows: () => 100,
    insertColumnsAfter(after, count) { headings.splice(after, 0, ...Array(count).fill('')); rows.forEach(row => row.splice(after, 0, ...Array(count).fill(''))); },
    moveColumns(range, destination) {
      const from = range.getColumn() - 1, count = range.getNumColumns();
      const movedHeaders = headings.splice(from, count), movedValues = rows.map(row => row.splice(from, count));
      const target = destination - 1;
      headings.splice(target, 0, ...movedHeaders); rows.forEach((row, index) => row.splice(target, 0, ...movedValues[index]));
    },
    setFrozenRows() {},
    getRange: (row, column, height, width) => ({
      getColumn: () => column, getNumColumns: () => width,
      getValues: () => [row === 1 ? headings.slice(column - 1, column - 1 + width) : rows[row - 1].slice(column - 1, column - 1 + width)],
      setValues: ([values]) => { headings.splice(column - 1, width, ...values); },
      setValue: value => { headings[column - 1] = value; },
    }),
  };
  const script = readFileSync(new URL('./google-sheet-intake.gs', import.meta.url), 'utf8');
  const { setup, headers } = runInNewContext(script + '\n({ setup, headers: ALL_HEADERS })', {
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => key === 'SPREADSHEET_ID' ? 'staging' : null, setProperty() {} }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet, insertSheet: () => sheet }), flush() {} },
  });
  headings = Array.from(headers); headings[0] = '';
  rows[1][0] = 'existing-request-id'; rows[1][1] = 'existing-timestamp';
  setup();
  assert.deepEqual(headings, Array.from(headers));
  assert.equal(rows[1][0], 'existing-request-id');
  assert.equal(rows[1][1], 'existing-timestamp');
});
