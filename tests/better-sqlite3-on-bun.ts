import { Database as BunDatabase, type Query, type SQLQueryBindings } from "bun:sqlite";

type Bindings = SQLQueryBindings[];

class Statement {
  constructor(private readonly query: Query) {}

  run(...bindings: Bindings) {
    return this.query.run(...bindings);
  }

  get(...bindings: Bindings) {
    return this.query.get(...bindings) ?? undefined;
  }

  all(...bindings: Bindings) {
    return this.query.all(...bindings);
  }
}

export default class Database {
  open = true;
  private readonly database: BunDatabase;

  constructor(path: string) {
    this.database = new BunDatabase(path);
  }

  pragma(statement: string) {
    return this.database.query(`PRAGMA ${statement}`).all();
  }

  exec(sql: string) {
    this.database.exec(sql);
    return this;
  }

  prepare(sql: string) {
    return new Statement(this.database.query(sql));
  }

  transaction<Args extends unknown[], Result>(run: (...args: Args) => Result) {
    return this.database.transaction(run);
  }

  close() {
    this.open = false;
    this.database.close();
  }
}
