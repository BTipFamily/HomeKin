// The one call to Claude, for the agenda draft. Server only: the browser gets
// the checked suggestions from the action, never this module or the key.

import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import {
  AGENDA_SYSTEM_PROMPT,
  SUGGESTION_KINDS,
  type AgendaBrief,
  type RawSuggestion,
} from '@/lib/agenda-ai'

const Reply = z.object({
  items: z.array(
    z.object({
      activity_ref: z.string().nullable().describe('The ref from activities_to_place, or null'),
      name: z.string(),
      kind: z.enum(SUGGESTION_KINDS),
      date: z.string().describe('YYYY-MM-DD, one of the given days'),
      start_time: z.string().describe('HH:MM, 24-hour'),
      duration_minutes: z.number().describe('Whole minutes'),
      why: z.string().describe('One sentence for the committee'),
    })
  ),
})

/** Under the agenda page's maxDuration, so the committee gets a message, not a cut-off. */
const TIMEOUT_MS = 100_000

export const NOT_SET_UP =
  'AI drafting is not set up yet. It needs an Anthropic API key (ANTHROPIC_API_KEY) in the hosting settings.'

/** A failure with a message already written for the committee. */
export class AgendaAiError extends Error {}

/**
 * Locally the SDK can also use a Claude Console sign-in, so only the deployed
 * app can tell from the key alone. Checked first there, so a missing key does
 * not use up one of the day's drafts.
 */
export function agendaAiMissingKey(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV === 'production' && !env.ANTHROPIC_API_KEY
}

function explain(error: unknown): AgendaAiError {
  if (error instanceof AgendaAiError) return error
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return new AgendaAiError(
      'The Anthropic API key was not accepted. Check ANTHROPIC_API_KEY in the hosting settings.'
    )
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AgendaAiError('The AI service is busy right now. Try again in a few minutes.')
  }
  if (
    error instanceof Anthropic.APIUserAbortError ||
    error instanceof Anthropic.APIConnectionTimeoutError
  ) {
    return new AgendaAiError('The draft took too long and was stopped. Try again.')
  }
  if (error instanceof Anthropic.APIError) {
    // Out of credit arrives as a 400 or 402, which only the account owner can fix.
    if (error.status === 402 || /credit balance/i.test(error.message)) {
      return new AgendaAiError(
        'The Anthropic account has no credit left. Add some in the Claude Console under Billing.'
      )
    }
    return new AgendaAiError('The AI service could not be reached. Try again in a few minutes.')
  }
  // With no key and no sign-in the SDK refuses before sending anything.
  if (error instanceof Anthropic.AnthropicError && /authentication method|credentials/i.test(error.message)) {
    return new AgendaAiError(NOT_SET_UP)
  }
  return new AgendaAiError('The draft could not be made. Try again.')
}

/**
 * Asks for a draft and returns its items, shaped but not yet checked against
 * the reunion (see readSuggestions). Throws AgendaAiError for every failure.
 *
 * `create` rather than `parse`: parse throws on a reply that was cut short or
 * refused before stop_reason can be read, which would lose the reason.
 */
export async function requestAgendaDraft(
  brief: AgendaBrief,
  makeClient: () => Pick<Anthropic, 'beta'> = () => new Anthropic({ maxRetries: 1 })
): Promise<RawSuggestion[]> {
  try {
    const response = await makeClient().beta.messages.create(
      {
        model: 'claude-opus-5-5',
        max_tokens: 16_000,
        system: AGENDA_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(brief) }],
        output_config: { effort: 'medium', format: betaZodOutputFormat(Reply) },
        // If a safety check declines the request, the API retries it on another
        // Claude model inside the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      // The signal covers the retry as well; timeout alone is per attempt.
      { timeout: TIMEOUT_MS, signal: AbortSignal.timeout(TIMEOUT_MS) }
    )

    if (response.stop_reason === 'refusal') {
      throw new AgendaAiError('The AI declined to draft this agenda. You can still add events yourself.')
    }
    if (response.stop_reason === 'max_tokens') {
      throw new AgendaAiError('The draft came back unfinished. Try again.')
    }
    // The last text block: after a fallback an unfinished one can come first.
    const text = response.content.findLast((block) => block.type === 'text')?.text ?? ''
    return Reply.parse(JSON.parse(text)).items
  } catch (error) {
    const explained = explain(error)
    if (explained !== error) {
      // Status and type only. The brief and reply hold the family's plans.
      console.error('agenda draft failed', {
        name: error instanceof Error ? error.constructor.name : typeof error,
        status: error instanceof Anthropic.APIError ? error.status : undefined,
      })
    }
    throw explained
  }
}
