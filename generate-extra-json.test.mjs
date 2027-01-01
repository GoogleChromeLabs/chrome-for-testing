/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the “License”);
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an “AS IS” BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const scripts = [
	'generate-extra-json.mjs',
	'is-older-version.mjs',
	'json-utils.mjs',
	'url-utils.mjs',
];

const readJson = async (filePath) =>
	JSON.parse(await fs.readFile(filePath, 'utf8'));

test('generate-extra-json propagates same-version revision updates to all endpoints', async (t) => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cft-revision-sync-'));
	t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

	await fs.mkdir(path.join(tmpDir, 'data'));
	await fs.mkdir(path.join(tmpDir, 'dist'));

	await Promise.all(
		scripts.map((file) =>
			fs.copyFile(path.join(repoRoot, file), path.join(tmpDir, file)),
		),
	);

	const initialTimestamp = '2026-12-27T00:00:00.000Z';
	const version = '159.0.8154.112';
	const oldRevision = '1739869';
	const newRevision = '1739870';

	const writeFixture = (fileName, data) =>
		fs.writeFile(path.join(tmpDir, 'data', fileName), JSON.stringify(data));

	await Promise.all([
		writeFixture('dashboard.json', {
			timestamp: '2026-12-28T00:00:00.000Z',
			ok: true,
			channels: {
				Stable: {
					channel: 'Stable',
					version,
					revision: newRevision,
					ok: true,
					downloads: {},
				},
			},
		}),
		writeFixture('last-known-good-versions.json', {
			timestamp: initialTimestamp,
			channels: {
				Stable: { channel: 'Stable', version, revision: oldRevision },
			},
		}),
		writeFixture('latest-versions-per-milestone.json', {
			timestamp: initialTimestamp,
			milestones: {
				159: { milestone: '159', version, revision: oldRevision },
			},
		}),
		writeFixture('known-good-versions.json', {
			timestamp: initialTimestamp,
			versions: [{ version, revision: oldRevision }],
		}),
	]);

	await execFileAsync(process.execPath, ['generate-extra-json.mjs'], {
		cwd: tmpDir,
	});

	const lkgv = await readJson(
		path.join(tmpDir, 'data/last-known-good-versions.json'),
	);
	const kgv = await readJson(
		path.join(tmpDir, 'data/known-good-versions.json'),
	);
	const kgvd = await readJson(
		path.join(tmpDir, 'data/known-good-versions-with-downloads.json'),
	);
	const lvm = await readJson(
		path.join(tmpDir, 'data/latest-versions-per-milestone.json'),
	);
	const lvmd = await readJson(
		path.join(tmpDir, 'data/latest-versions-per-milestone-with-downloads.json'),
	);
	const lpv = await readJson(
		path.join(tmpDir, 'data/latest-patch-versions-per-build.json'),
	);
	const lpvd = await readJson(
		path.join(
			tmpDir,
			'data/latest-patch-versions-per-build-with-downloads.json',
		),
	);
	const perVersion = await readJson(path.join(tmpDir, `dist/${version}.json`));

	assert.equal(lkgv.channels.Stable.revision, newRevision);
	assert.equal(kgv.versions[0].revision, newRevision);
	assert.equal(kgvd.versions[0].revision, newRevision);
	assert.equal(lvm.milestones['159'].revision, newRevision);
	assert.equal(lvmd.milestones['159'].revision, newRevision);
	assert.equal(lpv.builds['159.0.8154'].revision, newRevision);
	assert.equal(lpvd.builds['159.0.8154'].revision, newRevision);
	assert.equal(perVersion.revision, newRevision);

	assert.notEqual(kgv.timestamp, initialTimestamp);
	assert.notEqual(lvm.timestamp, initialTimestamp);
	assert.notEqual(lpv.timestamp, initialTimestamp);
});

test(
	'generate-extra-json writes per-version files under a low open-file limit',
	{ skip: process.platform === 'win32' },
	async (t) => {
		const tmpDir = await fs.mkdtemp(
			path.join(os.tmpdir(), 'cft-generate-extra-json-'),
		);
		t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

		await fs.mkdir(path.join(tmpDir, 'data'));
		await fs.mkdir(path.join(tmpDir, 'dist'));

		await Promise.all(
			scripts.map((file) =>
				fs.copyFile(path.join(repoRoot, file), path.join(tmpDir, file)),
			),
		);

		const versions = Array.from({ length: 400 }, (_, i) => ({
			version: `150.0.7000.${i}`,
			revision: String(1500000 + i),
		}));
		const timestamp = '2026-12-28T00:00:00.000Z';
		const latest = versions.at(-1);

		const writeFixture = (fileName, data) =>
			fs.writeFile(path.join(tmpDir, 'data', fileName), JSON.stringify(data));

		await Promise.all([
			writeFixture('dashboard.json', { timestamp, ok: true, channels: {} }),
			writeFixture('last-known-good-versions.json', {
				timestamp,
				channels: {
					Stable: { channel: 'Stable', ...latest },
				},
			}),
			writeFixture('latest-versions-per-milestone.json', {
				timestamp,
				milestones: {
					150: { milestone: '150', ...latest },
				},
			}),
			writeFixture('known-good-versions.json', { timestamp, versions }),
		]);

		await execFileAsync(
			'sh',
			[
				'-c',
				'ulimit -n 128 && ulimit -Hn 128 && exec "$0" generate-extra-json.mjs',
				process.execPath,
			],
			{ cwd: tmpDir },
		);

		const distEntries = await fs.readdir(path.join(tmpDir, 'dist'));
		assert.equal(distEntries.length, versions.length);
		assert.ok(distEntries.includes(`${latest.version}.json`));
	},
);
