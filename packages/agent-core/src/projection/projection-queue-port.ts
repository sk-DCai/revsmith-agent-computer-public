import {
  type ProjectionItemKind,
  ProjectionItemKindSchema,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
} from "@revsmith/capability-protocol";

export {
  type ProjectionItemKind,
  ProjectionItemKindSchema,
  type ProjectionQueueItem,
  ProjectionQueueItemSchema,
};

/**
 * Structural queue result accepted by agent-core projection code.
 *
 * Concrete queues may use richer result implementations internally. Core should
 * not import a runtime package just to consume a queue, so this port depends
 * only on the tiny surface core actually needs: `isOk`, `isErr`, and optional
 * `value`/`error` payloads.
 */
export interface ProjectionQueueResult<T = void, E = unknown> {
  readonly value?: T;
  readonly error?: E;
  isOk(): boolean;
  isErr(): boolean;
}

export interface ProjectionFlushOptions {
  readonly maxBatch?: number;
}

export interface ProjectionFlushResult {
  readonly flushed: number;
  readonly failed: number;
}

export type ProjectionFlushHandler = (
  items: ReadonlyArray<ProjectionQueueItem>,
) => Promise<ProjectionQueueResult<void, unknown>>;

export interface ProjectionQueuePort {
  enqueue(
    item: ProjectionQueueItem,
  ): Promise<ProjectionQueueResult<void, unknown>>;
  flush(
    handler: ProjectionFlushHandler,
    opts?: ProjectionFlushOptions,
  ): Promise<ProjectionQueueResult<ProjectionFlushResult, unknown>>;
  deadCount(): Promise<ProjectionQueueResult<number, unknown>>;
}
