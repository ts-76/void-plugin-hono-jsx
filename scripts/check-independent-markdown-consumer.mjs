import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { consumerStack } from './consumer-launcher.mjs';
import { verifyMarkdownWorkerConsumer } from './check-markdown-worker-consumer.mjs';
const repo = resolve(import.meta.dirname, '..');
// CI repeats this check for each supported Hono major.
const honoVersion = process.env.MARKDOWN_HONO_VERSION || consumerStack().hono;
const root = await mkdtemp(join(tmpdir(), 'hono-markdown-independent-'));
const run = (args, cwd = root) =>
  execFileSync('npm', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const audit = () => {
  const report = JSON.parse(run(['audit', '--json']));
  assert.equal(report.metadata.vulnerabilities.total, 0);
  console.log(JSON.stringify({ independentDependencyAudit: report.metadata.vulnerabilities }));
};
const packed = Object.values(
  JSON.parse(
    run(
      ['pack', '--workspaces=false', '--ignore-scripts', '--json', '--pack-destination', root],
      join(repo, 'packages/hono-markdown'),
    ),
  ),
);
assert.equal(packed.length, 1);
await writeFile(join(root, 'package.json'), '{"type":"module","private":true}');
run([
  'install',
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
  join(root, packed[0].filename),
  `hono@${honoVersion}`,
]);
audit();
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
for (const name of ['markdown-exit', 'markdown-it-container'])
  assert.equal(manifest.dependencies?.[name], undefined, 'Parsers must be installed transitively');
await writeFile(
  join(root, 'article.mjs'),
  String.raw`import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { renderMarkdown } from '@ts-76/hono-markdown/render';
const require=createRequire(import.meta.url);
for(const name of ['yaml','shiki','@shikijs/transformers','void','vite'])assert.throws(()=>require.resolve(name));
const output=await renderMarkdown('# Article\n\n<img src=x onerror="bad()">\n\n'+'\x60\x60\x60html\n<script>bad()</script>\n\x60\x60\x60');
assert.equal(output.headings[0].slug,'user-content-article');
assert.doesNotMatch(output.html,/<img|<script>|class="copy"/);
assert.equal(output.needsCodeCopy,false);
console.log(JSON.stringify({articleMinimalPeers:true,yamlInstalled:false,shikiInstalled:false}));`,
);
console.log(
  execFileSync(process.execPath, [join(root, 'article.mjs')], { cwd: root, encoding: 'utf8' }),
);
await verifyMarkdownWorkerConsumer(root);
run([
  'install',
  '--ignore-scripts',
  '--no-audit',
  '--no-fund',
  join(root, packed[0].filename),
  `hono@${honoVersion}`,
  'yaml@2.9.1',
  'shiki@4.6.0',
  '@shikijs/transformers@4.6.0',
]);
audit();
const check = String.raw`import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { compileMarkdownModule, readMarkdownModule } from '@ts-76/hono-markdown/compiler';
import { createMarkdownRenderer } from '@ts-76/hono-markdown/render';
import { Hono } from 'hono';
const require=createRequire(import.meta.url);
for(const name of ['void','vite','void-plugin-hono-jsx'])assert.throws(()=>require.resolve(name));
const output=await compileMarkdownModule('---\ntitle: Independent\n---\n# Hono Markdown\n\n::: tip Advice\nWorks without Void\n:::',{sourcePath:process.cwd()+'/deck.md'});
assert.equal(output.frontmatter.title,'Independent');
assert.equal(output.headings[0].slug,'hono-markdown');
await writeFile(new URL('./slide.mjs',import.meta.url),output.code);
const page=await import('./slide.mjs');
const html=await page.default().toString();
assert.match(html,/<h1 id="hono-markdown">Hono Markdown<\/h1>/);
assert.match(html,/Works without Void/);
assert.throws(()=>readMarkdownModule('<script>window.bad=true;</script>\n# Bad'),/component imports only/);
const renderer=createMarkdownRenderer({breaks:true,headingId:({index})=>'post-section-'+(index+1),renderCodeBlock:({html})=>'<figure class="article-code">'+html+'</figure>'});
const article=await renderer.render('# Article\n\nOne\nTwo\n\n<img src=x onerror="bad()">\n\n'+'\x60\x60\x60html\n<script>bad()</script>\n\x60\x60\x60');
assert.match(article.html,/<h1 id="post-section-1">Article<\/h1>/);
assert.match(article.html,/One<br>\nTwo/);
assert.match(article.html,/<figure class="article-code"><pre><code/);
assert.doesNotMatch(article.html,/<script>|<img|class="copy"/);
const app=new Hono();app.get('/',c=>c.html(article.html));
const response=await app.request('http://localhost/');
assert.equal(response.status,200);assert.equal(await response.text(),article.html);
console.log(JSON.stringify({root:process.cwd(),voidInstalled:false,viteInstalled:false,ssr:true,metadata:true,strictScripts:true,articleRendering:true,honoResponse:true}));`;
await writeFile(join(root, 'check.mjs'), check);
console.log(
  execFileSync(process.execPath, [join(root, 'check.mjs')], { cwd: root, encoding: 'utf8' }),
);
