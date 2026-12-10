const STATUSES = ["pending", "active", "completed", "blocked", "cancelled"];
const EVENT_KINDS = ["task.initialized", "task.updated", "task.rescoped", "task.completed"];

function hasChildItems(objective) {
	return Array.isArray(objective.items) && objective.items.length > 0;
}

export function calculateTaskProgress(objectives) {
	let completed = 0;
	let total = 0;
	for (const objective of objectives) {
		if (!objective.required || objective.status === "cancelled") continue;
		const leaves = objective.items.length > 0 ? objective.items : [objective];
		for (const leaf of leaves) {
			if (leaf.status === "cancelled") continue;
			total += 1;
			if (leaf.status === "completed") completed += 1;
		}
	}
	return {
		completed,
		total,
		percent: total === 0 ? null : Math.round((completed / total) * 10000) / 100,
	};
}

export function hasOpenTaskWork(objectives) {
	return objectives.some(
		(objective) =>
			objective.status !== "cancelled" &&
			(objective.status !== "completed" ||
				objective.items.some((item) => item.status !== "cancelled" && item.status !== "completed")),
	);
}

export function calculateTaskLifecycleProgress(objectives, complete) {
	const base = calculateTaskProgress(objectives);
	const total = base.total + 1;
	const completed = base.completed + (complete ? 1 : 0);
	const ratio = completed / total;
	// A pending closeout must never round up to 100%.
	const scaled = complete ? Math.round(ratio * 10000) : Math.floor(ratio * 10000);
	return { completed, total, percent: scaled / 100 };
}

export function isTaskLifecycleComplete(task) {
	return task?.schemaVersion === 4 && task.lifecycle.completion !== null;
}

export function getTaskArchiveCount(task) {
	return task?.schemaVersion === 4 ? task.lifecycle.sequence - 1 : 0;
}

export function createTaskProgressSchemas(z) {
	const text = (max) => z.string().trim().min(1).max(max);
	const timestamp = () => z.iso.datetime();

	const TaskStatusSchema = z.enum(STATUSES);
	const TaskEvidenceSchema = z.strictObject({
		summary: text(2000),
		verification: z.enum(["reported", "verified"]),
		kind: text(100).optional(),
		reference: text(4096).optional(),
	});
	const TaskAgentSchema = z.strictObject({
		threadId: text(512),
		path: text(1024).optional(),
	});
	const itemFields = {
		id: text(128),
		title: text(1000),
		status: TaskStatusSchema.default("pending"),
		evidence: z.array(TaskEvidenceSchema).max(100).default([]),
		agent: TaskAgentSchema.nullable().optional(),
	};
	const TaskItemSchema = z.strictObject(itemFields);
	const TaskObjectiveSchema = z.strictObject({
		...itemFields,
		required: z.boolean().default(true),
		items: z.array(TaskItemSchema).max(500).default([]),
	});
	const TaskObjectivesSchema = z
		.array(TaskObjectiveSchema)
		.max(100)
		.superRefine((objectives, ctx) => {
			const seen = new Set();
			const visit = (entry, exemptWithItems) => {
				if (seen.has(entry.id)) {
					ctx.addIssue({ code: "custom", message: `Duplicate task ID: ${entry.id}` });
				}
				seen.add(entry.id);
				const exempt = exemptWithItems && hasChildItems(entry);
				if (entry.status === "completed" && entry.evidence.length === 0 && !exempt) {
					ctx.addIssue({ code: "custom", message: `Completed item ${entry.id} requires evidence` });
				}
			};
			for (const objective of objectives) {
				visit(objective, true);
				for (const item of objective.items) visit(item, false);
			}
		});

	const VerifiedEvidenceSchema = z
		.array(TaskEvidenceSchema)
		.min(1)
		.max(20)
		.refine(
			(list) =>
				list.every(
					(entry) =>
						entry.verification === "verified" &&
						typeof entry.reference === "string" &&
						entry.reference.trim().length > 0,
				),
			{ message: "Verified evidence with a reference is required" },
		);
	const DeliveryCheckSchema = z.strictObject({
		status: z.enum(["done", "not-applicable"]),
		evidence: VerifiedEvidenceSchema,
	});
	const TaskCloseoutSchema = z.strictObject({
		branch: DeliveryCheckSchema,
		merge: DeliveryCheckSchema,
		push: DeliveryCheckSchema,
		remainingWork: z.literal(0),
		ownerActions: z.literal(0),
		auditEvidence: VerifiedEvidenceSchema,
	});

	const writeFields = {
		requestId: text(256),
		expectedRevision: z.number().int().min(0),
		reason: text(2000),
	};
	const lifecycleOptIn = z.literal(true).optional();
	const TaskInitializeInputSchema = z.strictObject({
		...writeFields,
		lifecycle: lifecycleOptIn,
		expectedRevision: z.literal(0),
		title: text(1000),
		objectives: TaskObjectivesSchema,
	});
	const TaskUpdateInputSchema = z.strictObject({
		...writeFields,
		lifecycle: lifecycleOptIn,
		changes: z
			.array(
				z.strictObject({
					targetId: text(128),
					status: TaskStatusSchema,
					evidence: z.array(TaskEvidenceSchema).max(100).optional(),
				}),
			)
			.min(1)
			.max(500),
	});
	const TaskRescopeInputSchema = z.strictObject({
		...writeFields,
		lifecycle: lifecycleOptIn,
		title: text(1000).optional(),
		objectives: TaskObjectivesSchema,
	});
	const TaskProgressSchema = z.strictObject({
		completed: z.number().int().min(0),
		total: z.number().int().min(0),
		percent: z.number().min(0).max(100).nullable(),
	});
	const TaskCompleteInputSchema = z.strictObject({
		...writeFields,
		closeout: TaskCloseoutSchema,
	});
	const TaskArchiveInputSchema = z.strictObject({
		taskId: text(128).optional(),
		cursor: z.string().min(1).max(2048).optional(),
		limit: z.number().int().min(1).max(100).optional(),
	});

	const stateFields = {
		kind: z.literal("task"),
		threadId: text(512),
		title: text(1000),
		revision: z.number().int().positive(),
		createdAt: timestamp(),
		updatedAt: timestamp(),
		objectives: TaskObjectivesSchema,
		progress: TaskProgressSchema,
		phase: z.enum(["active", "completed"]),
	};
	const TaskStateV3Schema = z.strictObject({ schemaVersion: z.literal(3), ...stateFields });
	const TaskStateV4Schema = z
		.strictObject({
			schemaVersion: z.literal(4),
			...stateFields,
			lifecycle: z.strictObject({
				id: text(128),
				sequence: z.number().int().positive(),
				startedAt: timestamp(),
				completion: z
					.strictObject({ completedAt: timestamp(), receipt: TaskCloseoutSchema })
					.nullable(),
			}),
		})
		.superRefine((state, ctx) => {
			const closed = state.lifecycle.completion !== null;
			const expected = calculateTaskLifecycleProgress(state.objectives, closed);
			if (
				JSON.stringify(state.progress) !== JSON.stringify(expected) ||
				(state.phase === "completed") !== closed ||
				(closed && hasOpenTaskWork(state.objectives))
			) {
				ctx.addIssue({ code: "custom", message: "Inconsistent managed task state" });
			}
		});
	const TaskStateSchema = z.union([TaskStateV3Schema, TaskStateV4Schema]);

	const TaskEventSchema = z
		.strictObject({
			schemaVersion: z.union([z.literal(3), z.literal(4)]),
			kind: z.enum(EVENT_KINDS),
			eventId: z.string(),
			threadId: z.string(),
			requestId: z.string(),
			fingerprint: z.string(),
			revision: z.number().int().positive(),
			occurredAt: timestamp(),
			reason: z.string(),
			before: TaskProgressSchema.nullable(),
			after: TaskProgressSchema,
			state: TaskStateSchema,
		})
		.superRefine((event, ctx) => {
			const { state } = event;
			let inconsistent = event.schemaVersion !== state.schemaVersion;
			if (!inconsistent && event.schemaVersion === 3) {
				inconsistent = event.kind === "task.completed";
			} else if (!inconsistent && event.schemaVersion === 4) {
				const closed = state.lifecycle.completion != null;
				inconsistent =
					(event.kind === "task.completed") !== closed ||
					JSON.stringify(event.after) !== JSON.stringify(state.progress);
			}
			if (inconsistent) ctx.addIssue({ code: "custom", message: "Inconsistent task event" });
		});

	return {
		TaskStatusSchema,
		TaskEvidenceSchema,
		TaskItemSchema,
		TaskObjectiveSchema,
		TaskObjectivesSchema,
		TaskInitializeInputSchema,
		TaskUpdateInputSchema,
		TaskRescopeInputSchema,
		TaskCloseoutSchema,
		TaskCompleteInputSchema,
		TaskArchiveInputSchema,
		TaskProgressSchema,
		TaskStateSchema,
		TaskEventSchema,
	};
}
