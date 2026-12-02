// The application's SQLite database, `env.DB`, as Apigami hands it: the members of its API this app uses.
// A statement is always a literal string with numbered markers (?1, ?2), never assembled from pieces.

export type DatabaseResult<Row> = { results: Row[] }

export type DatabaseStatement = {
  /** Fills ?1, ?2… in order. A value is a scalar: a list of ids goes as one JSON string, read by json_each. */
  bind: (...values: (string | number | null)[]) => DatabaseStatement
  all: <Row = Record<string, unknown>>() => Promise<DatabaseResult<Row>>
  first: <Row = Record<string, unknown>>() => Promise<Row | null>
  run: () => Promise<unknown>
}

export type Database = {
  prepare: (sql: string) => DatabaseStatement
  /** Runs the statements as one transaction, all of them or none, and answers one result per statement. */
  batch: <Row = Record<string, unknown>>(statements: DatabaseStatement[]) => Promise<DatabaseResult<Row>[]>
}
