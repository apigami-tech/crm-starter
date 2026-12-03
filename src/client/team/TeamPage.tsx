import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { actionQuery, api, errorMessageOf } from '@/client/api'
import { Button } from '@/client/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/client/components/ui/dialog'
import { Input } from '@/client/components/ui/input'
import { Label } from '@/client/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/client/components/ui/table'
import type { Person } from '@/shared/people'

/** The people who may open the CRM. Any of them invites by email, and removes anyone but themself. */
export const TeamPage = () => {
  const me = useQuery(actionQuery('me.get', {}))
  const people = useQuery(actionQuery('person.list', {}))
  // Removing cannot be undone and takes the person's contacts their owner: it is confirmed first.
  const [personToRemove, setPersonToRemove] = useState<Person | null>(null)
  // An invitation sends no message: the person gets in by the connect link, which signs them in first.
  const connectLink = useQuery({
    queryKey: ['connect-link'],
    queryFn: async () => `https://app.apigami.com/connect?app_id=${(await apigami.ready()).app_id}`,
  }).data

  const invitePerson = useMutation({ mutationFn: (email: string) => api('person.invite', { email }) })
  const removePerson = useMutation({
    mutationFn: (person: Person) => api('person.remove', { id: person.id }),
    onSuccess: () => setPersonToRemove(null),
  })

  return (
    <div className="mx-auto grid max-w-3xl gap-6">
      <h1 className="text-lg font-semibold">Team</h1>

      <form
        className="grid gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          invitePerson.mutate(String(new FormData(form).get('email')), {
            onSuccess: ({ person }) => {
              form.reset()
              toast(`${person.email} is invited`)
            },
          })
        }}
      >
        <Label htmlFor="invited-email">Invite by email</Label>
        <div className="flex gap-2">
          <Input
            id="invited-email"
            name="email"
            type="email"
            required
            autoComplete="off"
            placeholder="name@company.com"
            className="sm:max-w-xs"
            aria-invalid={invitePerson.isError}
          />
          <Button type="submit" disabled={invitePerson.isPending}>Invite</Button>
        </div>
        {invitePerson.isError && <p role="alert" className="text-sm text-destructive">{errorMessageOf(invitePerson.error)}</p>}
        {connectLink && (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            An invited person signs in with that email at <span className="break-all text-foreground">{connectLink}</span>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="px-0"
              onClick={() => navigator.clipboard.writeText(connectLink).then(() => toast('Link copied'))}
            >
              Copy
            </Button>
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Colleagues of your Apigami team can open the link. Anyone else cannot while the application is private:
          ask your AI assistant to open it to people who have the link.
        </p>
      </form>

      {people.isPending && <p className="text-sm text-muted-foreground">Loading the team…</p>}
      {people.isError && (
        <div className="grid justify-items-start gap-3 text-sm">
          <p role="alert">{errorMessageOf(people.error)}</p>
          <Button variant="outline" size="sm" onClick={() => people.refetch()}>Try again</Button>
        </div>
      )}
      {people.isSuccess && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Name</TableHead>
              <TableHead className="hidden sm:table-cell">Email</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.data.people.map((person) => (
              <TableRow key={person.id} className="h-12">
                <TableCell className="max-w-48 truncate font-medium">
                  {person.name ?? person.email}
                  {person.id === me.data?.person.id && <span className="font-normal text-muted-foreground"> (you)</span>}
                  {!person.has_joined && <span className="font-normal text-muted-foreground"> · invited</span>}
                </TableCell>
                <TableCell className="hidden text-muted-foreground sm:table-cell">{person.email}</TableCell>
                <TableCell className="text-right">
                  {person.id !== me.data?.person.id && (
                    <Button variant="ghost" size="sm" onClick={() => setPersonToRemove(person)}>Remove</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={personToRemove !== null} onOpenChange={(isOpen) => { if (!isOpen) setPersonToRemove(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {personToRemove?.name ?? personToRemove?.email}?</DialogTitle>
            <DialogDescription>
              They can no longer open the CRM, and the contacts they own are left without an owner.
            </DialogDescription>
          </DialogHeader>
          {removePerson.isError && <p role="alert" className="text-sm text-destructive">{errorMessageOf(removePerson.error)}</p>}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button
              variant="destructive"
              disabled={removePerson.isPending}
              onClick={() => { if (personToRemove) removePerson.mutate(personToRemove) }}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
