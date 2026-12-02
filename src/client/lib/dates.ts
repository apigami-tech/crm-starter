/** A date with no time of day, `YYYY-MM-DD`: the same day for every reader, so it is never shifted to a time zone. */
export const formatDateOnly = (dateOnly: string) =>
  new Date(`${dateOnly}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })

/** An instant the server wrote in UTC, shown in the time zone of the person looking. */
export const formatInstant = (instant: string) =>
  new Date(instant).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
