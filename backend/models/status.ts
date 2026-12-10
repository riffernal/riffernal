import { pingDatabase } from "../db/index.ts";
import pkg from "../../package.json";

export type DbState = "ok" | "unreachable";

export interface StatusReport {
  status: "ok" | "error";
  db: DbState;
  version: string;
}

export function getStatus(): StatusReport {
  try {
    pingDatabase();
    return { status: "ok", db: "ok", version: pkg.version };
  } catch (err) {
    console.error(err);
    return { status: "error", db: "unreachable", version: pkg.version };
  }
}
