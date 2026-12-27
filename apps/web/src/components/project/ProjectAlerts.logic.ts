import template from "./ProjectAlerts.js.template?raw";

const shaPattern = /^[a-f0-9]{7,40}$/i;
const scopePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function alertDefinition(project: { id: string; title: string }) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(project.id)) return null;
  const workflow = "production-alerts-" + project.id;
  const label = project.title
    .replace(/[^\p{L}\p{N} ._-]/gu, " ")
    .trim()
    .slice(0, 80);
  const source = [
    "const workflowName = " + JSON.stringify(workflow) + ";",
    "const project = " + JSON.stringify(label || project.id) + ";",
    "const shaPattern = " + shaPattern.toString() + ";",
    "const scopePattern = " + scopePattern.toString() + ";",
    "const idPattern = " + idPattern.toString() + ";",
    "",
    template,
  ].join("\n");
  return { workflow, source };
}

export function approvedAlert(result: unknown) {
  if (
    !result ||
    typeof result !== "object" ||
    !("approved" in result) ||
    result.approved !== true
  ) {
    return null;
  }
  if (!("sha" in result) || typeof result.sha !== "string" || !shaPattern.test(result.sha)) {
    return null;
  }
  const environment = "environment" in result ? result.environment : undefined;
  const branch = "branch" in result ? result.branch : undefined;
  const alertId = "alertId" in result ? result.alertId : undefined;
  if (
    environment !== undefined &&
    (typeof environment !== "string" || !scopePattern.test(environment))
  )
    return null;
  if (branch !== undefined && (typeof branch !== "string" || !scopePattern.test(branch)))
    return null;
  if (alertId !== undefined && (typeof alertId !== "string" || !idPattern.test(alertId)))
    return null;
  return {
    sha: result.sha,
    ...(environment === undefined ? {} : { environment }),
    ...(branch === undefined ? {} : { branch }),
    ...(alertId === undefined ? {} : { alertId }),
  };
}
