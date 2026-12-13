import { Check } from 'lucide-react'
import { ONBOARDING_STEPS, type OnboardingStep } from '@/lib/onboarding'

/** Where the organizer is: done steps ticked, the current one highlighted. */
export function OnboardingSteps({ current }: { current: OnboardingStep }) {
  const index = ONBOARDING_STEPS.findIndex((s) => s.key === current)
  return (
    <ol className="mb-6 flex items-start justify-between text-xs" aria-label="Setup steps">
      {ONBOARDING_STEPS.map((step, i) => {
        const done = i < index
        const active = i === index
        return (
          <li
            key={step.key}
            className="relative flex flex-1 flex-col items-center gap-1.5 text-center"
            aria-current={active ? 'step' : undefined}
          >
            {/* The line to the previous step, filled once this one is reached. */}
            {i > 0 && (
              <span
                className={`absolute right-1/2 top-4 h-0.5 w-full -translate-y-1/2 ${
                  i <= index ? 'bg-primary' : 'bg-border'
                }`}
                aria-hidden
              />
            )}
            <span
              className={`relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-semibold ${
                done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : active
                    ? 'border-primary bg-card text-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.15)]'
                    : 'border-border bg-card text-muted-foreground'
              }`}
            >
              {done ? <Check className="h-4 w-4" /> : i + 1}
            </span>
            <span className={active ? 'font-medium text-foreground' : 'text-muted-foreground'}>
              {step.label}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
