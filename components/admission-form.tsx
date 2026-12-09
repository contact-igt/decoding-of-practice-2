'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { academy, route } from '../lib/course';
import { attribution, track } from '../lib/analytics';
import { objectives, statuses, timelines, validateLead, type Errors } from '../lib/enquiry';

const callTimes = [['10-11', '10:00 AM – 11:00 AM'], ['11-12', '11:00 AM – 12:00 PM'], ['12-1', '12:00 PM – 1:00 PM'], ['1-2', '1:00 PM – 2:00 PM'], ['2-3', '2:00 PM – 3:00 PM'], ['3-4', '3:00 PM – 4:00 PM'], ['4-5', '4:00 PM – 5:00 PM'], ['5-6', '5:00 PM – 6:00 PM'], ['6-7', '6:00 PM – 7:00 PM']] as const;
const initial = { fullName: '', phone: '', email: '', status: '', objective: '', timeline: '', wantsAdvisorCall: 'yes', preferredCallTime: '', consent: false, marketingConsent: false, question: '', website: '' };
type Field = keyof typeof initial;

export function AdmissionForm({ variant, demo, sheetRegistration = false }: { variant: string; demo: boolean; sheetRegistration?: boolean }) {
  const endpoint = '/api/dop-enquiry' + (sheetRegistration ? '' : '?new=1');
  const [fields, setFields] = useState(initial);

  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [canResume, setCanResume] = useState(false);
  const [serverMessage, setServerMessage] = useState('');
  const active = useRef(false);
  const started = useRef(false);
  const sent = useRef<{ values: string; body: string; id: string } | null>(null);

  useEffect(() => {
    if (sheetRegistration) return;
    const controller = new AbortController();
    async function checkSavedAssessment() {
      setCanResume(false);
      try {
        const response = await fetch('/api/dop-assessment?resume=1', { signal: controller.signal });
        if (response.ok) {
          const status = await response.json();
          if (!controller.signal.aborted) setCanResume(status.canResume === true);
        }
      } catch { /* Registration remains available if the status check fails. */ }
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void checkSavedAssessment();
    }
    void checkSavedAssessment();
    window.addEventListener('pageshow', restore);
    return () => {
      controller.abort();
      window.removeEventListener('pageshow', restore);
    };
  }, [sheetRegistration]);


  function start() {
    if (started.current) return;
    started.current = true;
    track('assessment_registration_start', { variant });
  }

  function change(field: Field, value: string | boolean) {
    setFields(previous => ({ ...previous, [field]: value }));
    if (field !== 'website') setErrors(previous => ({ ...previous, [field]: undefined }));
    setServerMessage('');
    setRetry(false);
  }

  function showErrors(next: Errors) {
    setErrors(next);
    const first = Object.keys(next)[0];

    requestAnimationFrame(() => document.getElementById('dop-' + first)?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    start();
    const { errors: next } = validateLead(fields, variant);
    if (Object.keys(next).length) return showErrors(next);

    // Keep the key and full logical request stable across a delivery retry.
    const values = JSON.stringify(fields);
    if (sent.current?.values !== values) {
      sent.current = { values, id: crypto.randomUUID(), body: JSON.stringify({ ...fields, wantsAdvisorCall: fields.wantsAdvisorCall === 'yes', attribution: attribution(), variant }) };
    }
    const { id, body } = sent.current;
    active.current = true;
    setBusy(true);
    setServerMessage('');
    track('admission_form_submit', { variant });
    const headers = { 'Idempotency-Key': id };
    const send = async () => {
      const session = await fetch(endpoint, { method: 'PUT', headers, signal: AbortSignal.timeout(10000) });
      if (!session.ok) return session;
      return fetch(endpoint, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body, signal: AbortSignal.timeout(20000),
      });
    };
    const confirm = async () => {
      const response = await send();
      if (response.status >= 500) throw new Error('Registration could not be confirmed.');
      return { response, result: await response.json() };
    };
    try {
      const { response, result } = await confirm().catch(() => confirm());
      if (!response.ok || result.accepted !== true) {
        setRetry(response.status === 429);
        if (result.errors) showErrors(result.errors);
        else setServerMessage(typeof result.message === 'string' ? result.message : 'We could not confirm receipt. Please try again.');
        if (response.status === 409) sent.current = null;
        return;
      }
      if (result.created) {
        track('assessment_registration_success', { variant, mode: result.mode });
        track(result.mode === 'local' ? 'dop_local_test_success' : 'admission_lead_success', { variant });
      }
      location.assign(route + (result.next === 'confirmation' ? '/thank-you' : '/assessment'));
    } catch {
      setRetry(true);
      setServerMessage('We couldn’t confirm your registration. Your details are still here. Select Retry registration to continue.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function error(field: keyof Errors) {
    return errors[field] && <span className="field-error" id={`error-${field}`}>{errors[field]}</span>;
  }

  function contactField(field: 'fullName' | 'phone' | 'email', label: string, type: string, autoComplete: string, maxLength: number) {
    return <div className="field"><label htmlFor={`dop-${field}`}>{label}</label>
      <input id={`dop-${field}`} type={type} autoComplete={autoComplete} maxLength={maxLength} required
        placeholder={field === 'phone' ? '+91 98765 43210' : undefined}
        value={fields[field]} onChange={event => change(field, event.target.value)} aria-invalid={Boolean(errors[field])} aria-describedby={errors[field] ? `error-${field}` : undefined} />{error(field)}</div>;
  }

  function select(field: 'status' | 'objective' | 'timeline', label: string, options: readonly string[]) {
    return <div className="field"><label htmlFor={`dop-${field}`}>{label}</label>
      <select id={`dop-${field}`} required={field === 'status'} value={fields[field]} onChange={event => change(field, event.target.value)}
        aria-invalid={Boolean(errors[field])} aria-describedby={errors[field] ? `error-${field}` : undefined}>
        <option value="">Select an option</option>{options.map(option => <option key={option}>{option}</option>)}
      </select>{error(field)}</div>;
  }

  return <form className="admission-form" data-clarity-mask="true" noValidate method="post" action="/api/dop-enquiry" onSubmit={submit} onFocusCapture={start} aria-labelledby="form-title">
    <h3 id="form-title">Register for the assessment</h3>
    {demo && <p className="demo-note">Local demonstration · Use fictional details. The questions are test fixtures.</p>}
    <p>{sheetRegistration ? 'Register your details. VLS admissions will contact you with assessment next steps.' : 'You’ll answer nine questions after registering.'}</p>
    <noscript><p>Enable JavaScript to register and start the assessment.</p></noscript>
    <fieldset disabled={busy} aria-label="Applicant details">
      {contactField('fullName', 'Full name', 'text', 'name', 100)}
      {contactField('phone', 'Mobile number (with country code)', 'tel', 'tel', 32)}
      {contactField('email', 'Email address', 'email', 'email', 254)}

      {select('status', 'Current professional status', statuses)}
      <fieldset className="field call-choice">
        <legend>Would you like a free 1-on-1 call with a VLS Academic Advisor?</legend>
        <div className="call-choice-options" role="radiogroup" aria-label="Advisor call preference">
          {(['yes', 'no'] as const).map(value => <label className="call-choice-option" key={value}>
            <input type="radio" name="wantsAdvisorCall" value={value} checked={fields.wantsAdvisorCall === value} onChange={() => { change('wantsAdvisorCall', value); if (value === 'no') change('preferredCallTime', ''); }} />
            <span>{value === 'yes' ? 'Yes, I’d like a call' : 'No'}</span>
          </label>)}
        </div>
      </fieldset>
      {fields.wantsAdvisorCall === 'yes' && <fieldset className="field call-choice">
        <legend>Preferred time to call <span className="call-required">(required)</span></legend>
        <div className="call-time-options" role="radiogroup" aria-label="Preferred call time" aria-invalid={Boolean(errors.preferredCallTime)} aria-describedby={errors.preferredCallTime ? 'error-preferredCallTime' : undefined}>
          {callTimes.map(([value, label]) => <label className="call-choice-option" key={value}>
            <input id={value === callTimes[0][0] ? 'dop-preferredCallTime' : undefined} type="radio" name="preferredCallTime" value={value} checked={fields.preferredCallTime === value} onChange={() => change('preferredCallTime', value)} required />
            <span>{label}</span>
          </label>)}
        </div>
        {errors.preferredCallTime && <span className="field-error" id="error-preferredCallTime">{errors.preferredCallTime}</span>}
      </fieldset>}
      <details className="optional-info"><summary>Learning preferences (optional)</summary>
        {select('objective', 'Primary learning objective', objectives)}
        {select('timeline', 'Intended joining timeline', timelines)}
      </details>
      <div className="field consent-field">
        <label><input type="checkbox" id="dop-consent" required checked={fields.consent} onChange={event => change('consent', event.target.checked)} aria-invalid={Boolean(errors.consent)} aria-describedby={errors.consent ? 'error-consent' : undefined} /> <span>I agree that VLS Law Academy may process my registration and assessment information and contact me about admissions. See the <a href={academy.privacy}>Privacy Policy</a>.</span></label>
        {error('consent')}
      </div>
      <div className="field consent-field"><label><input type="checkbox" checked={fields.marketingConsent} onChange={e => change('marketingConsent', e.target.checked)} />Send me optional VLS programme promotions.</label></div>
    </fieldset>
    <div className="form-trap" aria-hidden="true"><label htmlFor="dop-website">Leave this field blank</label><input id="dop-website" name="website" tabIndex={-1} autoComplete="off" value={fields.website} onChange={event => change('website', event.target.value)} /></div>
    {serverMessage && <div className="form-message" role="alert">{serverMessage}</div>}
    <div className="form-actions">
      <button className="button" type="submit" disabled={busy}>{busy ? 'Registering…' : retry ? 'Retry registration' : 'Register & Start Assessment'}</button>
    </div>
    {canResume && !busy && <p><a className="text-link" href={route + '/assessment?resume=1'}>Resume a saved assessment</a></p>}
  </form>;
}
