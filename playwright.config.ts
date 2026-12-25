import { defineConfig } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const testExe = process.env.MUXU_TEST_EXE === '1'
const baseURL = 'http://127.0.0.1:4319'
const executablePath =
  process.env.CHROME_PATH ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find((p) => existsSync(p))
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 60000,
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: testExe
      ? `release\\MuxuStudio-${version}-win-x64.exe --no-open`
      : process.env.MUXU_TEST_SOURCE === '1'
        ? 'node server/index.ts --dev'
        : 'node server/index.ts',
    env: { PORT: '4319', MUXU_AUTOMATION_DIR: process.cwd() + '/.local/automation-playwright' },
    url: baseURL,
    reuseExistingServer: false,
  },
})
