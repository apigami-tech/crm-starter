// manifest.json is written by hand: this test keeps it in step with the routes of the server and the zod
// schemas of src/shared/actions.ts. It compares names and required fields, never bounds or descriptions.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import manifest from '../manifest.json'
import { CONNECTORS_ALIAS_PATH } from '@/client/connectors/ConnectorsPage'
import app from '@/server'
import { actions, type ActionName } from '@/shared/actions'
import { GMAIL_DOMAIN } from '@/shared/gmail'

type JsonSchema = {
  $ref?: string
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  anyOf?: JsonSchema[]
}
type Shape = { properties: Record<string, Shape>; required: string[] } | { items: Shape } | null

// The field names of a schema, at every depth, and which ones are required: what both sides must agree on.
const shapeOf = (schema: JsonSchema): Shape => {
  if (schema.$ref) return shapeOf(manifest.components.schemas[schema.$ref.split('/').at(-1) as keyof typeof manifest.components.schemas])
  // zod writes a nullable field as anyOf [the schema, null].
  if (schema.anyOf) return shapeOf(schema.anyOf.find((variant) => variant.type !== 'null') ?? {})
  if (schema.items) return { items: shapeOf(schema.items) }
  if (!schema.properties) return null
  return {
    properties: Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => [name, shapeOf(property)])),
    required: [...(schema.required ?? [])].sort(),
  }
}

const operations = Object.entries(manifest.paths).map(([path, { post }]) => ({ path, ...post }))
const actionNames = Object.keys(actions) as ActionName[]

describe('manifest.json', () => {
  it('declares exactly the actions of src/shared/actions.ts, each at /api/<operationId with "/" for ".">', () => {
    expect(operations.map((operation) => operation.operationId).sort()).toEqual([...actionNames].sort())
    for (const operation of operations) {
      expect(operation.path).toBe(`/api/${operation.operationId.replaceAll('.', '/')}`)
    }
  })

  it('declares exactly the routes the server answers under /api/', () => {
    // app.routes also lists the middleware, under the method ALL.
    const routes = app.routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api/'))
    expect(routes.map((route) => `${route.method} ${route.path}`).sort())
      .toEqual(operations.map((operation) => `POST ${operation.path}`).sort())
  })

  it.each(actionNames)('%s takes and answers the fields of its zod schemas', (actionName) => {
    const operation = operations.find((candidate) => candidate.operationId === actionName)!
    // `io: 'input'` describes what a caller sends: a field with a default is then optional, as in the manifest.
    expect(shapeOf(operation.requestBody.content['application/json'].schema as JsonSchema))
      .toEqual(shapeOf(z.toJSONSchema(actions[actionName].input, { io: 'input' }) as JsonSchema))
    expect(shapeOf(operation.responses['200'].content['application/json'].schema))
      .toEqual(shapeOf(z.toJSONSchema(actions[actionName].output) as JsonSchema))
  })

  it('offers as tools of its MCP server the actions an AI needs, and marks read-only those that change nothing', () => {
    const tools = operations.flatMap((operation) => {
      const marks: { is_mcp_tool?: boolean; is_read_only?: boolean } = ('x-apigami' in operation && operation['x-apigami']) || {}
      return marks.is_mcp_tool ? [`${operation.operationId}${marks.is_read_only ? ' (read-only)' : ''}`] : []
    })
    expect(tools.sort()).toEqual([
      'contact.create', 'contact.get (read-only)', 'contact.list (read-only)', 'contact.list_messages (read-only)',
      'contact.update', 'message.get (read-only)', 'person.list (read-only)', 'search.query (read-only)',
    ])
  })

  it('points its crons, its subscriptions, its alias and its side panel at what it declares', () => {
    const apigami = manifest['x-apigami']
    for (const { action } of [...apigami.crons, ...apigami.subscriptions]) {
      // Apigami runs both without a person's session: only an action under /api/internal/ is guarded for that.
      expect(action).toMatch(/^internal\./)
      expect(actionNames).toContain(action)
    }
    // An alias only opens a sub-app the version declares as mandatory.
    const mandatorySubappIds = apigami.subapps.filter((subapp) => !subapp.is_optional).map((subapp) => subapp.app_id)
    const aliasedAppIds = apigami.pages.flatMap((page) => page.alias?.app_id ?? [])
    expect(aliasedAppIds).toEqual(mandatorySubappIds)
    // The frame of the Connectors page loads the alias: any other path would be answered index.html, the CRM itself.
    expect(apigami.pages.filter((page) => page.alias).map((page) => page.page_url)).toEqual([CONNECTORS_ALIAS_PATH])
    // A side panel only shows on a site the app reaches through the browser, the one gmail.list_correspondents reads.
    const sidePanelDomains = apigami.pages.flatMap((page) => page.show_only_on_domains ?? [])
    expect(sidePanelDomains).toEqual([GMAIL_DOMAIN])
    expect(apigami.domains).toEqual([{ domain: GMAIL_DOMAIN, via: 'extension' }])
  })
})
