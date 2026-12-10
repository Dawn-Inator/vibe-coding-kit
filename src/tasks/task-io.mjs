import { randomBytes } from "node:crypto";
import {
	chmodSync,
	closeSync,
	fsyncSync,
	mkdirSync,
	openSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { chmod, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const PRIVATE_FILE = 0o600;
const PRIVATE_DIRECTORY = 0o700;
const IGNORABLE_SYNC_ERRORS = new Set(["EINVAL", "EPERM", "EISDIR"]);

export function effectivePermissionUid(geteuid, getuid) {
	if (typeof geteuid === "function") return geteuid();
	if (typeof getuid === "function") return getuid();
	return undefined;
}

export function privateModeNeedsChmod(info, mode, uid) {
	if ((info.mode & 0o7777) !== mode) return true;
	return uid !== undefined && uid !== 0 && info.uid !== uid;
}

function currentUid() {
	return effectivePermissionUid(process.geteuid, process.getuid);
}

function temporaryPathFor(target) {
	const suffix = randomBytes(8).toString("hex");
	return join(dirname(target), `.${basename(target)}.${process.pid}.${suffix}`);
}

async function syncDirectory(directory) {
	let handle;
	try {
		handle = await open(directory, "r");
		await handle.sync();
	} catch (error) {
		if (!IGNORABLE_SYNC_ERRORS.has(error?.code)) throw error;
	} finally {
		await handle?.close().catch(() => {});
	}
}

function syncDirectorySync(directory) {
	let descriptor;
	try {
		descriptor = openSync(directory, "r");
		fsyncSync(descriptor);
	} catch (error) {
		if (!IGNORABLE_SYNC_ERRORS.has(error?.code)) throw error;
	} finally {
		if (descriptor !== undefined) {
			try {
				closeSync(descriptor);
			} catch {
				/* the directory was only opened for fsync */
			}
		}
	}
}

export async function ensurePrivateDirectory(path) {
	const firstCreated = await mkdir(path, {
		recursive: true,
		mode: PRIVATE_DIRECTORY,
	});
	const info = await stat(path);
	if (privateModeNeedsChmod(info, PRIVATE_DIRECTORY, currentUid())) {
		await chmod(path, PRIVATE_DIRECTORY);
	}
	if (firstCreated === undefined) return;
	// Every new directory entry lives in its parent, so sync each parent up to the first created one.
	let current = path;
	for (;;) {
		const parent = dirname(current);
		await syncDirectory(parent);
		if (current === firstCreated || parent === current) break;
		current = parent;
	}
}

export async function atomicWriteFile(path, contents, faults = {}) {
	await ensurePrivateDirectory(dirname(path));
	const temporary = temporaryPathFor(path);
	const handle = await open(temporary, "wx", PRIVATE_FILE);
	try {
		try {
			await handle.writeFile(contents, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await faults.beforeRename?.();
		await rename(temporary, path);
		const info = await stat(path);
		if (privateModeNeedsChmod(info, PRIVATE_FILE, currentUid())) {
			await chmod(path, PRIVATE_FILE);
		}
		await syncDirectory(dirname(path));
	} catch (error) {
		await unlink(temporary).catch(() => {});
		throw error;
	}
}

export function atomicWriteFileSync(path, contents, { mode = PRIVATE_FILE, beforeRename } = {}) {
	mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY });
	const temporary = temporaryPathFor(path);
	const descriptor = openSync(temporary, "wx", mode);
	let descriptorOpen = true;
	try {
		writeFileSync(descriptor, contents, "utf8");
		fsyncSync(descriptor);
		descriptorOpen = false;
		closeSync(descriptor);
		beforeRename?.();
		renameSync(temporary, path);
		chmodSync(path, mode);
		syncDirectorySync(dirname(path));
	} catch (error) {
		if (descriptorOpen) {
			try {
				closeSync(descriptor);
			} catch {
				/* already failing */
			}
		}
		try {
			unlinkSync(temporary);
		} catch {
			/* the rename may have consumed it */
		}
		throw error;
	}
}

export async function atomicCreateFile(path, contents) {
	await ensurePrivateDirectory(dirname(path));
	let handle;
	try {
		handle = await open(path, "wx", PRIVATE_FILE);
	} catch (error) {
		if (error?.code === "EEXIST") return false;
		throw error;
	}
	try {
		await handle.writeFile(contents, "utf8");
		await handle.sync();
	} catch (error) {
		await handle.close().catch(() => {});
		await unlink(path).catch(() => {});
		throw error;
	}
	await handle.close();
	await syncDirectory(dirname(path));
	return true;
}

export function atomicCreateFileSync(path, contents, { mode = PRIVATE_FILE } = {}) {
	mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY });
	let descriptor;
	try {
		descriptor = openSync(path, "wx", mode);
	} catch (error) {
		if (error?.code === "EEXIST") return false;
		throw error;
	}
	try {
		writeFileSync(descriptor, contents, "utf8");
		fsyncSync(descriptor);
	} catch (error) {
		try {
			closeSync(descriptor);
		} catch {
			/* already failing */
		}
		try {
			unlinkSync(path);
		} catch {
			/* nothing left to remove */
		}
		throw error;
	}
	closeSync(descriptor);
	syncDirectorySync(dirname(path));
	return true;
}

export async function appendDurableLine(path, line) {
	await ensurePrivateDirectory(dirname(path));
	let handle;
	let created = false;
	try {
		handle = await open(path, "ax", PRIVATE_FILE);
		created = true;
	} catch (error) {
		if (error?.code !== "EEXIST") throw error;
		handle = await open(path, "a", PRIVATE_FILE);
	}
	try {
		const info = await stat(path);
		if (privateModeNeedsChmod(info, PRIVATE_FILE, currentUid())) {
			await chmod(path, PRIVATE_FILE);
		}
		if (created) {
			await handle.sync();
			await syncDirectory(dirname(path));
		}
		await handle.appendFile(`${line}\n`, "utf8");
		await handle.sync();
		await handle.close();
	} catch (error) {
		await handle.close().catch(() => {});
		throw error;
	}
}
