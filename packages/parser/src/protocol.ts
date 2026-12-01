import type { ParseStage } from "./build-replay";

export interface WorkerRequest {
  id: number;
  demo: ArrayBuffer;
  source: string;
  parserRev: string;
}

export type WorkerResponse =
  | { id: number; kind: "stage"; stage: ParseStage }
  | { id: number; kind: "done"; replay: ArrayBuffer }
  | { id: number; kind: "error"; message: string };
