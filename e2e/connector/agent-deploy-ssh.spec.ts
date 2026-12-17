import { test, expect } from '@playwright/test';
import { launchElectron } from '../launch-electron';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { connectToProject, sendAgentPrompt } from '../helpers';
import { PROJECT_MUTATION } from '../../src/shared/project-mutations';
import { expectWorkerReplyImage, replyImagePng } from '../fixtures/reply-image';

const run = promisify(execFile);
const IMAGE = 'shelf-ssh-agent-deploy-test';
const USER = 'testuser';
const PASSWORD = 'testpass';
let container: string;

test.skip(process.platform === 'win32', 'Password-only reuse requires Unix ControlMaster');
test.setTimeout(180_000);
test.beforeAll(async () => {
  await run('docker', ['build', '-t', IMAGE, path.join(__dirname, 'ssh-deploy')], { timeout: 240_000 });
});

for (const mode of ['dispatcher', 'direct'] as const) {
  test(`${mode}: password-only project connects and deploys an agent without a terminal`, async ({}, testInfo) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-sshdeploy-'));
    container = `shelf-sshdeploy-${crypto.randomUUID()}`;
    let app: Awaited<ReturnType<typeof launchElectron>> | undefined;
    try {
      await run('docker', ['run', '-d', '--name', container, '-p', '127.0.0.1::22', IMAGE]);
      const { stdout } = await run('docker', ['port', container, '22/tcp']);
      const port = Number(stdout.trim().split(':').pop());
      await expect.poll(async () => {
        const result = await run('docker', ['logs', container]);
        return result.stderr;
      }, { timeout: 20_000 }).toContain('Server listening');
      const cwd = '/tmp/agent workspace';
      await run('docker', ['exec', '--user', USER, container, 'mkdir', cwd]);
      await run('docker', ['exec', '--user', USER, container, 'sh', '-c',
        'printf %s "$2" | base64 -d > "$1/reply-image.png" && ln -s reply-image.png "$1/reply-alias.png"',
        'fixture', cwd, replyImagePng.toString('base64')]);

      // Promise: this regression proves password-only auth through project connect,
      // not accidental use of the runner's keys, ssh config, or an existing master.
      // Review connector auth policy and both agent startup paths before weakening it.
      const bin = path.join(dir, 'bin');
      fs.mkdirSync(bin);
      // Shell-env priming must preserve the isolated PATH instead of loading
      // the runner's login profile and putting its SSH client ahead of ours.
      const shell = path.join(bin, 'test-shell');
      fs.writeFileSync(shell, '#!/bin/sh\nif [ "$1" = "-ilc" ] && [ "$2" = "env" ]; then exec /usr/bin/env; fi\nexec /bin/sh "$@"\n', { mode: 0o755 });
      const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
      const trace = path.join(dir, 'ssh-argv.log');
      const sshConfig = path.join(dir, 'ssh_config');
      fs.writeFileSync(sshConfig, `Host shelf-fixture-alias
  HostName 127.0.0.1
  User ${USER}
  Port ${port}
`);
      for (const command of ['ssh', 'scp']) {
        fs.writeFileSync(path.join(bin, command),
          `#!/bin/sh\nprintf '%s\\n' "$@" >> ${quote(trace)}\nexec /usr/bin/${command} -F ${quote(sshConfig)} -o IdentityAgent=none -o PubkeyAuthentication=no -o GlobalKnownHostsFile=/dev/null "$@"\n`,
          { mode: 0o755 });
      }
      fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify([{
        id: 'ssh-agent-deploy', name: 'SSH Agent Deploy', cwd, maxTabs: 4,
        connection: { type: 'ssh', host: 'shelf-fixture-alias' },
      }]));
      const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', SHELF_TEST_MODE: '1', SHELL: shell,
        SHELF_USE_DISPATCHER: mode === 'direct' ? '0' : '1',
        SHELF_RUNTIME_CACHE_DIR: path.join(os.tmpdir(), 'shelf-rt-cache-e2e'),
        PATH: `${bin}${path.delimiter}${process.env.PATH}` };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.SSH_AUTH_SOCK;
      app = await launchElectron({ args: [path.join(__dirname, '../..'), `--user-data-dir=${dir}`], env, timeout: 20_000 });
      const page = await app.firstWindow();
      await page.waitForSelector('.app');
      await page.evaluate(async kind => {
        const project = (await window.shelfApi.project.getAll())[0];
        await window.shelfApi.project.update(project.id, { kind, edits: [{ field: 'defaultTabs', before: project.defaultTabs,
          value: [{ kind: 'agent', name: 'Agent', provider: 'claude' }] }] });
      }, PROJECT_MUTATION.EDIT);
      await page.reload();
      await page.waitForSelector('.app');
      const runtime = await connectToProject(page, async () => {
        await page.locator('.connect-prompt').click();
        await page.getByLabel('SSH password').fill(PASSWORD);
        await page.locator('.ssh-project-connect-error').getByRole('button', { name: 'Connect', exact: true }).click();
      });
      // A tab is created only after CONNECT_PROJECT's connector.connect resolves.
      await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 20_000 });
      await expect(runtime.locator('.agent-view')).toHaveCount(1);
      await expect(runtime.locator('.terminal-container')).toHaveCount(0);
      await expect(runtime.locator('.agent-empty, .agent-conn-reason')).toBeVisible({ timeout: 120_000 });
      await expect(runtime.locator('.agent-conn-reason')).toHaveCount(0);
      const cdp = await runtime.context().newCDPSession(runtime);
      await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
      await runtime.clock.setFixedTime(new Date('2099-12-31T15:00:00Z'));
      await sendAgentPrompt(runtime, 'usage|credit');
      const quotas = runtime.locator('.agent-status-bar:visible .agent-quota-seg');
      await expect(quotas.filter({ hasText: 'quota: 7%' }))
        .toHaveAccessibleDescription('Percent remaining · Resets 2100-01-01 00:05');
      await expect(quotas.filter({ hasText: 'premium: 3/10 (30%)' }))
        .toHaveAccessibleDescription('Used / limit (percent used) · Resets 12-31 23:30');
      await expectWorkerReplyImage(runtime, cwd);
      expect(fs.readFileSync(trace, 'utf8')).toContain('ProxyCommand=false');
      const remoteFilename = 'shelf-mention 遠端.txt';
      await run('docker', ['exec', '--user', USER, container, 'sh', '-c', 'printf "SSH mention contents" > "$1"', 'fixture', `${cwd}/${remoteFilename}`]);
      const composer = runtime.locator('.agent-textarea:visible');
      await composer.fill('read-mention @shelf-mention after');
      for (const _ of ' after') await runtime.keyboard.press('ArrowLeft');
      await expect(runtime.getByRole('option', { name: remoteFilename })).toBeVisible();
      await runtime.keyboard.press('Enter');
      await expect(composer).toHaveValue(`read-mention @"${remoteFilename}" after`);
      await runtime.keyboard.press('Enter');
      await expect(runtime.locator('.agent-messages:visible')).toContainText('SSH mention contents');
      const timeline = runtime.locator('.agent-messages:visible');
      const replies = timeline.locator('.agent-msg-reply');
      const replyCount = await replies.count();
      await sendAgentPrompt(runtime, `!pwd; cat "${remoteFilename}"; exit 9`);
      await expect(timeline.getByText('Exited with code 9')).toBeVisible();
      await expect(replies).toHaveCount(replyCount);
      await sendAgentPrompt(runtime, 'inspect shell context');
      await expect(replies.last()).toContainText('Provider prompt: inspect shell context');
      await expect(replies.last()).toContainText(cwd);
      await expect(replies.last()).toContainText('SSH mention contents');
      await expect(replies.last()).toContainText('"exitCode":9');
      // Exercise automatic skill commands, projection and out-of-band validation across
      // both remote process routes. The provider remains fake; this does not
      // claim native SDK dispatch on Linux.
      await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
      await page.locator('.skills-view .notes-new-btn').click();
      const instructions = '---\nname: remote-flow\ndescription: Remote command fixture\n---\nRemote fixture body';
      await page.locator('.skills-view .notes-textarea').fill(instructions);
      await page.locator('.skills-view .notes-back').click();
      await page.locator('.skills-view .notes-close').click();
      await sendAgentPrompt(runtime, '/remote-flow task');
      await expect(runtime.locator('.agent-messages:visible')).toContainText('App skill remote-flow: task', { timeout: 20000 });
      const appId = fs.readFileSync(path.join(dir, 'app-instance-id'), 'utf8').trim();
      const remoteSkill = `/home/${USER}/.shelf/apps/${appId}/skills/skills/remote-flow`;
      const asAgent = (...args: string[]) => run('docker', ['exec', '--user', USER, container, ...args]);
      // The fake command reply can precede the asynchronous remote publication.
      const projectionRoot = `/home/${USER}/.shelf/apps/${appId}/skills`;
      const readProjected = async (rel: string) =>
        (await asAgent('sh', '-c', 'test ! -w "$1" && cat "$2"', 'sh', projectionRoot, `${remoteSkill}/${rel}`)
          .catch(() => ({ stdout: '' }))).stdout;
      await expect.poll(() => readProjected('SKILL.md')).toBe(instructions);
      await asAgent('test', '!', '-e', `${remoteSkill}/.shelf-command.json`);
      const expectReadOnly = async (file: string) => {
        for (const operation of [
          'printf accidental > "$1"',
          'printf replacement > "$1.tmp" && mv "$1.tmp" "$1"',
          'printf replacement > /tmp/skill-replacement && mv /tmp/skill-replacement "$1"',
        ]) {
          await expect.soft(asAgent('sh', '-c', operation, 'sh', file)).rejects.toMatchObject({ stderr: expect.stringMatching(/Permission denied/i) });
        }
      };
      await expectReadOnly(`${remoteSkill}/SKILL.md`);
      expect((await asAgent('cat', `${remoteSkill}/SKILL.md`)).stdout).toBe(instructions);

      const rel = 'references/nested/guide.md';
      const sourceSkill = path.join(dir, 'skills', 'skills', 'remote-flow');
      fs.writeFileSync(path.join(sourceSkill, 'run.sh'), '#!/bin/sh\nprintf script-ok\n', { mode: 0o755 });
      await sendAgentPrompt(runtime, `apptool:app_skill.write_file:${JSON.stringify({ name: 'remote-flow', path: rel, content: 'remote guide' })}`);
      await expect(runtime.locator('.agent-messages:visible')).toContainText(/apptool app_skill\.write_file .*"ok":true/);
      await expect.poll(() => readProjected(rel)).toBe('remote guide');
      await expectReadOnly(`${remoteSkill}/${rel}`);
      expect((await asAgent('cat', `${remoteSkill}/${rel}`)).stdout).toBe('remote guide');
      expect((await asAgent(`${remoteSkill}/run.sh`)).stdout).toBe('script-ok');

      await sendAgentPrompt(runtime, 'delay:5000|text:remote-blocker');
      await expect(runtime.locator('.agent-loading')).toBeVisible();
      await sendAgentPrompt(runtime, '/remote-flow queued');
      await expect(runtime.locator('.agent-msg-queued')).toHaveCount(1);
      await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
      await page.locator('.skills-enable-toggle').click();
      await expect(page.locator('.skills-list-item.disabled')).toBeVisible();
      await page.locator('.skills-view .notes-close').click();
      await sendAgentPrompt(runtime, 'text:remote-after-rejection');
      await expect(runtime.locator('.agent-messages:visible')).toContainText('target_disabled', { timeout: 15000 });
      await expect(runtime.locator('.agent-messages:visible')).toContainText('remote-after-rejection');
      await expect(runtime.locator('.agent-messages:visible')).not.toContainText('App skill remote-flow: queued');
      await expect(runtime.locator('.agent-msg-queued')).toHaveCount(0);
      await expect.poll(async () => {
        try {
          await asAgent('test', '!', '-e', remoteSkill);
          return true;
        } catch {
          return false;
        }
      }).toBe(true);
      await sendAgentPrompt(runtime, 'picker_single');
      await expect(runtime.locator('.picker-panel:visible')).toBeVisible({ timeout: 120_000 });
      await expect(runtime.locator('.picker-option')).toHaveCount(3);
      await expect(runtime.locator('.terminal-container')).toHaveCount(0);
    } finally {
      if (app) await app.close();
      const trace = path.join(dir, 'ssh-argv.log');
      if (fs.existsSync(trace)) await testInfo.attach('ssh-argv', { path: trace, contentType: 'text/plain' });
      const logs = path.join(dir, 'logs');
      if (fs.existsSync(logs)) for (const file of fs.readdirSync(logs, { recursive: true })) {
        const logPath = path.join(logs, String(file));
        if (fs.statSync(logPath).isFile()) await testInfo.attach(`main-${file}`, { path: logPath, contentType: 'text/plain' });
      }
      await run('docker', ['rm', '-f', container]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
