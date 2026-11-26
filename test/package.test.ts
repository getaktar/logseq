import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

test('package.json tells Logseq what to load', () => {
  const pkg = json('package.json');
  assert.equal(pkg.main, 'dist/index.html');
  assert.deepEqual(pkg.logseq, { id: 'aktar', title: 'Aktar', icon: './icon.png', main: 'dist/index.html', effect: true });
  assert.match(readFileSync('src/index.html', 'utf8'), /<script src="\.\/main\.js"><\/script>/);
  assert.match(readFileSync('src/index.html', 'utf8'), /<div id="app"><\/div>/);
});

test('the marketplace entry matches the plugin', () => {
  const pkg = json('package.json');
  const entry = json('marketplace/aktar/manifest.json');
  assert.equal(entry.title, pkg.logseq.title);
  assert.equal(entry.repo, 'getaktar/logseq');
  assert.equal(entry.effect, pkg.logseq.effect, 'effect is declared in both places');
  assert.equal(entry.supportsDB, true);
  for (const key of Object.keys(entry)) {
    assert.ok(['title', 'description', 'author', 'repo', 'icon', 'theme', 'sponsors', 'web', 'effect', 'supportsDB', 'supportsDBOnly'].includes(key), key);
  }
});
