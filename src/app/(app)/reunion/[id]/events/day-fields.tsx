import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatAgendaDay } from '@/lib/agenda'

/**
 * Date, time, and — when the reunion has its dates set — the other days the
 * activity runs on. Each ticked day posts as `extra_dates`; the server drops
 * whichever is also the first day (`readExtraDates`), so ticking it does no
 * harm.
 */
export function DayFields({
  days,
  defaultDate,
  defaultTime,
  defaultExtraDates = [],
}: {
  /** Every day of the reunion; empty when its dates are not set yet. */
  days: string[]
  defaultDate?: string
  defaultTime?: string
  defaultExtraDates?: string[]
}) {
  const extra = new Set(defaultExtraDates)
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="date">{days.length > 1 ? 'First day *' : 'Date *'}</Label>
          <Input id="date" name="date" type="date" required defaultValue={defaultDate} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="time">Time</Label>
          <Input id="time" name="time" type="time" defaultValue={defaultTime} />
        </div>
      </div>

      {days.length > 1 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Also happening on</legend>
          <p className="text-xs text-muted-foreground">
            Same time each day. One signup and one price cover every day.
          </p>
          <div className="flex flex-wrap gap-2">
            {days.map((day) => (
              <label
                key={day}
                className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
              >
                <input
                  type="checkbox"
                  name="extra_dates"
                  value={day}
                  defaultChecked={extra.has(day)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {formatAgendaDay(day)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </>
  )
}
