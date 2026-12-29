import { releaseFixture as fixture } from './release-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  createPlan,
  inspectArtifact,
  inspectTarball,
  metadataBlockers,
  sha256,
  publishArguments,
} from '../scripts/release/gate.mjs';

test('preparation accepts the isolated private=false candidate and keeps publication blocked', () => {
  const f = fixture();
  try {
    assert.equal(inspectArtifact(f.options).pkg.private, false);
    assert.deepEqual(createPlan(f.options).blockers, [
      'publish-disabled',
      'public-package-disabled',
      'npm-owner',
      'history-disclosure-unapproved',
      'dependency-security-unapproved',
      'reviewers-unconfigured',
    ]);
    assert.throws(() => publishArguments(createPlan(f.options), f.policy, f.tarball), /Blocked/);
  } finally {
    f.cleanup();
  }
});

test('artifact checks reject changed bytes, commit, source metadata and validation', () => {
  const f = fixture();
  try {
    assert.throws(() => inspectArtifact({ ...f.options, commit: 'other' }), /Commit changed/);
    writeFileSync(
      path.join(f.artifactRoot, 'evidence.json'),
      JSON.stringify({
        ...f.evidence,
        validation: { ...f.evidence.validation, externalConsumer: false },
      }),
    );
    assert.throws(() => inspectArtifact(f.options));
    writeFileSync(path.join(f.artifactRoot, 'evidence.json'), JSON.stringify(f.evidence));
    writeFileSync(
      path.join(f.pkgRoot, 'package.json'),
      JSON.stringify({ ...f.pkg, name: 'different' }),
    );
    assert.throws(() => inspectArtifact(f.options), /Source metadata changed/);
    writeFileSync(path.join(f.pkgRoot, 'package.json'), JSON.stringify(f.pkg));
    writeFileSync(f.tarball, Buffer.concat([readFileSync(f.tarball), Buffer.from('changed')]));
    assert.throws(() => inspectArtifact(f.options), /Tarball changed/);
  } finally {
    f.cleanup();
  }
});

test('accepted dependency advisory remains reported while new consumer findings block staging', () => {
  const f = fixture();
  try {
    const accepted = 'https://github.com/advisories/GHSA-67mh-4wv8-2f99';
    const report = {
      metadata: { vulnerabilities: { total: 1 } },
      vulnerabilities: { esbuild: { via: [{ url: accepted }] } },
    };
    const content = JSON.stringify(report);
    writeFileSync(path.join(f.artifactRoot, 'dependency-audit.json'), content);
    assert.throws(() => inspectArtifact(f.options), /Audit report changed/);
    f.evidence.dependencyReportSha256 = sha256(content);
    writeFileSync(path.join(f.artifactRoot, 'evidence.json'), JSON.stringify(f.evidence));
    assert.ok(createPlan(f.options).blockers.includes('dependency-advisories-unreviewed'));
    writeFileSync(
      path.join(f.root, 'release-policy.json'),
      JSON.stringify({
        ...f.policy,
        dependencySecurityApproved: true,
        approvedDependencyAdvisories: [accepted],
      }),
    );
    const plan = createPlan(f.options);
    assert.deepEqual(plan.dependencyAdvisories, [accepted]);
    assert.equal(plan.dependencyAudit.total, 1);
    assert.ok(!plan.blockers.includes('dependency-advisories-unreviewed'));
    assert.ok(!plan.blockers.includes('dependency-security-unapproved'));
    assert.equal(plan.status, 'blocked');
    assert.throws(() => publishArguments(plan, f.policy, f.tarball), /Blocked/);

    const newFinding = JSON.stringify({
      metadata: { vulnerabilities: { total: 1 } },
      vulnerabilities: {
        other: { via: [{ url: 'https://github.com/advisories/GHSA-new-finding' }] },
      },
    });
    writeFileSync(path.join(f.artifactRoot, 'consumer-dependency-audit.json'), newFinding);
    assert.throws(() => inspectArtifact(f.options), /Audit report changed/);
    f.evidence.consumerDependencyReportSha256 = sha256(newFinding);
    writeFileSync(path.join(f.artifactRoot, 'evidence.json'), JSON.stringify(f.evidence));
    assert.ok(createPlan(f.options).blockers.includes('dependency-advisories-unreviewed'));
  } finally {
    f.cleanup();
  }
});

test('a stale consumer approval is reported as blocked and cannot produce publish arguments', () => {
  const f = fixture();
  try {
    const url = 'https://github.com/advisories/GHSA-xjj6-f33q-929c';
    const report = JSON.stringify({
      metadata: { vulnerabilities: { total: 1 } },
      vulnerabilities: { undici: { via: [{ url }] } },
    });
    writeFileSync(path.join(f.artifactRoot, 'consumer-dependency-audit.json'), report);
    f.evidence.consumerDependencyReportSha256 = sha256(report);
    writeFileSync(path.join(f.artifactRoot, 'evidence.json'), JSON.stringify(f.evidence));
    writeFileSync(
      path.join(f.root, 'release-policy.json'),
      JSON.stringify({
        ...f.policy,
        consumerRiskAcceptance: {
          schema: 1,
          packageVersion: f.pkg.version,
          node: f.policy.releaseNode,
          voidPeer: '>=1.2.1 <1.3.0',
        },
      }),
    );
    const plan = createPlan(f.options);
    assert.equal(plan.status, 'blocked');
    assert.ok(plan.blockers.includes('consumer-risk-acceptance-stale'));
    assert.ok(plan.blockers.includes('dependency-advisories-unreviewed'));
    assert.deepEqual(plan.dependencyAdvisories, [url]);
    assert.throws(
      () => publishArguments(plan, f.policy, f.tarball),
      /consumer-risk-acceptance-stale/,
    );
  } finally {
    f.cleanup();
  }
});

test('public metadata and tag must match the reviewed experimental policy', () => {
  const f = fixture();
  try {
    const policy = {
      ...f.policy,
      publishEnabled: true,
      publicPackageEnabled: true,
      historyDisclosureApproved: true,
      dependencySecurityApproved: true,
      npmOwner: 'publisher',
      reviewers: [{ type: 'User', login: 'reviewer' }],
    };
    const pkg = { ...f.pkg, private: false };
    const context = { ref: f.options.ref, changelog: '## 0.1.0-alpha.0', license: 'MIT' };
    assert.deepEqual(metadataBlockers(pkg, policy, context), []);
    assert.ok(
      metadataBlockers(pkg, { ...policy, distTag: 'latest' }, context).includes('dist-tag'),
    );
    assert.ok(
      metadataBlockers(pkg, policy, { ...context, ref: 'refs/heads/main' }).includes('version-tag'),
    );
    assert.ok(
      metadataBlockers(
        { ...pkg, publishConfig: { ...pkg.publishConfig, registry: 'https://example.com/' } },
        policy,
        context,
      ).includes('publish-config'),
    );
  } finally {
    f.cleanup();
  }
});

test('tarball allowlist rejects unexpected files and symbolic links', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'candidate/package/unexpected.txt'), 'Unexpected');
    execFileSync('tar', [
      '-czf',
      f.tarball,
      '-C',
      path.join(f.root, 'candidate'),
      'package/unexpected.txt',
    ]);
    assert.throws(() => inspectTarball(f.tarball), /Unexpected packed file/);
    execFileSync('ln', ['-s', 'README.md', path.join(f.root, 'candidate/package/alias.js')]);
    execFileSync('tar', [
      '-czf',
      f.tarball,
      '-C',
      path.join(f.root, 'candidate'),
      'package/alias.js',
    ]);
    assert.throws(() => inspectTarball(f.tarball), /regular files/);
  } finally {
    f.cleanup();
  }
});

test('release archives ship the common Markdown runtime only as an optional peer with the island security fixes', () => {
  const f = fixture();
  const pack = (metadata) => {
    writeFileSync(
      path.join(f.root, 'candidate/package/package.json'),
      JSON.stringify({ ...f.pkg, private: false, ...metadata }),
    );
    execFileSync('tar', [
      '-czf',
      f.tarball,
      '-C',
      path.join(f.root, 'candidate'),
      ...f.evidence.files.map((file) => 'package/' + file),
    ]);
  };
  const optional = { '@ts-76/hono-markdown': { optional: true } };
  try {
    for (const range of ['^0.1.0', '^0.1.1', '^0.1.2', '^0.2.0', '^0.2.1', '^0.2.2', '^0.3.0']) {
      pack({
        peerDependencies: { '@ts-76/hono-markdown': range },
        peerDependenciesMeta: optional,
      });
      if (range === '^0.3.0') inspectTarball(f.tarball);
      else assert.throws(() => inspectTarball(f.tarball), /optional peer fixed at \^0\.3\.0/);
    }
    pack({ peerDependencies: { '@ts-76/hono-markdown': '^0.3.0' }, peerDependenciesMeta: {} });
    assert.throws(() => inspectTarball(f.tarball), /optional peer fixed at \^0\.3\.0/);
    pack({ dependencies: { devalue: '^6.0.3', '@ts-76/hono-markdown': '^0.3.0' } });
    assert.throws(() => inspectTarball(f.tarball), /Only documented peer dependencies/);
    pack({ dependencies: { devalue: '^5.0.0' } });
    assert.throws(() => inspectTarball(f.tarball), /Pages payload decoder/);
    const actual = JSON.parse(
      readFileSync(new URL('../packages/void-plugin-hono-jsx/package.json', import.meta.url)),
    );
    assert.deepEqual(actual.dependencies, { devalue: '^6.0.3' });
    assert.equal(actual.peerDependencies['@ts-76/hono-markdown'], '^0.3.0');
    assert.equal(actual.peerDependenciesMeta['@ts-76/hono-markdown'].optional, true);
  } finally {
    f.cleanup();
  }
});

test('artifact inspection rejects packaged source differing from the reviewed checkout', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.pkgRoot, 'src/plugins/plugin.ts'), 'export const changed = 2;');
    assert.throws(() => inspectArtifact(f.options), /Packaged source changed/);
  } finally {
    f.cleanup();
  }
});

test('RC and normal-release tags cannot silently target the wrong installation channel', () => {
  const f = fixture();
  try {
    const base = {
      ...f.policy,
      publishEnabled: true,
      publicPackageEnabled: true,
      historyDisclosureApproved: true,
      dependencySecurityApproved: true,
      npmOwner: 'publisher',
      reviewers: [{ type: 'User', login: 'reviewer' }],
    };
    for (const [version, tag, accepted] of [
      ['0.1.0-rc.0', 'next', true],
      ['0.1.0-rc.0', 'latest', false],
      ['0.1.0', 'next', true],
      ['0.1.0', 'latest', true],
      ['0.1.0', 'other', false],
    ]) {
      const pkg = {
        ...f.pkg,
        private: false,
        version,
        publishConfig: { ...f.pkg.publishConfig, tag },
      };
      const blockers = metadataBlockers(
        pkg,
        { ...base, distTag: tag },
        { ref: `refs/tags/v${version}`, changelog: `## ${version}`, license: 'MIT' },
      );
      assert.equal(blockers.includes('dist-tag'), !accepted, `${version}/${tag}`);
      if (accepted) assert.deepEqual(blockers, []);
      assert.ok(
        metadataBlockers(
          pkg,
          { ...base, distTag: tag === 'next' ? 'latest' : 'next' },
          { ref: `refs/tags/v${version}`, changelog: `## ${version}`, license: 'MIT' },
        ).includes('publish-config'),
      );
    }
  } finally {
    f.cleanup();
  }
});

test('theme CSS is accepted only at known paths and emitted bytes must match packaged source', () => {
  const f = fixture();
  try {
    const names = ['src/theme/code.css', 'dist/theme/code.css'];
    for (const name of names) {
      for (const base of [f.pkgRoot, path.join(f.root, 'candidate/package')]) {
        mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
        writeFileSync(path.join(base, name), '.void-md pre { color: red; }');
      }
    }
    f.evidence.files.push(...names);
    const repack = () => {
      execFileSync('tar', [
        '-czf',
        f.tarball,
        '-C',
        path.join(f.root, 'candidate'),
        ...f.evidence.files.map((name) => 'package/' + name),
      ]);
      const bytes = readFileSync(f.tarball);
      f.evidence.sha256 = sha256(bytes);
      f.evidence.integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
      writeFileSync(path.join(f.artifactRoot, 'evidence.json'), JSON.stringify(f.evidence));
    };
    repack();
    inspectArtifact(f.options);
    writeFileSync(
      path.join(f.root, 'candidate/package/dist/theme/code.css'),
      '.void-md pre { color: blue; }',
    );
    repack();
    assert.throws(() => inspectArtifact(f.options), /Packed theme differs/);
    f.evidence.files.push('dist/theme/unexpected.css');
    writeFileSync(path.join(f.root, 'candidate/package/dist/theme/unexpected.css'), 'body{}');
    repack();
    assert.throws(() => inspectArtifact(f.options), /Unexpected packed file/);
  } finally {
    f.cleanup();
  }
});

test('Void delegates parser dependency ownership to the common package', () => {
  const pkg = JSON.parse(
    readFileSync(new URL('../packages/void-plugin-hono-jsx/package.json', import.meta.url)),
  );
  for (const name of ['markdown-exit', 'markdown-it-container']) {
    assert.equal(pkg.dependencies?.[name], undefined);
    assert.equal(pkg.peerDependencies?.[name], undefined);
    assert.equal(pkg.peerDependenciesMeta?.[name], undefined);
  }
});

test('adapter attribution matches the repository release notice', () => {
  assert.equal(
    readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8'),
    readFileSync(
      new URL('../packages/void-plugin-hono-jsx/THIRD_PARTY_NOTICES.md', import.meta.url),
      'utf8',
    ),
  );
});

test('production requires independent owner approval on release tags', async () => {
  const { requireEnvironmentReview } = await import('../scripts/release/gate.mjs');
  const policy = {
    environment: 'npm-production',
    preventSelfReview: true,
    reviewers: [{ type: 'User', login: 'ts-76' }],
    tagPrefix: 'v',
  };
  const rule = {
    type: 'required_reviewers',
    prevent_self_review: true,
    reviewers: [{ type: 'User', reviewer: { login: 'ts-76', id: 108617014 } }],
  };
  const env = {
    name: 'npm-production',
    can_admins_bypass: false,
    protection_rules: [rule],
    deployment_branch_policy: { custom_branch_policies: true, protected_branches: false },
  };
  const tags = { branch_policies: [{ type: 'tag', name: 'v*' }] };
  requireEnvironmentReview(env, tags, policy);
  assert.throws(() => requireEnvironmentReview({ ...env, can_admins_bypass: true }, tags, policy));
  assert.throws(() =>
    requireEnvironmentReview(
      { ...env, protection_rules: [{ ...rule, prevent_self_review: false }] },
      tags,
      policy,
    ),
  );
  assert.throws(() =>
    requireEnvironmentReview(env, { branch_policies: [{ type: 'branch', name: 'main' }] }, policy),
  );
});
