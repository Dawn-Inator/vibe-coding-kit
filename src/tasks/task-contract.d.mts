import type { ZodType, z as Zod } from "zod";

export type TaskStatus = "pending" | "active" | "completed" | "blocked" | "cancelled";

export interface TaskEvidence {
	summary: string;
	verification: "reported" | "verified";
	kind?: string;
	reference?: string;
}
export interface TaskAgent {
	threadId: string;
	path?: string;
}
export interface TaskItem {
	id: string;
	title: string;
	status: TaskStatus;
	evidence: TaskEvidence[];
	agent?: TaskAgent | null;
}
export interface TaskObjective extends TaskItem {
	required: boolean;
	items: TaskItem[];
}
export interface TaskProgress {
	completed: number;
	total: number;
	percent: number | null;
}
export interface TaskSource {
	kind: "kit-heartbeat";
	path: string;
	readOnly: true;
	contentHash: string;
	itemStatuses: Record<string, string>;
	itemOwners?: Record<string, { owner?: string; agentThreadId?: string }>;
}

export interface TaskDeliveryCheck {
	status: "done" | "not-applicable";
	evidence: TaskEvidence[];
}
export interface TaskCloseoutReceipt {
	branch: TaskDeliveryCheck;
	merge: TaskDeliveryCheck;
	push: TaskDeliveryCheck;
	remainingWork: 0;
	ownerActions: 0;
	auditEvidence: TaskEvidence[];
}
export interface TaskLifecycle {
	id: string;
	sequence: number;
	startedAt: string;
	completion: { completedAt: string; receipt: TaskCloseoutReceipt } | null;
}

export interface TaskStateFields {
	kind: "task";
	threadId: string;
	title: string;
	revision: number;
	createdAt: string;
	updatedAt: string;
	objectives: TaskObjective[];
	progress: TaskProgress;
	phase: "active" | "completed";
}
export type TaskState =
	| (TaskStateFields & { schemaVersion: 3 })
	| (TaskStateFields & { schemaVersion: 4; lifecycle: TaskLifecycle });

export interface TaskItemInput {
	id: string;
	title: string;
	status?: TaskStatus;
	evidence?: TaskEvidence[];
	agent?: TaskAgent | null;
}
export interface TaskObjectiveInput extends TaskItemInput {
	required?: boolean;
	items?: TaskItemInput[];
}

interface TaskWriteFields {
	requestId: string;
	expectedRevision: number;
	reason: string;
}
export interface TaskInitializeInput extends TaskWriteFields {
	lifecycle?: true;
	title: string;
	objectives: TaskObjectiveInput[];
}
export interface TaskUpdateInput extends TaskWriteFields {
	lifecycle?: true;
	changes: { targetId: string; status: TaskStatus; evidence?: TaskEvidence[] }[];
}
export interface TaskRescopeInput extends TaskWriteFields {
	lifecycle?: true;
	title?: string;
	objectives: TaskObjectiveInput[];
}
export interface TaskCompleteInput extends TaskWriteFields {
	closeout: TaskCloseoutReceipt;
}
export interface TaskArchiveInput {
	taskId?: string;
	cursor?: string;
	limit?: number;
}

export interface TaskEvent {
	schemaVersion: 3 | 4;
	kind: "task.initialized" | "task.updated" | "task.rescoped" | "task.completed";
	eventId: string;
	threadId: string;
	requestId: string;
	fingerprint: string;
	revision: number;
	occurredAt: string;
	reason: string;
	before: TaskProgress | null;
	after: TaskProgress;
	state: TaskState;
}
export interface TaskMutationResult {
	state: TaskState;
	duplicate: boolean;
}
export interface TaskHistoryPage {
	events: TaskEvent[];
	nextCursor: string | null;
}
export interface TaskHistorySummary {
	revision: number;
	kind: TaskEvent["kind"];
	occurredAt: string;
	reason: string;
	reasonTruncated: boolean;
	before: TaskProgress | null;
	after: TaskProgress;
}
export interface TaskHistorySummaryPage {
	events: TaskHistorySummary[];
	nextCursor: string | null;
	canonicalHistoryPath: string;
}

export interface TaskArchiveSummary {
	id: string;
	title: string;
	completedAt: string;
	completionRevision: number;
	progress: TaskProgress;
	objectiveCount: number;
	itemCount: number;
}
export interface TaskArchiveNode {
	id: string;
	title: string;
	status: TaskStatus;
	kind: "objective" | "item";
	parentId?: string;
	required?: boolean;
}
export interface TaskArchiveTasksPage {
	kind: "tasks";
	tasks: TaskArchiveSummary[];
	total: number;
	nextCursor: string | null;
	currentTaskId: string | null;
}
export interface TaskArchiveSubtasksPage {
	kind: "subtasks";
	task: TaskArchiveSummary;
	nodes: TaskArchiveNode[];
	totalNodes: number;
	nextCursor: string | null;
	currentTaskId: string | null;
}
export type TaskArchivePage = TaskArchiveTasksPage | TaskArchiveSubtasksPage;

export interface TaskProgressSchemas {
	TaskStatusSchema: ZodType<TaskStatus>;
	TaskEvidenceSchema: ZodType<TaskEvidence>;
	TaskItemSchema: ZodType<TaskItem>;
	TaskObjectiveSchema: ZodType<TaskObjective>;
	TaskObjectivesSchema: ZodType<TaskObjective[]>;
	TaskInitializeInputSchema: ZodType<TaskInitializeInput>;
	TaskUpdateInputSchema: ZodType<TaskUpdateInput>;
	TaskRescopeInputSchema: ZodType<TaskRescopeInput>;
	TaskCloseoutSchema: ZodType<TaskCloseoutReceipt>;
	TaskCompleteInputSchema: ZodType<TaskCompleteInput>;
	TaskArchiveInputSchema: ZodType<TaskArchiveInput>;
	TaskProgressSchema: ZodType<TaskProgress>;
	TaskStateSchema: ZodType<TaskState>;
	TaskEventSchema: ZodType<TaskEvent>;
}

export function createTaskProgressSchemas(z: typeof Zod): TaskProgressSchemas;
export function calculateTaskProgress(objectives: readonly TaskObjective[]): TaskProgress;
export function hasOpenTaskWork(objectives: readonly TaskObjective[]): boolean;
export function calculateTaskLifecycleProgress(objectives: readonly TaskObjective[], complete: boolean): TaskProgress;
export function isTaskLifecycleComplete(task: TaskState | null | undefined): boolean;
export function getTaskArchiveCount(task: TaskState | null | undefined): number;
