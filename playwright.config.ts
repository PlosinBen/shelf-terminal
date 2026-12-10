import { defineConfig } from '@playwright/test';

export default defineConfig({
  timeout: 30_000,
  retries: 0,
  workers: 1,
  use: {
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'remote-preview',
      testDir: './e2e/connector',
      testMatch: 'remote-preview.spec.ts',
    },
    {
      name: 'e2e',
      testDir: './e2e',
      testMatch: '**/*.spec.ts',
      testIgnore: '**/connector/**',
      use: { screenshot: 'off' }, // The shelfApp fixture captures Electron windows before closing them.
    },
    {
      name: 'docker',
      testDir: './e2e/connector',
      testMatch: 'docker.spec.ts',
    },
    {
      // Windows-host-only: connector uploads against a real WSL distro via
      // wsl.exe (no container to start). Run standalone: npm run test:wsl
      name: 'wsl',
      testDir: './e2e/connector',
      testMatch: 'wsl.spec.ts',
    },
    {
      name: 'ssh',
      testDir: './e2e/connector',
      testMatch: ['ssh.spec.ts', 'folder-picker-ssh.spec.ts', 'existing-project-ssh.spec.ts'],
    },
    {
      name: 'agent-deploy',
      testDir: './e2e/connector',
      testMatch: 'agent-deploy*.spec.ts',
      // WSL has its own project (Windows-host-only); keep it out of the
      // docker-backed agent-deploy run so non-Windows CI stays green.
      testIgnore: ['agent-deploy-wsl.spec.ts', 'agent-deploy-ssh.spec.ts'],
    },
    {
      name: 'agent-deploy-ssh',
      testDir: './e2e/connector',
      testMatch: 'agent-deploy-ssh.spec.ts',
    },
    {
      // Windows-host-only: targets a pre-installed WSL distro via wsl.exe (no
      // container to start). Run standalone: npm run test:agent-deploy-wsl
      name: 'agent-deploy-wsl',
      testDir: './e2e/connector',
      testMatch: 'agent-deploy-wsl.spec.ts',
    },
  ],
});
