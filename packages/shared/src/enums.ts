// String literal unions shared between apps/web (Convex) and apps/bridge.
// Canonical vocabulary for the RevSmith domain.
// Source of truth for these values moves here from the old prisma/schema.prisma
// and src/types/* during feature porting (see migration_plan.md §6).

// === TASKS ===

export type TaskStatus =
  | "pending"
  | "in_progress"
  | "blocked"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type TaskPriority = "low" | "normal" | "high" | "urgent";

export type RunStatus = "running" | "completed" | "failed" | "cancelled";

// Where this task was originated — used for provenance / dashboard filters.
// Free-form on the DB side (see convex/schema.ts tasks.originType) but the
// product-defined vocabulary lives here.
export type TaskOrigin =
  | "chat"
  | "parent_task"
  | "schedule"
  | "trigger"
  | "self_initiated"
  | "workflow"
  | "manual";

// === APPROVALS ===

export type ApprovalType =
  | "exec_approval"
  | "plugin_approval"
  | "business_approval";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type ApprovalRisk = "low" | "medium" | "high" | "critical";

// Alias kept for legacy call sites ported from src/types/approval.ts.
export type RiskLevel = ApprovalRisk;

export type ApprovalDecision = "approved" | "rejected" | "escalated";

// === CHANNELS ===

// Where a message / conversation / approval flows over. The DB uses free-form
// strings (conversations.sourceChannel, messages.channel) so new values don't
// require a schema push — but product code should pick from this set.
export type ChannelType =
  | "dashboard"
  | "whatsapp"
  | "telegram"
  | "slack"
  | "matrix"
  | "email"
  | "webhook"
  | "scheduled";

// === CONVERSATIONS ===

export type ConversationType =
  | "direct_chat"
  | "task_execution"
  | "agent_to_agent"
  | "channel"
  | "webhook"
  | "scheduled";

export type ConversationStatus = "active" | "completed" | "archived";

// === USERS / ROLES ===

export type Role = "owner" | "admin" | "member" | "viewer";

// === EMPLOYEES ===

export type EmployeeRole =
  | "support"
  | "coding"
  | "finance"
  | "operations"
  | "research"
  | "custom";

export type EmployeeStatus =
  | "provisioning"
  | "active"
  | "provisioning_failed"
  | "idle"
  | "stopped"
  | "error";

export type WorkerClass = "standard" | "privileged";

export type ThinkingLevel = "low" | "medium" | "high";

// === MESSAGES ===

export type MessageRole = "user" | "employee" | "system";
