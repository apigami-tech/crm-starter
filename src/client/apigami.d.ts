// apigami.js, loaded by index.html before the app: the members this app uses.
declare const apigami: {
  /** Resolves once the page knows which person it serves; a visitor is sent to connect first. */
  ready(): Promise<{ app_id: string }>
  /** Calls an action by its operationId. Rejects with an error carrying `status` and `body` on any non-2xx answer. */
  call(action: string, input: unknown): Promise<unknown>
  /**
   * In the side panel, the address of the tab it is open on and its id, which is null when Apigami names no
   * tab; both null on a full page. Null before the first message.
   */
  state: { url: string | null; tab_id: number | null } | null
  /** Calls `listener` at each later change of the tab or of its address, never for the state already held. */
  onChange(listener: (state: { url: string | null; tab_id: number | null }) => void): () => void
}
