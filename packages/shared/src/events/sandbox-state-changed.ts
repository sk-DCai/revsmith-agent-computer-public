// `sandbox.state_changed` — E2B sandbox lifecycle notifications emitted by
// the bridge.
//
// This event has no direct analogue in the old repo because sandbox lifecycle
// there was owned by `src/lib/orchestrator/docker-orchestrator.ts` (running
// in-process alongside the web app). In the new stack the bridge is the
// sandbox owner; Convex needs these events to:
//   - flip `employees.status` (provisioning → ready → paused → terminated)
//   - invalidate cached gateway tokens on terminate
//   - surface failures in the UI with an error message
//
// Ported intent from:
//   old repo: `src/lib/engine/employee-service.ts` (status transitions during
//             hire / recreate) — the *states*, not the *transport*.
//   migration_plan.md §7.1, §11.3 (E2B pause/resume semantics TBD).

import { z } from "zod";

// E2B sandbox states. Derived from the old employee status taxonomy plus E2B
// pause/resume concepts. The exact set is TBD until the E2B sandbox lifecycle
// research in migration_plan.md §11.3 is complete.
//
// TODO: confirm this state set against the E2B SDK once the skill is
// installed. In particular `autoPause` vs `betaPause` may surface additional
// intermediate states (e.g. "pausing", "resuming") that the UI wants to see.
export const sandboxStateSchema = z.union([
  // Bridge accepted the hire/recreate request; E2B sandbox creation issued.
  z.literal("provisioning"),
  // Sandbox is up and OpenClaw gateway is reachable.
  z.literal("ready"),
  // Sandbox paused (E2B auto-pause idle timeout or explicit pause).
  z.literal("paused"),
  // Sandbox resumed from pause; gateway reconnecting.
  z.literal("resuming"),
  // Sandbox terminated (explicit shutdown or E2B lifecycle expiry).
  z.literal("terminated"),
  // Lifecycle failure — provision failed, sandbox crashed, gateway
  // unreachable past the retry budget.
  z.literal("error"),
]);

export const sandboxStateChangedSchema = z.object({
  type: z.literal("sandbox.state_changed"),
  orgId: z.string().min(1),
  // Convex employee id. The bridge maintains a 1:1 sandbox ↔ employee mapping.
  employeeId: z.string().min(1),
  // E2B's own sandbox identifier. Stored on the employee row so operators
  // can correlate with the E2B dashboard.
  sandboxId: z.string().min(1),
  state: sandboxStateSchema,
  // Previous state, if the bridge knows it. Used for audit only — Convex
  // compares against the employee doc's current state before patching.
  previousState: sandboxStateSchema.optional(),
  // Why this transition happened. Free-form because E2B surfaces many
  // failure modes (OOM, timeout, network, template error). For "error"
  // states this SHOULD be populated.
  reason: z.string().optional(),
  // TODO: E2B may surface structured error objects (code, category). Confirm
  // shape once the sandbox controller lands; for now accept free-form.
  errorDetails: z.record(z.string(), z.unknown()).optional(),
  // ISO-8601. Bridge-provided; audit-only.
  occurredAt: z.string().datetime().optional(),
});

export type SandboxStateChangedEvent = z.infer<
  typeof sandboxStateChangedSchema
>;
export type SandboxState = z.infer<typeof sandboxStateSchema>;
