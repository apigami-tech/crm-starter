import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, useMatch } from 'react-router'
import { actionQuery } from '@/client/api'
import { Toaster } from '@/client/components/ui/sonner'
import { cn } from '@/client/lib/utils'
import { SearchPalette } from '@/client/search/SearchPalette'

const NavigationLink = ({ to, isCurrent, children }: { to: string; isCurrent: boolean; children: string }) => (
  <Link
    to={to}
    aria-current={isCurrent ? 'page' : undefined}
    className={cn(
      'rounded-md px-2.5 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground',
      isCurrent && 'bg-muted text-foreground',
    )}
  >
    {children}
  </Link>
)

export const Layout = () => {
  // One useMatch per page. Contacts is the list at / and the sheet of a contact at /contacts/:id.
  const isOnContactList = useMatch('/') !== null
  const isOnContactSheet = useMatch('/contacts/:id') !== null
  const isOnTeam = useMatch('/team') !== null
  const isOnConnectors = useMatch('/settings/connectors') !== null
  // Read for its effect on the server: opening the CRM is what tells it of a mailbox attached on Connectors.
  useQuery(actionQuery('mailbox.list', {}))
  return (
    <div className="min-h-svh">
      <header className="flex h-14 items-center gap-6 border-b px-4 sm:px-6">
        <span className="text-sm font-semibold">CRM</span>
        <nav className="flex items-center gap-1" aria-label="Main">
          <NavigationLink to="/" isCurrent={isOnContactList || isOnContactSheet}>Contacts</NavigationLink>
          <NavigationLink to="/team" isCurrent={isOnTeam}>Team</NavigationLink>
          <NavigationLink to="/settings/connectors" isCurrent={isOnConnectors}>Connectors</NavigationLink>
        </nav>
        <SearchPalette />
      </header>
      <main className="px-4 py-6 sm:px-6">
        <Outlet />
      </main>
      <Toaster />
    </div>
  )
}
