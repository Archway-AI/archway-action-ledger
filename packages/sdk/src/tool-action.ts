import type { WrapOptions } from "./client.ts";

export function prepareToolAction<TInput extends Record<string, unknown>, TOutput>(
  wrapOpts: WrapOptions<TInput, TOutput>,
  input: TInput,
) {
  const amount = wrapOpts.amountCents?.(input);
  const subject = wrapOpts.subject?.(input);
  const summary = wrapOpts.summary?.(input);
  const rationale = wrapOpts.rationale?.(input);
  const trace = wrapOpts.trace?.(input);
  const runId = typeof wrapOpts.runId === "function" ? wrapOpts.runId(input) : wrapOpts.runId;
  const idemKey = wrapOpts.idempotencyKey?.(input);

  // Observation resolves the target after the tool runs, including on failure.
  function actionSpec() {
    return {
      action: wrapOpts.action,
      target: wrapOpts.target(input),
      input,
      risk: wrapOpts.risk ?? "standard",
      ...(subject ? { subject } : {}),
      ...(summary ? { summary } : {}),
      ...(rationale ? { rationale } : {}),
      ...(trace ? { trace } : {}),
      ...(wrapOpts.agentName ? { agentName: wrapOpts.agentName } : {}),
      ...(runId ? { runId } : {}),
      ...(amount !== undefined
        ? { amountCents: amount, currency: wrapOpts.currency ?? "USD" }
        : {}),
    };
  }
  function proposal() {
    const required =
      typeof wrapOpts.requireApproval === "function"
        ? wrapOpts.requireApproval(input)
        : wrapOpts.requireApproval;
    return { ...actionSpec(), ...(required ? { requireApproval: true } : {}) };
  }
  function observation(providerRef?: string) {
    return {
      ...actionSpec(),
      outcome: { status: "succeeded" as const, ...(providerRef ? { providerRef } : {}) },
    };
  }
  return { actionSpec, proposal, observation, idempotencyKey: idemKey };
}
