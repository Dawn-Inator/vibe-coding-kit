import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import {
	calculateTaskLifecycleProgress,
	calculateTaskProgress,
	hasOpenTaskWork,
} from "./task-contract.mjs";
import {
	readBoundedText,
	readMarkdownRecords,
	verifyTaskHistoryHead,
	withMarkdownLock,
	writeMarkdownRecords,
	writeTaskHistoryHead,
} from "./markdown-records.mjs";

const RECORD_KIND = "task-progress";
const ARCHIVE_PAGE_BYTES = 524288;
const HISTORY_PAGE_BYTES = 524288 - 1024;
const REASON_CODE_POINTS = 512;
const STATUSES = ["pending", "active", "completed", "blocked", "cancelled"];
const BASE_KEYS = ["id", "title", "status", "evidence", "agent"];
const EVIDENCE_KEYS = ["summary", "verification", "kind", "reference"];

export class TaskStoreError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "TaskStoreError";
		this.code = code;
	}
}

function canonical(value) {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`);
		return `{${entries.join(",")}}`;
	}
	return String(JSON.stringify(value));
}

const sha256hex = (text) => createHash("sha256").update(text).digest("hex");
const clone = (value) => structuredClone(value);
const corrupt = (message) => new TaskStoreError("TASK_HISTORY_CORRUPT", message);

export function taskMarkdownPaths(root, threadId) {
	if (typeof threadId !== "string" || !threadId.trim() || threadId.length > 512) {
		throw new TaskStoreError("TASK_THREAD_INVALID", "A verified thread ID is required");
	}
	const directory = path.resolve(root, "tasks", "v3", sha256hex(threadId));
	return {
		directory,
		heartbeat: path.join(directory, "heartbeat.md"),
		history: path.join(directory, "taskhistory.md"),
		legacyEvents: path.join(directory, "events.jsonl"),
		legacySnapshot: path.join(directory, "snapshot.json"),
	};
}

// ---- dependency-free structural validation --------------------------------

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const hasOnlyKeys = (value, keys) => isPlainObject(value) && Object.keys(value).every((key) => keys.includes(key));
const isText = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const isTimestamp = (value) =>
	typeof value === "string" &&
	/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) &&
	Number.isFinite(Date.parse(value));
const isCount = (value) => Number.isInteger(value) && value >= 0;

function isProgress(value) {
	return (
		hasOnlyKeys(value, ["completed", "total", "percent"]) &&
		isCount(value.completed) &&
		isCount(value.total) &&
		(value.percent === null || (Number.isFinite(value.percent) && value.percent >= 0 && value.percent <= 100))
	);
}

function isEvidence(entry, verifiedOnly) {
	if (!hasOnlyKeys(entry, EVIDENCE_KEYS) || !isText(entry.summary, 2000)) return false;
	if (entry.kind !== undefined && !isText(entry.kind, 100)) return false;
	if (verifiedOnly) return entry.verification === "verified" && isText(entry.reference, 4096);
	return (
		(entry.verification === "reported" || entry.verification === "verified") &&
		(entry.reference === undefined || isText(entry.reference, 4096))
	);
}

function isVerifiedList(list) {
	return Array.isArray(list) && list.length >= 1 && list.length <= 20 && list.every((entry) => isEvidence(entry, true));
}

function isReceipt(receipt) {
	const isCheck = (check) =>
		hasOnlyKeys(check, ["status", "evidence"]) &&
		(check.status === "done" || check.status === "not-applicable") &&
		isVerifiedList(check.evidence);
	return (
		hasOnlyKeys(receipt, ["branch", "merge", "push", "remainingWork", "ownerActions", "auditEvidence"]) &&
		isCheck(receipt.branch) &&
		isCheck(receipt.merge) &&
		isCheck(receipt.push) &&
		receipt.remainingWork === 0 &&
		receipt.ownerActions === 0 &&
		isVerifiedList(receipt.auditEvidence)
	);
}

function isEntry(entry, seen, objective) {
	if (!hasOnlyKeys(entry, objective ? [...BASE_KEYS, "required", "items"] : BASE_KEYS)) return false;
	if (!isText(entry.id, 128) || seen.has(entry.id)) return false;
	seen.add(entry.id);
	if (!isText(entry.title, 1000)) return false;
	if (entry.status !== undefined && !STATUSES.includes(entry.status)) return false;
	if (entry.evidence !== undefined) {
		if (!Array.isArray(entry.evidence) || entry.evidence.length > 100) return false;
		if (!entry.evidence.every((item) => isEvidence(item, false))) return false;
	}
	const agent = entry.agent;
	if (agent !== undefined && agent !== null) {
		if (!hasOnlyKeys(agent, ["threadId", "path"]) || !isText(agent.threadId, 512)) return false;
		if (agent.path !== undefined && !isText(agent.path, 1024)) return false;
	}
	let hasItems = false;
	if (objective) {
		if (entry.required !== undefined && typeof entry.required !== "boolean") return false;
		if (entry.items !== undefined) {
			if (!Array.isArray(entry.items) || entry.items.length > 500) return false;
			if (!entry.items.every((item) => isEntry(item, seen, false))) return false;
			hasItems = entry.items.length > 0;
		}
	}
	return !(entry.status === "completed" && !entry.evidence?.length && !hasItems);
}

export function validateTaskEventStructure(event) {
	const eventKeys = [
		"schemaVersion", "kind", "eventId", "threadId", "requestId", "fingerprint",
		"revision", "occurredAt", "reason", "before", "after", "state",
	];
	if (!hasOnlyKeys(event, eventKeys)) return false;
	const version = event.schemaVersion;
	if (version !== 3 && version !== 4) return false;
	const kinds = ["task.initialized", "task.updated", "task.rescoped"];
	if (version === 4) kinds.push("task.completed");
	if (!kinds.includes(event.kind)) return false;
	for (const key of ["eventId", "threadId", "requestId", "fingerprint", "reason"]) {
		if (typeof event[key] !== "string") return false;
	}
	if (!Number.isInteger(event.revision) || event.revision < 1) return false;
	if (!isTimestamp(event.occurredAt)) return false;
	if (event.before !== null && !isProgress(event.before)) return false;
	if (!isProgress(event.after)) return false;

	const state = event.state;
	const stateKeys = [
		"schemaVersion", "kind", "threadId", "title", "revision", "createdAt",
		"updatedAt", "objectives", "progress", "phase",
	];
	if (version === 4) stateKeys.push("lifecycle");
	if (!hasOnlyKeys(state, stateKeys)) return false;
	if (state.schemaVersion !== version || state.kind !== "task") return false;
	if (!isText(state.threadId, 512) || !isText(state.title, 1000)) return false;
	if (!Number.isInteger(state.revision) || state.revision <= 0) return false;
	if (!isTimestamp(state.createdAt) || !isTimestamp(state.updatedAt)) return false;
	if (!Array.isArray(state.objectives) || state.objectives.length > 100) return false;
	const seen = new Set();
	if (!state.objectives.every((objective) => isEntry(objective, seen, true))) return false;
	if (!isProgress(state.progress)) return false;
	if (state.phase !== "active" && state.phase !== "completed") return false;
	if (version === 3) return true;

	const same = (a, b) => a.completed === b.completed && a.total === b.total && a.percent === b.percent;
	if (!same(event.after, state.progress)) return false;
	const life = state.lifecycle;
	if (!hasOnlyKeys(life, ["id", "sequence", "startedAt", "completion"])) return false;
	if (!isText(life.id, 128) || !Number.isInteger(life.sequence) || life.sequence <= 0) return false;
	if (!isTimestamp(life.startedAt)) return false;
	const completion = life.completion;
	if (completion !== null) {
		if (!hasOnlyKeys(completion, ["completedAt", "receipt"])) return false;
		if (!isTimestamp(completion.completedAt) || !isReceipt(completion.receipt)) return false;
	}
	const closed = completion !== null;
	if ((state.phase === "completed") !== closed) return false;
	if ((event.kind === "task.completed") !== closed) return false;
	try {
		const expected = calculateTaskLifecycleProgress(state.objectives, closed);
		if (JSON.stringify(state.progress) !== JSON.stringify(expected)) return false;
		if (closed && hasOpenTaskWork(state.objectives)) return false;
	} catch {
		return false;
	}
	return true;
}

export function isValidTaskLifecycleTransition(previous, event) {
	const previousIsManaged = previous?.schemaVersion === 4;
	if (event.schemaVersion !== 4) return !previousIsManaged;
	const life = event.state.lifecycle;
	if (!previousIsManaged) return life.sequence === 1 && life.completion === null;
	const old = previous.lifecycle;
	if (old.completion) {
		return (
			event.kind === "task.rescoped" &&
			life.sequence === old.sequence + 1 &&
			life.id !== old.id &&
			life.completion === null
		);
	}
	if (life.sequence !== old.sequence || life.id !== old.id || life.startedAt !== old.startedAt) return false;
	if (event.kind !== "task.completed") return true;
	return (
		!hasOpenTaskWork(previous.objectives) &&
		event.state.title === previous.title &&
		event.state.createdAt === previous.createdAt &&
		canonical(event.state.objectives) === canonical(previous.objectives)
	);
}

// ---- store ----------------------------------------------------------------

const eventsOf = (records) => records.filter((record) => record.type === "task-event").map((record) => record.event);
const eventRecord = (event) => ({ type: "task-event", event });
const isAssociationRecord = (record) => record.type === "source-binding" || record.type === "source-migration";

function firstDivergence(left, right) {
	const common = Math.min(left.length, right.length);
	for (let index = 0; index < common; index += 1) {
		if (canonical(left[index]) !== canonical(right[index])) return index;
	}
	return -1;
}

function stripAgent(entry) {
	const { agent: _agent, ...rest } = entry;
	return rest;
}

function* walkEntries(objectives) {
	for (const objective of objectives) {
		yield objective;
		for (const item of objective.items ?? []) yield item;
	}
}

function validatePageLimit(limit, fallback, code, message) {
	const value = limit === undefined ? fallback : limit;
	if (!Number.isInteger(value) || value < 1 || value > 100) throw new TaskStoreError(code, message);
	return value;
}

const encodeCursor = (scope, offset) => Buffer.from(JSON.stringify({ scope, offset })).toString("base64url");

function decodeCursor(cursor, scope) {
	let decoded;
	try {
		decoded = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
	} catch {
		throw new TaskStoreError("TASK_ARCHIVE_CURSOR_INVALID", "Invalid archive cursor");
	}
	if (!decoded || decoded.scope !== scope || !Number.isSafeInteger(decoded.offset) || decoded.offset < 1) {
		throw new TaskStoreError("TASK_ARCHIVE_CURSOR_INVALID", "Invalid archive cursor");
	}
	return decoded.offset;
}

export class TaskStore {
	constructor(root, { schemas }) {
		this.root = path.resolve(root);
		this.schemas = schemas;
	}

	paths(threadId) {
		return taskMarkdownPaths(this.root, threadId);
	}

	async #locked(threadId, work) {
		return withMarkdownLock(this.paths(threadId).directory, work);
	}

	validateEvents(threadId, events) {
		const parsed = events.map((raw) => {
			const result = this.schemas.TaskEventSchema.safeParse(raw);
			if (!result.success) throw corrupt("Task history contains an invalid committed record");
			return result.data;
		});
		const eventIds = new Set();
		const requestIds = new Set();
		parsed.forEach((event, index) => {
			if (
				event.threadId !== threadId ||
				event.state.threadId !== threadId ||
				event.revision !== index + 1 ||
				event.state.revision !== event.revision ||
				eventIds.has(event.eventId) ||
				requestIds.has(event.requestId)
			) {
				throw corrupt("Task history identity, revision or IDs are inconsistent");
			}
			eventIds.add(event.eventId);
			requestIds.add(event.requestId);
		});
		let previous = null;
		for (const event of parsed) {
			if (!isValidTaskLifecycleTransition(previous, event)) throw corrupt("Invalid task lifecycle transition");
			previous = event.state;
		}
		return events;
	}

	validateRecords(records) {
		for (const record of records) {
			if (!isPlainObject(record) || !["task-event", "source-binding", "source-migration"].includes(record.type)) {
				throw corrupt("Unknown task history record");
			}
			const onlyKeys = (...keys) => Object.keys(record).every((key) => keys.includes(key));
			if (record.type === "task-event") {
				if (!onlyKeys("type", "event") || !validateTaskEventStructure(record.event)) {
					throw corrupt("Invalid task event envelope");
				}
			} else if (record.type === "source-migration") {
				if (!onlyKeys("type", "version") || record.version !== 1) throw corrupt("Invalid source migration record");
			} else {
				const binding = record.binding;
				const validBinding =
					binding === null ||
					(hasOnlyKeys(binding, ["path", "origin"]) &&
						typeof binding.path === "string" &&
						binding.path.startsWith("/") &&
						(binding.origin === "automatic" || binding.origin === "explicit"));
				if (!onlyKeys("type", "binding") || !validBinding) throw corrupt("Invalid source binding record");
			}
		}
	}

	async #readLegacyJournal(file, threadId, reader) {
		let text;
		try {
			text = await reader(file, "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") return { exists: false, events: [], partialTail: false };
			throw error;
		}
		const lines = text.split("\n");
		const tail = lines.pop();
		const parsed = [];
		for (const line of lines) {
			if (!line) continue;
			try {
				parsed.push(JSON.parse(line));
			} catch {
				throw corrupt("Task history contains an invalid committed record");
			}
		}
		let partialTail = false;
		if (tail) {
			try {
				const value = JSON.parse(tail);
				if (!this.schemas.TaskEventSchema.safeParse(value).success) throw new Error("invalid tail");
				parsed.push(value);
			} catch {
				partialTail = true;
			}
		}
		return { exists: true, events: this.validateEvents(threadId, parsed), partialTail };
	}

	async load(threadId, { persist = true, reader = readFile } = {}) {
		if (persist && reader !== readFile) throw new TypeError("Custom readers cannot authorize writes");
		const paths = this.paths(threadId);
		let data;
		try {
			data = await readMarkdownRecords(paths.history, { kind: RECORD_KIND, identity: threadId, reader });
		} catch (error) {
			throw corrupt(error.message);
		}
		if (!data.exists) {
			let heartbeatExists = true;
			try {
				await reader(paths.heartbeat, "utf8");
			} catch (error) {
				if (error?.code !== "ENOENT") throw error;
				heartbeatExists = false;
			}
			if (heartbeatExists) throw corrupt("Managed heartbeat exists without task history");
		}
		this.validateRecords(data.records);
		const events = this.validateEvents(threadId, eventsOf(data.records));
		const legacy = await this.#readLegacyJournal(paths.legacyEvents, threadId, reader);
		if (firstDivergence(events, legacy.events) !== -1) {
			throw new TaskStoreError("TASK_HISTORY_CONFLICT", "Legacy and Markdown task histories diverged");
		}
		const records = [...data.records];
		let exists = data.exists;
		let dirty = false;
		if (legacy.events.length > events.length || (!data.exists && legacy.exists)) {
			for (const event of legacy.events.slice(events.length)) {
				records.push(eventRecord(event));
				events.push(event);
			}
			dirty = true;
			exists = true;
		}
		try {
			await verifyTaskHistoryHead(paths.heartbeat, threadId, records, reader);
		} catch (error) {
			throw corrupt(error.message);
		}
		if (persist && dirty) {
			await writeMarkdownRecords(paths.history, { kind: RECORD_KIND, identity: threadId, records });
		}
		if (persist && exists) await writeTaskHistoryHead(paths.heartbeat, threadId, records);
		return { ...data, exists, records, events, dirty, partialTail: legacy.partialTail };
	}

	get(threadId) {
		return this.#locked(threadId, async () => {
			const { events } = await this.load(threadId);
			return events.at(-1)?.state ?? null;
		});
	}

	getReadOnly(threadId, { maxBytes = 1048576, beforeOpen, afterOpen } = {}) {
		return this.#locked(threadId, async () => {
			let trustedRoot;
			try {
				trustedRoot = await realpath(this.root);
			} catch (error) {
				if (error?.code === "ENOENT") return { state: null, sourceBound: false, uncertain: false };
				throw error;
			}
			const reader = (file) => readBoundedText(file, maxBytes, { trustedRoot, beforeOpen, afterOpen });
			const loaded = await this.load(threadId, { persist: false, reader });
			const binding = loaded.records.filter((record) => record.type === "source-binding").at(-1);
			const sourceBound = Boolean(binding) && binding.binding !== null;
			const uncertain = loaded.dirty || loaded.partialTail;
			return {
				state: uncertain || sourceBound ? null : (loaded.events.at(-1)?.state ?? null),
				sourceBound,
				uncertain,
			};
		});
	}

	importFrom(threadId, sourceDirectory, { includeBindings = false } = {}) {
		return this.#locked(threadId, async () => {
			const paths = this.paths(threadId);
			let source;
			try {
				source = await readMarkdownRecords(path.join(sourceDirectory, "taskhistory.md"), {
					kind: RECORD_KIND,
					identity: threadId,
				});
			} catch (error) {
				throw corrupt(error.message);
			}
			this.validateRecords(source.records);
			const sourceEvents = this.validateEvents(threadId, eventsOf(source.records));
			const legacy = await this.#readLegacyJournal(path.join(sourceDirectory, "events.jsonl"), threadId, readFile);
			let imported = legacy.events;
			if (source.exists) {
				imported = sourceEvents;
				if (legacy.exists) {
					if (firstDivergence(sourceEvents, legacy.events) !== -1) {
						throw new TaskStoreError("TASK_HISTORY_CONFLICT", "Source histories diverged");
					}
					imported = [...sourceEvents, ...legacy.events.slice(sourceEvents.length)];
				}
			}
			const target = await this.load(threadId, { persist: false });
			if (firstDivergence(imported, target.events) !== -1) {
				throw new TaskStoreError("TASK_HISTORY_CONFLICT", "Imported and existing histories diverged");
			}
			const additions = imported.slice(target.events.length).map(eventRecord);
			if (includeBindings && source.exists) {
				const sourceLinks = source.records.filter(isAssociationRecord);
				const targetLinks = target.records.filter(isAssociationRecord);
				if (firstDivergence(sourceLinks, targetLinks) !== -1) {
					throw new TaskStoreError("TASK_HISTORY_CONFLICT", "Imported and existing source associations diverged");
				}
				additions.push(...sourceLinks.slice(targetLinks.length));
			}
			const records = [...target.records, ...additions];
			if (additions.length > 0 || target.dirty) {
				await writeMarkdownRecords(paths.history, { kind: RECORD_KIND, identity: threadId, records });
			}
			if (target.exists || additions.length > 0) await writeTaskHistoryHead(paths.heartbeat, threadId, records);
			return {
				migrated: additions.length > 0,
				importedEvents: Math.max(0, imported.length - target.events.length),
				partialTail: legacy.partialTail,
			};
		});
	}

	// ---- mutations ----------------------------------------------------------

	async initialize(threadId, rawInput) {
		const input = this.schemas.TaskInitializeInputSchema.parse(rawInput);
		return this.#mutate(threadId, "task.initialized", input, (previous) => {
			if (previous) {
				throw new TaskStoreError("TASK_ALREADY_INITIALIZED", "Use update or rescope to continue this thread task");
			}
			return { title: input.title, objectives: input.objectives };
		});
	}

	async update(threadId, rawInput) {
		const input = this.schemas.TaskUpdateInputSchema.parse(rawInput);
		return this.#mutate(threadId, "task.updated", input, (previous) => {
			this.#requireOpenTask(previous);
			const objectives = clone(previous.objectives);
			const touched = new Set();
			for (const change of input.changes) {
				if (touched.has(change.targetId)) {
					throw new TaskStoreError("TASK_DUPLICATE_CHANGE", `Duplicate change for ${change.targetId}`);
				}
				touched.add(change.targetId);
				const target = [...walkEntries(objectives)].find((entry) => entry.id === change.targetId);
				if (!target) throw new TaskStoreError("TASK_TARGET_NOT_FOUND", `Unknown task item ${change.targetId}`);
				target.status = change.status;
				if (change.evidence !== undefined) target.evidence = clone(change.evidence);
			}
			return { title: previous.title, objectives: this.schemas.TaskObjectivesSchema.parse(objectives) };
		});
	}

	async rescope(threadId, rawInput) {
		const input = this.schemas.TaskRescopeInputSchema.parse(rawInput);
		return this.#mutate(threadId, "task.rescoped", input, (previous) => {
			if (!previous) throw new TaskStoreError("TASK_NOT_INITIALIZED", "Initialize the task first");
			const incoming = clone(input.objectives);
			const closed = previous.schemaVersion === 4 && previous.lifecycle.completion !== null;
			const plan = closed
				? this.#startNewCycle(previous, incoming, input.title)
				: this.#reshapeScope(previous, incoming, input.title);
			return { title: plan.title, objectives: this.schemas.TaskObjectivesSchema.parse(plan.objectives) };
		});
	}

	async complete(threadId, rawInput) {
		const input = this.schemas.TaskCompleteInputSchema.parse(rawInput);
		return this.#mutate(threadId, "task.completed", input, (previous) => {
			if (!previous) throw new TaskStoreError("TASK_NOT_INITIALIZED", "Initialize the task first");
			if (previous.schemaVersion !== 4) {
				throw new TaskStoreError("TASK_NOT_MANAGED", "Opt in to lifecycle before completing");
			}
			if (previous.lifecycle.completion) throw new TaskStoreError("TASK_CLOSED", "Task is already closed");
			if (hasOpenTaskWork(previous.objectives)) {
				throw new TaskStoreError("TASK_OPEN_WORK", "All non-cancelled objectives and items must be completed");
			}
			return { title: previous.title, objectives: previous.objectives, receipt: input.closeout };
		});
	}

	#requireOpenTask(previous) {
		if (!previous) throw new TaskStoreError("TASK_NOT_INITIALIZED", "Initialize the task first");
		if (previous.schemaVersion === 4 && previous.lifecycle.completion) {
			throw new TaskStoreError("TASK_CLOSED", "Closed tasks cannot be updated; rescope to start new work");
		}
	}

	// A closed task only accepts work that is new or changed relative to the finished cycle.
	#startNewCycle(previous, incoming, title) {
		const remaining = [];
		for (const objective of incoming) {
			const before = previous.objectives.find((candidate) => candidate.id === objective.id);
			if (!before) {
				remaining.push(objective);
				continue;
			}
			const fingerprint = (entry) => canonical(stripAgent({ ...entry, items: [] }));
			const unchanged = fingerprint(objective) === fingerprint(before);
			const newItems = objective.items.filter(
				(item) =>
					!before.items.some(
						(old) => old.id === item.id && canonical(stripAgent(old)) === canonical(stripAgent(item)),
					),
			);
			if (unchanged && newItems.length === 0) continue;
			objective.items = newItems;
			if (newItems.length === 0 && objective.status === "completed" && objective.evidence.length === 0) {
				objective.status = "pending";
			}
			remaining.push(objective);
		}
		if (remaining.length === 0) {
			throw new TaskStoreError("TASK_NO_NEW_WORK", "A new cycle requires new or changed work");
		}
		return { title: title ?? remaining[0].title, objectives: remaining };
	}

	// An open task keeps everything the caller dropped, marked cancelled, and keeps ownership data.
	#reshapeScope(previous, incoming, title) {
		const retained = new Set([...walkEntries(incoming)].map((entry) => entry.id));
		const priorAgents = new Map();
		for (const entry of walkEntries(previous.objectives)) {
			if (entry.agent !== undefined) priorAgents.set(entry.id, entry.agent);
		}
		for (const entry of walkEntries(incoming)) {
			if (!Object.hasOwn(entry, "agent") && priorAgents.has(entry.id)) {
				entry.agent = clone(priorAgents.get(entry.id));
			}
		}
		const cancelled = (entry) => ({ ...clone(entry), status: "cancelled" });
		const objectives = [...incoming];
		for (const old of previous.objectives) {
			const loose = old.items.filter((item) => !retained.has(item.id));
			if (!retained.has(old.id)) {
				// Only the objective is cancelled; its leftover items keep their status.
				objectives.push({ ...cancelled(old), items: clone(loose) });
				continue;
			}
			const dropped = loose.map(cancelled);
			const host = incoming.find(
				(candidate) => candidate.id === old.id || candidate.items.some((item) => item.id === old.id),
			);
			host.items.push(...dropped);
		}
		return { title: title ?? previous.title, objectives };
	}

	#mutate(threadId, kind, input, plan) {
		const { lifecycle: optIn, ...fingerprintInput } = input;
		const fingerprint = sha256hex(canonical({ kind, input: fingerprintInput }));
		return this.#locked(threadId, async () => {
			const paths = this.paths(threadId);
			const loaded = await this.load(threadId);
			const repeat = loaded.events.find((event) => event.requestId === input.requestId);
			if (repeat) {
				if (repeat.fingerprint !== fingerprint) {
					throw new TaskStoreError("TASK_REQUEST_CONFLICT", "This request ID was already used for different input");
				}
				return { state: repeat.state, duplicate: true };
			}
			const previous = loaded.events.at(-1)?.state ?? null;
			const previousRevision = previous?.revision ?? 0;
			if (previousRevision !== input.expectedRevision) {
				throw new TaskStoreError(
					"TASK_REVISION_CONFLICT",
					`Expected revision ${input.expectedRevision}; current revision is ${previousRevision}`,
				);
			}
			const now = new Date().toISOString();
			const { title, objectives, receipt } = plan(previous);

			const managed = previous?.schemaVersion === 4 || optIn === true;
			let lifecycle;
			if (managed) {
				if (previous?.schemaVersion !== 4) {
					lifecycle = { id: randomUUID(), sequence: 1, startedAt: now, completion: null };
				} else if (kind === "task.completed") {
					lifecycle = { ...previous.lifecycle, completion: { completedAt: now, receipt } };
				} else if (previous.lifecycle.completion) {
					lifecycle = { id: randomUUID(), sequence: previous.lifecycle.sequence + 1, startedAt: now, completion: null };
				} else {
					lifecycle = previous.lifecycle;
				}
			}
			const progress = managed
				? calculateTaskLifecycleProgress(objectives, lifecycle.completion !== null)
				: calculateTaskProgress(objectives);
			const done = managed
				? lifecycle.completion !== null
				: progress.total > 0 && progress.completed === progress.total;
			const state = this.schemas.TaskStateSchema.parse({
				schemaVersion: managed ? 4 : 3,
				kind: "task",
				...(managed ? { lifecycle } : {}),
				threadId,
				title,
				objectives,
				revision: previousRevision + 1,
				createdAt: previous?.createdAt ?? now,
				updatedAt: now,
				progress,
				phase: done ? "completed" : "active",
			});
			const event = this.schemas.TaskEventSchema.parse({
				schemaVersion: state.schemaVersion,
				kind,
				eventId: randomUUID(),
				threadId,
				requestId: input.requestId,
				fingerprint,
				revision: state.revision,
				occurredAt: now,
				reason: input.reason,
				before: previous?.progress ?? null,
				after: progress,
				state,
			});
			const records = [...loaded.records, eventRecord(event)];
			await writeMarkdownRecords(paths.history, { kind: RECORD_KIND, identity: threadId, records });
			await writeTaskHistoryHead(paths.heartbeat, threadId, records);
			return { state, duplicate: false };
		});
	}

	// ---- archives -----------------------------------------------------------

	async archives(threadId, { cursor, limit } = {}) {
		return this.#archivePage(threadId, null, { cursor, limit }, 10);
	}

	async archive(threadId, taskId, { cursor, limit } = {}) {
		if (typeof taskId !== "string" || !taskId.trim()) {
			throw new TaskStoreError("TASK_ARCHIVE_INVALID", "Archive task ID is required");
		}
		return this.#archivePage(threadId, taskId, { cursor, limit }, 50);
	}

	#archivePage(threadId, taskId, { cursor, limit }, defaultLimit) {
		return this.#locked(threadId, async () => {
			const { events } = await this.load(threadId, { persist: false });
			const pageSize = validatePageLimit(limit, defaultLimit, "TASK_ARCHIVE_PAGE_INVALID", "Archive limit must be 1–100");
			const latest = events.at(-1)?.state;
			const currentTaskId = latest?.schemaVersion === 4 ? latest.lifecycle.id : null;
			const closed = events
				.filter(
					(event) =>
						event.schemaVersion === 4 &&
						event.kind === "task.completed" &&
						event.state.lifecycle.id !== currentTaskId,
				)
				.reverse();
			const summarize = (event) => ({
				id: event.state.lifecycle.id,
				title: event.state.title,
				completedAt: event.state.lifecycle.completion.completedAt,
				completionRevision: event.revision,
				progress: event.state.progress,
				objectiveCount: event.state.objectives.length,
				itemCount: event.state.objectives.reduce((sum, objective) => sum + objective.items.length, 0),
			});
			const scope = sha256hex(canonical({ threadId, taskId, currentTaskId }));

			const requested = cursor === undefined ? 0 : decodeCursor(cursor, scope);
			let entries;
			let base;
			let listKey;
			if (taskId === null) {
				entries = closed.map(summarize);
				base = { kind: "tasks", total: entries.length, currentTaskId };
				listKey = "tasks";
			} else {
				const found = closed.find((event) => event.state.lifecycle.id === taskId);
				if (!found) throw new TaskStoreError("TASK_ARCHIVE_NOT_FOUND", "Archived task not found");
				entries = found.state.objectives.flatMap((objective) => [
					{ id: objective.id, title: objective.title, status: objective.status, kind: "objective", required: objective.required },
					...objective.items.map((item) => ({
						id: item.id, title: item.title, status: item.status, kind: "item", parentId: objective.id,
					})),
				]);
				base = { kind: "subtasks", task: summarize(found), totalNodes: entries.length, currentTaskId };
				listKey = "nodes";
			}
			const offset = requested;
			if (offset > entries.length) {
				throw new TaskStoreError("TASK_ARCHIVE_CURSOR_INVALID", "Archive cursor is out of range");
			}
			const page = [];
			let next = offset;
			while (next < entries.length && page.length < pageSize) {
				const probe = { ...base, [listKey]: [...page, entries[next]], nextCursor: "x".repeat(256) };
				if (Buffer.byteLength(JSON.stringify(probe)) > ARCHIVE_PAGE_BYTES) {
					if (page.length === 0) {
						throw new TaskStoreError("TASK_ARCHIVE_PAGE_TOO_LARGE", "Archive entry exceeds page budget");
					}
					break;
				}
				page.push(entries[next]);
				next += 1;
			}
			return { ...base, [listKey]: page, nextCursor: next < entries.length ? encodeCursor(scope, next) : null };
		});
	}

	// ---- history ------------------------------------------------------------

	history(threadId, { cursor, limit, projection } = {}) {
		return this.#locked(threadId, async () => {
			const paths = this.paths(threadId);
			const { events } = await this.load(threadId);
			const pageSize = validatePageLimit(limit, 25, "TASK_HISTORY_PAGE_INVALID", "History limit must be 1–100");
			let before = events.length + 1;
			if (cursor !== undefined) {
				before = Number(cursor);
				if (!Number.isSafeInteger(before) || before < 1) {
					throw new TaskStoreError("TASK_HISTORY_CURSOR_INVALID", "Invalid history cursor");
				}
			}
			if (projection !== undefined && projection !== "raw" && projection !== "summary") {
				throw new TaskStoreError("TASK_HISTORY_PROJECTION_INVALID", "Invalid history projection");
			}
			const eligible = events.filter((event) => event.revision < before).reverse();
			if (projection !== "summary") {
				const page = eligible.slice(0, pageSize);
				return {
					events: page,
					nextCursor: eligible.length > pageSize ? String(page.at(-1).revision) : null,
				};
			}
			const page = [];
			for (const event of eligible) {
				if (page.length >= pageSize) break;
				const characters = Array.from(event.reason);
				const summary = {
					revision: event.revision,
					kind: event.kind,
					occurredAt: event.occurredAt,
					reason: characters.slice(0, REASON_CODE_POINTS).join(""),
					reasonTruncated: characters.length > REASON_CODE_POINTS,
					before: event.before,
					after: event.after,
				};
				const probe = { events: [...page, summary], nextCursor: String(event.revision), canonicalHistoryPath: paths.history };
				if (Buffer.byteLength(JSON.stringify(probe)) > HISTORY_PAGE_BYTES) {
					if (page.length === 0) {
						throw new TaskStoreError("TASK_HISTORY_PAGE_TOO_LARGE", "History summary cannot fit the page budget");
					}
					break;
				}
				page.push(summary);
			}
			return {
				events: page,
				nextCursor: eligible.length > page.length ? String(page.at(-1).revision) : null,
				canonicalHistoryPath: paths.history,
			};
		});
	}
}
