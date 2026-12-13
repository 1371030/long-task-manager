"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, MouseEvent, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  abandonStepVariant,
  addTaskMessage,
  approvePlan,
  Artifact,
  autoRunFromStep,
  autoRunTask,
  CapabilityInvocation,
  closeTask,
  deletePlanningResource,
  deleteResourceCapacity,
  deleteResourceSkill,
  deleteWbsSkillRequirement,
  deleteWbsWeeklyAllocation,
  createCapabilityInvocation,
  createProgressReview,
  createWbsEstimateRevision,
  createPlanningResource,
  listPlanningResources,
  updateWbsWeeklyAllocation,
  createRun,
  createStep,
  createWbsMilestone,
  createWbsRoot,
  decideProgressReview,
  decideWbsChangeProposal,
  forkStep,
  generatePlan,
  getPlannerPrompt,
  getEstimateBuffer,
  getWbsCapacity,
  getStepComparison,
  getTask,
  getTaskWbs,
  listArtifacts,
  listCapabilityInvocations,
  listProgressReviews,
  listRuns,
  listTimeline,
  listWbsChangeProposals,
  proposeWbsChild,
  proposeWbsDependency,
  rerunStep,
  retryStep,
  reviewRun,
  selectStepVariant,
  skipStep,
  EstimateBufferRead,
  ResourceCapacityReport,
  PlannerPromptConfig,
  ProgressReview,
  ProgressReviewDecision,
  Step,
  StepComparisonGroup,
  StepRun,
  submitRun,
  supersedeStep,
  TaskDetail,
  TaskMessage,
  TimelineEvent,
  updateCapabilityInvocation,
  updatePlannerPrompt,
  updateResourceCapacity,
  updateResourceSkill,
  updateStep,
  updateWbsMilestone,
  updateWbsSkillRequirement,
  WbsChangeProposal,
  WbsTree,
} from "../../../lib/api";

const defaultPlanSteps = [
  { title: "Clarify scope", objective: "Confirm the task goal, constraints, and expected output." },
  { title: "Execute first pass", objective: "Perform the first concrete work step and prepare it for review." },
];

const stepStatusLabels: Record<string, string> = {
  pending: "Step pending",
  running: "Step running",
  waiting_review: "Step waiting for review",
  needs_revision: "Step needs revision",
  approved: "Step completed",
  failed: "Step failed",
  skipped: "Step skipped",
  superseded: "Step superseded",
};

const runStatusLabels: Record<string, string> = {
  running: "Run in progress",
  submitted: "Submitted for review",
  accepted: "Run approved",
  rejected: "Revision requested",
  failed: "Run failed",
  cancelled: "Run cancelled",
};

function statusLabel(labels: Record<string, string>, status: string) {
  return labels[status] ?? status;
}

function rawDetails(value: unknown) {
  return JSON.stringify(value, null, 2);
}

function formatErrorMessage(message: string) {
  const raw = message.replace(/^Error:\s*/, "").trim();
  try {
    const parsed = JSON.parse(raw) as { detail?: unknown };
    if (typeof parsed.detail === "string") return parsed.detail;
    if (Array.isArray(parsed.detail)) return parsed.detail.map((item) => typeof item === "string" ? item : JSON.stringify(item)).join("; ");
  } catch {
    return message;
  }
  return message;
}

function formatDuration(ms: number | null | undefined) {
  if (ms === null || ms === undefined) return "not available";
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

function runDisplayDuration(run: StepRun, nowMs: number) {
  if (run.status === "running" && run.started_at) {
    return Math.max(0, nowMs - new Date(run.started_at).getTime());
  }
  return run.duration_ms;
}

function stepDisplayDuration(step: Step, runs: StepRun[], nowMs: number) {
  if (runs.length === 0) return step.consumed_ms;
  return runs.reduce((total, run) => total + (runDisplayDuration(run, nowMs) ?? 0), 0);
}

function textValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

function runSummary(run: StepRun) {
  const output = run.output;
  if (run.error) return run.error;
  if (!output) return run.status === "running" ? "Waiting for executor output." : "No output recorded yet.";
  return textValue(output.summary) ?? textValue(output.error) ?? textValue(output.status) ?? "Output recorded.";
}

function capabilitySummary(invocation: CapabilityInvocation) {
  if (invocation.error) return invocation.error;
  if (!invocation.output) return "No output recorded yet.";
  return textValue(invocation.output.summary) ?? textValue(invocation.output.error) ?? "Output recorded.";
}

type RunsByStep = Record<number, StepRun[]>;

type StepGraphEdgeType = "sequence" | "dependency" | "parent" | "fork" | "supersede";

type StepGraphEdge = {
  id: string;
  from: number;
  to: number;
  type: StepGraphEdgeType;
};

type StepGraphNode = {
  step: Step;
  x: number;
  y: number;
  width: number;
  height: number;
  lane: number;
  column: number;
  displayOrder: number;
};

const workflowNodeWidth = 340;
const workflowNodeHeight = 240;
const workflowColumnGap = 96;
const workflowRowGap = 88;
const workflowPadding = 28;

const excludedBranchStatuses = ["not_selected", "abandoned", "superseded"];

function stepAllowsAction(step: Step) {
  return step.is_active && step.status !== "superseded" && !excludedBranchStatuses.includes(step.branch_status ?? "");
}

function canBranchRun(step: Step, hasRunningOrReviewStep: boolean) {
  return stepAllowsAction(step) && !hasRunningOrReviewStep && ["approved", "needs_revision", "failed", "skipped"].includes(step.status);
}

function canRetryInPlace(step: Step, hasRunningOrReviewStep: boolean) {
  return stepAllowsAction(step) && !hasRunningOrReviewStep && ["approved", "needs_revision", "failed"].includes(step.status);
}

function branchRunLabel(step: Step) {
  if (step.status === "needs_revision") return "Revision branch";
  if (step.status === "failed") return "Retry branch";
  if (step.status === "skipped") return "Branch skipped";
  return "Branch run";
}

function retryLabel(step: Step) {
  return step.status === "approved" ? "Rerun" : "Retry";
}

function nextActionStepId(detail: TaskDetail) {
  return detail.next_actions.find((action) => action.action_type === "start_step_run" || action.action_type === "auto_run_from_step")?.target.step_id ?? null;
}

function parseTaskId(value: string | string[] | undefined) {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function initialSelectedStepId(steps: Step[], nextStepId: number | null = null) {
  return steps.find((step) => ["running", "waiting_review", "needs_revision", "failed"].includes(step.status))?.id ?? nextStepId ?? steps[0]?.id ?? null;
}

function uniqueEdges(edges: StepGraphEdge[]) {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.from}-${edge.to}-${edge.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildStepGraph(steps: Step[]) {
  const orderedSteps = [...steps].sort((left, right) => left.step_order - right.step_order || left.position - right.position || left.id - right.id);
  const stepIds = new Set(orderedSteps.map((step) => step.id));
  const edges: StepGraphEdge[] = [];

  for (const step of orderedSteps) {
    for (const nextStepId of step.next_step_ids) {
      if (stepIds.has(nextStepId)) {
        edges.push({ id: `sequence-${step.id}-${nextStepId}`, from: step.id, to: nextStepId, type: "sequence" });
      }
    }
    if (step.is_fork && step.cloned_from_step_id === null && step.forked_from_step_id && stepIds.has(step.forked_from_step_id)) {
      edges.push({ id: `fork-${step.forked_from_step_id}-${step.id}`, from: step.forked_from_step_id, to: step.id, type: "fork" });
    }
    for (const dependencyId of step.depends_on_step_ids) {
      if (stepIds.has(dependencyId)) {
        edges.push({ id: `dependency-${dependencyId}-${step.id}`, from: dependencyId, to: step.id, type: "dependency" });
      }
    }
    if (step.parent_step_id && stepIds.has(step.parent_step_id)) {
      edges.push({ id: `parent-${step.parent_step_id}-${step.id}`, from: step.parent_step_id, to: step.id, type: "parent" });
    }
    if (step.supersedes_step_id && stepIds.has(step.supersedes_step_id)) {
      edges.push({ id: `supersede-${step.supersedes_step_id}-${step.id}`, from: step.supersedes_step_id, to: step.id, type: "supersede" });
    }
  }

  return { steps: orderedSteps, edges: uniqueEdges(edges) };
}

function layoutStepGraph(steps: Step[]) {
  const graph = buildStepGraph(steps);
  const rows = new Map<number, number>();
  const lanes = new Map<number, number>();
  const displayOrders = new Map<number, number>();
  const stepsById = new Map(graph.steps.map((step) => [step.id, step]));
  const branchRootsBySource = new Map<number, Step[]>();
  for (const step of graph.steps) {
    if (step.is_fork && step.cloned_from_step_id === null && step.forked_from_step_id && stepsById.has(step.forked_from_step_id)) {
      const roots = branchRootsBySource.get(step.forked_from_step_id) ?? [];
      roots.push(step);
      branchRootsBySource.set(step.forked_from_step_id, roots);
    }
  }
  const roots = graph.steps.filter((step) => !step.previous_step_ids.some((id) => stepsById.has(id)) && !(step.is_fork && step.cloned_from_step_id === null && step.forked_from_step_id && stepsById.has(step.forked_from_step_id)));
  const startSteps = (roots.length > 0 ? roots : graph.steps).sort((left, right) => left.step_order - right.step_order || left.position - right.position || left.id - right.id);
  const branchLanes = new Map<string, number>();
  let nextRow = 0;

  function laneFor(step: Step, parentLane: number) {
    if (!step.is_fork && !step.cloned_from_step_id) return parentLane;
    const key = step.clone_batch_id ?? `step-${step.id}`;
    if (!branchLanes.has(key)) {
      branchLanes.set(key, branchLanes.size + 1);
    }
    return branchLanes.get(key) ?? parentLane;
  }

  function visit(step: Step, parentLane = 0, preferredRow?: number) {
    if (rows.has(step.id)) return;
    const row = preferredRow ?? nextRow;
    rows.set(step.id, row);
    lanes.set(step.id, laneFor(step, parentLane));
    displayOrders.set(step.id, row + 1);
    nextRow = Math.max(nextRow, row + 1);
    const successors = step.next_step_ids
      .map((id) => stepsById.get(id))
      .filter((item): item is Step => Boolean(item))
      .sort((left, right) => left.step_order - right.step_order || left.position - right.position || left.id - right.id);
    successors.forEach((successor) => {
      visit(successor, lanes.get(step.id) ?? parentLane, row + 1);
    });
    const branchRoots = (branchRootsBySource.get(step.id) ?? []).sort((left, right) => left.step_order - right.step_order || left.position - right.position || left.id - right.id);
    branchRoots.forEach((branchRoot) => {
      visit(branchRoot, lanes.get(step.id) ?? parentLane, row);
    });
  }

  startSteps.forEach((step) => visit(step));
  graph.steps.forEach((step) => visit(step));

  const nodes = graph.steps.map((step): StepGraphNode => {
    const row = rows.get(step.id) ?? 0;
    const lane = lanes.get(step.id) ?? 0;
    return {
      step,
      column: lane,
      lane: row,
      displayOrder: displayOrders.get(step.id) ?? step.step_order,
      width: workflowNodeWidth,
      height: workflowNodeHeight,
      x: workflowPadding + lane * (workflowNodeWidth + workflowColumnGap),
      y: workflowPadding + row * (workflowNodeHeight + workflowRowGap),
    };
  });

  return { nodes, edges: graph.edges };
}

function edgePath(fromNode: StepGraphNode, toNode: StepGraphNode) {
  if (fromNode.lane === toNode.lane && fromNode.column !== toNode.column) {
    const startX = fromNode.x + fromNode.width;
    const startY = fromNode.y + fromNode.height / 2;
    const endX = toNode.x;
    const endY = toNode.y + toNode.height / 2;
    return `M ${startX} ${startY} L ${endX} ${endY}`;
  }
  const startX = fromNode.x + fromNode.width / 2;
  const startY = fromNode.y + fromNode.height;
  const endX = toNode.x + toNode.width / 2;
  const endY = toNode.y;
  const midY = startY + Math.max(42, (endY - startY) / 2);
  return `M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`;
}

function workflowNodeClass(step: Step, selectedStepId: number | null) {
  const classes = ["workflow-node"];
  if (step.id === selectedStepId) classes.push("workflow-node-selected");
  if (step.status === "running") classes.push("workflow-node-running");
  if (!step.is_active || step.status === "superseded" || step.branch_status === "abandoned" || step.branch_status === "not_selected") classes.push("workflow-node-muted");
  if (step.status === "failed" || step.status === "needs_revision") classes.push("workflow-node-attention");
  return classes.join(" ");
}

function ErrorPanel({ message }: { message: string }) {
  return (
    <div className="error-panel" role="alert">
      <strong>Operation failed</strong>
      <p>{formatErrorMessage(message)}</p>
    </div>
  );
}

function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}

export default function TaskPage() {
  const params = useParams<{ id: string }>();
  const taskId = parseTaskId(params.id);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [runsByStep, setRunsByStep] = useState<RunsByStep>({});
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [progressReviews, setProgressReviews] = useState<ProgressReview[]>([]);
  const [sessionMessages, setSessionMessages] = useState<TaskMessage[]>([]);
  const [capabilityInvocations, setCapabilityInvocations] = useState<CapabilityInvocation[]>([]);
  const [comparisonGroups, setComparisonGroups] = useState<Record<number, StepComparisonGroup>>({});
  const [wbs, setWbs] = useState<WbsTree | null>(null);
  const [wbsProposals, setWbsProposals] = useState<WbsChangeProposal[]>([]);
  const [estimateBuffer, setEstimateBuffer] = useState<EstimateBufferRead | null>(null);
  const [estimateNotice, setEstimateNotice] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<ResourceCapacityReport | null>(null);
  const [capacityNotice, setCapacityNotice] = useState<string | null>(null);
  const [planningResources, setPlanningResources] = useState<Array<{ id: number; name: string; weekly_capacity_hours: string | null }>>([]);
  const [capacityWeek, setCapacityWeek] = useState(() => {
    const today = new Date();
    const day = today.getUTCDay() || 7;
    today.setUTCDate(today.getUTCDate() - day + 1);
    return today.toISOString().slice(0, 10);
  });
  const [plannerPromptConfig, setPlannerPromptConfig] = useState<PlannerPromptConfig | null>(null);
  const [plannerPromptDraft, setPlannerPromptDraft] = useState("");
  const [isSavingPlannerPrompt, setIsSavingPlannerPrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isGeneratingPlan, setIsGeneratingPlan] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  async function refreshEstimateBuffer() {
    if (!taskId) return;
    try {
      const nextEstimateBuffer = await getEstimateBuffer(taskId);
      setEstimateBuffer(nextEstimateBuffer);
      setEstimateNotice(null);
    } catch (err) {
      setEstimateNotice(String(err));
    }
  }

  async function refreshPlanningResources() {
    try {
      setPlanningResources(await listPlanningResources());
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function refreshCapacity(rootId: number | null, weekStart = capacityWeek) {
    if (!rootId) {
      setCapacity(null);
      return;
    }
    try {
      setCapacity(await getWbsCapacity(rootId, weekStart));
      setCapacityNotice(null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function refresh(options: { showLoading?: boolean } = {}) {
    if (!taskId) return;
    void refreshEstimateBuffer();
    void refreshPlanningResources();
    if (options.showLoading !== false) {
      setIsLoading(true);
    }
    const nextDetail = await getTask(taskId);
    const runs = await Promise.all(nextDetail.steps.map(async (step) => [step.id, await listRuns(taskId, step.id)] as const));
    const [nextTimeline, nextArtifacts, nextProgressReviews, nextCapabilityInvocations, nextPlannerPromptConfig, nextWbs] = await Promise.all([
      listTimeline(taskId),
      listArtifacts(taskId),
      listProgressReviews(taskId),
      listCapabilityInvocations(taskId),
      getPlannerPrompt(),
      getTaskWbs(taskId).catch((err) => {
        if (String(err).includes("WBS tree not found")) return null;
        throw err;
      }),
    ]);
    const comparisonIds = Array.from(new Set(nextDetail.steps.map((step) => step.comparison_group_id).filter((id): id is number => id !== null)));
    const comparisons = await Promise.all(comparisonIds.map(async (id) => [id, await getStepComparison(taskId, id)] as const));
    const nextWbsProposals = nextWbs ? await listWbsChangeProposals(nextWbs.root_id) : [];
    setDetail(nextDetail);
    setRunsByStep(Object.fromEntries(runs));
    setTimeline(nextTimeline);
    setArtifacts(nextArtifacts);
    setProgressReviews(nextProgressReviews);
    setCapabilityInvocations(nextCapabilityInvocations);
    setWbs(nextWbs);
    void refreshCapacity(nextWbs?.root_id ?? null);
    setWbsProposals(nextWbsProposals);
    setPlannerPromptConfig(nextPlannerPromptConfig);
    setPlannerPromptDraft(nextPlannerPromptConfig.prompt ?? "");
    setComparisonGroups(Object.fromEntries(comparisons));
    if (options.showLoading !== false) {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    refresh().catch((err) => {
      setError(String(err));
      setIsLoading(false);
    });
  }, [taskId]);

  const shouldPoll = Boolean(
    detail
    && !["completed", "failed", "archived", "cancelled"].includes(detail.task.status)
    && (
      detail.task.status === "running"
      || detail.steps.some((step) => step.status === "running")
      || Object.values(runsByStep).some((runs) => runs.some((run) => run.status === "running"))
    )
  );

  useEffect(() => {
    if (!shouldPoll) return;
    const interval = window.setInterval(() => {
      refresh({ showLoading: false }).catch((err) => setError(String(err)));
    }, 2000);
    return () => window.clearInterval(interval);
  }, [shouldPoll, taskId]);

  useEffect(() => {
    if (!Object.values(runsByStep).some((runs) => runs.some((run) => run.status === "running"))) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [runsByStep]);

  async function handleCreateCapacityResource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    try {
      await createPlanningResource({ name: String(form.get("name") ?? ""), weekly_capacity_hours: String(form.get("weekly_capacity_hours") ?? "") || null });
      target.reset();
      await refreshPlanningResources();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function handleDeleteCapacityResource(resourceId: number, resourceName: string) {
    if (!window.confirm(`Remove ${resourceName} and all of its skills, weekly capacity overrides, and allocations?`)) return;
    try {
      await deletePlanningResource(resourceId);
      await refreshPlanningResources();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function handleUpdateWeeklyAllocation(event: FormEvent<HTMLFormElement>, nodeId: number) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    try {
      await updateWbsWeeklyAllocation(nodeId, { resource_id: Number(form.get("resource_id")), week_start: capacityWeek, planned_hours: String(form.get("planned_hours") ?? "0") });
      target.reset();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function handleUpdateResourceCapacity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    try {
      await updateResourceCapacity(Number(form.get("resource_id")), { week_start: capacityWeek, capacity_hours: String(form.get("capacity_hours") ?? "0") });
      target.reset();
      await refreshPlanningResources();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function handleUpdateResourceSkill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    try {
      await updateResourceSkill(Number(form.get("resource_id")), { name: String(form.get("skill_name") ?? ""), proficiency: Number(form.get("proficiency")) });
      target.reset();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function handleUpdateSkillRequirement(event: FormEvent<HTMLFormElement>, nodeId: number) {
    event.preventDefault();
    const target = event.currentTarget;
    const form = new FormData(target);
    try {
      await updateWbsSkillRequirement(nodeId, { name: String(form.get("skill_name") ?? ""), minimum_proficiency: Number(form.get("minimum_proficiency")) });
      target.reset();
      await refreshCapacity(wbs?.root_id ?? null);
    } catch (err) {
      setCapacityNotice(String(err));
    }
  }

  async function runAction(action: () => Promise<unknown>, form?: HTMLFormElement) {
    setError(null);
    try {
      await action();
      form?.reset();
      await refresh();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleAddMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(async () => {
      const message = await addTaskMessage(taskId, {
        message: String(data.get("message") ?? ""),
        constraints: String(data.get("constraints") ?? "") || undefined,
      });
      setSessionMessages((items) => [...items, message]);
    }, form);
  }

  async function handleGeneratePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const steps = [
      { title: String(data.get("step_1_title") ?? ""), objective: String(data.get("step_1_objective") ?? "") },
      { title: String(data.get("step_2_title") ?? ""), objective: String(data.get("step_2_objective") ?? "") },
    ].filter((step) => step.title.trim() && step.objective.trim());
    await runAction(() => generatePlan(taskId, { generation_mode: "manual", reason: String(data.get("reason") ?? "Generated from UI"), steps }), form);
  }

  async function handleAutoGeneratePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId || isGeneratingPlan || plannerPromptConfig?.configured === false) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setIsGeneratingPlan(true);
    try {
      await runAction(() => generatePlan(taskId, {
        generation_mode: "auto",
        reason: String(data.get("reason") ?? "LLM decomposition"),
        instructions: String(data.get("instructions") ?? "") || undefined,
      }), form);
    } finally {
      setIsGeneratingPlan(false);
    }
  }

  async function handleSavePlannerPrompt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId || isSavingPlannerPrompt) return;
    setError(null);
    setIsSavingPlannerPrompt(true);
    try {
      const nextConfig = await updatePlannerPrompt({ prompt: plannerPromptDraft });
      setPlannerPromptConfig(nextConfig);
      setPlannerPromptDraft(nextConfig.prompt ?? "");
    } catch (err) {
      setError(String(err));
    } finally {
      setIsSavingPlannerPrompt(false);
    }
  }

  async function handleAddStep(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => createStep(taskId, {
      title: String(data.get("title") ?? ""),
      objective: String(data.get("objective") ?? ""),
      insert_mode: String(data.get("insert_mode") || "append_to_end") as "append_to_end" | "insert_after_step" | "insert_before_step",
      target_step_id: Number(data.get("target_step_id")) || undefined,
      created_reason: String(data.get("created_reason") ?? "") || undefined,
    }), form);
  }

  async function handleAutoRun() {
    if (!taskId) return;
    await runAction(() => autoRunTask(taskId, {
      executor_type: "agent",
      input: { instruction: "Automatically execute all remaining steps.", auto_run: true },
    }));
  }

  async function handleCreateProgressReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => createProgressReview(taskId, {
      expected_progress_percent: Number(data.get("expected_progress_percent")),
      created_by_id: "local-user",
    }), form);
  }

  async function handleDecideProgressReview(event: FormEvent<HTMLFormElement>, reviewId: number) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => decideProgressReview(taskId, reviewId, {
      decision: String(data.get("decision")) as ProgressReviewDecision,
      note: String(data.get("note") ?? "") || undefined,
      decided_by_id: "local-user",
    }), form);
  }

  async function handleCreateWbsRoot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => createWbsRoot(taskId, {
      title: String(data.get("title") ?? ""),
      description: String(data.get("description") ?? "") || undefined,
      created_by_id: "local-user",
    }), form);
  }

  async function handleProposeWbsChild(event: FormEvent<HTMLFormElement>, nodeId: number) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const executionTaskId = Number(data.get("execution_task_id"));
    await runAction(() => proposeWbsChild(nodeId, {
      title: String(data.get("title") ?? ""),
      description: String(data.get("description") ?? "") || undefined,
      node_type: String(data.get("node_type")) as "work" | "milestone",
      position: Number(data.get("position")),
      execution_task_id: executionTaskId || undefined,
      created_by_id: "local-user",
    }), form);
  }

  async function handleCreateWbsMilestone(event: FormEvent<HTMLFormElement>, nodeId: number) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => createWbsMilestone(nodeId, {
      title: String(data.get("title") ?? ""),
      criteria: String(data.get("criteria") ?? ""),
      created_by_id: "local-user",
    }), form);
  }

  async function handleUpdateWbsMilestone(event: FormEvent<HTMLFormElement>, milestoneId: number) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => updateWbsMilestone(milestoneId, {
      title: String(data.get("title") ?? ""),
      criteria: String(data.get("criteria") ?? ""),
    }));
  }

  async function handleProposeWbsDependency(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wbs) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => proposeWbsDependency(wbs.root_id, {
      predecessor_id: Number(data.get("predecessor_id")),
      successor_id: Number(data.get("successor_id")),
      reason: String(data.get("reason") ?? "") || undefined,
      created_by_id: "local-user",
    }), form);
  }

  async function handleDecideWbsProposal(event: FormEvent<HTMLFormElement>, proposalId: number) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runAction(() => decideWbsChangeProposal(proposalId, {
      decision: String(data.get("decision")) as "approved" | "rejected",
      note: String(data.get("note") ?? "") || undefined,
      decided_by_id: "local-user",
    }), form);
  }

  async function handleCreateEstimateRevision(event: FormEvent<HTMLFormElement>, nodeId: number, baseRevision: number, clearManual: boolean) {
    event.preventDefault();
    if (!taskId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setEstimateNotice(null);
    const optimisticHours = String(data.get("optimistic_hours") ?? "");
    const mostLikelyHours = String(data.get("most_likely_hours") ?? "");
    const pessimisticHours = String(data.get("pessimistic_hours") ?? "");
    const manualEstimate = clearManual || (!optimisticHours && !mostLikelyHours && !pessimisticHours) ? null : {
      optimistic_hours: optimisticHours,
      most_likely_hours: mostLikelyHours,
      pessimistic_hours: pessimisticHours,
    };
    try {
      await createWbsEstimateRevision(nodeId, {
        base_revision: baseRevision,
        estimate_category: String(data.get("estimate_category") ?? "") || null,
        manual_estimate: manualEstimate && {
          optimistic: manualEstimate.optimistic_hours,
          most_likely: manualEstimate.most_likely_hours,
          pessimistic: manualEstimate.pessimistic_hours,
        },
        reason: String(data.get("reason") ?? "") || undefined,
        created_by_id: "local-user",
      });
      form.reset();
      await refreshEstimateBuffer();
    } catch (err) {
      const message = String(err);
      try {
        const nextEstimateBuffer = await getEstimateBuffer(taskId);
        setEstimateBuffer(nextEstimateBuffer);
      } catch {}
      setEstimateNotice(message);
    }
  }

  if (!taskId) {
    return (
      <main className="stack">
        <Link href="/">Back to tasks</Link>
        <div className="card">Invalid task id.</div>
      </main>
    );
  }

  if (isLoading && !detail) {
    return (
      <main className="stack">
        <Link href="/">Back to tasks</Link>
        <div className="card">Loading task...</div>
      </main>
    );
  }

  if (!detail) {
    return (
      <main className="stack">
        <Link href="/">Back to tasks</Link>
        {error && <ErrorPanel message={error} />}
      </main>
    );
  }

  const activeStepId = nextActionStepId(detail);
  const planApprovedForAutoRun = !["intake", "planning", "waiting_plan_review"].includes(detail.task.status);
  const canAutoRun = activeStepId !== null && planApprovedForAutoRun && !shouldPoll && !["completed", "failed", "archived", "cancelled"].includes(detail.task.status);
  const canCloseTask = !["archived", "cancelled"].includes(detail.task.status);
  const currentStep = detail.current_pointer.step_id ? detail.steps.find((step) => step.id === detail.current_pointer.step_id) : null;

  return (
    <main className="stack">
      <Link href="/">Back to tasks</Link>
      {error && <ErrorPanel message={error} />}

      <section className="card stack">
        <div className="row between">
          <div>
            <h1>{detail.task.title}</h1>
            <p>{detail.task.goal}</p>
          </div>
          <span className="badge">{detail.task.status} · {detail.task.executor_mode === "codex" ? "tmux + Codex" : "text agent"}</span>
        </div>
        {detail.task.constraints && <p><strong>Constraints:</strong> {detail.task.constraints}</p>}
        {detail.task.project_path && <p><strong>Project path:</strong> {detail.task.project_path}</p>}
        {detail.task.codex_tmux_session && <p><strong>tmux session:</strong> <code>{detail.task.codex_tmux_session}</code></p>}
        {detail.task.log_path && <p><strong>Log path:</strong> <code>{detail.task.log_path}</code></p>}
        <div className="progress"><span style={{ width: `${detail.progress.progress_percent}%` }} /></div>
        <p>{detail.progress.progress_percent}% complete · consumed: {formatDuration(detail.progress.consumed_ms)}</p>
        <div className="row secondary-actions">
          <button type="button" onClick={handleAutoRun} disabled={!canAutoRun}>Run all remaining steps automatically</button>
          {canCloseTask && <button type="button" className="secondary" onClick={() => runAction(() => closeTask(taskId, { reason: "Closed from UI", actor_id: "local-user" }))}>Close task</button>}
          {!planApprovedForAutoRun && detail.task.status === "waiting_plan_review" && <span className="badge">Approve the plan before auto-run</span>}
          {shouldPoll && <span className="badge">Auto-updating while LLM runs</span>}
        </div>
        <div className="muted-panel stack">
          <div className="section-heading">
            <h3>Current status</h3>
            <a href="#task-workflow">Go to workflow</a>
            <span className="badge">{detail.progress.progress_percent}% complete</span>
          </div>
          {currentStep ? (
            <p><strong>Current step:</strong> step_id: {currentStep.id} · {currentStep.title} · {statusLabel(stepStatusLabels, currentStep.status)}</p>
          ) : (
            <p><strong>Current step:</strong> No step selected yet.</p>
          )}
        </div>
        <h3>Capability summary</h3>
        <p>{detail.capability_invocations_count} capability invocation records.</p>
        {detail.latest_capability_invocations.length > 0 && (
          <details>
            <summary>Show latest capability records</summary>
            <pre>{rawDetails(detail.latest_capability_invocations)}</pre>
          </details>
        )}
      </section>

      <RiskOverview wbs={wbs} estimate={estimateBuffer} estimateNotice={estimateNotice} capacity={capacity} capacityNotice={capacityNotice} capacityWeek={capacityWeek} reviews={progressReviews} />

      <ProgressReviewCard
        taskStatus={detail.task.status}
        reviews={progressReviews}
        onCreate={handleCreateProgressReview}
        onDecide={handleDecideProgressReview}
      />

      <WbsCard
        wbs={wbs}
        proposals={wbsProposals}
        onCreateRoot={handleCreateWbsRoot}
        onProposeChild={handleProposeWbsChild}
        onCreateMilestone={handleCreateWbsMilestone}
        onUpdateMilestone={handleUpdateWbsMilestone}
        onProposeDependency={handleProposeWbsDependency}
        onDecideProposal={handleDecideWbsProposal}
      />

      <EstimateBufferCard
        estimate={estimateBuffer}
        notice={estimateNotice}
        onCreateRevision={handleCreateEstimateRevision}
      />

      <CapacityCard
        report={capacity}
        notice={capacityNotice}
        weekStart={capacityWeek}
        onWeekChange={(week) => {
          setCapacityWeek(week);
          void refreshCapacity(wbs?.root_id ?? null, week);
        }}
        onCreateResource={handleCreateCapacityResource}
        onDeleteResource={handleDeleteCapacityResource}
        onUpdateAllocation={handleUpdateWeeklyAllocation}
        onUpdateCapacity={handleUpdateResourceCapacity}
        onUpdateSkill={handleUpdateResourceSkill}
        onUpdateRequirement={handleUpdateSkillRequirement}
        nodes={wbs?.nodes ?? []}
        resources={planningResources}
      />

      <PrimaryActionCard
        detail={detail}
        activeStepId={activeStepId}
        canAutoRun={canAutoRun}
        plannerPromptConfigured={plannerPromptConfig?.configured ?? false}
        isGeneratingPlan={isGeneratingPlan}
        shouldPoll={shouldPoll}
        onApprovePlan={() => runAction(() => approvePlan(taskId))}
        onAutoRun={handleAutoRun}
      />

      <div className="grid detail-grid">
        <section className="stack">
          <NextActions detail={detail} />
          <TaskForms
            taskStatus={detail.task.status}
            isGeneratingPlan={isGeneratingPlan}
            plannerPromptConfig={plannerPromptConfig}
            plannerPromptDraft={plannerPromptDraft}
            isSavingPlannerPrompt={isSavingPlannerPrompt}
            onPlannerPromptDraftChange={setPlannerPromptDraft}
            onSavePlannerPrompt={handleSavePlannerPrompt}
            onAddMessage={handleAddMessage}
            onGeneratePlan={handleGeneratePlan}
            onAutoGeneratePlan={handleAutoGeneratePlan}
            onApprovePlan={() => runAction(() => approvePlan(taskId))}
            onAddStep={handleAddStep}
          />
          <SessionMessages messages={sessionMessages} />
        </section>

        <section className="stack">
          <StepFlowCanvas taskId={taskId} taskStatus={detail.task.status} steps={detail.steps} currentStepId={activeStepId} focusStepId={currentStep?.id ?? activeStepId} runsByStep={runsByStep} comparisonGroups={comparisonGroups} refresh={refresh} setError={setError} nowMs={nowMs} />
          <CapabilityInvocations invocations={capabilityInvocations} taskId={taskId} refresh={refresh} setError={setError} />
          <Timeline events={timeline} />
          <Artifacts artifacts={artifacts} />
        </section>
      </div>
    </main>
  );
}

function RiskOverview({ wbs, estimate, estimateNotice, capacity, capacityNotice, capacityWeek, reviews }: {
  wbs: WbsTree | null;
  estimate: EstimateBufferRead | null;
  estimateNotice: string | null;
  capacity: ResourceCapacityReport | null;
  capacityNotice: string | null;
  capacityWeek: string;
  reviews: ProgressReview[];
}) {
  const blocked = wbs?.nodes.filter((node) => node.status === "blocked") ?? [];
  const nodeTitles = new Map(wbs?.nodes.map((node) => [node.id, node.title]) ?? []);
  const latestReview = reviews.reduce<ProgressReview | null>((latest, review) => !latest || review.id > latest.id ? review : latest, null);
  const currentCapacity = capacity?.week_start === capacityWeek ? capacity : null;

  return (
    <section className="card stack" aria-labelledby="risk-overview-heading">
      <div>
        <p className="eyebrow">Read-only overview</p>
        <h2 id="risk-overview-heading">Progress and risk signals</h2>
        <p>Evidence, not a schedule commitment. Milestones have no due dates; delay cannot be determined here.</p>
      </div>
      <div>
        <h3>Dependencies and milestones</h3>
        {!wbs ? <p>Unavailable: no WBS tree is loaded.</p> : <>
          {blocked.length === 0 ? <p>No blocked nodes reported.</p> : <ul>{blocked.map((node) => <li key={node.id}><strong>{node.title}</strong> is blocked by {node.blocked_by_node_ids.map((id) => nodeTitles.get(id) ?? `Node ${id}`).join(", ") || "an unspecified dependency"}.</li>)}</ul>}
          {wbs.milestones.length === 0 ? <p>No milestones recorded.</p> : <ul>{wbs.milestones.map((milestone) => <li key={milestone.id}>{milestone.title}: {milestone.status}</li>)}</ul>}
          {wbs.rollup.reportable_node_count === 0 && <p>Progress unavailable: no reportable nodes.</p>}
          {wbs.rollup.exclusion_reasons.length > 0 && <p>Excluded: {wbs.rollup.exclusion_reasons.join(", ")}.</p>}
        </>}
      </div>
      <div>
        <h3>Project buffer</h3>
        {estimateNotice ? <p>Unavailable: {estimateNotice}</p> : !estimate || estimate.project_buffer.availability === "unavailable" ? <p>Unavailable: {estimate?.project_buffer.reason ?? estimate?.reason ?? "no estimate data loaded"}.</p> : <p>Status: {estimate.project_buffer.status.replaceAll("_", " ")}. {estimate.project_buffer.consumption_percent === null ? (estimate.project_buffer.zero_buffer_reason ?? "Consumption percentage unavailable.") : `${estimate.project_buffer.consumption_percent}% consumed.`}</p>}
      </div>
      <div>
        <h3>Capacity · week of {capacityWeek}</h3>
        {capacityNotice ? <p>Unavailable: {capacityNotice}</p> : !currentCapacity ? <p>Unavailable: no capacity report loaded for this week.</p> : currentCapacity.warnings.length ? <ul>{currentCapacity.warnings.map((warning, index) => <li key={`${warning.code}-${index}`}>{warning.message}</li>)}</ul> : <p>No capacity warnings reported for this week.</p>}
      </div>
      <div>
        <h3>Latest manual review</h3>
        {!latestReview ? <p>Not assessed: no progress review recorded.</p> : <>
          <p>{latestReview.classification.replaceAll("_", " ")} · recorded {new Date(latestReview.created_at).toLocaleString()} · expected {latestReview.expected_progress_percent}%, actual {latestReview.actual_progress_percent}%.</p>
          {latestReview.observations.length > 0 && <ul>{latestReview.observations.map((observation, index) => <li key={`${observation.code}-${index}`}>{observation.message}</li>)}</ul>}
        </>}
      </div>
    </section>
  );
}

function WbsCard({
  wbs,
  proposals,
  onCreateRoot,
  onProposeChild,
  onCreateMilestone,
  onUpdateMilestone,
  onProposeDependency,
  onDecideProposal,
}: {
  wbs: WbsTree | null;
  proposals: WbsChangeProposal[];
  onCreateRoot: (event: FormEvent<HTMLFormElement>) => void;
  onProposeChild: (event: FormEvent<HTMLFormElement>, nodeId: number) => void;
  onCreateMilestone: (event: FormEvent<HTMLFormElement>, nodeId: number) => void;
  onUpdateMilestone: (event: FormEvent<HTMLFormElement>, milestoneId: number) => void;
  onProposeDependency: (event: FormEvent<HTMLFormElement>) => void;
  onDecideProposal: (event: FormEvent<HTMLFormElement>, proposalId: number) => void;
}) {
  if (!wbs) {
    return (
      <section className="card stack wbs-card">
        <div>
          <p className="eyebrow">Planning layer</p>
          <h2>WBS task tree</h2>
          <p>Create an independent work-breakdown tree. WBS nodes do not create runs or change the execution plan.</p>
        </div>
        <form className="stack" onSubmit={onCreateRoot}>
          <label>Root title<input name="title" placeholder="Program or project name" required /></label>
          <label>Description<textarea name="description" placeholder="What this work breakdown covers" /></label>
          <button type="submit">Create WBS root</button>
        </form>
      </section>
    );
  }

  const nodeTitles = Object.fromEntries(wbs.nodes.map((node) => [node.id, node.title]));
  const criticalPath = wbs.critical_path.node_ids.map((id) => nodeTitles[id] ?? `Node ${id}`);

  return (
    <section className="card stack wbs-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Planning layer</p>
          <h2>WBS task tree</h2>
          <p>Version {wbs.version}. Structure and dependencies change only after a draft proposal is approved.</p>
        </div>
        <span className="badge">{wbs.rollup.status.replaceAll("_", " ")}</span>
      </div>

      <div className="review-metrics wbs-metrics">
        <div><span>Roll-up</span><strong>{wbs.rollup.progress_percent}%</strong></div>
        <div><span>Reportable</span><strong>{wbs.rollup.reportable_node_count}</strong></div>
        <div><span>Excluded</span><strong>{wbs.rollup.excluded_node_count}</strong></div>
      </div>
      <div className="progress"><span style={{ width: `${wbs.rollup.progress_percent}%` }} /></div>
      {wbs.rollup.exclusion_reasons.length > 0 && <p className="muted">Excluded: {wbs.rollup.exclusion_reasons.join("; ")}</p>}
      <div className="muted-panel">
        <strong>Critical-path hint</strong>
        <p>{criticalPath.length > 0 ? criticalPath.join(" → ") : "No unfinished dependency chain."} ({wbs.critical_path.length} nodes)</p>
      </div>

      <div className="stack wbs-tree">
        {wbs.nodes.map((node) => {
          const milestones = wbs.milestones.filter((milestone) => milestone.node_id === node.id);
          return (
            <article className={`item wbs-node ${node.is_active ? "" : "wbs-node-inactive"}`} key={node.id} style={{ marginLeft: `${Math.min(node.depth, 6) * 20}px` }}>
              <div className="row between">
                <div>
                  <strong>{node.title}</strong>
                  <small> · node {node.id} · depth {node.depth}{node.execution_task_id ? ` · task ${node.execution_task_id}` : ""}</small>
                </div>
                <div className="row wbs-badges">
                  <span className="badge">{node.node_type}</span>
                  <span className={`badge wbs-status-${node.status}`}>{node.status.replaceAll("_", " ")}</span>
                </div>
              </div>
              {node.description && <p>{node.description}</p>}
              <div className="progress"><span style={{ width: `${node.progress_percent}%` }} /></div>
              <small>{node.progress_percent}% complete</small>
              {node.blocked_by_node_ids.length > 0 && <p className="wbs-warning">Blocked by {node.blocked_by_node_ids.map((id) => nodeTitles[id] ?? `node ${id}`).join(", ")}</p>}
              {node.excluded_from_rollup && <p className="muted">Excluded from roll-up: {node.exclusion_reason ?? "No reportable execution progress"}</p>}

              {milestones.length > 0 && (
                <div className="stack">
                  <h3>Milestones</h3>
                  {milestones.map((milestone) => (
                    <form className="muted-panel stack" key={milestone.id} onSubmit={(event) => onUpdateMilestone(event, milestone.id)}>
                      <div className="row between">
                        <strong>Milestone #{milestone.id}</strong>
                        <span className="badge">{milestone.status}</span>
                      </div>
                      <label>Title<input name="title" defaultValue={milestone.title} required /></label>
                      <label>Completion criteria<textarea name="criteria" defaultValue={milestone.criteria} required /></label>
                      <button type="submit" className="secondary">Update milestone</button>
                      <small>Status is derived from node completion and cannot be set manually.</small>
                    </form>
                  ))}
                </div>
              )}

              <details>
                <summary>Add child through review</summary>
                <form className="stack action-panel" onSubmit={(event) => onProposeChild(event, node.id)}>
                  <label>Title<input name="title" required /></label>
                  <label>Description<textarea name="description" /></label>
                  <div className="two-column">
                    <label>Node type<select name="node_type" defaultValue="work"><option value="work">work</option><option value="milestone">milestone</option></select></label>
                    <label>Sibling position<input name="position" type="number" min="1" defaultValue={node.child_ids.length + 1} required /></label>
                  </div>
                  <label>Execution task ID (optional)<input name="execution_task_id" type="number" min="1" /></label>
                  <button type="submit">Create draft proposal</button>
                  <small>The tree remains unchanged until the proposal is approved.</small>
                </form>
              </details>

              <details>
                <summary>Add milestone criteria</summary>
                <form className="stack action-panel" onSubmit={(event) => onCreateMilestone(event, node.id)}>
                  <label>Title<input name="title" required /></label>
                  <label>Completion criteria<textarea name="criteria" required /></label>
                  <button type="submit" className="secondary">Add milestone</button>
                </form>
              </details>
            </article>
          );
        })}
      </div>

      <div className="muted-panel stack">
        <h3>Dependencies</h3>
        {wbs.dependencies.length === 0 ? <p>No approved dependencies.</p> : wbs.dependencies.map((dependency) => (
          <p key={dependency.id}>{nodeTitles[dependency.predecessor_id] ?? dependency.predecessor_id} → {nodeTitles[dependency.successor_id] ?? dependency.successor_id}{dependency.reason ? ` — ${dependency.reason}` : ""}</p>
        ))}
        {wbs.nodes.length > 1 && (
          <form className="stack" onSubmit={onProposeDependency}>
            <div className="two-column">
              <label>Predecessor<select name="predecessor_id" required>{wbs.nodes.map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}</select></label>
              <label>Successor<select name="successor_id" required>{wbs.nodes.map((node) => <option key={node.id} value={node.id}>{node.title}</option>)}</select></label>
            </div>
            <label>Reason<input name="reason" placeholder="Why this ordering is required" /></label>
            <button type="submit">Propose dependency</button>
          </form>
        )}
      </div>

      <details open={proposals.some((proposal) => proposal.status === "draft")}>
        <summary>Change proposals ({proposals.length})</summary>
        <div className="stack action-panel">
          {proposals.length === 0 ? <p>No structure proposals yet.</p> : proposals.map((proposal) => (
            <article className="muted-panel stack" key={proposal.id}>
              <div className="row between">
                <strong>Proposal #{proposal.id} · {proposal.operation.replaceAll("_", " ")}</strong>
                <span className="badge">{proposal.status}</span>
              </div>
              <small>Base version {proposal.base_version} · {new Date(proposal.created_at).toLocaleString()}</small>
              {proposal.reason && <p>{proposal.reason}</p>}
              <details>
                <summary>Compare immutable before and after snapshots</summary>
                <div className="two-column wbs-snapshots">
                  <div><strong>Before</strong><pre>{rawDetails(proposal.before)}</pre></div>
                  <div><strong>After</strong><pre>{rawDetails(proposal.after)}</pre></div>
                </div>
              </details>
              {proposal.status === "draft" && (
                <form className="stack" onSubmit={(event) => onDecideProposal(event, proposal.id)}>
                  <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="rejected">Reject</option></select></label>
                  <label>Decision note<textarea name="note" /></label>
                  <button type="submit">Record decision</button>
                </form>
              )}
              {proposal.decision_note && <p>Decision note: {proposal.decision_note}</p>}
            </article>
          ))}
        </div>
      </details>
    </section>
  );
}

function CapacityCard({
  report,
  notice,
  weekStart,
  onWeekChange,
  onCreateResource,
  onDeleteResource,
  onUpdateAllocation,
  onUpdateCapacity,
  onUpdateSkill,
  onUpdateRequirement,
  nodes,
  resources,
}: {
  report: ResourceCapacityReport | null;
  notice: string | null;
  weekStart: string;
  onWeekChange: (week: string) => void;
  onCreateResource: (event: FormEvent<HTMLFormElement>) => void;
  onDeleteResource: (resourceId: number, resourceName: string) => void;
  onUpdateAllocation: (event: FormEvent<HTMLFormElement>, nodeId: number) => void;
  onUpdateCapacity: (event: FormEvent<HTMLFormElement>) => void;
  onUpdateSkill: (event: FormEvent<HTMLFormElement>) => void;
  onUpdateRequirement: (event: FormEvent<HTMLFormElement>, nodeId: number) => void;
  nodes: WbsTree["nodes"];
  resources: Array<{ id: number; name: string; weekly_capacity_hours: string | null }>;
}) {
  const activeNodeIds = new Set(nodes.filter((node) => node.is_active).map((node) => node.id));
  const atomicWorkNodes = nodes.filter((node) => node.is_active && node.node_type === "work" && node.child_ids.every((childId) => !activeNodeIds.has(childId)));

  return (
    <section className="card stack capacity-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Resource planning</p>
          <h2>Weekly capacity</h2>
          <p>Weekly load is explicit planning data. It does not schedule execution or turn duration estimates into person-hours.</p>
        </div>
        {report && <span className="badge">{report.warnings.length === 0 ? "no warnings" : `${report.warnings.length} warnings`}</span>}
      </div>
      <label>UTC week starting Monday<input type="date" value={weekStart} onChange={(event) => onWeekChange(event.target.value)} /></label>
      <details>
        <summary>Enter planning metadata</summary>
        <div className="stack action-panel">
          <form className="stack" onSubmit={onCreateResource}>
            <label>Resource label<input name="name" required placeholder="Design team" /></label>
            <label>Default weekly capacity hours<input name="weekly_capacity_hours" type="number" min="0" step="0.01" placeholder="Unknown if blank" /></label>
            <button type="submit" className="secondary">Create resource</button>
          </form>
          {resources.length > 0 && (
            <>
              <form className="muted-panel stack" onSubmit={onUpdateCapacity}>
                <strong>Set weekly capacity override for {weekStart}</strong>
                <div className="two-column"><label>Resource<select name="resource_id" required><option value="">Select a resource</option>{resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name} (#{resource.id})</option>)}</select></label><label>Capacity hours<input name="capacity_hours" type="number" min="0" step="0.01" required /></label></div>
                <button type="submit" className="secondary">Save capacity override</button>
              </form>
              <form className="muted-panel stack" onSubmit={onUpdateSkill}>
                <strong>Record a resource skill</strong>
                <div className="two-column"><label>Resource<select name="resource_id" required><option value="">Select a resource</option>{resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name} (#{resource.id})</option>)}</select></label><label>Skill name<input name="skill_name" required placeholder="python" /></label></div>
                <label>Proficiency (1–5)<input name="proficiency" type="number" min="1" max="5" step="1" required /></label>
                <button type="submit" className="secondary">Save resource skill</button>
              </form>
            </>
          )}
          {atomicWorkNodes.map((node) => (
            <div className="muted-panel stack" key={node.id}>
              <strong>{node.title}</strong>
              <form className="stack" onSubmit={(event) => onUpdateAllocation(event, node.id)}>
                <span>Plan hours for this week</span>
                <div className="two-column"><label>Resource<select name="resource_id" required><option value="">Select a resource</option>{resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name} (#{resource.id})</option>)}</select></label><label>Hours this week<input name="planned_hours" type="number" min="0" step="0.01" required /></label></div>
                <button type="submit" className="secondary">Save weekly allocation</button>
              </form>
              <form className="stack" onSubmit={(event) => onUpdateRequirement(event, node.id)}>
                <span>Require a skill</span>
                <div className="two-column"><label>Skill name<input name="skill_name" required placeholder="python" /></label><label>Minimum proficiency<input name="minimum_proficiency" type="number" min="1" max="5" step="1" required /></label></div>
                <button type="submit" className="secondary">Save skill requirement</button>
              </form>
            </div>
          ))}
        </div>
      </details>
      {notice && <ErrorPanel message={notice} />}
      {!report ? (!notice && <EmptyState title="Loading capacity">Capacity is loaded independently from task execution.</EmptyState>) : (
        <>
          <div className="stack">
            {report.resources.length === 0 ? <p className="muted">No planning resources have been configured.</p> : report.resources.map((resource) => (
              <div className="muted-panel" key={resource.resource_id}>
                <div className="row between"><strong>{resource.resource_name}</strong><span className="badge">{resource.status.replaceAll("_", " ")}</span></div>
                <p>{resource.planned_hours} planned hours ({resource.root_planned_hours} here, {resource.other_root_planned_hours} elsewhere) / {resource.available_hours ?? "unknown"} available hours</p>
                <button type="button" className="secondary" onClick={() => onDeleteResource(resource.resource_id, resource.resource_name)}>Remove resource and planning data</button>
                <small>Utilization: {resource.utilization_percent === null ? "unknown" : `${resource.utilization_percent}%`}</small>
              </div>
            ))}
          </div>
          <div className="stack">
            {report.nodes.map((node) => (
              <div className="item" key={node.node_id}>
                <div className="row between"><strong>{node.title}</strong><span className="badge">{node.skill_status.replaceAll("_", " ")}</span></div>
                <small>{node.planned_hours} planned hours · resources: {node.resource_ids.length ? node.resource_ids.join(", ") : "none"}</small>
                {node.reasons.length > 0 && <p className="muted">{node.reasons.join("; ")}</p>}
              </div>
            ))}
          </div>
          {report.warnings.length > 0 && <div className="muted-panel stack"><strong>Review warnings</strong>{report.warnings.map((warning, index) => <p key={`${warning.code}-${index}`}>{warning.message}</p>)}</div>}
          {report.suggestions.length > 0 && <div className="muted-panel stack"><strong>Manual review suggestions</strong>{report.suggestions.map((suggestion) => <p key={`${suggestion.node_id}-${suggestion.resource_id}`}>{suggestion.message}</p>)}</div>}
          <details><summary>Assumptions</summary><ul>{report.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul></details>
        </>
      )}
    </section>
  );
}

function formatHours(ms: number | null | undefined) {
  if (ms === null || ms === undefined) return "";
  return String(ms / 3_600_000);
}

function EstimateBufferCard({
  estimate,
  notice,
  onCreateRevision,
}: {
  estimate: EstimateBufferRead | null;
  notice: string | null;
  onCreateRevision: (event: FormEvent<HTMLFormElement>, nodeId: number, baseRevision: number, clearManual: boolean) => void;
}) {
  const nodeTitles = Object.fromEntries((estimate?.node_estimates ?? []).map((node) => [node.node_id, node.title]));
  const pathLabel = (nodeIds: number[]) => nodeIds.map((id) => nodeTitles[id] ?? `Node ${id}`).join(" → ");

  return (
    <section className="card stack estimate-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Time guidance</p>
          <h2>Estimates and buffers</h2>
          <p>Read-time recommendations use accepted runs or explicit three-point estimates. They never change execution order, status, or commitments.</p>
        </div>
        {estimate && <span className="badge">{estimate.availability.replaceAll("_", " ")}</span>}
      </div>

      {notice && <ErrorPanel message={notice} />}
      {!estimate ? (
        !notice && <EmptyState title="Loading time guidance">Estimate data is loaded independently from the task.</EmptyState>
      ) : estimate.root_id === null ? (
        <EmptyState title="No WBS estimate available">Create a WBS tree before configuring node estimates.</EmptyState>
      ) : (
        <>
          <small>WBS root {estimate.root_id} · structure version {estimate.wbs_version ?? "unknown"}</small>
          {estimate.reason && <p className="muted-panel">Recommendation unavailable: {estimate.reason.replaceAll("_", " ")}</p>}

          <div className="stack estimate-nodes">
            {estimate.node_estimates.map((node) => {
              return (
                <article className="item stack estimate-node" key={node.node_id}>
                  <div className="row between">
                    <div>
                      <strong>{node.title}</strong>
                      <small> · node {node.node_id} · revision {node.latest_revision}</small>
                    </div>
                    <span className="badge">{node.source}</span>
                  </div>
                  <p>Category: <strong>{node.estimate_category ?? "not set"}</strong> · accepted samples: {node.sample_count}</p>
                  <div className="review-metrics estimate-metrics">
                    <div><span>Expected</span><strong>{formatDuration(node.expected_ms)}</strong></div>
                    <div><span>Conservative</span><strong>{formatDuration(node.conservative_ms)}</strong></div>
                    <div><span>Actual</span><strong>{formatDuration(node.actual_ms)}</strong></div>
                  </div>
                  {node.reason && <small>Estimate unavailable: {node.reason.replaceAll("_", " ")}</small>}
                  {node.actual_reason && <small>Actual unavailable: {node.actual_reason.replaceAll("_", " ")}</small>}
                  {node.actual_excluded_step_ids.length > 0 && <small>Actual excluded steps: {node.actual_excluded_step_ids.join(", ")}</small>}
                  {node.evidence.length > 0 && (
                    <details>
                      <summary>Accepted-run evidence ({node.evidence.length})</summary>
                      <div className="stack action-panel">
                        {node.evidence.map((item) => (
                          <small key={item.run_id}>Task {item.task_id} · step {item.step_id} · run {item.run_id} · {formatDuration(item.duration_ms)} · {item.duration_source}</small>
                        ))}
                      </div>
                    </details>
                  )}
                  <details>
                    <summary>Record an immutable estimate revision</summary>
                    <form className="stack action-panel" onSubmit={(event) => onCreateRevision(event, node.node_id, node.latest_revision, false)}>
                      <label>Estimate category<input name="estimate_category" defaultValue={node.estimate_category ?? ""} placeholder="e.g. api-integration" /></label>
                      <div className="estimate-inputs">
                        <label>Optimistic hours<input name="optimistic_hours" type="number" min="0" step="any" defaultValue={node.source === "manual" ? formatHours(node.optimistic_ms) : ""} /></label>
                        <label>Most likely hours<input name="most_likely_hours" type="number" min="0" step="any" defaultValue={node.source === "manual" ? formatHours(node.most_likely_ms) : ""} /></label>
                        <label>Pessimistic hours<input name="pessimistic_hours" type="number" min="0" step="any" defaultValue={node.source === "manual" ? formatHours(node.conservative_ms) : ""} /></label>
                      </div>
                      <label>Reason<input name="reason" placeholder="Why this estimate changed" /></label>
                      <button type="submit">Save new revision</button>
                    </form>
                    {node.source === "manual" && (
                      <form className="stack action-panel" onSubmit={(event) => onCreateRevision(event, node.node_id, node.latest_revision, true)}>
                        <input name="estimate_category" type="hidden" value={node.estimate_category ?? ""} readOnly />
                        <label>Clear reason<input name="reason" placeholder="Why the manual values are being cleared" /></label>
                        <button type="submit" className="secondary">Clear manual values and use history</button>
                      </form>
                    )}
                  </details>
                </article>
              );
            })}
          </div>

          {estimate.schedule.availability === "available" ? (
            <div className="muted-panel stack">
              <h3>Duration-weighted main chain</h3>
              <p className="estimate-path">{pathLabel(estimate.schedule.node_ids) || "No weighted path."}</p>
              <small>Expected {formatDuration(estimate.schedule.expected_ms)} · conservative {formatDuration(estimate.schedule.conservative_ms)} · {estimate.schedule.candidate_count} candidates</small>
              <small>{estimate.schedule.tie_break}</small>
            </div>
          ) : (
            <EmptyState title="Weighted schedule unavailable">{estimate.schedule.reason?.replaceAll("_", " ") ?? "One or more atomic work nodes need an estimate."}</EmptyState>
          )}

          <BufferPanel title="Project buffer" buffer={estimate.project_buffer} path={pathLabel(estimate.schedule.node_ids)} />

          <div className="stack">
            <h3>Feeding buffers</h3>
            {estimate.feeding_buffers.length === 0 ? <p>No off-main feeding chains.</p> : estimate.feeding_buffers.map((buffer, index) => (
              <BufferPanel
                key={`${buffer.join_node_id ?? "finish"}-${index}`}
                title={`Feeding buffer to ${buffer.join_node_id === null ? "project finish" : nodeTitles[buffer.join_node_id] ?? `node ${buffer.join_node_id}`}`}
                buffer={buffer}
                path={pathLabel(buffer.path_node_ids)}
              />
            ))}
          </div>

          {estimate.assumptions.length > 0 && (
            <details>
              <summary>Assumptions and formulas</summary>
              <ul>{estimate.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function BufferPanel({ title, buffer, path }: { title: string; buffer: EstimateBufferRead["project_buffer"]; path: string }) {
  const percent = buffer.consumption_percent === null ? 0 : Number(buffer.consumption_percent);
  const visiblePercent = Math.min(100, Math.max(0, percent));
  return (
    <div className="muted-panel stack estimate-buffer">
      <div className="row between">
        <strong>{title}</strong>
        <span className={`badge buffer-${buffer.status}`}>{buffer.status.replaceAll("_", " ")}</span>
      </div>
      {path && <p className="estimate-path">{path}</p>}
      <div className="review-metrics estimate-metrics">
        <div><span>Recommended</span><strong>{formatDuration(buffer.recommended_ms)}</strong></div>
        <div><span>Consumed</span><strong>{formatDuration(buffer.consumed_ms)}</strong></div>
        <div><span>Remaining</span><strong>{formatDuration(buffer.remaining_ms)}</strong></div>
      </div>
      <div className="progress"><span style={{ width: `${visiblePercent}%` }} /></div>
      <small>{buffer.consumption_percent === null ? "Consumption percentage not applicable" : `${buffer.consumption_percent}% consumed`} · {buffer.formula}</small>
      {buffer.zero_buffer_reason && <small>{buffer.zero_buffer_reason.replaceAll("_", " ")}</small>}
      {buffer.exclusion_reasons.length > 0 && <small>Excluded: {buffer.exclusion_reasons.join("; ")}</small>}
    </div>
  );
}

const reviewableTaskStatuses = new Set(["planned", "running", "waiting_review", "needs_revision", "blocked", "failed", "completed"]);

function ProgressReviewCard({
  taskStatus,
  reviews,
  onCreate,
  onDecide,
}: {
  taskStatus: string;
  reviews: ProgressReview[];
  onCreate: (event: FormEvent<HTMLFormElement>) => void;
  onDecide: (event: FormEvent<HTMLFormElement>, reviewId: number) => void;
}) {
  const latest = reviews[0];
  const pending = latest?.decision === null;
  const classificationLabels: Record<ProgressReview["classification"], string> = {
    ahead: "Ahead of expectation",
    on_track: "On track",
    behind: "Behind expectation",
  };
  const variance = latest ? `${latest.variance_percentage_points > 0 ? "+" : ""}${latest.variance_percentage_points}` : "";

  return (
    <section className="card stack progress-review-card">
      <div className="section-heading">
        <div>
          <h2>Progress review</h2>
          <p>Compare current completion with a manually supplied expectation. Suggestions never change the plan automatically.</p>
        </div>
        {latest && <span className={`badge review-${latest.classification}`}>{classificationLabels[latest.classification]}</span>}
      </div>

      {latest && (
        <div className="stack">
          <div className="review-metrics">
            <div><span>Expected</span><strong>{latest.expected_progress_percent}%</strong></div>
            <div><span>Actual</span><strong>{latest.actual_progress_percent}%</strong></div>
            <div><span>Variance</span><strong>{variance} pp</strong></div>
          </div>
          <div className="muted-panel stack">
            <h3>Latest evidence</h3>
            <ul>{latest.observations.map((item, index) => <li key={`${item.code}-${index}`}>{item.message}</li>)}</ul>
            <h3>Suggestions</h3>
            <ul>{latest.suggestions.map((item, index) => <li key={`${item.action_type}-${index}`}>{item.message}{item.target_step_id ? ` (step ${item.target_step_id})` : ""}</li>)}</ul>
            <details>
              <summary>Show immutable snapshot</summary>
              <pre>{rawDetails(latest.snapshot)}</pre>
            </details>
          </div>
        </div>
      )}

      {pending && latest ? (
        <form className="stack" onSubmit={(event) => onDecide(event, latest.id)}>
          <h3>Record a decision</h3>
          <label>Decision
            <select name="decision" defaultValue="keep_plan">
              <option value="keep_plan">Keep the current plan</option>
              <option value="adjust_plan">Adjust the plan</option>
            </select>
          </label>
          <label>Decision note<textarea name="note" placeholder="Why this decision is appropriate" /></label>
          <button type="submit">Save decision</button>
          <p className="muted">Choosing “adjust” records intent only. Use the existing step controls to apply changes.</p>
        </form>
      ) : reviewableTaskStatuses.has(taskStatus) ? (
        <form className="row review-create-form" onSubmit={onCreate}>
          <label>Expected progress (%)<input name="expected_progress_percent" type="number" min="0" max="100" step="0.01" required /></label>
          <button type="submit">Create review</button>
        </form>
      ) : (
        <p className="muted">Progress reviews become available after a plan is approved and remain read-only after archival or cancellation.</p>
      )}

      {reviews.length > 0 && (
        <details>
          <summary>Review history ({reviews.length})</summary>
          <div className="stack review-history">
            {reviews.map((review) => (
              <article key={review.id} className="muted-panel">
                <div className="row between">
                  <strong>Review #{review.id} · {classificationLabels[review.classification]}</strong>
                  <span>{new Date(review.created_at).toLocaleString()}</span>
                </div>
                <p>Expected {review.expected_progress_percent}% · actual {review.actual_progress_percent}% · variance {review.variance_percentage_points > 0 ? "+" : ""}{review.variance_percentage_points} pp</p>
                <p>Decision: {review.decision ? review.decision.replaceAll("_", " ") : "pending"}{review.decision_note ? ` — ${review.decision_note}` : ""}</p>
              </article>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function PrimaryActionCard({
  detail,
  activeStepId,
  canAutoRun,
  plannerPromptConfigured,
  isGeneratingPlan,
  shouldPoll,
  onApprovePlan,
  onAutoRun,
}: {
  detail: TaskDetail;
  activeStepId: number | null;
  canAutoRun: boolean;
  plannerPromptConfigured: boolean;
  isGeneratingPlan: boolean;
  shouldPoll: boolean;
  onApprovePlan: () => void;
  onAutoRun: () => void;
}) {
  let title = "Continue task";
  let copy = detail.next_actions[0]?.label ?? "No immediate action is available.";
  let action: ReactNode = null;

  if (detail.task.status === "intake" || detail.task.status === "planning") {
    title = "Create the plan";
    copy = plannerPromptConfigured ? "Use the Plan task panel below to generate concrete steps from the current prompt." : "Save a planner system prompt first, then generate the plan.";
  } else if (detail.task.status === "waiting_plan_review") {
    title = "Review the plan";
    copy = "Approve the generated plan when it looks right, or regenerate it from the Plan task panel.";
    action = <button type="button" onClick={onApprovePlan}>Approve plan</button>;
  } else if (shouldPoll) {
    title = "Execution is running";
    copy = "The page is refreshing while the current run is active.";
  } else if (activeStepId !== null) {
    title = "Run the next step";
    copy = `Step ${activeStepId} is ready. Select it in the workflow or run all remaining steps automatically.`;
    action = <button type="button" onClick={onAutoRun} disabled={!canAutoRun}>Run all remaining steps</button>;
  } else if (detail.task.status === "completed") {
    title = "Task complete";
    copy = "All active steps are complete.";
  }

  return (
    <section className="primary-action">
      <div>
        <p className="eyebrow">Next operation</p>
        <h2 className="primary-action-title">{title}</h2>
        <p className="primary-action-copy">{copy}</p>
      </div>
      <div className="primary-action-controls">
        {isGeneratingPlan && <span className="badge running-badge">Generating plan</span>}
        {shouldPoll && <span className="badge running-badge">Running</span>}
        {action}
      </div>
    </section>
  );
}

function NextActions({ detail }: { detail: TaskDetail }) {
  const taskActions = detail.next_actions.filter((action) => action.target_type === "task" || action.target_type === "comparison_group");
  if (taskActions.length === 0) {
    return null;
  }
  return (
    <details className="card">
      <summary>Task next actions ({taskActions.length})</summary>
      <div className="stack action-panel">
        {taskActions.map((action) => (
          <div className="item stack" key={`${action.action_type}-${action.api.path}-${JSON.stringify(action.target)}`}>
            <div className="row between">
              <strong>{action.label}</strong>
              <span className="badge">{action.action_type}</span>
            </div>
            <small>{action.api.method} {action.api.path}</small>
          </div>
        ))}
      </div>
    </details>
  );
}

function TaskForms({
  taskStatus,
  isGeneratingPlan,
  plannerPromptConfig,
  plannerPromptDraft,
  isSavingPlannerPrompt,
  onPlannerPromptDraftChange,
  onSavePlannerPrompt,
  onAddMessage,
  onGeneratePlan,
  onAutoGeneratePlan,
  onApprovePlan,
  onAddStep,
}: {
  taskStatus: string;
  isGeneratingPlan: boolean;
  plannerPromptConfig: PlannerPromptConfig | null;
  plannerPromptDraft: string;
  isSavingPlannerPrompt: boolean;
  onPlannerPromptDraftChange: (value: string) => void;
  onSavePlannerPrompt: (event: FormEvent<HTMLFormElement>) => void;
  onAddMessage: (event: FormEvent<HTMLFormElement>) => void;
  onGeneratePlan: (event: FormEvent<HTMLFormElement>) => void;
  onAutoGeneratePlan: (event: FormEvent<HTMLFormElement>) => void;
  onApprovePlan: () => void;
  onAddStep: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const promptMissing = plannerPromptConfig?.configured === false;
  return (
    <section className="card stack">
      <div className="section-heading">
        <h2>Task controls</h2>
        <span className="badge">{taskStatus}</span>
      </div>

      <div className="control-group stack">
        <div className="section-heading">
          <h3>{taskStatus === "waiting_plan_review" ? "Review or regenerate plan" : "Plan task"}</h3>
          <span className="badge">{plannerPromptConfig?.configured ? "prompt configured" : "prompt missing"}</span>
        </div>
        {taskStatus === "waiting_plan_review" && <button type="button" onClick={onApprovePlan}>Approve current plan</button>}
        <form className="stack" onSubmit={onAutoGeneratePlan}>
          <p>Recommended: let the LLM decompose the task into concrete steps.</p>
          {promptMissing && <p className="running-note">Save the planner system prompt before automatic generation.</p>}
          {isGeneratingPlan && <p className="running-note">Planner is generating the step plan now. Please wait...</p>}
          <input name="reason" defaultValue={taskStatus === "waiting_plan_review" ? "Replace plan with LLM decomposition" : "LLM decomposition"} disabled={isGeneratingPlan || promptMissing} />
          <textarea name="instructions" placeholder="Optional planner instructions" disabled={isGeneratingPlan || promptMissing} />
          <button disabled={isGeneratingPlan || promptMissing}>{isGeneratingPlan ? "Generating plan..." : taskStatus === "waiting_plan_review" ? "Regenerate automatically" : "Generate automatically"}</button>
        </form>
      </div>

      <details className="control-group advanced-section" open={!plannerPromptConfig?.configured}>
        <summary>Planner setup</summary>
        <form className="stack action-panel" onSubmit={onSavePlannerPrompt}>
          <div className="row between">
            <strong>Planner system prompt</strong>
            <span className="badge">{plannerPromptConfig?.configured ? "configured" : "not configured"}</span>
          </div>
          <textarea value={plannerPromptDraft} onChange={(event) => onPlannerPromptDraftChange(event.target.value)} placeholder="Enter the system prompt used for automatic plan generation" required />
          {plannerPromptConfig?.updated_at && <small>Last updated: {new Date(plannerPromptConfig.updated_at).toLocaleString()}</small>}
          <button className="secondary" disabled={isSavingPlannerPrompt}>{isSavingPlannerPrompt ? "Saving prompt..." : "Save planner prompt"}</button>
        </form>
      </details>

      <form className="control-group stack" onSubmit={onAddMessage}>
        <h3>Add message</h3>
        <textarea name="message" placeholder="Message" required />
        <textarea name="constraints" placeholder="Updated constraints" />
        <button className="secondary">Add message</button>
      </form>

      <details className="control-group advanced-section">
        <summary>Advanced manual controls</summary>
        <div className="stack action-panel">
          <form className="stack" onSubmit={onGeneratePlan}>
            <h3>Generate plan manually</h3>
            <p>Manual mode uses the fields below exactly; it does not ask the LLM to expand the plan.</p>
            <input name="reason" defaultValue="Initial decomposition" />
            {defaultPlanSteps.map((step, index) => (
              <div className="item stack" key={step.title}>
                <input name={`step_${index + 1}_title`} defaultValue={step.title} required={index === 0} />
                <textarea name={`step_${index + 1}_objective`} defaultValue={step.objective} required={index === 0} />
              </div>
            ))}
            <button className="secondary">Generate manual plan</button>
          </form>

          <form className="stack" onSubmit={onAddStep}>
            <h3>Add step</h3>
            <input name="title" placeholder="Step title" required />
            <textarea name="objective" placeholder="Step objective" required />
            <select name="insert_mode" defaultValue="append_to_end">
              <option value="append_to_end">Append to end</option>
              <option value="insert_after_step">Insert after step</option>
              <option value="insert_before_step">Insert before step</option>
            </select>
            <input name="target_step_id" placeholder="Target step id for insert" />
            <input name="created_reason" placeholder="Created reason" />
            <button className="secondary">Add step</button>
          </form>
        </div>
      </details>
    </section>
  );
}

function SessionMessages({ messages }: { messages: TaskMessage[] }) {
  return (
    <section className="card stack">
      <h2>Messages added this session</h2>
      {messages.length === 0 ? <EmptyState title="No session messages">Messages you add from this page will appear here.</EmptyState> : messages.map((message) => (
        <div className="item" key={message.id}>
          <strong>{message.author_type}</strong>: {message.message}
        </div>
      ))}
    </section>
  );
}

function StepFlowCanvas({
  taskId,
  taskStatus,
  steps,
  currentStepId,
  focusStepId,
  runsByStep,
  comparisonGroups,
  refresh,
  setError,
  nowMs,
}: {
  taskId: number;
  taskStatus: string;
  steps: Step[];
  currentStepId: number | null;
  focusStepId: number | null;
  runsByStep: RunsByStep;
  comparisonGroups: Record<number, StepComparisonGroup>;
  refresh: () => Promise<void>;
  setError: (value: string | null) => void;
  nowMs: number;
}) {
  const nextStepId = currentStepId;
  const [focusMode, setFocusMode] = useState(false);
  const [selectedStepId, setSelectedStepId] = useState<number | null>(() => initialSelectedStepId(steps, currentStepId));

  useEffect(() => {
    if (steps.length === 0) {
      setSelectedStepId(null);
      return;
    }
    if (selectedStepId === null || !steps.some((step) => step.id === selectedStepId)) {
      setSelectedStepId(initialSelectedStepId(steps, currentStepId));
    }
  }, [steps, selectedStepId, currentStepId]);

  async function runStepAction(action: () => Promise<unknown>, form?: HTMLFormElement) {
    setError(null);
    try {
      await action();
      form?.reset();
      await refresh();
    } catch (err) {
      setError(String(err));
    }
  }

  const hasRunningOrReviewStep = steps.some((step) => ["running", "waiting_review"].includes(step.status));
  const { nodes, edges } = layoutStepGraph(steps);
  const nodeById = new Map(nodes.map((node) => [node.step.id, node]));
  const runningNode = nodes.find((node) => node.step.status === "running") ?? null;
  const focusNode = focusStepId === null ? null : nodeById.get(focusStepId) ?? null;
  const selectedNode = focusMode ? focusNode : selectedStepId === null ? null : nodeById.get(selectedStepId) ?? null;
  const otherAttentionSteps = focusMode ? steps.filter((step) => step.is_active && step.id !== focusStepId && ["waiting_review", "failed", "needs_revision"].includes(step.status)) : [];
  const selectedStep = selectedNode?.step ?? null;
  const selectedRuns = selectedStep ? runsByStep[selectedStep.id] ?? [] : [];
  const canvasWidth = Math.max(640, ...nodes.map((node) => node.x + node.width + workflowPadding));
  const canvasHeight = Math.max(260, ...nodes.map((node) => node.y + node.height + workflowPadding));

  return (
    <section id="task-workflow" className="card stack workflow-card">
      <div className="row between workflow-toolbar">
        <h2>Task workflow</h2>
        <div className="row workflow-status-pills">
          {runningNode && <span className="badge running-badge">Running: Step {runningNode.displayOrder} · {runningNode.step.title}</span>}
          {!runningNode && nextStepId !== null && <span className="badge">Next step: {nextStepId}</span>}
          <button type="button" className="secondary" aria-pressed={focusMode} disabled={!focusMode && !focusNode} onClick={() => setFocusMode(!focusMode)}>Focus mode</button>
        </div>
      </div>

      {focusMode && <p>Focus mode shows the current step and its existing controls. It does not start or pause work.</p>}
      {otherAttentionSteps.length > 0 && (
        <div className="stack">
          <h3>Other steps needing attention</h3>
          <div className="row">
            {otherAttentionSteps.map((step) => (
              <button key={step.id} type="button" className="secondary" onClick={() => {
                setSelectedStepId(step.id);
                setFocusMode(false);
              }}>{step.title} · {statusLabel(stepStatusLabels, step.status)}</button>
            ))}
          </div>
        </div>
      )}

      {steps.length === 0 ? <EmptyState title="No workflow steps">Generate a plan or add the first step to start the workflow.</EmptyState> : (
        <>
          {!focusMode && <div className="workflow-canvas-shell">
            <div className="workflow-canvas-scroll">
              <div className="workflow-board" style={{ width: canvasWidth, height: canvasHeight }}>
                <svg className="workflow-edges" width={canvasWidth} height={canvasHeight} viewBox={`0 0 ${canvasWidth} ${canvasHeight}`} aria-hidden="true">
                  <defs>
                    <marker id="workflow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M 0 0 L 10 5 L 0 10 z" />
                    </marker>
                  </defs>
                  {edges.map((edge) => {
                    const fromNode = nodeById.get(edge.from);
                    const toNode = nodeById.get(edge.to);
                    if (!fromNode || !toNode) return null;
                    return <path key={edge.id} className={`workflow-edge workflow-edge-${edge.type}`} d={edgePath(fromNode, toNode)} markerEnd="url(#workflow-arrow)" />;
                  })}
                </svg>

                {nodes.map((node) => {
                  const step = node.step;
                  const stepRuns = runsByStep[step.id] ?? [];
                  const runningRun = stepRuns.find((run) => run.status === "running");
                  return (
                    <div
                      role="button"
                      tabIndex={0}
                      key={step.id}
                      className={workflowNodeClass(step, selectedStepId)}
                      style={{ left: node.x, top: node.y, width: node.width, minHeight: node.height }}
                      onClick={() => setSelectedStepId(step.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedStepId(step.id);
                        }
                      }}
                    >
                      <div className="row between">
                        <span className="badge">Step {node.displayOrder}</span>
                        <span className={`badge ${step.status === "running" ? "running-badge" : ""}`}>{step.status === "running" ? "Running now" : statusLabel(stepStatusLabels, step.status)}</span>
                      </div>
                      <strong>{step.title}</strong>
                      <p>{step.objective}</p>
                      <small>step_id: {step.id} · runs: {stepRuns.length} · consumed: {formatDuration(stepDisplayDuration(step, stepRuns, nowMs))}</small>
                      {runningRun && <small>Running attempt {runningRun.attempt_number} · {formatDuration(runDisplayDuration(runningRun, nowMs))}</small>}
                      {(step.is_fork || step.comparison_group_id || step.branch_status) && (
                        <small>{step.variant_label ?? (step.is_fork ? "fork" : "variant")} · {step.branch_status ?? "active"}</small>
                      )}
                      {(step.is_selected_variant || step.selected_variant) && <span className="badge">selected variant</span>}
                      <WorkflowNodeActions taskId={taskId} step={step} hasRunningOrReviewStep={hasRunningOrReviewStep} runStepAction={runStepAction} onSelect={() => setSelectedStepId(step.id)} />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>}

          <div key={selectedStep?.id} className="workflow-detail-panel item stack">
            {selectedStep ? (
              <>
                <div className="row between">
                  <div className="stack">
                    <span className="badge">Step {selectedNode?.displayOrder ?? selectedStep.step_order}</span>
                    <h3>{selectedStep.title}</h3>
                    <p>{selectedStep.objective}</p>
                  </div>
                  <span className="badge">{statusLabel(stepStatusLabels, selectedStep.status)}</span>
                </div>
                {selectedStep.status === "running" && <p className="running-note">{selectedRuns.find((run) => run.status === "running")?.executor_type === "codex" ? "Codex is programming in tmux now. The canvas will update automatically when the hook returns." : "LLM is executing this step now. The canvas will update automatically when it finishes."}</p>}
                <small>
                  step_id: {selectedStep.id} · active: {String(selectedStep.is_active)} · approved_run_id: {selectedStep.approved_run_id ?? "none"} · runs_count: {selectedRuns.length} · consumed: {formatDuration(stepDisplayDuration(selectedStep, selectedRuns, nowMs))}
                </small>
                {selectedStep.comparison_group_id && (
                  <small>
                    variant_label: {selectedStep.variant_label ?? "none"} · branch_status: {selectedStep.branch_status ?? "none"} · comparison_group_id: {selectedStep.comparison_group_id}
                  </small>
                )}
                <StepMutationForms taskId={taskId} step={selectedStep} comparisonGroups={comparisonGroups} runStepAction={runStepAction} />
                <StepRunForms taskId={taskId} taskStatus={taskStatus} step={selectedStep} isNextStep={selectedStep.id === nextStepId} hasRunningOrReviewStep={hasRunningOrReviewStep} runStepAction={runStepAction} />
                {selectedRuns.map((run) => (
                  <RunCard key={run.id} run={run} taskId={taskId} stepId={selectedStep.id} runStepAction={runStepAction} nowMs={nowMs} />
                ))}
                {selectedStep.comparison_group_id && comparisonGroups[selectedStep.comparison_group_id] && (
                  <ComparisonGroupCard group={comparisonGroups[selectedStep.comparison_group_id]} taskId={taskId} runStepAction={runStepAction} />
                )}
              </>
            ) : (
              focusMode ? (
                <EmptyState title="No current step">Exit focus mode to inspect the workflow and previous runs.</EmptyState>
              ) : (
                <EmptyState title="Select a step">Select a workflow node to inspect and operate on that step.</EmptyState>
              )
            )}
          </div>
        </>
      )}
    </section>
  );
}

function WorkflowNodeActions({
  taskId,
  step,
  hasRunningOrReviewStep,
  runStepAction,
  onSelect,
}: {
  taskId: number;
  step: Step;
  hasRunningOrReviewStep: boolean;
  runStepAction: (action: () => Promise<unknown>, form?: HTMLFormElement) => Promise<void>;
  onSelect: () => void;
}) {
  const branchEnabled = canBranchRun(step, hasRunningOrReviewStep);
  const retryEnabled = canRetryInPlace(step, hasRunningOrReviewStep);

  async function runNodeAction(event: MouseEvent<HTMLButtonElement>, action: () => Promise<unknown>) {
    event.stopPropagation();
    onSelect();
    await runStepAction(action);
  }

  return (
    <div className="workflow-node-actions">
      <button
        type="button"
        className="workflow-node-action secondary"
        disabled={!branchEnabled}
        onClick={(event) => {
          event.stopPropagation();
          onSelect();
        }}
      >
        Edit branch request
      </button>
      <button
        type="button"
        className="workflow-node-action secondary"
        disabled={!retryEnabled}
        onClick={(event) => runNodeAction(event, () => retryStep(taskId, step.id, { executor_type: "agent", input: { instruction: "" } }))}
      >
        {retryLabel(step)}
      </button>
    </div>
  );
}

function StepMutationForms({
  taskId,
  step,
  comparisonGroups,
  runStepAction,
}: {
  taskId: number;
  step: Step;
  comparisonGroups: Record<number, StepComparisonGroup>;
  runStepAction: (action: () => Promise<unknown>, form?: HTMLFormElement) => Promise<void>;
}) {
  async function handleEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => updateStep(taskId, step.id, {
      title: String(data.get("title") ?? ""),
      objective: String(data.get("objective") ?? ""),
      estimate_category: String(data.get("estimate_category") ?? "") || null,
    }));
  }

  async function handleSupersede(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => supersedeStep(taskId, step.id, {
      new_step: { title: String(data.get("title") ?? ""), objective: String(data.get("objective") ?? "") },
      reason: String(data.get("reason") ?? "") || undefined,
      actor_id: "local-user",
    }), form);
  }

  async function handleFork(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => forkStep(taskId, step.id, {
      variant_label: String(data.get("variant_label") ?? ""),
      title: String(data.get("title") ?? ""),
      objective: String(data.get("objective") ?? ""),
      fork_reason: String(data.get("fork_reason") ?? "") || undefined,
      clone_subtree: data.get("clone_subtree") === "on",
      created_by_type: "human",
      created_by_id: "local-user",
    }), form);
  }

  return (
    <details>
      <summary>Modify this step</summary>
      <div className="stack action-panel">
        <div className="two-column">
          <button type="button" className="secondary" onClick={() => runStepAction(() => skipStep(taskId, step.id, { reason: "Skipped from UI", actor_id: "local-user" }))}>Skip step</button>
          <button type="button" className="secondary" onClick={() => step.comparison_group_id !== null && runStepAction(() => getStepComparison(taskId, step.comparison_group_id as number))} disabled={step.comparison_group_id === null}>Compare variants</button>
          <button type="button" className="secondary" onClick={() => runStepAction(() => abandonStepVariant(taskId, step.id, { reason: "Abandoned from UI", actor_id: "local-user" }))}>Abandon variant</button>
        </div>
        <form className="stack" onSubmit={handleEdit}>
          <input name="title" defaultValue={step.title} placeholder="Step title" />
          <textarea name="objective" defaultValue={step.objective} placeholder="Step objective" />
          <input name="estimate_category" defaultValue={step.estimate_category ?? ""} placeholder="Estimate category (optional)" />
          <button className="secondary">Save step content</button>
        </form>
        <form className="stack" onSubmit={handleSupersede}>
          <input name="title" placeholder="Replacement title" />
          <textarea name="objective" placeholder="Replacement objective" />
          <input name="reason" placeholder="Supersede reason" />
          <button className="secondary">Supersede step</button>
        </form>
        <form className="stack" onSubmit={handleFork}>
          <input name="variant_label" placeholder="Variant label" />
          <input name="title" placeholder="Fork title" />
          <textarea name="objective" placeholder="Fork objective" />
          <input name="fork_reason" placeholder="Fork reason" />
          <label><input name="clone_subtree" type="checkbox" /> Clone subtree</label>
          <button className="secondary">Fork step</button>
        </form>
        {step.comparison_group_id && comparisonGroups[step.comparison_group_id] && <p>Comparison group loaded below.</p>}
      </div>
    </details>
  );
}

function ComparisonGroupCard({
  group,
  taskId,
  runStepAction,
}: {
  group: StepComparisonGroup;
  taskId: number;
  runStepAction: (action: () => Promise<unknown>, form?: HTMLFormElement) => Promise<void>;
}) {
  return (
    <div className="item stack">
      <div className="row between">
        <strong>Comparison group {group.comparison_group_id}</strong>
        <span className="badge">{group.status}</span>
      </div>
      <small>base_step_id: {group.base_step_id ?? "none"} · selected_step_id: {group.selected_step_id ?? "none"}</small>
      {group.variants.map((variant) => (
        <div className="item" key={variant.step_id}>
          <strong>{variant.variant_label ?? `step ${variant.step_id}`}</strong>
          <small> · step_id: {variant.step_id} · status: {variant.status} · branch_status: {variant.branch_status ?? "none"} · runs: {variant.runs_count} · approved_run_id: {variant.approved_run_id ?? "none"} · artifacts: {variant.artifacts_count}</small>
          <button type="button" className="secondary" onClick={() => runStepAction(() => selectStepVariant(taskId, group.comparison_group_id, { selected_step_id: variant.step_id, note: "Selected from UI", actor_id: "local-user" }))}>Select variant</button>
        </div>
      ))}
      {group.next_actions.length > 0 && (
        <details>
          <summary>Show comparison actions</summary>
          <pre>{rawDetails(group.next_actions)}</pre>
        </details>
      )}
    </div>
  );
}

function StepRunForms({
  taskId,
  taskStatus,
  step,
  isNextStep,
  hasRunningOrReviewStep,
  runStepAction,
}: {
  taskId: number;
  taskStatus: string;
  step: Step;
  isNextStep: boolean;
  hasRunningOrReviewStep: boolean;
  runStepAction: (action: () => Promise<unknown>, form?: HTMLFormElement) => Promise<void>;
}) {
  async function handleStartRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => createRun(taskId, step.id, { executor_type: "agent", input: { instruction: String(data.get("instruction") ?? "") } }), form);
  }

  async function handleAutoRunFromStep(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => autoRunFromStep(taskId, step.id, {
      executor_type: "agent",
      input: { instruction: String(data.get("instruction") ?? "Automatically execute this branch from the selected step.") },
    }), form);
  }

  async function handleBranchRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => rerunStep(taskId, step.id, { executor_type: "agent", input: {}, change_request: String(data.get("change_request") ?? "") || undefined }), form);
  }

  async function handleRetry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => retryStep(taskId, step.id, { executor_type: "agent", input: { instruction: String(data.get("instruction") ?? "") } }), form);
  }

  const planApproved = !["intake", "planning", "waiting_plan_review"].includes(taskStatus);
  const canStart = planApproved && ["pending", "needs_revision", "failed"].includes(step.status) && isNextStep;
  const canAutoRunFromStep = planApproved && ["pending", "needs_revision", "failed"].includes(step.status) && !hasRunningOrReviewStep;
  const canCreateBranchRun = planApproved && canBranchRun(step, hasRunningOrReviewStep);
  const canRetry = planApproved && canRetryInPlace(step, hasRunningOrReviewStep);

  if (!canStart && !canAutoRunFromStep && !canCreateBranchRun && !canRetry) {
    return null;
  }

  return (
    <div className="two-column">
      {canStart && (
        <form className="stack" onSubmit={handleStartRun}>
          {isNextStep && <strong>Next step</strong>}
          <input name="instruction" placeholder="Optional LLM instruction" />
          <button>{isNextStep ? "Run current step" : "Run step"}</button>
        </form>
      )}
      {canAutoRunFromStep && (
        <form className="stack" onSubmit={handleAutoRunFromStep}>
          <small>Runs this step, then continues along this branch only.</small>
          <input name="instruction" placeholder="Optional branch run instruction" />
          <button className="secondary">Run from this step</button>
        </form>
      )}
      {canCreateBranchRun && (
        <form className="stack" onSubmit={handleBranchRun}>
          <small>Creates a new branch from this step and starts it. The change is saved into the branch step objective.</small>
          <input name="change_request" placeholder="Branch change request" />
          <button className="secondary">{branchRunLabel(step)}</button>
        </form>
      )}
      {canRetry && (
        <form className="stack" onSubmit={handleRetry}>
          <small>Creates a new attempt on this same step without opening a branch.</small>
          <input name="instruction" placeholder="Rerun instruction" />
          <button className="secondary">{retryLabel(step)}</button>
        </form>
      )}
    </div>
  );
}

function RunCard({
  run,
  taskId,
  stepId,
  runStepAction,
  nowMs,
}: {
  run: StepRun;
  taskId: number;
  stepId: number;
  runStepAction: (action: () => Promise<unknown>, form?: HTMLFormElement) => Promise<void>;
  nowMs: number;
}) {
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => submitRun(taskId, stepId, run.id, { output: { summary: String(data.get("summary") ?? "") } }), form);
  }

  async function handleCapabilityInvocation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    await runStepAction(() => createCapabilityInvocation(taskId, stepId, run.id, {
      capability_id: String(data.get("capability_id") || "generate_report"),
      input: { topic: String(data.get("topic") ?? "") },
      invoked_by_type: String(data.get("invoked_by_type") || "agent"),
      invoked_by_id: "ui-agent",
    }), form);
  }

  return (
    <div className="item stack">
      <div className="row between">
        <strong>Attempt {run.attempt_number}</strong>
        <span className="badge">{run.executor_type} · {statusLabel(runStatusLabels, run.status)}</span>
      </div>
      <small>duration: {formatDuration(runDisplayDuration(run, nowMs))} · started: {run.started_at ?? "not started"} · ended: {run.ended_at ?? "not ended"}</small>
      <p>{runSummary(run)}</p>
      <details>
        <summary>Show raw run details</summary>
        <pre>{rawDetails({ input: run.input, output: run.output, error: run.error })}</pre>
      </details>
      {run.status === "running" && run.executor_type === "human" && (
        <>
          <p>This human run is still running. Submit its output before review.</p>
          <form className="stack" onSubmit={handleSubmit}>
            <input name="summary" placeholder="Output summary" />
            <button>Submit run for review</button>
          </form>
        </>
      )}
      {run.status === "running" && run.executor_type !== "human" && (
        <>
          <p>{run.executor_type === "codex" ? "Codex is running in tmux. The Stop hook will notify this project when it finishes." : "LLM execution is running in the background. This page updates automatically while it runs."}</p>
          <form className="stack" onSubmit={handleCapabilityInvocation}>
            <input name="capability_id" defaultValue="generate_report" />
            <select name="invoked_by_type" defaultValue="agent">
              <option value="human">human</option>
              <option value="agent">agent</option>
              <option value="worker">worker</option>
              <option value="system">system</option>
            </select>
            <input name="topic" placeholder="Capability input topic" />
            <button className="secondary">Record capability invocation</button>
          </form>
        </>
      )}
      {run.status === "submitted" && (
        <>
          <p>This run is ready for review.</p>
          <div className="two-column">
            <button type="button" className="secondary" onClick={() => runStepAction(() => reviewRun(taskId, stepId, run.id, "approved"))}>Approve run</button>
            <button type="button" className="secondary" onClick={() => runStepAction(() => reviewRun(taskId, stepId, run.id, "request_revision"))}>Request revision</button>
          </div>
        </>
      )}
      {run.status === "accepted" && <p>This step is complete.</p>}
      {run.status === "rejected" && <p>This run needs revision. Use rerun on the step card.</p>}
    </div>
  );
}

function CapabilityInvocations({
  invocations,
  taskId,
  refresh,
  setError,
}: {
  invocations: CapabilityInvocation[];
  taskId: number;
  refresh: () => Promise<void>;
  setError: (value: string | null) => void;
}) {
  async function handleUpdate(event: FormEvent<HTMLFormElement>, invocation: CapabilityInvocation) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError(null);
    try {
      const outputRaw = String(data.get("output") ?? "").trim();
      await updateCapabilityInvocation(taskId, invocation.id, {
        status: String(data.get("status") || invocation.status),
        output: outputRaw ? JSON.parse(outputRaw) : null,
        error: String(data.get("error") ?? "") || null,
        artifacts: [],
      });
      form.reset();
      await refresh();
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <section className="card stack">
      <h2>Capability invocations</h2>
      {invocations.length === 0 ? <EmptyState title="No capability invocations">Tool and capability calls will appear here after a run records them.</EmptyState> : invocations.map((invocation) => (
        <div className="item stack" key={invocation.id}>
          <div className="row between">
            <strong>{invocation.capability_name ?? invocation.capability_id}</strong>
            <span className="badge">{invocation.status}</span>
          </div>
          <small>capability_id: {invocation.capability_id} · step_id: {invocation.step_id ?? "none"} · run_id: {invocation.run_id ?? "none"} · adapter_id: {invocation.adapter_id ?? "none"} · completed_at: {invocation.completed_at ?? "not completed"}</small>
          <p>{capabilitySummary(invocation)}</p>
          <details>
            <summary>Show raw invocation details</summary>
            <pre>{rawDetails({ input: invocation.input, output: invocation.output, error: invocation.error, artifacts: invocation.artifacts })}</pre>
          </details>
          <form className="stack" onSubmit={(event) => handleUpdate(event, invocation)}>
            <select name="status" defaultValue={invocation.status}>
              <option value="pending">pending</option>
              <option value="running">running</option>
              <option value="succeeded">succeeded</option>
              <option value="failed">failed</option>
              <option value="blocked">blocked</option>
              <option value="cancelled">cancelled</option>
            </select>
            <textarea name="output" placeholder='{"summary":"Recorded from UI"}' />
            <input name="error" placeholder="Error message" />
            <button className="secondary">Update invocation</button>
          </form>
        </div>
      ))}
    </section>
  );
}

const timelineEventLabels: Record<string, string> = {
  task_created: "Task created",
  task_message_added: "User message added",
  task_revision_created: "Plan revision created",
  task_plan_generated: "Step plan generated",
  task_plan_approved: "Step plan approved",
  progress_recalculated: "Progress updated",
  progress_review_created: "Progress review created",
  progress_review_decided: "Progress review decided",
  step_added: "Step added",
  step_inserted: "Step inserted",
  step_skipped: "Step skipped",
  step_superseded: "Step superseded",
  step_forked: "Step variant forked",
  step_subtree_cloned: "Step subtree cloned",
  step_variant_selected: "Step variant selected",
  comparison_group_created: "Variant comparison created",
  comparison_group_resolved: "Variant comparison resolved",
  step_run_started: "Step run started",
  step_run_submitted: "Step run submitted",
  step_run_reviewed: "Step run reviewed",
  step_approved: "Step approved",
  step_needs_revision: "Step needs revision",
  step_rerun_created: "Step rerun started",
  step_rerun_branch_created: "Rerun branch created",
  step_branch_cloned: "Workflow branch cloned",
  capability_invocation_recorded: "Capability invocation recorded",
  capability_invocation_updated: "Capability invocation updated",
  wbs_node_created: "WBS root created",
  wbs_milestone_created: "WBS milestone created",
  wbs_milestone_updated: "WBS milestone updated",
  wbs_change_proposed: "WBS change proposed",
  wbs_change_approved: "WBS change approved",
  wbs_change_rejected: "WBS change rejected",
  wbs_estimate_revision_created: "WBS estimate revision created",
  step_updated: "Step updated",
};

function timelineEventLabel(eventType: string) {
  return timelineEventLabels[eventType] ?? eventType.replaceAll("_", " ");
}

function timelineEventSummary(event: TimelineEvent) {
  switch (event.event_type) {
    case "task_created":
      return typeof event.payload.title === "string" ? `Task: ${event.payload.title}` : "Task was created.";
    case "task_message_added":
      return typeof event.payload.message === "string" ? event.payload.message : "A message was added to the task.";
    case "task_revision_created":
      return typeof event.payload.reason === "string" ? event.payload.reason : "A new plan revision was created.";
    case "task_plan_generated":
      return `Generated ${event.payload.step_count ?? "multiple"} steps.`;
    case "task_plan_approved":
      return event.payload.decision === "request_revision" ? "Plan needs revision." : "Plan was approved.";
    case "progress_recalculated":
      return typeof event.payload.progress_percent === "number" ? `Progress is ${event.payload.progress_percent}%.` : "Progress was updated.";
    case "progress_review_created":
      return `Expected ${event.payload.expected_progress_percent ?? "unknown"}% · actual ${event.payload.actual_progress_percent ?? "unknown"}% · ${event.payload.classification ?? "unclassified"}.`;
    case "progress_review_decided":
      return typeof event.payload.decision === "string" ? `Decision: ${event.payload.decision.replaceAll("_", " ")}.` : "A progress review decision was recorded.";
    case "step_added":
    case "step_inserted":
      return typeof event.payload.title === "string" ? event.payload.title : "A step was added.";
    case "step_skipped":
      return typeof event.payload.reason === "string" ? event.payload.reason : "A step was skipped.";
    case "step_run_started":
      return "A step run was started.";
    case "step_run_submitted":
      return "A step run was submitted for review.";
    case "step_run_reviewed":
      return typeof event.payload.decision === "string" ? `Decision: ${event.payload.decision}` : "A step run was reviewed.";
    case "wbs_node_created":
      return typeof event.payload.title === "string" ? `Root: ${event.payload.title}` : "A WBS root was created.";
    case "wbs_milestone_created":
    case "wbs_milestone_updated":
      return typeof event.payload.title === "string" ? event.payload.title : "WBS milestone criteria changed.";
    case "wbs_change_proposed":
    case "wbs_change_approved":
    case "wbs_change_rejected":
      return typeof event.payload.operation === "string" ? `Operation: ${event.payload.operation.replaceAll("_", " ")}.` : "A WBS structure decision was recorded.";
    case "wbs_estimate_revision_created": {
      const after = event.payload.after;
      const revisionNumber =
        typeof after === "object" && after !== null && "revision_number" in after
          ? after.revision_number
          : "unknown";
      return `Node ${event.payload.node_id ?? "unknown"} · revision ${revisionNumber}.`;
    }
    case "step_updated":
      if (
        "estimate_category_before" in event.payload &&
        "estimate_category_after" in event.payload &&
        event.payload.estimate_category_before !== event.payload.estimate_category_after
      ) {
        return `Category: ${event.payload.estimate_category_before ?? "not set"} → ${event.payload.estimate_category_after ?? "not set"}.`;
      }
      return "Step details were updated.";
    default:
      return null;
  }
}

function Timeline({ events }: { events: TimelineEvent[] }) {
  return (
    <section className="card stack">
      <h2>Timeline</h2>
      {events.length === 0 ? <EmptyState title="No timeline events">Task activity will appear here as plans, runs, reviews, and capabilities are recorded.</EmptyState> : events.map((event) => (
        <div className="item" key={event.id}>
          <strong>{timelineEventLabel(event.event_type)}</strong>
          <small> · {new Date(event.created_at).toLocaleString()} · step_id: {event.step_id ?? "none"} · run_id: {event.run_id ?? "none"}</small>
          {timelineEventSummary(event) && <p>{timelineEventSummary(event)}</p>}
        </div>
      ))}
    </section>
  );
}

function Artifacts({ artifacts }: { artifacts: Artifact[] }) {
  return (
    <section className="card stack">
      <h2>Artifacts</h2>
      {artifacts.length === 0 ? <EmptyState title="No artifacts">Files and generated outputs will appear here when a run creates them.</EmptyState> : artifacts.map((artifact) => (
        <div className="item" key={artifact.id}>
          <strong>{artifact.type}: {artifact.name}</strong>
          <small> · capability_invocation_id: {artifact.capability_invocation_id ?? "none"}</small>
          {artifact.uri && <p>{artifact.uri}</p>}
        </div>
      ))}
    </section>
  );
}
