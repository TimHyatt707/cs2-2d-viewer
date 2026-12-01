import type { ParseStage } from "./build-replay";

export interface WorkerRequest {
  id: number;
  demo: ArrayBuffer;
  source: string;
  parserRev: string;
  /** Set when `demo` is still compressed; the worker unpacks it first. */
  compression?: "bz2";
}

export type WorkerResponse =
  | { id: number; kind: "stage"; stage: ParseStage | "unpacking" }
  | { id: number; kind: "done"; replay: ArrayBuffer }
  | { id: number; kind: "error"; message: string };
