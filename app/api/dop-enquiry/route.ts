import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { campaign } from '../../../lib/course';
import { validateLead } from '../../../lib/enquiry';
import { acknowledgeSheet, lifetime, Problem, recoverableSheetDraft, register } from '../../../lib/server/attempt';
import { body, failure, gate, json, owner, sessionName } from '../../../lib/server/http';
import { sheetAssessmentEnabled } from '../../../lib/server/assessment-config';
import { saveRegistrationToSheet } from '../../../lib/server/sheet-intake';
import { receiptCookie, receiptSeconds, signReceipt } from '../../../lib/receipt';
import { api, saveSession } from '../../../lib/server/invictus-assessment';

export const runtime = 'nodejs';
const draftSession = 'dop_registration_draft';
const registrationKey = (request: NextRequest) => request.headers.get('idempotency-key') ?? '';
const validKey = (key: string) => /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(key);
function newSession(request: NextRequest, response: ReturnType<typeof json>, name = sessionName, token = randomBytes(32).toString('hex')) {
  response.cookies.set(name, token, {
    httpOnly: true, sameSite: 'strict', secure: request.nextUrl.protocol === 'https:', path: '/', maxAge: lifetime,
  });
  return response;
}

export async function PUT(request: NextRequest) {
  try {
    gate(request, true);
    const response = json({ ready: true });
    if (request.nextUrl.searchParams.get('new') === '1') {
      const key = registrationKey(request);
      if (!key) return request.cookies.has(draftSession) ? response : newSession(request, response, draftSession);
      if (!validKey(key)) return json({ message: 'Reload and retry registration.' }, 400);
      const draft = request.cookies.get(draftSession)?.value;
      const [draftOwner, draftKey] = draft?.split('.') ?? [];
      if (draftKey === key && /^[a-f0-9]{64}$/.test(draftOwner)) return response;
      let recover = false;
      if (sheetAssessmentEnabled() && /^[a-f0-9]{64}$/.test(draftOwner) &&
          draftOwner !== request.cookies.get(sessionName)?.value) {
        try {
          recover = await recoverableSheetDraft(draftOwner);
        } catch (error) {
          // Recovery is optional; retain the same owner so the POST can safely retry its durable lookup.
          console.warn('[dop-registration] Draft recovery lookup failed', error instanceof Error ? error.name : 'unknown');
          return newSession(request, response, draftSession, draftOwner + '.' + key);
        }
      }
      const token = recover ? draftOwner : randomBytes(32).toString('hex');
      return newSession(request, response, draftSession, token + '.' + key);
    }
    if (!request.cookies.has(sessionName)) return newSession(request, response);
    return response;
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  let stage: 'backend-register' | 'attempt-store' | 'sheet-write' | 'sheet-acknowledgement' | undefined;
  try {
    gate(request, true);
    const input = await body(request);
    const key = registrationKey(request);
    if (!validKey(key)) return json({ message: 'Reload and retry registration.' }, 400);
    if (input.website) return json({ message: 'Registration could not be accepted.' }, 422);
    const variant = campaign(typeof input.variant === 'string' ? input.variant : undefined).id;
    const { lead, errors } = validateLead(input, variant);
    if (Object.keys(errors).length) return json({ errors }, 422);
    if (process.env.INVICTUS_BACKEND_URL) {
      stage = 'backend-register';
      const application = await api('/register', 'POST', { request_id: key, full_name: lead.fullName, mobile: lead.phone, email: lead.email, professional_status: lead.status, learning_objective: lead.objective, joining_timeline: lead.timeline, wants_advisor_call: lead.wantsAdvisorCall, preferred_call_time: lead.preferredCallTime || null, contact_consent: lead.consent, marketing_consent: lead.marketingConsent, page_key: 'decoding-of-practice' });
      await saveSession({ requestId: application.application.request_id, mobile: lead.phone });
      return json({ accepted: true, created: application.created, mode: 'invictus', next: 'assessment' });
    }
    const isNew = request.nextUrl.searchParams.get('new') === '1';
    const draft = isNew ? request.cookies.get(draftSession)?.value : undefined;
    const [draftOwner, draftKey] = draft?.split('.') ?? [];
    const keyedDraft = draftKey === key && /^[a-f0-9]{64}$/.test(draftOwner);
    const session = keyedDraft ? draftOwner : owner(request, isNew ? draftSession : sessionName);
    function accepted(data: object) {
      const response = json(data);
      if (isNew) {
        newSession(request, response, sessionName, session);
        if (!keyedDraft) response.cookies.delete(draftSession);
      }
      return response;
    }
    if (process.env.DOP_GOOGLE_SHEETS_URL) {
      if (sheetAssessmentEnabled()) {
        stage = 'attempt-store';
        const { registration } = await register(session, key, lead, 'sheet', isNew);
        if (!registration) throw new Error('Assessment registration is unavailable.');
        stage = 'sheet-write';
        const saved = await saveRegistrationToSheet(registration.requestId, registration.lead);
        stage = 'sheet-acknowledgement';
        await acknowledgeSheet(session, 'sheetRegistered');
        return accepted({ accepted: true, created: saved.created, mode: 'webhook' });
      }
      stage = 'sheet-write';
      const saved = await saveRegistrationToSheet(key, lead);
      const response = accepted({ accepted: true, created: saved.created, mode: 'webhook', next: 'confirmation' });
      response.cookies.set(receiptCookie, signReceipt(key, 'webhook', process.env.DOP_GOOGLE_SHEETS_TOKEN!), {
        httpOnly: true, sameSite: 'strict', secure: request.nextUrl.protocol === 'https:', path: '/', maxAge: receiptSeconds,
      });
      return response;
    }
    stage = 'attempt-store';
    const receipt = await register(session, key, lead, 'local', isNew);
    return accepted({ accepted: true, created: receipt.created, mode: 'local' });
  } catch (error) {
    if (stage && (!(error instanceof Problem) || error.status >= 500)) {
      // The backend's own message explains the failure and holds no applicant details.
      console.error('[dop-registration] Confirmation failed', stage, stage === 'backend-register' && error instanceof Error ? error.message : '');
    }
    if (request.nextUrl.searchParams.get('new') === '1' && error instanceof Problem && error.code === 'RESUME_ASSESSMENT') {
      const response = json({ message: 'These details differ from the saved draft. Select Register & Start Assessment again to start a new registration.' }, 409);
      response.cookies.delete(draftSession);
      return response;
    }
    return failure(error);
  }
}
