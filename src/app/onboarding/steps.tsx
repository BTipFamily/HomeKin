import { Check } from 'lucide-react'
import { ONBOARDING_STEPS, type OnboardingStep } from '@/lib/onboarding'

/** Where the organizer is: done steps ticked, the current one highlighted. */
export function OnboardingSteps({ current }: { current: OnboardingStep }) {
  const index = ONBOARDING_STEPS.findIndex((s) => s.key === current)
  return (
    <ol className="mb-6 flex items-center justify-between gap-2 text-xs" aria-label="Setup steps">
      {ONBOARDING_STEPS.map((step, i) => {
        const done = i < index
        const active = i === index
        return (
          <li
            key={step.key}
            className="flex flex-1 flex-col items-center gap-1 text-center"
            aria-current={active ? 'step' : undefined}
          >
            <span
              className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-medium ${
                done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : active
                    ? 'border-primary text-primary'
                    : 'border-muted-foreground/30 text-muted-foreground'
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
