export {
  ChannelScopeSchema,
  ConversationScopeSchema,
  EmployeeDigestsScopeSchema,
  EmployeeScopeSchema,
  MemoryScopeSchema,
  namespace,
  OrgScopeSchema,
  ProjectScopeSchema,
  TaskScopeSchema,
  UserScopeSchema,
  type MemoryScope,
} from "./memory/scope.js";

export {
  MEMORY_CATEGORY_VALUES,
  MEMORY_MODALITY_VALUES,
  MEMORY_TYPE_VALUES,
  MEMORY_WRITTEN_BY_VALUES,
  MemoryCategorySchema,
  MemoryItemDraftSchema,
  MemoryItemSchema,
  MemoryModalitySchema,
  MemorySearchParamsSchema,
  MemoryTypeSchema,
  MemoryWrittenBySchema,
  type ListByScopeOptions,
  type MemoryCategory,
  type MemoryItem,
  type MemoryItemDraft,
  type MemoryModality,
  type MemorySearchParams,
  type MemoryStorePort,
  type MemoryType,
  type MemoryWrittenBy,
  type SupersedeResult,
} from "./memory/memory-store-port.js";

export {
  createInMemoryMemoryStore,
  type InMemoryMemoryStoreOptions,
} from "./memory/in-memory-memory-store.js";

export {
  ALWAYS_LOADED_BUDGET_CHARS,
  applyStructuredFilter,
  enforceAlwaysLoadedBudget,
  MEMORY_TYPE_WEIGHT,
  scoreMemory,
  STRUCTURED_RETRIEVAL_MAX_ITEMS,
  type AlwaysLoadedBudget,
  type MemoryScoringInput,
  type StructuredRetrievalRequest,
} from "./memory/retrieval/retrieval-policy.js";

export {
  selectMemoriesForContext,
  type SelectMemoriesForContextInput,
} from "./memory/retrieval/select-memories.js";

export { err, ok, type Result } from "./memory/write/result.js";

export {
  containsSensitiveData,
  type SensitiveDetectionResult,
} from "./memory/write/redact-sensitive.js";

export {
  applyWrite,
  evaluateWrite,
  type WritePolicyDecision,
  type WritePolicyError,
  type WritePolicyInput,
} from "./memory/write/write-policy.js";

export {
  applySupersede,
  evaluateSupersede,
  type AppliedSupersede,
  type SupersedeDecision,
  type SupersedeError,
  type SupersedeInput,
} from "./memory/write/supersede-policy.js";

export {
  ConsolidationInputSchema,
  type ConsolidationInput,
} from "./memory/consolidate/consolidation-input-schema.js";

export {
  ConsolidationModelOutputSchema,
  ConsolidationOpSchema,
  type ConsolidationModelOutput,
  type ConsolidationOp,
} from "./memory/consolidate/consolidation-output-schema.js";

export type {
  ModelRoutingPort,
  ModelRoutingRequest,
  ModelRoutingResult,
} from "./memory/consolidate/model-routing-port.js";

export {
  runMemoryConsolidation,
  type ConsolidationApplyKind,
  type ConsolidationApplyResult,
  type ConsolidationDeps,
  type ConsolidationSummary,
} from "./memory/consolidate/run-memory-consolidation.js";
