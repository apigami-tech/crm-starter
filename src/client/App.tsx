import { useQuery } from '@tanstack/react-query'
import { BrowserRouter, Route, Routes } from 'react-router'
import { actionQuery, errorMessageOf, httpStatusOf } from './api'
import { Button } from './components/ui/button'
import { ConnectorsPage } from './connectors/ConnectorsPage'
import { ContactSheet } from './contacts/ContactSheet'
import { ContactsPage } from './contacts/ContactsPage'
import { GmailPanel } from './gmail/GmailPanel'
import { Layout } from './Layout'
import { TeamPage } from './team/TeamPage'

const Notice = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mx-auto flex min-h-svh max-w-sm flex-col items-start justify-center gap-3 px-4">
    <h1 className="text-lg font-semibold">{title}</h1>
    {children}
  </div>
)

// Nothing is shown before the server has let the person in: me.get is refused for whoever is not on the team.
export const App = () => {
  const me = useQuery(actionQuery('me.get', {}))

  if (me.isPending) return null
  if (me.isError && httpStatusOf(me.error) === 403) {
    return (
      <Notice title="You are not on this team">
        <p className="text-sm text-muted-foreground">{errorMessageOf(me.error)} Ask a member of the team to invite you.</p>
      </Notice>
    )
  }
  if (me.isError) {
    return (
      <Notice title="The CRM did not load">
        <p className="text-sm text-muted-foreground">{errorMessageOf(me.error)}</p>
        <Button variant="outline" onClick={() => me.refetch()}>Try again</Button>
      </Notice>
    )
  }

  // Every route is served by index.html. None may start with /api/, which belongs to the server.
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<ContactsPage />}>
            <Route path="contacts/:id" element={<ContactSheet />} />
          </Route>
          <Route path="/team" element={<TeamPage />} />
          {/* The hub's page in a frame. /connectors itself has no route: Apigami answers it, in that frame. */}
          <Route path="/settings/connectors" element={<ConnectorsPage />} />
        </Route>
        {/* The side panel on Gmail is too narrow for the header. */}
        <Route path="/gmail" element={<GmailPanel />} />
      </Routes>
    </BrowserRouter>
  )
}
