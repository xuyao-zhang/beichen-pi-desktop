export function issueCode(reason: unknown) {
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  return /(?:project_environment|network_policy|escalation|environment|project_set)_[a-z_]+/.exec(raw)?.[0] ?? "";
}
