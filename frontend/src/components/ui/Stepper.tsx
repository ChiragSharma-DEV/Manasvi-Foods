export function Stepper({
  steps,
  currentStep,
}: {
  steps: Array<{ key: string; label: string }>;
  currentStep: string;
}) {
  const currentIdx = steps.findIndex((s) => s.key === currentStep);
  return (
    <div className="stepper" role="list" aria-label="Order progress">
      {steps.map((step, idx) => {
        const cls = idx < currentIdx ? 'done' : idx === currentIdx ? 'current' : '';
        return (
          <div
            key={step.key}
            role="listitem"
            aria-current={idx === currentIdx ? 'step' : undefined}
            className={`step-pill ${cls}`}
          >
            {idx < currentIdx ? `✓ ${step.label}` : step.label}
          </div>
        );
      })}
    </div>
  );
}
