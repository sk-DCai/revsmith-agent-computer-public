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

// P4 — fused recall (RRF + post-fusion weight table + budget).
export {
  RRF_K,
  fuse,
  type FusedRank,
  type RankedStream,
} from "./memory/retrieval/rrf.js";

export {
  APP_MATCH_WEIGHT,
  CHANNEL_MATCH_WEIGHT,
  LAST_CONFIRMED_WEIGHT,
  LAST_CONFIRMED_WINDOW_DAYS,
  MAX_PER_SOURCE_CONVERSATION,
  RECENCY_ACCESS_WEIGHT,
  RECENCY_ACCESS_WINDOW_DAYS,
  SUPERSESSION_TERMINAL_WEIGHT,
  WORKSPACE_MATCH_WEIGHT,
  selectWeightedCandidates,
  weightCandidate,
  type FusedCandidate,
  type RecallContext,
  type SelectOptions,
  type WeightedCandidate,
} from "./memory/retrieval/weight-and-budget.js";

export {
  RecallResultSchema,
  RecalledCandidateSchema,
  RecalledEvidenceEntityMentionSchema,
  RecalledEvidenceSchema,
  RecalledEvidenceSourceRefSchema,
  type RecallPort,
  type RecallRequest,
  type RecallResult,
  type RecalledCandidate,
  type RecalledEvidence,
} from "./memory/retrieval/recall-port.js";

export {
  DEFAULT_RECALL_DEADLINE_MS,
  runRecall,
  type RunRecallInput,
  type RunRecallResult,
} from "./memory/retrieval/run-recall.js";

export {
  DEFAULT_EVIDENCE_TTL_MS,
  compactEvidenceInput,
  evidenceCaptureFailure,
  evidenceCaptureSuccess,
  evidenceInputToMutationArgs,
  projectToolFinishEvidence,
  projectUserMessageEvidence,
  type EvidenceCaptureError,
  type EvidenceCaptureInput,
  type EvidenceCapturePort,
  type EvidenceCurationStatus,
  type EvidenceEntityMentionInput,
  type EvidenceEntityTypeHint,
  type EvidenceKind,
  type EvidenceSourceRefInput,
  type EvidenceSourceRefKind,
  type EvidenceToolCall,
  type EvidenceToolCallFinishEvent,
  type ProjectToolEvidenceInput,
  type ProjectUserMessageEvidenceInput,
} from "./memory/evidence-capture.js";

export { err, ok, type Result } from "./shared/result.js";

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
  DURABLE_MEMORY_PROMPT_HEADER,
  RECENT_EVIDENCE_PROMPT_HEADER,
  RECENT_EVIDENCE_PROMPT_POLICY,
  renderMemoryContextPrompt,
  renderRecentEvidenceBlock,
  type RenderMemoryContextPromptInput,
  type RenderMemoryContextPromptOptions,
} from "./prompts/memory-context-prompt.js";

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
  MemoryMutationInputSchema,
  MessageTimelineBatchPartSchema,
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
  type MemoryMutationInput,
  type MessageTimelineBatchPart,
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
  type ProjectionMutationRefs,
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
  createDefaultPromotionPolicy,
  PromotionDecisionSchema,
  PromotionEvaluationInputSchema,
  PromotionReasonSchema,
  type PromotionDecision,
  type PromotionEvaluationInput,
  type PromotionReason,
  type TaskPromotionPolicy,
} from "./task-promotion/task-promotion-policy.js";

export {
  createSignalDrivenPromotionPolicy,
  signalQualifies,
  SIGNAL_DRIVEN_POLICY_VERSION,
} from "./task-promotion/policies/signal-driven.js";

export {
  CandidateLifecycle,
  type CandidateLifecycleCallbacks,
  type CandidateLifecycleDeps,
  type CandidateState,
  type CandidateTask,
  type CloseOutcome,
  type ObserveOutcome,
  type StartCandidateArgs,
} from "./task-promotion/candidate-lifecycle.js";

export {
  type BoundaryAction,
  type BoundaryDecision,
  type DetectBoundaryArgs,
  detectTaskBoundary,
} from "./task-promotion/boundary-detection.js";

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

// Approvals — risk classification and reuse-key derivation (Phase 09 chunk 1).
export {
  ApprovalCategorySchema,
  GrantableApprovalCategorySchema,
  GRANTABLE_CATEGORIES,
  MUTATION_CATEGORIES,
  isGrantable,
  type ApprovalCategory,
  type GrantableApprovalCategory,
} from "./approvals/category.js";
export {
  compareRisk,
  isHighRisk,
  RiskLevelSchema,
  type RiskLevel,
} from "./approvals/risk-level.js";
export {
  ApprovalRefSchema,
  ClassifyRiskInputSchema,
  classifyRisk,
  RiskReasonCodeSchema,
  type ApprovalRef,
  type ClassifyRiskInput,
  type RiskClassification,
  type RiskReasonCode,
} from "./approvals/risk-rules.js";
export {
  derivedReuseKey,
  ReuseKeySchema,
  type DeriveReuseKeyInput,
  type ReuseKey,
} from "./approvals/reuse-key.js";

// Approvals — grant + lease ports (Phase 09 chunk 2).
export {
  ApprovalIdSchema,
  FindMatchingGrantRequestSchema,
  GrantIdSchema,
  GrantMatchSchema,
  GrantMatchSpecificitySchema,
  type ApprovalId,
  type FindMatchingGrantRequest,
  type GrantId,
  type GrantMatch,
  type GrantMatchSpecificity,
  type GrantPort,
} from "./approvals/grant-port.js";
export {
  IdempotencyKeySchema as ApprovalIdempotencyKeySchema,
  LeaseApproveRequestSchema,
  LeaseBeginRequestSchema,
  LeaseClaimRequestSchema,
  LeaseCompleteRequestSchema,
  LeaseDenyRequestSchema,
  LeaseHookTokenSchema,
  LeaseTokenSchema,
  LeaseVerifyRequestSchema,
  LocalDecisionSchema,
  type IdempotencyKey as ApprovalIdempotencyKey,
  type LeaseApproveRequest,
  type LeaseApproveResult,
  type LeaseBeginRequest,
  type LeaseBeginResult,
  type LeaseClaimRequest,
  type LeaseClaimResult,
  type LeaseCompleteRequest,
  type LeaseCompleteResult,
  type LeaseDenyRequest,
  type LeaseDenyResult,
  type LeaseHookToken,
  type LeasePort,
  type LeaseToken,
  type LeaseVerifyRequest,
  type LeaseVerifyResult,
  type LocalDecision,
} from "./approvals/lease-port.js";
export {
  matchGrant,
  type MatchGrantInput,
} from "./approvals/grant-matcher.js";
export {
  runGated,
  type GatedExecutor,
  type RunGatedArgs,
  type RunGatedError,
  type RunGatedOutcome,
  type RunGatedSuccess,
} from "./approvals/lease-policy.js";
export {
  createInMemoryGrantPort,
  type InMemoryGrantPort,
  type InMemoryGrantSeed,
} from "./approvals/in-memory-grant-port.js";
export {
  asIdempotencyKey,
  createInMemoryLeasePort,
  type CreateInMemoryLeasePortOptions,
  type InMemoryLeasePort,
} from "./approvals/in-memory-lease-port.js";

// Approvals — workflow hook bridge + resume command (Phase 09 chunk 3).
export {
  WorkflowHookCreateRequestSchema,
  WorkflowHookCreateResultSchema,
  WorkflowHookResumeRequestSchema,
  WorkflowHookResumeResultSchema,
  type WorkflowHookCreateRequest,
  type WorkflowHookCreateResult,
  type WorkflowHookPort,
  type WorkflowHookResumeRequest,
  type WorkflowHookResumeResult,
} from "./approvals/workflow-hook-port.js";
export {
  createWorkflowHookBridge,
  type CreateWorkflowHookBridgeArgs,
  type WorkflowHookBridge,
  type WorkflowHookBridgeError,
} from "./approvals/workflow-hook-bridge.js";
export {
  ApprovalInterruptPayloadSchema,
  ConnectionRequiredInterruptPayloadSchema,
  DesktopRequiredCapabilitySchema,
  DesktopRequiredInterruptPayloadSchema,
  ExternalEventInterruptPayloadSchema,
  InterruptResumeDecisionSchema,
  InterruptResumePayloadSchema,
  UserInputInterruptPayloadSchema,
  type ApprovalInterruptPayload,
  type ConnectionRequiredInterruptPayload,
  type DesktopRequiredInterruptPayload,
  type ExternalEventInterruptPayload,
  type InterruptResumeDecision,
  type InterruptResumePayload,
  type UserInputInterruptPayload,
} from "./approvals/interrupt-payload.js";
export {
  resumeApproval,
  ResumeApprovalActorSchema,
  type ResumeApprovalActor,
  type ResumeApprovalArgs,
  type ResumeApprovalError,
  type ResumeApprovalOutcome,
  type ResumeApprovalSuccess,
} from "./approvals/resume-command.js";
export {
  createInMemoryWorkflowHookPort,
  type CreateInMemoryWorkflowHookPortOptions,
  type InMemoryWorkflowHookPort,
} from "./approvals/in-memory-workflow-hook-port.js";

// Approvals — display descriptor (Phase 09 chunk 5).
export {
  ApprovalCardDescriptorSchema,
  ApprovalCopyCategorySchema,
  ApprovalCopySchema,
  ApprovalDecisionStatusSchema,
  DeleteFileSampleSchema,
  GrantModeSchema,
  type ApprovalCardDescriptor,
  type ApprovalCopy as ApprovalDisplayCopy,
  type ApprovalCopyCategory,
  type ApprovalDecisionStatus,
  type DeleteFileSample,
  type GrantMode,
} from "./approvals/approval-card-descriptor.js";

// Approvals — engine + display copy (Phase 09 chunk 4).
export {
  ApprovalDecisionKindSchema,
  type ApprovalDecision,
  type ApprovalDecisionKind,
  type ApprovalPolicyEvaluateInput,
  type ApprovalPolicyPort,
} from "./approvals/approval-policy-port.js";
export {
  createApprovalPolicy,
  type CreateApprovalPolicyArgs,
} from "./approvals/approval-policy.js";
export {
  formatApprovalCopy,
  substituteHome,
  type ApprovalCopy,
  type ApprovalCopyCategory as ApprovalFormatterCategory,
  type ApprovalCopyInput,
} from "./approvals/interrupt-formatter.js";

// Approvals — audit (Phase 09 chunk 6).
export {
  ApprovalAuditEventSchema,
  ApprovalAuditEventTypeSchema,
  type ApprovalAuditEvent,
  type ApprovalAuditEventType,
  type ApprovalAuditPort,
} from "./approvals/audit-port.js";
export {
  recordApprovalAudit,
  shouldAudit,
  type RecordApprovalAuditArgs,
  type RecordApprovalAuditOutcome,
} from "./approvals/audit.js";
export {
  createInMemoryApprovalAuditPort,
  type InMemoryApprovalAuditPort,
} from "./approvals/in-memory-audit-port.js";

// Approvals — connection lookup port (Phase 12 / Chunk 5, DP-12-g).
export {
  ConnectionLookupErrorSchema,
  ConnectionLookupQuerySchema,
  ConnectionLookupResultSchema,
  ConnectionStatusSchema,
  type ConnectionLookupError,
  type ConnectionLookupPort,
  type ConnectionLookupQuery,
  type ConnectionLookupResult,
  type ConnectionStatus,
} from "./approvals/connection-lookup-port.js";
export {
  createInMemoryConnectionLookupPort,
  type InMemoryConnectionLookupPort,
} from "./approvals/in-memory-connection-lookup.js";

// Pre-Phase 16 Work Item 1 — shared turn loop.
export {
  assembleUserContent,
  // W1/W2/W6/W7 — shared prompt builder, model routing, compaction, subagents.
  createDefaultPromptBuilder,
  createDefaultCompactionHooks,
  createSubagentRunner,
  createSpawnSubagentTool,
  requiredMediaKindsFromAttachments,
  resolveTurnModelId,
  SPAWN_SUBAGENT_TOOL_NAME,
  loadedToolNamesFromSteps,
  prepareStepMessages,
  runAgentTurn,
  RunAgentTurnInputSchema,
  runtimeIdentityFromExperimentalContext,
  selectTaskActiveToolNames,
  type CreateDefaultPromptBuilderOptions,
  type CreateDefaultCompactionHooksOptions,
  type CreateSubagentRunnerOptions,
  type CreateSpawnSubagentToolOptions,
  type ResolveTurnModelInput,
  type SpawnSubagentToolInput,
  type AgentStreamInput,
  type AgentStreamResult,
  type AssembledPart,
  type AssembleUserContentCtx,
  type AssembleUserContentInput,
  type ArtifactPromotionPort as TurnLoopArtifactPromotionPort,
  type BillingMeter as TurnLoopBillingMeter,
  type Cancellation as TurnLoopCancellation,
  type DesignSystemProvider,
  type EmployeeProvider,
  type EmployeeRuntimeSnapshot,
  type EvidenceCaptureInput as TurnLoopEvidenceCaptureInput,
  type EvidenceCapturePort as TurnLoopEvidenceCapturePort,
  type EvidenceToolCallFinishEvent as TurnLoopEvidenceToolCallFinishEvent,
  type HistoryProvider,
  type InboundAttachment,
  type Logger,
  type DurableMemorySnippet,
  type EvidenceMemorySnippet,
  type MemoryReadPort,
  type MemoryRecallSnippet,
  type MemorySourceRef,
  type MemoryWritePort,
  type OnStepFinishCallback,
  type OnToolCallFinishCallback,
  type PrepareStepCallback,
  type ProjectionWriter,
  type PromptBuilder,
  type PromptBuilderInput,
  type RunAgentTurnCancelled,
  type RunAgentTurnError,
  type RunAgentTurnErrorKind,
  type RunAgentTurnInput,
  type RunAgentTurnOptions,
  type RunAgentTurnPorts,
  type RunAgentTurnResult,
  type RunAgentTurnSuccess,
  type RuntimeMetadata,
  type SkillContextProvider,
  type StreamWriter,
  type ToolRegistry,
} from "./turn-loop/index.js";
