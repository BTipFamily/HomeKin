import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { GuideNote, H2, P, Screen, Step, Steps, UI } from '@/components/guides'
import type { GuideMeta } from '@/lib/guides/types'

export const meta: GuideMeta = {
  slug: 'creating-a-reunion',
  title: 'Creating a reunion',
  summary: 'Start a reunion before you know when or where it is.',
  section: 'planning',
  role: 'committee',
}

export default function Guide() {
  return (
    <>
      <P>
        HomeKin lets you create a reunion with <strong>no dates at all</strong>. Name it first,
        then settle the date and the place on the planning page when you are ready.
      </P>
      <P>
        Start from <UI>New Reunion</UI> on the dashboard or in the reunion switcher.
      </P>

      <Steps>
        <Step n={1} title="The basics">
          <p>
            A name, an optional description, a host city, and a year. Only the name and year are
            required, and the year defaults to next year.
          </p>
          <Screen label="New reunion — basics">
            <div className="max-w-lg space-y-3">
              <div className="space-y-1">
                <Label>Reunion Name *</Label>
                <Input defaultValue="Carter Family Reunion" readOnly />
              </div>
              <div className="space-y-1">
                <Label>Description</Label>
                <Textarea defaultValue="Our first one since 2019." readOnly />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>Host City</Label>
                  <Input defaultValue="Atlanta, GA" readOnly />
                </div>
                <div className="space-y-1">
                  <Label>Year *</Label>
                  <Input defaultValue="2027" readOnly />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                You set the exact dates next, on the planning page.
              </p>
              <Button>Continue</Button>
            </div>
          </Screen>
          <p>
            Host city is worth filling in even as a guess — it sets the cost-of-living baseline the
            budget estimator uses, and it centres the travel map.
          </p>
        </Step>

        <Step n={2} title="Review and create">
          <p>
            Confirm what you typed and press <UI>Create reunion</UI>. You land straight on the
            planning page, because a date and a place are the next things to settle.
          </p>
        </Step>
      </Steps>

      <GuideNote variant="tip" title="Tell the family nothing is booked">
        <p>
          The most common worry when a reunion appears is that a decision has already been made
          without them. It hasn&apos;t — at this point the reunion has no dates and no events. Say
          so in the chat or an announcement, and ask which dates would suit people.
        </p>
      </GuideNote>

      <H2>What happens next</H2>
      <P>
        The reunion opens in its <em>planning</em> stage. Use the planning page to settle the date
        and the place. Events, signups and money all come after that.
      </P>
    </>
  )
}
