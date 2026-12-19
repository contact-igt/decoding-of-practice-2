// Project name: VLS DOP Registration Intake
// Script Properties: SPREADSHEET_ID, INTAKE_TOKEN (random secret, 32+ characters).
const PREVIOUS_HEADERS = ['Request ID', 'Received at', 'Full name', 'Mobile number', 'Follow-up note', 'Email address', 'Professional status', 'Contact consent', 'Marketing consent', 'Variant', 'Payload hash', 'Primary learning objective', 'Intended joining timeline', 'Question', 'First attribution', 'Latest attribution'];
const CALL_HEADERS = ['Advisor call requested', 'Preferred call time'];
const HEADERS = PREVIOUS_HEADERS.slice(0, 7).concat(CALL_HEADERS, PREVIOUS_HEADERS.slice(7));

const ASSESSMENT_HEADERS = Array(9).fill('Question and answer');
const CALL_TIME_LABELS = { '10-11': '10:00 AM - 11:00 AM', '11-12': '11:00 AM - 12:00 PM', '12-1': '12:00 PM - 1:00 PM', '1-2': '1:00 PM - 2:00 PM', '2-3': '2:00 PM - 3:00 PM', '3-4': '3:00 PM - 4:00 PM', '4-5': '4:00 PM - 5:00 PM', '5-6': '5:00 PM - 6:00 PM', '6-7': '6:00 PM - 7:00 PM' };
const ALL_HEADERS = HEADERS.concat(ASSESSMENT_HEADERS);
const NOTE_INDEX = HEADERS.indexOf('Follow-up note');
const CALL_INDEX = HEADERS.indexOf(CALL_HEADERS[0]);
const STATUS_INDEX = HEADERS.indexOf('Professional status');

function sheetHasHeaders(sheet, expected) {
  if (!sheet || sheet.getLastColumn() < expected.length) return false;
  return sheet.getRange(1, 1, 1, expected.length).getValues()[0].every((value, index) => value === expected[index]);
}

function intakeSheet(book) {
  const sheet = book.getSheetByName('Registrations') || book.insertSheet('Registrations');
  if (sheet.getMaxColumns() < ALL_HEADERS.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), ALL_HEADERS.length - sheet.getMaxColumns());
  if (!sheetHasHeaders(sheet, ALL_HEADERS)) sheet.getRange(1, 1, 1, ALL_HEADERS.length).setValues([ALL_HEADERS]);
  return sheet;
}

function setup() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
  const p = PropertiesService.getScriptProperties();
  const book = SpreadsheetApp.openById(p.getProperty('SPREADSHEET_ID'));
  const sheet = book.getSheetByName('Registrations') || book.insertSheet('Registrations');
  if (sheet.getLastRow()) {
    const width = sheet.getLastColumn();
    const current = sheet.getRange(1, 1, 1, width).getValues()[0].map(header => /^Question [1-9]$/.test(header) ? ASSESSMENT_HEADERS[0] : String(header || '').trim());
    const blankRequestId = current[0] === '';
    if (blankRequestId) current[0] = 'Request ID';
    const desired = ALL_HEADERS;
    const accepted = current.length === desired.length && desired.every(header => current.filter(value => value === header).length === desired.filter(value => value === header).length);
    if (!accepted) {
      if (sheet.getMaxColumns() < desired.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), desired.length - sheet.getMaxColumns());
      sheet.getRange(1, 1, 1, desired.length).setValues([desired]);
      sheet.setFrozenRows(1);
      SpreadsheetApp.flush();
      return;
    }
    if (blankRequestId) sheet.getRange(1, 1).setValue('Request ID');
    for (let target = 0; target < desired.length; target++) {
      const currentHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(header => /^Question [1-9]$/.test(header) ? ASSESSMENT_HEADERS[0] : String(header || '').trim());
      if (currentHeaders[target] === desired[target]) continue;
      const source = currentHeaders.indexOf(desired[target], target);
      if (source < 0) throw new Error('Required header missing: ' + desired[target]);
      sheet.moveColumns(sheet.getRange(1, source + 1, sheet.getMaxRows(), 1), target + 1);
    }
    if (sheet.getMaxColumns() < ALL_HEADERS.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), ALL_HEADERS.length - sheet.getMaxColumns());
    sheet.getRange(1, 1, 1, ALL_HEADERS.length).setValues([ALL_HEADERS]);
    sheet.setFrozenRows(1);
    SpreadsheetApp.flush();
    return;
  }
  const columns = sheet.getMaxColumns();
  if (columns < ALL_HEADERS.length) sheet.insertColumnsAfter(columns, ALL_HEADERS.length - columns);
  sheet.getRange(1, 1, 1, ALL_HEADERS.length).setValues([ALL_HEADERS]);
  sheet.setFrozenRows(1);
  SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// Called under the same script lock as registration.
function saveAssessment(sheet, input) {
  const actual = sheet && sheet.getRange(1, 1, 1, ALL_HEADERS.length).getValues()[0];
  if (!sheet || actual.some((value, i) => value !== ALL_HEADERS[i])) {
    return reply({accepted: false, code: 'RUN_SETUP'});
  }
  const rows = sheet.getLastRow();
  const registration = rows > 1 && sheet.getRange(2, 1, rows - 1, 1).createTextFinder(input.requestId).matchEntireCell(true).findNext();
  if (!registration) return reply({accepted: false, code: 'REGISTRATION_REQUIRED'});
  const values = input.responses.map(item => 'Question: ' + item.question + '\nSelected answer: ' + item.answer);
  const row = registration.getRow();
  const range = sheet.getRange(row, HEADERS.length + 1, 1, ASSESSMENT_HEADERS.length);
  const existing = range.getValues()[0];
  if (existing.some(value => value !== '')) {
    return existing.every((value, index) => value === values[index])
      ? reply({accepted: true, requestId: input.requestId, duplicate: true})
      : reply({accepted: false, code: 'IDEMPOTENCY_CONFLICT'});
  }
  range.setValues([values]).setWrap(true);
  SpreadsheetApp.flush();
  return reply({accepted: true, requestId: input.requestId, duplicate: false});
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    const p = PropertiesService.getScriptProperties();
    const secret = p.getProperty('INTAKE_TOKEN');
    if (!secret || secret.length < 32) return reply({accepted: false, code: 'NOT_CONFIGURED'});
    if (!e || !e.postData || e.postData.contents.length > 16384) return reply({accepted: false, code: 'INVALID_REQUEST'});
    const input = JSON.parse(e.postData.contents);
    if (input?.token !== secret) return reply({accepted: false, code: 'UNAUTHORIZED'});
    const validId = typeof input.requestId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.requestId);
    if (input.action === 'assessment') {
      const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
      if (!validId || !Array.isArray(input.responses) || input.responses.length !== 9 ||
          !input.responses.every(item => text(item?.question, 1500) && text(item?.answer, 500))) {
        return reply({accepted: false, code: 'VALIDATION_FAILED'});
      }
      lock.waitLock(10000);
      locked = true;
      const sheet = intakeSheet(SpreadsheetApp.openById(p.getProperty('SPREADSHEET_ID')));
      return saveAssessment(sheet, input);
    }
    const lead = input.lead || {};
    const name = String(lead.fullName || '').trim();
    const phone = String(lead.phone || '').trim();
    const email = String(lead.email || '').trim();
    const status = String(lead.status || '').trim();
    const objective = String(lead.objective || '').trim();
    const timeline = String(lead.timeline || '').trim();
    const question = String(lead.question || '').trim();
    const objectives = ['Start legal practice', 'Improve drafting', 'Understand court procedures', 'Build practical confidence', 'Expand into new practice areas', 'Restart my legal career', 'Other'];
    const timelines = ['Immediately', 'Upcoming batch', 'Within three months', 'Currently exploring'];
    if ((objective && objectives.indexOf(objective) < 0) || (timeline && timelines.indexOf(timeline) < 0) || question.length > 500) return reply({accepted: false, code: 'VALIDATION_FAILED'});
    const attributionKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'referrer'];
    function touch(value) {
      const clean = {};
      attributionKeys.forEach(key => {
        if (value && typeof value[key] === 'string' && value[key].length <= 512) clean[key] = value[key];
      });
      return Object.keys(clean).length ? JSON.stringify(clean) : '';
    }
    const wantsCall = lead.wantsAdvisorCall === true;
    const callTime = String(lead.preferredCallTime || '').trim();
    const callTimes = ['10-11', '11-12', '12-1', '1-2', '2-3', '3-4', '4-5', '5-6', '6-7'];
    if (typeof lead.wantsAdvisorCall !== 'boolean' || (wantsCall ? callTimes.indexOf(callTime) < 0 : callTime !== '')) return reply({accepted: false, code: 'VALIDATION_FAILED'});
    const extra = [objective, timeline, question, touch(lead.attribution && lead.attribution.first), touch(lead.attribution && lead.attribution.latest)];
    const statuses = ['Pursuing LLB', 'Final-year student', 'Law graduate', 'Junior advocate', 'Practising advocate', 'Returning to legal practice', 'Other'];
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.requestId || '') || name.length < 2 || name.length > 100 || !/^\+[1-9]\d{7,14}$/.test(phone) || email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) || statuses.indexOf(status) < 0 || lead.consent !== true) return reply({accepted: false, code: 'VALIDATION_FAILED'});
    const values = [name, phone, email, status, wantsCall ? 'Yes' : 'No', wantsCall ? CALL_TIME_LABELS[callTime] : '', true, lead.marketingConsent === true, /^[A-E]$/.test(lead.variant) ? lead.variant : 'A'];
    const fingerprint = data => Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(data)));
    const hash = fingerprint(values.concat(extra));
    lock.waitLock(10000);
    locked = true;
    const sheet = intakeSheet(SpreadsheetApp.openById(p.getProperty('SPREADSHEET_ID')));
    if (!sheet || sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0].join('|') !== HEADERS.join('|')) return reply({accepted: false, code: 'RUN_SETUP'});
    const rows = sheet.getLastRow();
    const existing = rows > 1 ? sheet.getRange(2, 1, rows - 1, 1).createTextFinder(input.requestId).matchEntireCell(true).findNext() : null;
    if (existing) {
      const storedHash = sheet.getRange(existing.getRow(), HEADERS.indexOf('Payload hash') + 1).getValue();
      const storedCallValues = sheet.getRange(existing.getRow(), CALL_INDEX + 1, 1, CALL_HEADERS.length).getValues()[0];
      const matches = storedHash === hash || (extra.every(value => !value) && storedHash === fingerprint([name, phone, email, status, true, lead.marketingConsent === true, /^[A-E]$/.test(lead.variant) ? lead.variant : 'A'].concat(extra)) && storedCallValues[0] === (wantsCall ? 'Yes' : 'No') && storedCallValues[1] === (wantsCall ? CALL_TIME_LABELS[callTime] : ''));
      return matches ? reply({accepted: true, requestId: input.requestId, duplicate: true}) : reply({accepted: false, code: 'IDEMPOTENCY_CONFLICT'});
    }
    // Treat user input as text, including phone '+' and spreadsheet formula prefixes.
    const safe = value => typeof value === 'string' && /^[=+@\-\s]/.test(value) ? "'" + value : value;
    const receivedAt = Utilities.formatDate(new Date(), 'Asia/Kolkata', "yyyy-MM-dd HH:mm:ss 'IST'");
    const row = [input.requestId, receivedAt].concat(values.map(safe), [hash], extra.map(safe));
    row.splice(NOTE_INDEX, 0, '');
    row.push(...Array(ASSESSMENT_HEADERS.length).fill(''));
    sheet.appendRow(row);
    SpreadsheetApp.flush();
    return reply({accepted: true, requestId: input.requestId, duplicate: false});
  } catch (_) {
    return reply({accepted: false, code: 'SAVE_FAILED'});
  } finally {
    if (locked) lock.releaseLock();
  }
}
