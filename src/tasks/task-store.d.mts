import type {
	TaskArchivePage,
	TaskCompleteInput,
	TaskEvent,
	TaskHistoryPage,
	TaskHistorySummaryPage,
	TaskInitializeInput,
	TaskMutationResult,
	TaskProgressSchemas,
	TaskRescopeInput,
	TaskState,
	TaskUpdateInput,
} from "./task-contract.mjs";

export class TaskStoreError extends Error {
	readonly code: string;
	constructor(code: string, message: string);
}

export class TaskStore {
	readonly root: string;
	readonly schemas: TaskProgressSchemas;
	constructor(root: string, options: { schemas: TaskProgressSchemas });
	paths(threadId: string): ReturnType<typeof taskMarkdownPaths>;
	validateEvents(threadId: string, events: unknown[]): unknown[];
	validateRecords(records: unknown[]): void;
	load(
		threadId: string,
		options?: { persist?: boolean; reader?: (path: string, encoding: string) => Promise<string> },
	): Promise<{ exists: boolean; records: any[]; events: any[]; dirty: boolean; partialTail: boolean }>;
	get(threadId: string): Promise<TaskState | null>;
	getReadOnly(
		threadId: string,
		options?: {
			maxBytes?: number;
			beforeOpen?: (path: string) => Promise<void>;
			afterOpen?: (path: string) => Promise<void>;
		},
	): Promise<{ state: TaskState | null; sourceBound: boolean; uncertain: boolean }>;
	importFrom(
		threadId: string,
		sourceDirectory: string,
		options?: { includeBindings?: boolean },
	): Promise<{ migrated: boolean; importedEvents: number; partialTail: boolean }>;
	initialize(threadId: string, input: TaskInitializeInput): Promise<TaskMutationResult>;
	update(threadId: string, input: TaskUpdateInput): Promise<TaskMutationResult>;
	rescope(threadId: string, input: TaskRescopeInput): Promise<TaskMutationResult>;
	complete(threadId: string, input: TaskCompleteInput): Promise<TaskMutationResult>;
	archives(threadId: string, options?: { cursor?: string; limit?: number }): Promise<TaskArchivePage>;
	archive(threadId: string, taskId: string, options?: { cursor?: string; limit?: number }): Promise<TaskArchivePage>;
	history(
		threadId: string,
		options: { cursor?: string; limit?: number; projection: "summary" },
	): Promise<TaskHistorySummaryPage>;
	history(
		threadId: string,
		options?: { cursor?: string; limit?: number; projection?: "raw" },
	): Promise<TaskHistoryPage>;
}

export function taskMarkdownPaths(
	root: string,
	threadId: string,
): { directory: string; heartbeat: string; history: string; legacyEvents: string; legacySnapshot: string };
export function validateTaskEventStructure(event: unknown): boolean;
export function isValidTaskLifecycleTransition(previous: TaskState | null, event: TaskEvent): boolean;
