export function canResumeAssessment(application: { assessment_status?: string } | null | undefined) {
  return Boolean(application && application.assessment_status !== 'completed');
}
