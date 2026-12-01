import { NextRequest } from 'next/server';
import { api, session } from '../../../lib/server/invictus-assessment';
import { canResumeAssessment } from '../../../lib/assessment-session';
export const runtime = 'nodejs';
const view = (data: any) => { const a = data.application, q = a.assigned_questions || [], completed = a.assessment_status === 'completed'; return { changed: false, attemptId: a.request_id, step: completed ? 9 : a.current_question, revision: a.revision, started: a.assessment_status !== 'registered', variant: 'A', mode: 'webhook', pendingDelivery: false, answers: completed ? [] : q.map((x: any, i: number) => { const saved = data.answers.find((v: any) => v.question_slot === i + 1); return saved ? x.choices.indexOf(saved.selected_answer) : null; }), questions: completed ? [] : q, result: completed ? { reference: a.request_id } : null }; };
const current = async () => { const saved = await session(); if (!saved) throw Error('Register first, or resume using your request ID and mobile number.'); return { saved, data: await api('/resume', 'POST', { request_id: saved.requestId, mobile: saved.mobile }) }; };
const failure = (e: unknown) => Response.json({ message: e instanceof Error ? e.message : 'Unable to save your assessment.' }, { status: 409 });
export async function GET(request: NextRequest) {
  try {
    const { data } = await current();
    if (request.nextUrl.searchParams.get('resume') === '1') {
      return Response.json({ canResume: canResumeAssessment(data.application) });
    }
    return Response.json(view(data));
  } catch (e) { return failure(e); }
}
export async function PUT() { try { const { saved } = await current(); return Response.json(view(await api('/start', 'POST', { request_id: saved.requestId, mobile: saved.mobile }))); } catch (e) { return failure(e); } }
// The page must still be showing the application and revision it is changing.
function assertCurrent(input: { attemptId?: unknown; revision?: unknown }, application: { request_id: string; revision: number }) {
  if (input.attemptId !== application.request_id || input.revision !== application.revision) {
    throw Error('This assessment has changed or this browser switched applicants. Reload to continue.');
  }
}
export async function PATCH(request: NextRequest) {
  try {
    const input = await request.json(), { saved, data } = await current();
    assertCurrent(input, data.application);
    let answer = {};
    if (input.choice !== null) {
      const question = data.application.assigned_questions?.[input.index];
      if (!question || !Number.isInteger(input.choice) || !question.choices[input.choice]) throw Error('Invalid question or answer.');
      answer = { question_slot: input.index + 1, selected_answer: question.choices[input.choice] };
    }
    return Response.json(view(await api('/' + saved.requestId + '/answers', 'PUT', { mobile: saved.mobile, revision: input.revision, step: input.step, ...answer })));
  } catch (e) { return failure(e); }
}
export async function POST(request: NextRequest) {
  try {
    const input = await request.json(), { saved, data } = await current();
    assertCurrent(input, data.application);
    return Response.json(view(await api('/' + saved.requestId + '/complete', 'POST', { mobile: saved.mobile, revision: input.revision })));
  } catch (e) { return failure(e); }
}
