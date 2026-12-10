declare module "bun:sqlite" {
  export type SQLQueryBindings = string | number | bigint | boolean | null | Uint8Array;

  export interface Query {
    run(...bindings: SQLQueryBindings[]): { changes: number; lastInsertRowid: number | bigint };
    get(...bindings: SQLQueryBindings[]): unknown;
    all(...bindings: SQLQueryBindings[]): unknown[];
  }

  export class Database {
    constructor(path: string);
    query(sql: string): Query;
    exec(sql: string): void;
    transaction<Args extends unknown[], Result>(run: (...args: Args) => Result): (...args: Args) => Result;
    close(): void;
  }
}
