import type { PaymentStatus } from '@/types/database'

/**
 * A payment's status in words a relative who is not "good with computers" will
 * understand, with a tone for colouring it.
 */
export function paymentStatusLabel(status: PaymentStatus): {
  label: string
  tone: 'good' | 'waiting' | 'bad' | 'neutral'
} {
  switch (status) {
    case 'pending':
      return { label: 'Confirming', tone: 'waiting' }
    case 'processing':
      return { label: 'Bank transfer in progress (3–5 days)', tone: 'waiting' }
    case 'succeeded':
      return { label: 'Paid', tone: 'good' }
    case 'pending_confirmation':
      return { label: 'Waiting for the treasurer to confirm', tone: 'waiting' }
    case 'rejected':
      return { label: 'Not received', tone: 'bad' }
    case 'failed':
      return { label: 'Did not go through', tone: 'bad' }
    case 'canceled':
      return { label: 'Cancelled', tone: 'neutral' }
    case 'refunded':
      return { label: 'Refunded', tone: 'neutral' }
    case 'partially_refunded':
      return { label: 'Partly refunded', tone: 'neutral' }
    case 'disputed':
      return { label: 'Disputed with your bank', tone: 'bad' }
  }
}
