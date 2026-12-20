import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { GuideNote, H2, P, Screen, Step, Steps, UI } from '@/components/guides'
import type { GuideMeta } from '@/lib/guides/types'

export const meta: GuideMeta = {
  slug: 'settling-date-and-place',
  title: 'Settling the date and place',
  summary: 'Shortlist the places you are considering, then set the date and the place.',
  section: 'planning',
  role: 'committee',
}

export default function Guide() {
  return (
    <>
      <P>
        The planning page is where the committee decides when and where the reunion happens. The
        budget, the timeline and the events all depend on those two answers.
      </P>
      <P>
        This page is for the committee and admins only. To find out what suits the family, ask in
        chat or send a survey.
      </P>

      <Steps>
        <Step n={1} title="Shortlist the places">
          <p>
            Type each place worth considering into the box and press <UI>Add</UI>. Shortlisted
            places appear in their own list with an <UI>×</UI> to remove.
          </p>
        </Step>

        <Step n={2} title="Settle it">
          <p>
            The form at the bottom takes a start date, an end date and one of the shortlisted
            places. Saving records the dates, recalculates the reunion&apos;s year from them, puts
            the location on the map, and moves a draft reunion into planning.
          </p>
          <Screen label="Planning — settle the date and place">
            <div className="flex max-w-lg flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Start date</Label>
                <Input defaultValue="2027-07-09" className="h-9" readOnly />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">End date</Label>
                <Input defaultValue="2027-07-13" className="h-9" readOnly />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Place</Label>
                <Input defaultValue="Atlanta, GA" className="h-9" readOnly />
              </div>
              <Button>Settle it</Button>
            </div>
          </Screen>
        </Step>
      </Steps>

      <GuideNote title="Vote counts are shown, but nobody can vote yet">
        <p>
          Shortlisted places display a vote count, and the machinery behind it works — but no page
          currently gives family members a way to cast one. Treat the shortlist as the
          committee&apos;s own working list, and gather opinions in chat or an announcement
          instead.
        </p>
      </GuideNote>

      <H2>Changing your mind later</H2>
      <P>
        Nothing here is one-way. Run it again with different dates and it simply saves the new
        ones. The dates can also be edited directly on the Manage Reunion page — worth knowing,
        because the start date is what the planning timeline counts backwards from.
      </P>
    </>
  )
}
