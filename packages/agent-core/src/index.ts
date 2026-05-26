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

export {
  EmployeeRuntimeConfigSchema,
  type EmployeeRuntimeConfig,
} from "./employees/types.js";

export {
  buildRuntimeIdentityContext,
  RuntimeIdentityContextSchema,
  type BuildRuntimeIdentityContextInput,
  type RuntimeIdentityContext,
} from "./employees/identity-context.js";

export {
  createEmployeeRuntime,
  type EmployeeIdentityOverrides,
  type EmployeeRuntime,
} from "./employees/factory.js";

export {
  PROMPT_FRAGMENT_COUNT_MAX,
  PROMPT_FRAGMENT_TEXT_MAX_CHARS,
  PROMPT_FRAGMENT_TOOL_NAME_MAX_CHARS,
  PROMPT_FRAGMENT_TOOL_NAMES_MAX,
  PromptFragmentKindSchema,
  PromptFragmentSchema,
  type ActiveWorkFragment,
  type ContextTailFragment,
  type DesignSystemFragment,
  type MemoryDigestFragment,
  type PendingApprovalsFragment,
  type PromptFragment,
  type PromptFragmentKind,
  type RunningBriefFragment,
  type SystemRulesFragment,
  type ToolIntroFragment,
} from "./prompts/prompt-fragment.js";

export {
  createPromptRegistry,
  DEFAULT_EMPLOYEE_TEMPLATE,
  PromptTemplateSchema,
  type PromptRegistry,
  type PromptTemplate,
} from "./prompts/prompt-registry.js";

export {
  buildActiveWorkFragment,
  buildContextTailFragment,
  buildDesignSystemFragment,
  buildMemoryDigestFragment,
  buildPendingApprovalsFragment,
  buildRunningBriefFragment,
  buildSystemRulesFragment,
  buildToolIntroFragment,
  type ActiveWorkTask,
  type ContextTailMessage,
  type MemoryDigestItem,
  type PendingApproval,
} from "./prompts/fragment-builders.js";

export {
  buildSystemPrompt,
  type BuildSystemPromptInput,
  type BuildSystemPromptOptions,
} from "./prompts/build-system-prompt.js";

export {
  attachmentSupportedNatively,
  classifyMime,
  getModelCapabilities,
  type MimeKind,
  type ModelCapabilities,
} from "./model-routing/model-capabilities.js";

export {
  ChosenModelSchema,
  MODEL_PROVIDER_VALUES,
  ModelProviderIdSchema,
  type ChosenModel,
  type ModelProviderId,
} from "./model-routing/chosen-model.js";

export {
  MEDIA_KIND_VALUES,
  MediaKindSchema,
  MODEL_TASK_KIND_VALUES,
  ModelSelectionRequestSchema,
  ModelTaskKindSchema,
  type MediaKind,
  type ModelSelectionRequest,
  type ModelTaskKind,
} from "./model-routing/model-routing-request.js";

export { selectModel } from "./model-routing/select-model.js";

export {
  ModelInvokeInputSchema,
  ModelInvokeMessageSchema,
  ModelInvokeResultSchema,
  ModelInvokeUsageSchema,
  type ModelInvokeInput,
  type ModelInvokeMessage,
  type ModelInvokeResult,
  type ModelInvokeStopWhen,
  type ModelInvokeUsage,
  type ModelInvokerPort,
} from "./model-routing/model-invoker-port.js";

export {
  createDefaultModelRoutingPort,
  type CreateDefaultModelRoutingPortOptions,
} from "./model-routing/default-model-routing-port.js";

export {
  CredentialTypeSchema,
  type CredentialType,
} from "./credentials/credential-type.js";

export {
  CredentialRequestSchema,
  type CredentialRequest,
} from "./credentials/credential-request.js";

export {
  CredentialBrokerErrorSchema,
  CredentialResultSchema,
  type CredentialBrokerError,
  type CredentialResult,
} from "./credentials/credential-result.js";

export type { CredentialBrokerPort } from "./credentials/credential-broker-port.js";

export type { OsKeychainPort } from "./credentials/os-keychain-port.js";

export {
  createInMemoryCredentialBroker,
  type InMemoryCredentialBrokerOptions,
} from "./credentials/in-memory-credential-broker.js";

export {
  isTransient,
  ProjectionErrorSchema,
  toProjectionError,
  type ProjectionError,
} from "./projection/projection-error.js";

export {
  buildIdempotencyKey,
  isIdempotencyKey,
  ProjectionContextSchema,
  type ConvexProjectionWriter,
  type IdempotencyKey,
  type ProjectionContext,
} from "./projection/projection-writer-port.js";

export {
  ApprovalDecisionSchema,
  ApprovalOrInterruptInputSchema,
  ArtifactMetadataInputSchema,
  ArtifactStatusSchema,
  AuditEventInputSchema,
  DeliveryOutboxInputSchema,
  MessageTimelineInputSchema,
  MessageTimelineKindSchema,
  OutboxKindSchema,
  ResultRefMetadataInputSchema,
  ResultRefStorageKindSchema,
  TaskOrProjectInputSchema,
  TaskOrProjectStatusSchema,
  type ApprovalOrInterruptInput,
  type ArtifactMetadataInput,
  type AuditEventInput,
  type DeliveryOutboxInput,
  type MessageTimelineInput,
  type ResultRefMetadataInput,
  type TaskOrProjectInput,
} from "./projection/event-mappers/family-inputs.js";

export { mapMessageTimelineEvent } from "./projection/event-mappers/message-timeline-mapper.js";
export { mapTaskOrProjectEvent } from "./projection/event-mappers/task-or-project-mapper.js";
export { mapArtifactMetadataEvent } from "./projection/event-mappers/artifact-metadata-mapper.js";
export { mapResultRefMetadataEvent } from "./projection/event-mappers/result-ref-metadata-mapper.js";
export { mapApprovalOrInterruptEvent } from "./projection/event-mappers/approval-or-interrupt-mapper.js";
export { mapAuditEvent } from "./projection/event-mappers/audit-event-mapper.js";
export { mapDeliveryOutboxEvent } from "./projection/event-mappers/delivery-outbox-mapper.js";

export {
  flushProjectionQueue,
  type FlushOptions,
  type FlushSummary,
  type RetryPolicy,
} from "./projection/flush-projection-queue.js";

export {
  createConvexProjectionWriter,
  type CreateConvexProjectionWriterOptions,
  type ProjectionRunMutation,
} from "./projection/convex-projection-writer.js";

export {
  PromotedTaskConvexReasonSchema,
  PromotedTaskDraftSchema,
  PromotedTaskMetadataSchema,
  PromotedTaskPrioritySchema,
  PromotedTaskStatusSchema,
  type PromotedTaskConvexReason,
  type PromotedTaskDraft,
  type PromotedTaskMetadata,
  type PromotedTaskPriority,
  type PromotedTaskStatus,
} from "./task-promotion/promoted-task-draft.js";

export {
  PromotionDecisionSchema,
  PromotionEvaluationInputSchema,
  PromotionReasonSchema,
  type PromotionDecision,
  type PromotionEvaluationInput,
  type PromotionReason,
  type TaskPromotionPolicy,
} from "./task-promotion/task-promotion-policy.js";

export { createExplicitOnlyPromotionPolicy } from "./task-promotion/policies/explicit-only.js";

export {
  handlePromotionRequest,
  PromotionCandidateEventSchema,
  type HandlePromotionRequestOptions,
  type PromotionCandidateEvent,
  type PromotionOutcome,
} from "./task-promotion/promotion-handler.js";

export {
  ArtifactDraftSchema,
  ArtifactProvenanceSchema,
  type ArtifactDraft,
  type ArtifactProvenance,
} from "./artifact-promotion/artifact-draft.js";

export {
  ArtifactPromotionDecisionSchema,
  ArtifactPromotionEvaluationInputSchema,
  type ArtifactPromotionDecision,
  type ArtifactPromotionEvaluationInput,
  type ArtifactPromotionPolicy,
} from "./artifact-promotion/artifact-promotion-policy.js";

export { createManualOnlyPolicy } from "./artifact-promotion/policies/manual-only.js";
export { createNeverPromotePolicy } from "./artifact-promotion/policies/never.js";

export {
  createAutoPromoteUserFacingPolicy,
  DEFAULT_AUTO_PROMOTE_MAX_BYTES,
  type AutoPromoteUserFacingOptions,
} from "./artifact-promotion/policies/auto-promote-user-facing.js";

export { chainPolicies } from "./artifact-promotion/chain-policies.js";

export {
  ArtifactPromotionCandidateEventSchema,
  handleArtifactPromotion,
  type ArtifactPromotionCandidateEvent,
  type ArtifactPromotionOutcome,
  type HandleArtifactPromotionOptions,
} from "./artifact-promotion/promotion-handler.js";

export {
  mapResultRefPromotedToArtifactCandidate,
  ResultRefPromotedPayloadShapeSchema,
  ResultRefPromotionMetadataSchema,
  type MapResultRefPromotedInput,
  type ResultRefPromotedPayloadShape,
  type ResultRefPromotionMapperError,
  type ResultRefPromotionMetadata,
} from "./projection/event-mappers/result-ref-promotion-mapper.js";

export {
  ARTIFACT_APPROVAL_REFS,
  ArtifactApprovalRefSchema,
  type ArtifactApprovalRef,
} from "./approvals/artifact-refs.js";

export {
  buildEditProposalDescriptor,
  EDIT_PROPOSAL_MODES,
  EditProposalDescriptorSchema,
  EditProposalModeSchema,
  MAX_EDIT_PROPOSAL_BYTES,
  type BuildEditProposalInput,
  type EditProposalDescriptor,
  type EditProposalError,
  type EditProposalMode,
} from "./approvals/edit-proposal.js";

export {
  ModelUsageInputSchema,
  ToolCallBillingInputSchema,
  type ModelUsageInput,
  type ToolCallBillingInput,
} from "./billing/billing-types.js";

export {
  BillingDecisionSchema,
  type BillingDecision,
} from "./billing/billing-decision.js";

export {
  AfterToolCallInputSchema,
  type AfterToolCallInput,
  type BillingMeteringPort,
} from "./billing/billing-metering-port.js";

export {
  createInMemoryBillingMeter,
  type BillingSnapshot,
  type InMemoryBillingMeter,
} from "./billing/in-memory-billing-meter.js";

export {
  ChannelTypeSchema,
  InboundChannelContextSchema,
  type ChannelType,
  type InboundChannelContext,
} from "./channel-routing/inbound-channel-context.js";

export {
  DeliveryFormatSchema,
  DeliveryTargetSchema,
  type DeliveryFormat,
  type DeliveryTarget,
} from "./channel-routing/delivery-target.js";

export {
  OutboundMessageDraftSchema,
  RouteOutboundDecisionSchema,
  RouteOutboundInputSchema,
  type ChannelRoutingPolicy,
  type OutboundMessageDraft,
  type RouteOutboundDecision,
  type RouteOutboundInput,
} from "./channel-routing/channel-routing-policy.js";

export { createStickyChannelRoutingPolicy } from "./channel-routing/policies/sticky-routing.js";

export {
  routeOutboundMessage,
  RouteOutboundMessageEventSchema,
  type HandleRouteOutboundOptions,
  type RouteOutboundMessageEvent,
  type RouteOutboundOutcome,
} from "./channel-routing/route-outbound-message.js";
