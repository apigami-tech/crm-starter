/** The path of the alias in manifest.json: Apigami answers it with the hub's home, the CRM never serves it. */
export const CONNECTORS_ALIAS_PATH = '/connectors'

/**
 * The hub's own page, framed in the CRM. Its sign-in card and its session come from Apigami; a browser that
 * keeps no session in a frame (Firefox, Safari before 26.2) follows the link, which opens the same page in a tab.
 */
export const ConnectorsPage = () => (
  // Fills the window under the header (3.5rem) and the padding of <main> (3rem): the frame scrolls, not the page.
  <div className="mx-auto flex h-[calc(100svh-6.5rem)] min-h-96 max-w-6xl flex-col gap-4">
    <div className="flex items-baseline justify-between gap-4">
      <h1 className="text-lg font-semibold">Connectors</h1>
      <a
        href={CONNECTORS_ALIAS_PATH}
        target="_blank"
        rel="noreferrer"
        className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        Open in a tab
      </a>
    </div>
    <iframe src={CONNECTORS_ALIAS_PATH} title="Connectors" className="min-h-0 w-full flex-1 rounded-md border" />
  </div>
)
