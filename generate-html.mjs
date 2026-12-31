/**
 * Copyright 2023 Google LLC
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

import fs from 'node:fs/promises';

import {
	isOlderVersion,
	predatesChromeDriverAvailability,
	predatesChromeHeadlessShellAvailability,
} from './is-older-version.mjs';
import { readJsonFile } from './json-utils.mjs';
import { escapeHtml, minifyHtml } from './html-utils.mjs';

const ICON_COPY = '<svg aria-hidden="true"><use href="#i-copy"/></svg>';
const ICON_DOWNLOAD = '<svg aria-hidden="true"><use href="#i-download"/></svg>';

const renderCopyButton = (value, label) => {
	return `<button type="button" class="icon-btn" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${ICON_COPY}</button>`;
};

// Flatten the per-binary downloads into the list of assets to display.
const getAssets = (downloads, version) => {
	const assets = [];
	for (const [binary, downloadsPerBinary] of Object.entries(downloads)) {
		if (
			binary === 'chromedriver' &&
			predatesChromeDriverAvailability(version)
		) {
			continue;
		}
		if (
			binary === 'chrome-headless-shell' &&
			predatesChromeHeadlessShellAvailability(version)
		) {
			continue;
		}
		if (binary === 'mojojs') {
			// Exclude mojojs from the dashboard + API.
			continue;
		}
		for (const { platform, url, status } of downloadsPerBinary) {
			assets.push({ binary, platform, url, status });
		}
	}
	return assets;
};

const renderAssets = (assets, forceOk = false) => {
	const list = [];
	for (const { binary, platform, url, status } of assets) {
		const isOk = forceOk || status === 200;
		const name = `${binary} for ${platform}`;
		list.push(`
			<tr class="status-${isOk ? 'ok' : 'not-ok'}" data-binary="${escapeHtml(binary)}" data-platform="${escapeHtml(platform)}">
				<th scope="row"><code>${escapeHtml(binary)}</code></th>
				<td class="platform"><code>${escapeHtml(platform)}</code></td>
				<td class="url"><code>${escapeHtml(url)}</code></td>
				<td><code class="${isOk ? 'ok' : 'error'}">${forceOk ? '200' : escapeHtml(status)}</code></td>
				<td class="actions">${renderCopyButton(url, `Copy URL of ${name}`)}${
					isOk
						? `<a class="icon-btn" href="${escapeHtml(url)}" aria-label="Download ${escapeHtml(name)}" title="Download ${escapeHtml(name)}">${ICON_DOWNLOAD}</a>`
						: ''
				}</td>
			</tr>
		`);
	}
	return `
		<table class="assets">
			<thead>
				<tr>
					<th scope="col">Binary</th>
					<th scope="col">Platform</th>
					<th scope="col">URL</th>
					<th scope="col">HTTP status</th>
					<th scope="col"><span class="visually-hidden">Actions</span></th>
				</tr>
			</thead>
			<tbody>
				${list.join('')}
			</tbody>
		</table>
	`;
};

const renderSummaryRow = ({ channel, slug, version, revision, isUpcoming }) => {
	return `
		<tr>
			<th scope="row"><a href="#${escapeHtml(slug)}">${escapeHtml(channel)}${isUpcoming ? ' (upcoming)' : ''}</a></th>
			<td><code class="version">${escapeHtml(version)}</code> ${renderCopyButton(version, `Copy version ${version}`)}</td>
			<td><code class="revision">r${escapeHtml(revision)}</code></td>
			<td>${
				isUpcoming
					? '<span class="pending">Incomplete</span>'
					: '<span class="ok">Available</span>'
			}</td>
		</tr>
	`;
};

const renderSelect = (name, label, allLabel, values) => {
	const options = Array.from(
		values,
		(value) =>
			`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`,
	);
	return `
		<select name="${name}" aria-label="${label}">
			<option value="">${allLabel}</option>
			${options.join('')}
		</select>
	`;
};

const renderFilters = (assets) => {
	const binaries = new Set(assets.map(({ binary }) => binary));
	const platforms = new Set(assets.map(({ platform }) => platform).sort());
	return `
		<form class="filters" id="filters" role="search" aria-label="Filter assets">
			<input type="search" name="query" placeholder="Filter by channel, version, or URL" aria-label="Filter by channel, version, or URL" autocomplete="off">
			${renderSelect('binary', 'Binary', 'All binaries', binaries)}
			${renderSelect('platform', 'Platform', 'All platforms', platforms)}
			<button type="reset" class="text-btn" hidden>Clear filters</button>
			<span class="filter-status" id="filter-status" role="status"></span>
		</form>
	`;
};

const render = (data) => {
	const summary = [];
	const main = [];
	const allAssets = [];
	for (const [channel, channelData] of Object.entries(data.channels)) {
		const slug = channel.toLowerCase();
		const fallbackChannelData = lastKnownGoodVersions.channels[channel];
		const isOk =
			channelData.ok &&
			!isOlderVersion(channelData.version, fallbackChannelData.version);
		// If the latest version is incomplete, list the last known good version
		// first, followed by the upcoming one.
		const { version, revision, downloads } = isOk
			? channelData
			: fallbackChannelData;
		const assets = getAssets(downloads, version);
		allAssets.push(...assets);
		summary.push(renderSummaryRow({ channel, slug, version, revision }));

		let upcoming = '';
		if (!isOk) {
			const upcomingAssets = getAssets(
				channelData.downloads,
				channelData.version,
			);
			allAssets.push(...upcomingAssets);
			summary.push(
				renderSummaryRow({
					channel,
					slug,
					version: channelData.version,
					revision: channelData.revision,
					isUpcoming: true,
				}),
			);
			const missingCount = upcomingAssets.filter(
				({ status }) => status !== 200,
			).length;
			upcoming = `
				<div class="asset-group">
					<h3>Upcoming version: <code>${escapeHtml(channelData.version)}</code> (<code>r${escapeHtml(channelData.revision)}</code>) <span class="pending">${missingCount} of ${upcomingAssets.length} assets unavailable</span></h3>
					${renderAssets(upcomingAssets)}
				</div>
			`;
		}

		main.push(`
			<section id="${escapeHtml(slug)}" class="channel">
				<div class="channel-head">
					<h2><a href="#${escapeHtml(slug)}">${escapeHtml(channel)}</a></h2>
					<span><code>${escapeHtml(version)}</code> ${renderCopyButton(version, `Copy version ${version}`)}</span>
					<code class="revision">r${escapeHtml(revision)}</code>
				</div>
				<div class="asset-group">
					${renderAssets(assets, !isOk)}
				</div>
				${upcoming}
			</section>
		`);
	}
	return `
		<div class="summary">
			<table>
				<thead>
					<tr>
						<th scope="col">Channel</th>
						<th scope="col">Version</th>
						<th scope="col">Revision</th>
						<th scope="col">Status</th>
					</tr>
				</thead>
				<tbody>
					${summary.join('')}
				</tbody>
			</table>
		</div>
		${renderFilters(allAssets)}
		${main.join('')}
		<p class="empty" id="empty" hidden>No assets match these filters.</p>
	`;
};

const data = await readJsonFile('./data/dashboard.json');
const lastKnownGoodVersions = await readJsonFile(
	'data/last-known-good-versions-with-downloads.json',
);

const htmlTemplate = await fs.readFile('./_tpl/template.html', 'utf8');
// Use replacer functions to prevent `String.prototype.replace` from
// interpreting `$` patterns in the substituted values.
const html = htmlTemplate
	.replace('%%%DATA%%%', () => render(data))
	.replaceAll('%%%TIMESTAMP%%%', () => escapeHtml(data.timestamp));
const minifiedHtml = await minifyHtml(html);
await fs.writeFile('./dist/index.html', minifiedHtml);
