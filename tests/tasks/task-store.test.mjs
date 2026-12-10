import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { writeMarkdownRecords, writeTaskHistoryHead } from "../../src/tasks/markdown-records.mjs";
import { calculateTaskProgress, createTaskProgressSchemas } from "../../src/tasks/task-contract.mjs";
import {
	TaskStore,
	TaskStoreError,
	isValidTaskLifecycleTransition,
	taskMarkdownPaths,
	validateTaskEventStructure,
} from "../../src/tasks/task-store.mjs";

const schemas = createTaskProgressSchemas(z);
const proof = [{ summary: "audited", verification: "verified", reference: "receipt:1" }];
const check = { status: "done", evidence: proof };
const closeout = { branch: check, merge: check, push: check, remainingWork: 0, ownerActions: 0, auditEvidence: proof };
const evidence = [{ summary: "finished", verification: "verified", reference: "run:1" }];

async function withRoots(count, body) {
	const roots = [];
	try {
		for (let i = 0; i < count; i += 1) roots.push(await mkdtemp(join(tmpdir(), "task-store-")));
		await body(...roots.map((root) => ({ root, store: new TaskStore(root, { schemas }) })));
	} finally {
		await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
	}
}
const withStore = (body) => withRoots(1, body);

const start = (store, threadId = "t", extra = {}, title = "Task") =>
	store.initialize(threadId, {
		requestId: "init",
		expectedRevision: 0,
		reason: "start",
		title,
		objectives: [{ id: "a", title: "A", items: [{ id: "a1", title: "One" }] }],
		...extra,
	});
const finishItem = (store, threadId, expectedRevision, targetIds, requestId) =>
	store.update(threadId, {
		requestId,
		expectedRevision,
		reason: "done",
		changes: [targetIds].flat().map((targetId) => ({ targetId, status: "completed", evidence })),
	});
const rejectsWith = (promise, code, message) =>
	assert.rejects(promise, (error) => {
		assert.equal(error.code, code);
		if (message !== undefined) assert.equal(error.message, message);
		return true;
	});

async function chronologicalEvents(store, threadId) {
	const page = await store.history(threadId, { limit: 100 });
	return page.events.reverse();
}
async function writeLegacyJournal(root, threadId, events, tail = "") {
	const { directory, legacyEvents } = taskMarkdownPaths(root, threadId);
	await mkdir(directory, { recursive: true });
	await writeFile(legacyEvents, events.map((event) => `${JSON.stringify(event)}\n`).join("") + tail);
}
const exists = (path) => stat(path).then(() => true, () => false);

test("initialize and update persist a revisioned event-sourced state", async () => {
	await withStore(async ({ store, root }) => {
		const created = await start(store);
		assert.equal(created.duplicate, false);
		assert.equal(created.state.schemaVersion, 3);
		assert.equal(created.state.revision, 1);
		assert.deepEqual(created.state.progress, { completed: 0, total: 1, percent: 0 });
		assert.equal(created.state.objectives[0].items[0].status, "pending");

		const updated = await finishItem(store, "t", 1, "a1", "u1");
		assert.equal(updated.state.revision, 2);
		assert.equal(updated.state.phase, "completed");
		assert.equal(updated.state.createdAt, created.state.createdAt);
		assert.deepEqual(updated.state.progress, { completed: 1, total: 1, percent: 100 });

		const reread = await new TaskStore(root, { schemas }).get("t");
		assert.deepEqual(reread, updated.state);
		assert.equal(await store.get("unknown"), null);
		const paths = taskMarkdownPaths(root, "t");
		assert.ok(await exists(paths.history));
		assert.ok(await exists(paths.heartbeat));
	});
});

test("mutation errors carry stable codes", async () => {
	await withStore(async ({ store }) => {
		const update = (threadId, expectedRevision, changes) =>
			store.update(threadId, { requestId: `r-${Math.random()}`, expectedRevision, reason: "x", changes });
		await rejectsWith(update("none", 0, [{ targetId: "a", status: "active" }]), "TASK_NOT_INITIALIZED", "Initialize the task first");
		await rejectsWith(
			store.rescope("none", { requestId: "r", expectedRevision: 0, reason: "x", objectives: [] }),
			"TASK_NOT_INITIALIZED",
		);
		await start(store);
		await rejectsWith(start(store, "t", { requestId: "again" }), "TASK_REVISION_CONFLICT", "Expected revision 0; current revision is 1");
		await rejectsWith(update("t", 5, [{ targetId: "a", status: "active" }]), "TASK_REVISION_CONFLICT");
		await rejectsWith(update("t", 1, [{ targetId: "zzz", status: "active" }]), "TASK_TARGET_NOT_FOUND", "Unknown task item zzz");
		await rejectsWith(
			update("t", 1, [{ targetId: "a1", status: "active" }, { targetId: "a1", status: "blocked" }]),
			"TASK_DUPLICATE_CHANGE",
			"Duplicate change for a1",
		);
		await rejectsWith(store.complete("t", { requestId: "c", expectedRevision: 1, reason: "x", closeout }), "TASK_NOT_MANAGED");
		await assert.rejects(store.update("t", { requestId: "", expectedRevision: 1, reason: "x", changes: [] }), z.ZodError);
		assert.equal((await store.get("t")).revision, 1);
	});
});

test("retrying a request is idempotent and a changed payload conflicts", async () => {
	await withStore(async ({ store }) => {
		const first = await start(store);
		const retry = await start(store);
		assert.equal(retry.duplicate, true);
		assert.deepEqual(retry.state, first.state);
		await rejectsWith(
			start(store, "t", {}, "Different title"),
			"TASK_REQUEST_CONFLICT",
			"This request ID was already used for different input",
		);
		assert.equal((await store.history("t")).events.length, 1);
	});
});

test("rescope cancels removed work, keeps agents and re-parses the scope", async () => {
	await withStore(async ({ store }) => {
		await store.initialize("t", {
			requestId: "init",
			expectedRevision: 0,
			reason: "start",
			title: "Original",
			objectives: [
				{ id: "a", title: "A", items: [{ id: "a1", title: "One", agent: { threadId: "worker", path: "/root/w" } }, { id: "a2", title: "Two" }] },
				{ id: "b", title: "B" },
			],
		});
		const result = await store.rescope("t", {
			requestId: "scope",
			expectedRevision: 1,
			reason: "narrow",
			objectives: [{ id: "a", title: "A renamed", items: [{ id: "a1", title: "One again" }, { id: "a3", title: "Three" }] }],
		});
		const [a, b] = result.state.objectives;
		assert.equal(result.state.title, "Original");
		assert.deepEqual(a.items.map((item) => [item.id, item.status]), [["a1", "pending"], ["a3", "pending"], ["a2", "cancelled"]]);
		assert.deepEqual(a.items[0].agent, { threadId: "worker", path: "/root/w" });
		assert.deepEqual([b.id, b.status], ["b", "cancelled"]);
		assert.deepEqual(result.state.progress, { completed: 0, total: 2, percent: 0 });

		const retitled = await store.rescope("t", {
			requestId: "scope-2",
			expectedRevision: 2,
			reason: "rename",
			title: "Renamed",
			objectives: [{ id: "a", title: "A", items: [{ id: "a1", title: "One", agent: null }] }],
		});
		assert.equal(retitled.state.title, "Renamed");
		assert.equal(retitled.state.objectives[0].items[0].agent, null);
	});
});

test("managed lifecycle requires opt-in, closeout and new work for another cycle", async () => {
	await withStore(async ({ store }) => {
		const created = await start(store, "t", { lifecycle: true });
		assert.equal(created.state.schemaVersion, 4);
		assert.equal(created.state.lifecycle.sequence, 1);
		assert.equal(created.state.lifecycle.completion, null);
		assert.deepEqual(created.state.progress, { completed: 0, total: 2, percent: 0 });

		const complete = (revision, requestId) => store.complete("t", { requestId, expectedRevision: revision, reason: "close", closeout });
		await rejectsWith(complete(1, "c0"), "TASK_OPEN_WORK", "All non-cancelled objectives and items must be completed");
		const worked = await finishItem(store, "t", 1, ["a1", "a"], "u1");
		assert.equal(worked.state.progress.percent, 50);
		assert.equal(worked.state.phase, "active");

		const closed = await complete(2, "c1");
		assert.equal(closed.state.phase, "completed");
		assert.deepEqual(closed.state.progress, { completed: 2, total: 2, percent: 100 });
		assert.deepEqual(closed.state.lifecycle.completion.receipt, closeout);
		assert.equal((await store.history("t")).events[0].kind, "task.completed");

		await rejectsWith(complete(3, "c2"), "TASK_CLOSED", "Task is already closed");
		await rejectsWith(finishItem(store, "t", 3, "a1", "u2"), "TASK_CLOSED", "Closed tasks cannot be updated; rescope to start new work");
		const sameWork = {
			requestId: "again",
			expectedRevision: 3,
			reason: "same",
			objectives: [{ id: "a", title: "A", status: "completed", evidence, items: [{ id: "a1", title: "One", status: "completed", evidence }] }],
		};
		await rejectsWith(store.rescope("t", sameWork), "TASK_NO_NEW_WORK", "A new cycle requires new or changed work");

		const next = await store.rescope("t", {
			...sameWork,
			requestId: "cycle-2",
			objectives: [{ id: "a", title: "A", status: "completed", evidence, items: [{ id: "a1", title: "One", status: "completed", evidence }, { id: "a2", title: "Fresh" }] }],
		});
		assert.equal(next.state.lifecycle.sequence, 2);
		assert.notEqual(next.state.lifecycle.id, created.state.lifecycle.id);
		assert.equal(next.state.lifecycle.completion, null);
		assert.equal(next.state.phase, "active");
		assert.equal(next.state.title, "A");
		assert.deepEqual(next.state.objectives[0].items.map((item) => item.id), ["a2"]);
		assert.equal(next.state.createdAt, created.state.createdAt);
	});
});

test("archives page through closed cycles and expose their nodes", async () => {
	await withStore(async ({ store }) => {
		await start(store, "t", { lifecycle: true });
		let revision = 1;
		const close = async (...ids) => {
			await finishItem(store, "t", revision, ids, `done-${ids[0]}`);
			await store.complete("t", { requestId: `close-${ids[0]}`, expectedRevision: revision + 1, reason: "close", closeout });
			revision += 2;
		};
		await close("a1", "a");
		for (const n of [2, 3]) {
			await store.rescope("t", {
				requestId: `scope-${n}`,
				expectedRevision: revision,
				reason: "next",
				objectives: [{ id: `o${n}`, title: `Cycle ${n}`, items: [{ id: `i${n}`, title: `Item ${n}` }] }],
			});
			revision += 1;
			if (n === 2) await close("i2", "o2");
		}
		const current = (await store.get("t")).lifecycle.id;

		const all = await store.archives("t");
		assert.equal(all.kind, "tasks");
		assert.equal(all.total, 2);
		assert.equal(all.currentTaskId, current);
		assert.deepEqual(all.tasks.map((task) => task.title), ["Cycle 2", "Task"]);
		assert.deepEqual(Object.keys(all.tasks[0]), ["id", "title", "completedAt", "completionRevision", "progress", "objectiveCount", "itemCount"]);
		assert.equal(all.tasks[0].itemCount, 1);
		assert.equal(all.nextCursor, null);

		const first = await store.archives("t", { limit: 1 });
		assert.equal(first.tasks.length, 1);
		assert.ok(first.nextCursor);
		const second = await store.archives("t", { limit: 1, cursor: first.nextCursor });
		assert.notEqual(second.tasks[0].id, first.tasks[0].id);
		assert.equal(second.nextCursor, null);

		await rejectsWith(store.archives("t", { cursor: "not-a-cursor" }), "TASK_ARCHIVE_CURSOR_INVALID", "Invalid archive cursor");
		await rejectsWith(store.archives("t", { limit: 0 }), "TASK_ARCHIVE_PAGE_INVALID", "Archive limit must be 1–100");
		await rejectsWith(store.archives("t", { limit: 101 }), "TASK_ARCHIVE_PAGE_INVALID");
		const scoped = await store.archive("t", all.tasks[1].id, { limit: 1 });
		await rejectsWith(store.archives("t", { cursor: scoped.nextCursor }), "TASK_ARCHIVE_CURSOR_INVALID", "Invalid archive cursor");
		const outOfRange = Buffer.from(JSON.stringify({ scope: "x", offset: 1 })).toString("base64url");
		await rejectsWith(store.archives("t", { cursor: outOfRange }), "TASK_ARCHIVE_CURSOR_INVALID");

		assert.equal(scoped.kind, "subtasks");
		assert.equal(scoped.totalNodes, 2);
		assert.deepEqual(scoped.nodes, [{ id: "a", title: "A", status: "completed", kind: "objective", required: true }]);
		const nodes = await store.archive("t", all.tasks[1].id);
		assert.deepEqual(nodes.nodes.map((node) => [node.kind, node.id, node.parentId]), [
			["objective", "a", undefined],
			["item", "a1", "a"],
		]);
		assert.equal(nodes.task.id, all.tasks[1].id);
		assert.equal(nodes.nextCursor, null);
		const walked = await store.archive("t", all.tasks[1].id, { cursor: scoped.nextCursor, limit: 1 });
		assert.equal(walked.nodes[0].id, "a1");

		await rejectsWith(store.archive("t", current), "TASK_ARCHIVE_NOT_FOUND", "Archived task not found");
		await rejectsWith(store.archive("t", "missing"), "TASK_ARCHIVE_NOT_FOUND");
		await rejectsWith(store.archive("t", "  "), "TASK_ARCHIVE_INVALID", "Archive task ID is required");
	});
});

test("history pages raw events and truncated summaries newest first", async () => {
	await withStore(async ({ store, root }) => {
		const reason = "😀".repeat(600);
		await start(store);
		await store.update("t", { requestId: "u1", expectedRevision: 1, reason, changes: [{ targetId: "a1", status: "active" }] });
		await store.update("t", { requestId: "u2", expectedRevision: 2, reason: "short", changes: [{ targetId: "a1", status: "blocked" }] });

		const raw = await store.history("t", { limit: 2 });
		assert.deepEqual(raw.events.map((event) => event.revision), [3, 2]);
		assert.equal(raw.nextCursor, "2");
		assert.equal(raw.events[0].state.objectives[0].items[0].status, "blocked");
		const rest = await store.history("t", { limit: 2, cursor: raw.nextCursor, projection: "raw" });
		assert.deepEqual(rest.events.map((event) => event.revision), [1]);
		assert.equal(rest.nextCursor, null);

		const summaries = await store.history("t", { projection: "summary", limit: 2 });
		assert.equal(summaries.canonicalHistoryPath, taskMarkdownPaths(root, "t").history);
		assert.equal(summaries.nextCursor, "2");
		assert.deepEqual(Object.keys(summaries.events[0]), ["revision", "kind", "occurredAt", "reason", "reasonTruncated", "before", "after"]);
		assert.equal(summaries.events[0].reasonTruncated, false);
		const [, truncated] = summaries.events;
		assert.equal(truncated.reasonTruncated, true);
		assert.equal(Array.from(truncated.reason).length, 512);
		assert.equal(truncated.before.completed, 0);

		await rejectsWith(store.history("t", { limit: 0 }), "TASK_HISTORY_PAGE_INVALID", "History limit must be 1–100");
		await rejectsWith(store.history("t", { limit: 1.5 }), "TASK_HISTORY_PAGE_INVALID");
		await rejectsWith(store.history("t", { cursor: "abc" }), "TASK_HISTORY_CURSOR_INVALID", "Invalid history cursor");
		await rejectsWith(store.history("t", { cursor: "0" }), "TASK_HISTORY_CURSOR_INVALID");
		await rejectsWith(store.history("t", { projection: "full" }), "TASK_HISTORY_PROJECTION_INVALID", "Invalid history projection");
		assert.deepEqual((await store.history("empty")).events, []);
	});
});

test("legacy events.jsonl migrates into the Markdown history, tolerating a torn tail", async () => {
	await withRoots(2, async ({ store: source }, { store, root }) => {
		await start(source, "legacy");
		await finishItem(source, "legacy", 1, "a1", "u1");
		const events = await chronologicalEvents(source, "legacy");
		await writeLegacyJournal(root, "legacy", events);
		const paths = taskMarkdownPaths(root, "legacy");

		const state = await store.get("legacy");
		assert.deepEqual(state, events[1].state);
		const markdown = await readFile(paths.history, "utf8");
		assert.match(markdown, /task-event/);
		assert.equal((await store.load("legacy", { persist: false })).dirty, false);
	});

	await withRoots(2, async ({ store: source }, { store, root }) => {
		await start(source, "torn");
		const events = await chronologicalEvents(source, "torn");
		await writeLegacyJournal(root, "torn", events, '{"schemaVersion":3,"kind":"task.upd');
		const paths = taskMarkdownPaths(root, "torn");

		const readOnly = await store.getReadOnly("torn");
		assert.deepEqual(readOnly, { state: null, sourceBound: false, uncertain: true });
		assert.equal(await exists(paths.history), false);

		const loaded = await store.load("torn", { persist: false });
		assert.equal(loaded.partialTail, true);
		assert.equal(loaded.dirty, true);
		assert.equal(loaded.events.length, 1);
		assert.equal((await store.get("torn")).revision, 1);
		assert.ok(await exists(paths.history));
	});

	await withRoots(2, async ({ store: source }, { store, root }) => {
		await start(source, "bad");
		const events = await chronologicalEvents(source, "bad");
		await writeLegacyJournal(root, "bad", events, "");
		await writeFile(taskMarkdownPaths(root, "bad").legacyEvents, `not json\n${JSON.stringify(events[0])}\n`);
		await rejectsWith(store.get("bad"), "TASK_HISTORY_CORRUPT", "Task history contains an invalid committed record");
	});
});

test("a legacy journal that disagrees with the Markdown history is a conflict", async () => {
	await withRoots(3, async ({ store: first }, { store: other }, { store, root }) => {
		await start(first, "t");
		await start(other, "t", {}, "Other title");
		await store.initialize("t", {
			requestId: "init",
			expectedRevision: 0,
			reason: "start",
			title: "Task",
			objectives: [{ id: "a", title: "A", items: [{ id: "a1", title: "One" }] }],
		});
		await writeLegacyJournal(root, "t", await chronologicalEvents(other, "t"));
		await rejectsWith(store.get("t"), "TASK_HISTORY_CONFLICT", "Legacy and Markdown task histories diverged");
		await rejectsWith(
			start(store, "t", { requestId: "second", expectedRevision: 0 }),
			"TASK_HISTORY_CONFLICT",
		);
	});
});

test("getReadOnly never writes and reports uncertain or source-bound state", async () => {
	await withRoots(2, async ({ root: missingRoot }, { store, root }) => {
		const absent = new TaskStore(join(missingRoot, "does-not-exist"), { schemas });
		assert.deepEqual(await absent.getReadOnly("t"), { state: null, sourceBound: false, uncertain: false });
		assert.equal(await exists(join(missingRoot, "does-not-exist")), false);

		assert.deepEqual(await store.getReadOnly("t"), { state: null, sourceBound: false, uncertain: false });
		assert.equal(await exists(join(root, "tasks")), false);

		const created = await start(store);
		const paths = taskMarkdownPaths(root, "t");
		const before = await readFile(paths.history, "utf8");
		assert.deepEqual(await store.getReadOnly("t", { maxBytes: 4 * 1024 * 1024 }), { state: created.state, sourceBound: false, uncertain: false });
		await assert.rejects(store.getReadOnly("t", { maxBytes: 16 }), /byte limit/);

		const { records } = await store.load("t", { persist: false });
		const bound = [...records, { type: "source-binding", binding: { path: "/project/heartbeat.md", origin: "explicit" } }];
		await writeMarkdownRecords(paths.history, { kind: "task-progress", identity: "t", records: bound });
		await writeTaskHistoryHead(paths.heartbeat, "t", bound);
		assert.deepEqual(await store.getReadOnly("t"), { state: null, sourceBound: true, uncertain: false });
		const unbound = [...bound, { type: "source-binding", binding: null }];
		await writeMarkdownRecords(paths.history, { kind: "task-progress", identity: "t", records: unbound });
		await writeTaskHistoryHead(paths.heartbeat, "t", unbound);
		assert.equal((await store.getReadOnly("t")).sourceBound, false);
		assert.notEqual(before, await readFile(paths.history, "utf8"));

		await assert.rejects(store.load("t", { reader: async () => "" }), { name: "TypeError", message: "Custom readers cannot authorize writes" });
	});
});

test("importFrom copies events once and rejects diverging histories", async () => {
	await withRoots(4, async ({ store: source, root: sourceRoot }, { store: target, root: targetRoot }, { store: rival }, { store: legacyTarget }) => {
		await start(source, "t");
		await finishItem(source, "t", 1, "a1", "u1");
		const directory = taskMarkdownPaths(sourceRoot, "t").directory;

		const first = await target.importFrom("t", directory);
		assert.deepEqual(first, { migrated: true, importedEvents: 2, partialTail: false });
		assert.deepEqual(await target.get("t"), await source.get("t"));
		assert.deepEqual(await target.importFrom("t", directory), { migrated: false, importedEvents: 0, partialTail: false });
		assert.ok(await exists(taskMarkdownPaths(targetRoot, "t").heartbeat));

		await start(rival, "t", {}, "Rival");
		await rejectsWith(rival.importFrom("t", directory), "TASK_HISTORY_CONFLICT", "Imported and existing histories diverged");

		await writeLegacyJournal(sourceRoot, "legacy-only", await chronologicalEvents(source, "t").then((events) => events.map((event) => ({ ...event, threadId: "legacy-only", state: { ...event.state, threadId: "legacy-only" } }))));
		const legacy = await legacyTarget.importFrom("legacy-only", taskMarkdownPaths(sourceRoot, "legacy-only").directory);
		assert.equal(legacy.migrated, true);
		assert.equal((await legacyTarget.get("legacy-only")).revision, 2);
		assert.deepEqual(await legacyTarget.importFrom("never", join(sourceRoot, "missing-directory")), { migrated: false, importedEvents: 0, partialTail: false });
	});
});

test("importFrom carries source associations only when asked", async () => {
	await withRoots(3, async ({ store: source, root: sourceRoot }, { store: plain }, { store: withLinks }) => {
		await start(source, "t");
		const paths = taskMarkdownPaths(sourceRoot, "t");
		const { records } = await source.load("t", { persist: false });
		const linked = [...records, { type: "source-migration", version: 1 }, { type: "source-binding", binding: { path: "/p/h.md", origin: "automatic" } }];
		await writeMarkdownRecords(paths.history, { kind: "task-progress", identity: "t", records: linked });
		await writeTaskHistoryHead(paths.heartbeat, "t", linked);

		await plain.importFrom("t", paths.directory);
		assert.deepEqual((await plain.load("t", { persist: false })).records.map((record) => record.type), ["task-event"]);

		await withLinks.importFrom("t", paths.directory, { includeBindings: true });
		assert.deepEqual((await withLinks.load("t", { persist: false })).records.map((record) => record.type), ["task-event", "source-migration", "source-binding"]);
		assert.equal((await withLinks.getReadOnly("t")).sourceBound, true);
	});
});

test("corrupt or inconsistent records surface as TASK_HISTORY_CORRUPT", async () => {
	await withStore(async ({ store, root }) => {
		await start(store, "t");
		const paths = taskMarkdownPaths(root, "t");
		const { records } = await store.load("t", { persist: false });
		const rewrite = (next) => writeMarkdownRecords(paths.history, { kind: "task-progress", identity: "t", records: next });
		const event = records[0].event;

		await rewrite([...records, { type: "bogus" }]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT", "Unknown task history record");
		await rewrite([...records, { type: "source-migration", version: 2 }]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT", "Invalid source migration record");
		await rewrite([...records, { type: "source-binding", binding: { path: "relative", origin: "explicit" } }]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT", "Invalid source binding record");
		await rewrite([{ type: "task-event", event, extra: true }]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT", "Invalid task event envelope");
		await rewrite([{ type: "task-event", event: { ...event, revision: 2, state: { ...event.state, revision: 2 } } }]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT", "Task history identity, revision or IDs are inconsistent");
		await rewrite([records[0], records[0]]);
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT");

		await writeFile(paths.history, "garbage");
		await rejectsWith(store.get("t"), "TASK_HISTORY_CORRUPT");
	});
	await withStore(async ({ store, root }) => {
		const paths = taskMarkdownPaths(root, "orphan");
		await mkdir(paths.directory, { recursive: true });
		await writeFile(paths.heartbeat, "# orphan\n");
		await rejectsWith(store.get("orphan"), "TASK_HISTORY_CORRUPT", "Managed heartbeat exists without task history");
	});
});

test("validateTaskEventStructure accepts stored events and rejects malformed ones", async () => {
	await withStore(async ({ store }) => {
		await start(store, "plain");
		await start(store, "managed", { lifecycle: true });
		await finishItem(store, "managed", 1, ["a1", "a"], "u1");
		await store.complete("managed", { requestId: "c", expectedRevision: 2, reason: "close", closeout });
		const [plain] = await chronologicalEvents(store, "plain");
		const managed = await chronologicalEvents(store, "managed");
		for (const event of [plain, ...managed]) assert.equal(validateTaskEventStructure(event), true);

		const cases = [
			null,
			[],
			{ ...plain, extra: 1 },
			{ ...plain, schemaVersion: 5 },
			{ ...plain, kind: "task.completed" },
			{ ...plain, kind: "task.other" },
			{ ...plain, revision: 0 },
			{ ...plain, occurredAt: "2026-01-01" },
			{ ...plain, eventId: 5 },
			{ ...plain, before: { completed: 1, total: 0, percent: 200 } },
			{ ...plain, state: { ...plain.state, kind: "other" } },
			{ ...plain, state: { ...plain.state, title: "  " } },
			{ ...plain, state: { ...plain.state, objectives: [{ id: "x", title: "X", status: "completed" }] } },
			{ ...plain, state: { ...plain.state, objectives: [{ id: "x", title: "X" }, { id: "x", title: "Y" }] } },
			{ ...plain, state: { ...plain.state, phase: "paused" } },
			{ ...managed[2], state: { ...managed[2].state, phase: "active" } },
			{ ...managed[2], kind: "task.updated" },
			{ ...managed[2], after: { completed: 0, total: 2, percent: 0 } },
			{ ...managed[2], state: { ...managed[2].state, lifecycle: { ...managed[2].state.lifecycle, sequence: 0 } } },
		];
		for (const bad of cases) assert.equal(validateTaskEventStructure(bad), false, JSON.stringify(bad)?.slice(0, 120));
		assert.equal(validateTaskEventStructure({ ...managed[0], state: { ...managed[0].state, objectives: [{ id: "x", title: "X" }] } }), false);
	});
});

test("isValidTaskLifecycleTransition enforces the lifecycle state machine", async () => {
	await withStore(async ({ store }) => {
		await start(store, "plain");
		await start(store, "managed", { lifecycle: true });
		await finishItem(store, "managed", 1, ["a1", "a"], "u1");
		await store.complete("managed", { requestId: "c", expectedRevision: 2, reason: "close", closeout });
		await store.rescope("managed", {
			requestId: "next", expectedRevision: 3, reason: "more",
			objectives: [{ id: "n", title: "N" }],
		});
		const [plain] = await chronologicalEvents(store, "plain");
		const [opened, worked, closed, reopened] = await chronologicalEvents(store, "managed");

		assert.equal(isValidTaskLifecycleTransition(null, plain), true);
		assert.equal(isValidTaskLifecycleTransition(opened.state, plain), false);
		assert.equal(isValidTaskLifecycleTransition(plain.state, opened), true);
		assert.equal(isValidTaskLifecycleTransition(null, opened), true);
		assert.equal(isValidTaskLifecycleTransition(null, closed), false);
		assert.equal(isValidTaskLifecycleTransition(opened.state, worked), true);
		assert.equal(isValidTaskLifecycleTransition(worked.state, closed), true);
		assert.equal(isValidTaskLifecycleTransition(opened.state, closed), false);
		assert.equal(isValidTaskLifecycleTransition(closed.state, reopened), true);
		assert.equal(isValidTaskLifecycleTransition(closed.state, { ...reopened, kind: "task.updated" }), false);
		assert.equal(isValidTaskLifecycleTransition(worked.state, reopened), false);
		assert.equal(isValidTaskLifecycleTransition(worked.state, plain), false);
	});
});

test("taskMarkdownPaths derives a hashed layout and validates thread IDs", async () => {
	const root = join(tmpdir(), "task-layout");
	const paths = taskMarkdownPaths(root, "thread-1");
	assert.match(paths.directory, /tasks[\\/]v3[\\/][a-f0-9]{64}$/);
	assert.equal(paths.history, join(paths.directory, "taskhistory.md"));
	assert.equal(paths.heartbeat, join(paths.directory, "heartbeat.md"));
	assert.equal(paths.legacyEvents, join(paths.directory, "events.jsonl"));
	assert.equal(paths.legacySnapshot, join(paths.directory, "snapshot.json"));
	assert.notEqual(taskMarkdownPaths(root, "thread-2").directory, paths.directory);
	assert.equal(taskMarkdownPaths(root, "x".repeat(512)).directory.length > 0, true);

	for (const bad of ["", "   ", "x".repeat(513), undefined, 7]) {
		assert.throws(() => taskMarkdownPaths(root, bad), (error) => {
			assert.ok(error instanceof TaskStoreError);
			assert.equal(error.name, "TaskStoreError");
			assert.equal(error.code, "TASK_THREAD_INVALID");
			assert.equal(error.message, "A verified thread ID is required");
			return true;
		});
	}
	await withStore(async ({ store }) => {
		await rejectsWith(store.get(""), "TASK_THREAD_INVALID");
		await rejectsWith(store.history(" "), "TASK_THREAD_INVALID");
	});
});

test("writes leave only the history, head and no temporary files", async () => {
	await withStore(async ({ store, root }) => {
		await start(store);
		const { directory } = taskMarkdownPaths(root, "t");
		assert.deepEqual((await readdir(directory)).sort(), ["heartbeat.md", "taskhistory.md"]);
	});
});

test("rescope cancels a removed objective but leaves its leftover items as they were", async () => {
	await withStore(async ({ store }) => {
		await store.initialize("t", {
			requestId: "init",
			expectedRevision: 0,
			reason: "start",
			title: "Task",
			objectives: [
				{ id: "a", title: "A", items: [{ id: "a1", title: "Keep" }, { id: "a2", title: "Drop", status: "active" }] },
				{ id: "b", title: "B", items: [{ id: "b1", title: "Busy", status: "active" }, { id: "b2", title: "Kept elsewhere" }] },
			],
		});
		const { state } = await store.rescope("t", {
			requestId: "scope",
			expectedRevision: 1,
			reason: "narrow",
			objectives: [{ id: "a", title: "A", items: [{ id: "a1", title: "Keep" }, { id: "b2", title: "Moved" }] }],
		});
		const [a, b] = state.objectives;
		assert.deepEqual(a.items.map((item) => [item.id, item.status]), [["a1", "pending"], ["b2", "pending"], ["a2", "cancelled"]]);
		assert.equal(b.id, "b");
		assert.equal(b.status, "cancelled");
		assert.deepEqual(b.items.map((item) => [item.id, item.status]), [["b1", "active"]]);
	});
});

test("archive checks run in a fixed order: limit after load, cursor before lookup", async () => {
	await withStore(async ({ store, root }) => {
		await start(store, "t", { lifecycle: true });
		await rejectsWith(store.archive("t", "unknown", { cursor: "garbage" }), "TASK_ARCHIVE_CURSOR_INVALID", "Invalid archive cursor");
		await rejectsWith(store.archive("t", "unknown"), "TASK_ARCHIVE_NOT_FOUND");
		await rejectsWith(store.archive("t", "unknown", { limit: 0, cursor: "garbage" }), "TASK_ARCHIVE_PAGE_INVALID");
		await writeFile(taskMarkdownPaths(root, "t").history, "garbage");
		await rejectsWith(store.archives("t", { limit: 0 }), "TASK_HISTORY_CORRUPT");
	});
});

test("objectives without a truthy required flag are not counted in progress", () => {
	const done = { id: "x", title: "X", status: "completed", evidence: [], items: [] };
	assert.deepEqual(calculateTaskProgress([done]), { completed: 0, total: 0, percent: null });
	assert.deepEqual(calculateTaskProgress([{ ...done, required: undefined }]), { completed: 0, total: 0, percent: null });
	assert.deepEqual(calculateTaskProgress([{ ...done, required: true }]), { completed: 1, total: 1, percent: 100 });
});
