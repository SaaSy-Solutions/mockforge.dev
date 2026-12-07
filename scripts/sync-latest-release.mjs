#!/usr/bin/env node
// Keeps the site's "latest release" on the newest release of
// SaaSy-Solutions/mockforge.
//
// Rewrites src/data/latest-release.json and the "Latest release" line of
// public/llms.txt and public/llms-full.txt, then regenerates the pages that
// show it. Changes nothing and exits 0 when the site is current.
//
//   node scripts/sync-latest-release.mjs          // update the site
//   node scripts/sync-latest-release.mjs --check  // exit 1 when behind
//
// GH_TOKEN or GITHUB_TOKEN, when set, authenticates the releases API call.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY = 'SaaSy-Solutions/mockforge';
const FILES = ['public/llms.txt', 'public/llms-full.txt'];
const LINE = /^- Latest release: v\d+\.\d+\.\d+ \(\S+\)$/gm;
const TAG = '{{LATEST_RELEASE_';
const ATTEMPTS = 3;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = path.join(root, 'src', 'data', 'latest-release.json');

async function latestRelease(attempt = 1) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  let release;
  try {
    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, { headers });
    if (!response.ok) {
      throw new Error(`The GitHub releases API answered ${response.status} ${response.statusText}`);
    }
    release = await response.json();
  } catch (error) {
    // fetch() reports a dropped connection as a TypeError; an answer is final.
    if (attempt >= ATTEMPTS || !(error instanceof TypeError)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
    return latestRelease(attempt + 1);
  }
  // The tag builds the release URL, so it has to be a plain version and nothing else.
  if (!/^v\d+\.\d+\.\d+$/.test(release.tag_name ?? '')) {
    throw new Error(`The latest release is tagged "${release.tag_name}", not v*.*.*`);
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(release.published_at ?? '')) {
    throw new Error(`Release ${release.tag_name} has no publication date`);
  }
  return {
    version: release.tag_name.slice(1),
    publishedAt: release.published_at,
    url: `https://github.com/${REPOSITORY}/releases/tag/${release.tag_name}`,
  };
}

// Rebuilds the site into a staging directory and copies back the pages that
// carry the release tags. A build over the project root skips any page whose
// root copy differs from its source, so a release would never reach it, and
// --force would also overwrite pages that were hand-edited in root.
function regeneratePages() {
  const source = path.join(root, 'src', 'pages');
  const pages = readdirSync(source).filter((page) => {
    return page.endsWith('.html') && readFileSync(path.join(source, page), 'utf8').includes(TAG);
  });
  if (pages.length === 0) throw new Error(`No page in src/pages uses ${TAG}`);
  const staging = mkdtempSync(path.join(os.tmpdir(), 'mockforge-site-'));
  try {
    execFileSync(process.execPath, ['scripts/build-pages.js', staging], { cwd: root, stdio: 'inherit' });
    for (const page of pages) copyFileSync(path.join(staging, page), path.join(root, page));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  const release = await latestRelease();
  const before = readFileSync(dataPath);
  const current = JSON.parse(before.toString('utf8'));
  if (current.version === release.version) {
    console.log(`The latest release is v${release.version} and the site already says so.`);
    return 0;
  }
  if (process.argv.includes('--check')) {
    console.log(`The latest release is v${release.version} and the site says v${current.version}.`);
    return 1;
  }

  // The page build reads the data file, so it is written first. If anything
  // after that fails, the old file goes back: left in place, the next run
  // would see a current version and leave the pages and llms files behind.
  writeFileSync(dataPath, `${JSON.stringify(release, null, 2)}\n`);
  try {
    for (const file of FILES) {
      const location = path.join(root, file);
      const text = readFileSync(location, 'utf8');
      if ([...text.matchAll(LINE)].length !== 1) {
        throw new Error(`${file} needs exactly one "Latest release" line`);
      }
      writeFileSync(location, text.replace(LINE, `- Latest release: v${release.version} (${release.url})`));
    }
    regeneratePages();
  } catch (error) {
    writeFileSync(dataPath, before);
    throw error;
  }
  console.log(`Moved the site from v${current.version} to v${release.version}.`);
  return 0;
}

process.exitCode = await main();
