import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { manualAppPrerequisites } from '../test-fixtures/toolchain-test-fixtures.mjs';

const launcher = fileURLToPath(new URL('./invoke-local-app-release.ps1', import.meta.url));
const pwsh = process.platform === 'win32' ? 'pwsh.exe' : 'pwsh';
const canary = 'fixture "quotes" \\slash @#$;&|()';
const credentialsModule = pathToFileURL(fileURLToPath(new URL('./release-credentials.mjs', import.meta.url))).href;

test('local launcher resolves its default repository root from the release directory', async (t) => {
  const result = await runPathChecks(t, `
$parameter = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'RepositoryRoot' }
$evaluate = [scriptblock]::Create('param([string]$PSScriptRoot) ' + $parameter.DefaultValue.Extent.Text)
$root = & $evaluate (Split-Path $SourcePath -Parent)
[Console]::Write($root)
`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(),
    dirname(fileURLToPath(new URL('../../package.json', import.meta.url))));
});

test('local signing copies original inputs into ignored project workspaces and cleans them', async (t) => {
  for (const mode of ['project-temp-success', 'project-temp-sign-failure']) {
    await t.test(mode, async (subtest) => {
      const fixture = await launcherFixture(subtest, mode);
      const result = fixture.run();
      assert.equal(result.status === 0, mode === 'project-temp-success', result.stderr);
      const observed = JSON.parse(await readFile(join(fixture.root, '.release-output', 'observed.json')));
      const signing = observed.find((entry) => entry.stage === 'materialize-signing');
      assert.equal(signing.temporaryDirectory, join(fixture.root, '.release-output', 'signing-temp'));
      assert.equal(signing.privateWorkspaceInProject, true);
      assert.equal(signing.copiedInputsMatch, true);
      assert.deepEqual(signing.credentialFiles.sort(),
        ['store.p12', 'store-password.txt', 'key-password.txt', 'certificate.cer', 'profile.p7b'].sort());
      assert.equal(signing.workspaceCleaned, true);
      assert.deepEqual(await readdir(signing.temporaryDirectory), []);
      assert.equal(await readFile(join(fixture.credentials, 'keystore.p12'), 'utf8'), 'synthetic-keystore');
      assert.equal(await readFile(join(fixture.credentials, 'profile.p7b'), 'utf8'), 'synthetic-profile');
      assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore|original-parent-secret/);
    });
  }
});

test('local signing refuses a project temporary directory that Git does not ignore', async (t) => {
  const fixture = await launcherFixture(t, 'unignored-temp');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
  await assert.rejects(readdir(join(fixture.root, '.release-output', 'signing-temp')), { code: 'ENOENT' });
});

test('local signing preserves and refuses previously tracked temporary files', async (t) => {
  const fixture = await launcherFixture(t, 'tracked-temp');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
  assert.equal(await readFile(join(fixture.root, '.release-output', 'signing-temp', 'known.txt'), 'utf8'),
    'tracked fixture, not a credential');
});

test('local signing refuses a linked project temporary directory before password entry', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const fixture = await launcherFixture(t, 'linked-project-temp');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
  assert.deepEqual(await readdir(fixture.linkedTarget), []);
});

test('local signing refuses a linked output ancestor before creating request or credential files', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const fixture = await launcherFixture(t, 'linked-output-parent');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
  assert.deepEqual(await readdir(fixture.linkedTarget), []);
});

test('cloud input classification allows only the documented Cloud Files reparse tags', async (t) => {
  const cases = [
    ...Array.from({ length: 16 }, (_, index) => ({ tag: 0x9000001a + index * 0x1000, cloud: true })),
    ...[0, 0xa0000003, 0xa000000c, 0x9001001a, 0x9000001b].map((tag) => ({ tag, cloud: false }))
  ];
  const result = await runPathChecks(t, `
$cases = ConvertFrom-Json -InputObject $CasesJson
$observed = @(foreach ($case in $cases) { Test-CloudReparseTag $case.tag })
ConvertTo-Json -InputObject $observed -Compress
`, cases);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), cases.map((item) => item.cloud));
});

test('allowing cloud inputs still refuses an external junction ancestor', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const result = await runPathChecks(t, `
$RepositoryRoot = Join-Path (Split-Path $FixtureFile -Parent) 'different-repository'
$link = Join-Path (Split-Path $FixtureFile -Parent) 'source-junction'
New-Item -Path $link -ItemType Junction -Target (Split-Path $FixtureFile -Parent) | Out-Null
$tagMatches = (Get-PathReparseTag $link) -eq 0xA0000003L
$accepted = $true
try { $null = Get-CanonicalPath (Join-Path $link 'synthetic.p12') -PrivateFile -AllowCloudPlaceholders } catch {
  $accepted = $false
}
@{ accepted = $accepted; tagMatches = $tagMatches } | ConvertTo-Json -Compress
`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { accepted: false, tagMatches: true });
});

test('local PowerShell handoff gives secrets only to the signing child and preserves the parent environment', async (t) => {
  const fixture = await launcherFixture(t);
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(await readFile(join(fixture.root, '.release-output', 'observed.json')));
  assert.deepEqual(observed.map((item) => item.stage), ['build-app', 'materialize-signing']);
  assert.deepEqual(observed[0].secrets, []);
  assert.equal(observed[0].enabled, undefined);
  assert.equal(observed[1].receivedExpected, true);
  assert.deepEqual(observed[1].sdk, { toolchainVersion: '26.0.0.105', apiLevel: 26, compatibleVersion: 24 });
  assert.equal(observed[1].secrets.length, 5);
  assert.equal(observed[1].enabled, 'true');
  assert.equal((await readFile(fixture.prompts, 'utf8')).trim().split('\n').length, 2);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|original-parent-secret/);
  assert.match(result.stdout, /parent-environment-preserved/);
  const requests = await readdir(join(fixture.root, '.release-output', 'requests'));
  assert.deepEqual(requests, []);
});

test('Unicode process environments accept the documented credential maxima together', async (t) => {
  const fixture = await launcherFixture(t, 'maximum-environment');
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(await readFile(join(fixture.root, '.release-output', 'observed.json')));
  const signing = observed.find((entry) => entry.stage === 'materialize-signing');
  assert.deepEqual(signing.secretLengths, {
    HARMONYOS_KEYSTORE_BASE64: 30000,
    HARMONYOS_STORE_PASSWORD: 4096,
    HARMONYOS_KEY_PASSWORD: 4096,
    HARMONYOS_CERT_BASE64: 30000,
    HARMONYOS_PROFILE_BASE64: 30000
  });
  assert(signing.environmentCharacters > 98192);
  assert.doesNotMatch(result.stdout + result.stderr, /p{128}|S{128}/);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
});

test('failed build never prompts for passwords or starts signing', async (t) => {
  const fixture = await launcherFixture(t, 'build-failure');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
  const observed = JSON.parse(await readFile(join(fixture.root, '.release-output', 'observed.json')));
  assert.deepEqual(observed.map((item) => item.stage), ['build-app']);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
});

test('password cancellation and signing failures do not leak values or retain request files', async (t) => {
  for (const mode of ['cancel', 'sign-failure']) {
    await t.test(mode, async (subtest) => {
      const fixture = await launcherFixture(subtest, mode);
      const result = fixture.run();
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore/);
      const observed = JSON.parse(await readFile(join(fixture.root, '.release-output', 'observed.json')));
      assert.equal(observed.filter((item) => item.stage === 'materialize-signing').length,
        mode === 'cancel' ? 0 : 1);
      assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
      assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'signing-temp')), []);
    });
  }
});

test('a trailing repository separator cannot admit private signing files inside the checkout', async (t) => {
  const fixture = await launcherFixture(t, 'inside-repository');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  await assert.rejects(readFile(fixture.prompts), { code: 'ENOENT' });
});

test('a filesystem-root checkout rejects signing files beneath that root', async (t) => {
  const result = await runPathChecks(t, `
$RepositoryRoot = [IO.Path]::GetPathRoot($FixtureFile)
$accepted = $true
try { $null = Get-CanonicalPath $FixtureFile -PrivateFile } catch {
  if ($_.Exception.Message -ne 'Signing files must be regular files outside the repository.') { throw }
  $accepted = $false
}
@{ accepted = $accepted } | ConvertTo-Json -Compress
`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).accepted, false);
});

test('repository containment handles native roots, siblings and Windows UNC or cross-volume paths', async (t) => {
  const cases = process.platform === 'win32' ? [
    { root: 'C:\\', path: 'C:\\keys\\release.p12', inside: true },
    { root: 'C:\\repo\\', path: 'C:\\repo\\keys\\release.p12', inside: true },
    { root: 'C:\\repo', path: 'C:\\repo-keys\\release.p12', inside: false },
    { root: 'C:\\repo', path: 'C:\\repo', inside: true },
    { root: 'C:\\', path: 'D:\\keys\\release.p12', inside: false },
    { root: '\\\\fixture.invalid\\share\\', path: '\\\\fixture.invalid\\share\\keys\\release.p12', inside: true },
    { root: '\\\\fixture.invalid\\share', path: '\\\\fixture.invalid\\share\\keys\\release.p12', inside: true },
    { root: '\\\\fixture.invalid\\share\\', path: '\\\\fixture.invalid\\other\\release.p12', inside: false }
  ] : [
    { root: '/', path: '/keys/release.p12', inside: true },
    { root: '/repo/', path: '/repo/keys/release.p12', inside: true },
    { root: '/repo', path: '/repo-keys/release.p12', inside: false },
    { root: '/repo', path: '/repo', inside: true },
    { root: '/repo', path: '/keys/release.p12', inside: false }
  ];
  const result = await runPathChecks(t, `
$cases = ConvertFrom-Json -InputObject $CasesJson
$observed = @(foreach ($case in $cases) {
  Test-PathWithinRepository -Repository $case.root -Path $case.path
})
ConvertTo-Json -InputObject $observed -Compress
`, cases);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), cases.map((entry) => entry.inside));
});

test('a cleanup failure warns that private signing files may remain without echoing child diagnostics', async (t) => {
  const fixture = await launcherFixture(t, 'cleanup-failure');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Private signing files may remain/);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore/);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
});

test('missing Profile permission reports the required ACL without echoing signing credentials', async (t) => {
  const fixture = await launcherFixture(t, 'profile-permission-failure');
  const result = fixture.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Profile.*ohos\.permission\.FILE_ACCESS_PERSIST/);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore|original-parent-secret/);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'signing-temp')), []);
});

test('launcher enforces each output limit while a newline-free signing child is still running', async (t) => {
  for (const channel of ['stdout', 'stderr']) {
    await t.test(channel, async (subtest) => {
      const fixture = await launcherFixture(subtest, `overflow-${channel}`);
      const result = fixture.run();
      assert.equal(result.error, undefined);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Release child output limit exceeded/);
      assert.match(result.stderr, /Private signing files may remain/);
      assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore/);
      await assert.rejects(readFile(join(fixture.root, '.release-output', 'overflow-completed')), { code: 'ENOENT' });
      const child = JSON.parse(await readFile(join(fixture.root, '.release-output', 'overflow-child.json')));
      assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
      assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
    });
  }
});

test('launcher accepts both output channels at their exact character limit', async (t) => {
  const fixture = await launcherFixture(t, 'exact-output-limit');
  const result = fixture.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /parent-environment-preserved/);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture "quotes"|synthetic-keystore/);
  assert.deepEqual(await readdir(join(fixture.root, '.release-output', 'requests')), []);
});

test('failed private reads register partial buffers for the actual launcher cleanup', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-private-read-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'read-failure.ps1');
  await writeFile(script, `
param([string]$SourcePath)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
public sealed class FixtureReadFailureStream : MemoryStream {
  private readonly string kind;
  private int reads;
  public byte[] CapturedBuffer { get; private set; }
  public bool WasDisposed { get; private set; }
  public FixtureReadFailureStream(string kind) : base(System.Text.Encoding.ASCII.GetBytes("synthetic private bytes")) {
    this.kind = kind;
  }
  public override long Length { get { return base.Length + (kind == "length" && reads > 0 ? 1 : 0); } }
  public override int Read(byte[] buffer, int offset, int count) {
    if (reads++ == 0) {
      CapturedBuffer = buffer;
      return base.Read(buffer, offset, kind == "length" ? count : Math.Min(count, 3));
    }
    if (kind == "throw") throw new IOException("synthetic read failure");
    return 0;
  }
  protected override void Dispose(bool disposing) { WasDisposed = true; base.Dispose(disposing); }
}
'@
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($SourcePath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Launcher syntax is invalid.' }
$definition = $ast.Find({ param($node)
  $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Read-PrivateBytes'
}, $true)
$assignment = $definition.Body.EndBlock.Statements[0]
if ($assignment.Left.Extent.Text -ne '$stream') { throw 'Reader stream seam changed.' }
$offset = $assignment.Right.Extent.StartOffset - $definition.Extent.StartOffset
$reader = $definition.Extent.Text.Remove($offset, $assignment.Right.Extent.Text.Length).
  Insert($offset, '$script:fixtureStream')
. ([scriptblock]::Create($reader))
$main = @($ast.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.TryStatementAst] })[-1]
$cleanup = [scriptblock]::Create(($main.Finally.Statements | ForEach-Object { $_.Extent.Text }) -join [Environment]::NewLine)
$results = @(foreach ($kind in @('throw', 'eof', 'length')) {
  $privateBuffers = [Collections.Generic.List[byte[]]]::new()
  $secretValues = @{}
  $passwords = @()
  $requestStreams = @()
  $script:fixtureStream = [FixtureReadFailureStream]::new($kind)
  $failed = $false
  try { $null = Read-PrivateBytes 'synthetic' } catch { $failed = $true }
  $hadBytes = @($fixtureStream.CapturedBuffer | Where-Object { $_ -ne 0 }).Count -gt 0
  $registered = $privateBuffers.Count
  . $cleanup
  @{ kind = $kind; failed = $failed; hadBytes = $hadBytes; registered = $registered
     wiped = (@($fixtureStream.CapturedBuffer | Where-Object { $_ -ne 0 }).Count -eq 0)
     disposed = $fixtureStream.WasDisposed }
})
ConvertTo-Json -InputObject $results -Compress
`);
  const result = spawnSync(pwsh, ['-NoProfile', '-File', script, launcher], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['throw', 'eof', 'length'].map((kind) => ({
    kind, failed: true, hadBytes: true, registered: 1, wiped: true, disposed: true
  })));
});

async function runPathChecks(t, body, cases = []) {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-release-paths-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const file = join(directory, 'synthetic.p12');
  await writeFile(file, 'synthetic path fixture, not a keystore');
  const script = join(directory, 'paths.ps1');
  await writeFile(script, `
param([string]$SourcePath, [string]$FixtureFile, [string]$CasesJson)
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($SourcePath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Launcher syntax is invalid.' }
foreach ($name in @('Test-PathWithinRepository', 'Test-CloudReparseTag', 'Get-PathReparseTag', 'Get-CanonicalPath')) {
  $definition = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  if ($null -ne $definition) { . ([scriptblock]::Create($definition.Extent.Text)) }
}
${body}
`);
  return spawnSync(pwsh, ['-NoProfile', '-File', script, launcher, file, JSON.stringify(cases)], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true
  });
}

async function launcherFixture(t, mode = 'success') {
  const directory = await mkdtemp(join(tmpdir(), 'orcasql-local-launcher-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const root = join(directory, 'repo with spaces');
  const home = join(directory, 'DevEco with spaces');
  const credentials = mode === 'inside-repository' ? join(root, 'private inputs') : join(directory, 'private inputs');
  const prompts = join(directory, 'prompts.txt');
  const maximumInputs = mode === 'maximum-environment';
  const password = maximumInputs ? 'p'.repeat(4096) : canary;
  const save = async (path, value) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  };
  const prerequisites = manualAppPrerequisites();
  prerequisites.signing = {
    approved: true, primaryMechanism: 'harmonyos-sdk-hap-sign-tool-v1',
    references: ['synthetic-contract']
  };
  await save(join(root, 'release', 'config', 'release-prerequisites.json'), JSON.stringify(prerequisites));
  await save(join(root, '.gitignore'), mode === 'unignored-temp' ? '*.p12\n*.p7b\n*.cer\n' : '/.release-output/\n');
  const initialized = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8', windowsHide: true });
  assert.equal(initialized.status, 0, initialized.stderr);
  await save(join(root, 'tools', 'release/check-release-readiness.mjs'), 'process.exit(0);\n');
  for (const path of ['tools/hvigor/bin/hvigorw.bat', 'tools/node/node.exe', 'tools/ohpm/bin/ohpm.bat',
    'jbr/bin/java.exe', 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar']) {
    await save(join(home, ...path.split('/')), 'synthetic tool, not executable');
  }

  await save(join(credentials, 'keystore.p12'), maximumInputs ? Buffer.alloc(22500, 83) : 'synthetic-keystore');
  await save(join(credentials, 'profile.p7b'), maximumInputs ? Buffer.alloc(22500, 80) : 'synthetic-profile');
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const wrapper = join(directory, 'run.ps1');
  await save(wrapper, `
$ErrorActionPreference = 'Stop'
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
try {
  $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Local fixture', $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $certificate = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1), [DateTimeOffset]::UtcNow.AddDays(1))
  try {
    $certificateBytes = $certificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
    if (${maximumInputs ? '$true' : '$false'}) {
      $pem = "-----BEGIN CERTIFICATE-----" + [Environment]::NewLine +
        [Convert]::ToBase64String($certificateBytes) + [Environment]::NewLine + "-----END CERTIFICATE-----"
      $certificateBytes = [Text.Encoding]::ASCII.GetBytes($pem.PadRight(22500))
    }
    [IO.File]::WriteAllBytes(${quote(join(credentials, 'certificate.cer'))}, $certificateBytes)
  } finally { $certificate.Dispose() }
} finally { $rsa.Dispose() }
function global:Read-Host {
  param([string]$Prompt, [switch]$AsSecureString)
  [IO.File]::AppendAllText(${quote(prompts)}, "prompt" + [Environment]::NewLine)
  if (${quote(mode)} -eq 'cancel') { throw 'synthetic cancellation' }
  return ConvertTo-SecureString ${quote(password)} -AsPlainText -Force
}
$env:HARMONYOS_STORE_PASSWORD = 'original-parent-secret'
$before = $env:HARMONYOS_STORE_PASSWORD
$global:LASTEXITCODE = 0
& ${quote(launcher)} -RepositoryRoot ${quote(mode === 'inside-repository' ? root + '/' : root)} -Tag 'v0.1.0' -DevEcoHome ${quote(home)} ` +
    `-KeyStorePath ${quote(join(credentials, 'keystore.p12'))} -CertificatePath ${quote(join(credentials, 'certificate.cer'))} ` +
    `-ProfilePath ${quote(join(credentials, 'profile.p7b'))} -KeyAlias 'fixture-key' -NodePath ${quote(process.execPath)} ` +
    `-GitPath (Get-Command git -ErrorAction Stop).Source
$resultCode = $LASTEXITCODE
if ($env:HARMONYOS_STORE_PASSWORD -ne $before) { throw 'parent environment changed' }
Write-Output 'parent-environment-preserved'
if ($resultCode -ne 0) { exit $resultCode }
`);
  await save(join(root, 'tools', 'release/release-cli.mjs'), `
import fs from 'node:fs';
import path from 'node:path';
const stage = process.argv[2];
const file = process.argv[process.argv.indexOf('--input') + 1];
const input = JSON.parse(fs.readFileSync(path.resolve(file),'utf8'));
const directory = path.resolve('.release-output');
fs.mkdirSync(directory,{recursive:true});
const record = path.join(directory,'observed.json');
const observed = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record)) : [];
const secrets = Object.keys(process.env).filter(key=>key.startsWith('HARMONYOS_'));
observed.push({stage,secrets,enabled:process.env.RELEASE_SIGNING_ENABLED,temporaryDirectory:input.temporaryDirectory,
  sdk: input.sdk ? { toolchainVersion: input.sdk.toolchainVersion, apiLevel: input.sdk.apiLevel,
    compatibleVersion: input.sdk.compatibleVersion } : undefined,
  secretLengths:Object.fromEntries(secrets.map(name=>[name,process.env[name].length])),
  environmentCharacters:1+Object.entries(process.env).reduce((total,[name,value])=>total+name.length+value.length+2,0),
  receivedExpected: stage === 'materialize-signing' &&
    process.env.HARMONYOS_STORE_PASSWORD === ${JSON.stringify(canary)} &&
    process.env.HARMONYOS_KEY_PASSWORD === ${JSON.stringify(canary)} &&
    Buffer.from(process.env.HARMONYOS_KEYSTORE_BASE64,'base64').toString() === 'synthetic-keystore'});
fs.writeFileSync(record,JSON.stringify(observed));
if (stage === 'materialize-signing' && ${JSON.stringify(mode)}.startsWith('overflow-')) {
  fs.writeFileSync(path.join(directory,'overflow-child.json'), JSON.stringify({pid:process.pid}));
  const stream = ${JSON.stringify(mode)} === 'overflow-stdout' ? process.stdout : process.stderr;
  stream.write(${JSON.stringify(canary)} + 'x'.repeat(1048577 - ${JSON.stringify(canary)}.length));
  await new Promise(resolve => setTimeout(resolve, 8000));
  fs.writeFileSync(path.join(directory,'overflow-completed'), 'normal exit was reached');
  process.exit(0);
}
if ((stage==='build-app' && ${JSON.stringify(mode)}==='build-failure') ||
    (stage==='materialize-signing' && ['sign-failure','cleanup-failure','profile-permission-failure'].includes(${JSON.stringify(mode)}))) {
  if (${JSON.stringify(mode)} === 'cleanup-failure') console.error('ORCASQL_RELEASE_CLEANUP_REQUIRED');
  if (${JSON.stringify(mode)} === 'profile-permission-failure') console.error('ORCASQL_RELEASE_PROFILE_PERMISSION_MISSING');
  console.error(process.env.HARMONYOS_STORE_PASSWORD ?? 'synthetic build error'); process.exit(1);
}
const identity={releaseTag:'v0.1.0',tagObject:'a'.repeat(40),sourceCommit:'b'.repeat(40),sourceFingerprint:'c'.repeat(64)};
const application={bundleName:'dev.orcas.orcasql',vendor:'Orcas',versionName:'0.1.0',versionCode:1000001,product:'default',buildMode:'release'};
if(stage==='build-app') {
  const destination=path.resolve(input.destination); fs.mkdirSync(destination,{recursive:true});
  const artifact={role:'app',fileName:'OrcaSQL-0.1.0-unsigned.app',path:path.join(destination,'OrcaSQL-0.1.0-unsigned.app'),byteLength:7,sha256:'d'.repeat(64)};
  fs.writeFileSync(artifact.path,'fixture');
  fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify({schemaVersion:1,identity,application,artifact,signature:null,published:false}));
  console.log(JSON.stringify({schemaVersion:1,identity,application,artifact,signed:false,published:false,
    manifestPath:path.join(destination,'manifest.json'),manifestRelativePath:input.destination+'/manifest.json'}));
} else {
  if (${JSON.stringify(mode)}.startsWith('project-temp-')) {
    const { withCredentialFiles } = await import(${JSON.stringify(credentialsModule)});
    const entry = observed[observed.length - 1];
    let workspace;
    try {
      await withCredentialFiles({
        temporaryDirectory: input.temporaryDirectory,
        files: input.credentials,
        approvedNames: input.credentials.map(item => item.secretName),
        readSecret: name => Buffer.from(process.env[name], 'utf8')
      }, async ({ directory: privateDirectory, credentialFiles }) => {
        workspace = privateDirectory;
        entry.privateWorkspaceInProject = path.dirname(privateDirectory) === path.join(process.cwd(), '.release-output', 'signing-temp');
        entry.credentialFiles = [...credentialFiles.values()].map(file => path.basename(file));
        entry.copiedInputsMatch =
          fs.readFileSync(credentialFiles.get('HARMONYOS_KEYSTORE_BASE64'), 'utf8') === 'synthetic-keystore' &&
          fs.readFileSync(credentialFiles.get('HARMONYOS_PROFILE_BASE64'), 'utf8') === 'synthetic-profile' &&
          fs.readFileSync(credentialFiles.get('HARMONYOS_CERT_BASE64')).equals(
            fs.readFileSync(${JSON.stringify(join(credentials, 'certificate.cer'))}));
        if (${JSON.stringify(mode)} === 'project-temp-sign-failure') throw new Error('synthetic signing failure');
      });
    } catch {
      entry.workspaceCleaned = workspace !== undefined && !fs.existsSync(workspace);
      fs.writeFileSync(record, JSON.stringify(observed));
      console.error(${JSON.stringify(canary)});
      process.exit(1);
    }
    entry.workspaceCleaned = workspace !== undefined && !fs.existsSync(workspace);
    fs.writeFileSync(record, JSON.stringify(observed));
  }
  fs.mkdirSync(path.dirname(input.outputPath),{recursive:true}); fs.writeFileSync(input.outputPath,'signed fixture');
  fs.writeFileSync(path.join(path.dirname(input.outputPath),'manifest.json'),'{}');
  const receipt=JSON.stringify({status:'signed',identity,artifact:{...input.artifact,path:input.outputPath,role:'app'},
    manifest:{fileName:'manifest.json',byteLength:2,sha256:'e'.repeat(64)}});
  if (${JSON.stringify(mode)} === 'exact-output-limit') {
    process.stderr.write('e'.repeat(1048576));
    process.stdout.write(receipt + ' '.repeat(1048576 - receipt.length));
  } else console.log(receipt);
}
`);
  let linkedTarget;
  if (mode === 'tracked-temp') {
    const trackedPath = join(root, '.release-output', 'signing-temp', 'known.txt');
    await save(trackedPath, 'tracked fixture, not a credential');
    const staged = spawnSync('git', ['-C', root, 'add', '--force', '--', trackedPath], {
      encoding: 'utf8', windowsHide: true
    });
    assert.equal(staged.status, 0, staged.stderr);
  }
  if (['linked-project-temp', 'linked-output-parent'].includes(mode)) {
    linkedTarget = join(directory, 'linked target');
    await mkdir(linkedTarget);
    const outputRoot = join(root, '.release-output');
    if (mode === 'linked-project-temp') await mkdir(outputRoot, { recursive: true });
    await symlink(linkedTarget,
      mode === 'linked-output-parent' ? outputRoot : join(outputRoot, 'signing-temp'), 'junction');
  }
  return { root, prompts, credentials, linkedTarget, run: () => spawnSync(pwsh, ['-NoProfile', '-File', wrapper], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true
  }) };
}
