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
