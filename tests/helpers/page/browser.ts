import { expect, type Page } from '@playwright/test';

export async function runInBrowser<T>(page: Page, script: string): Promise<T> {
  const resultId = `browser-test-result-${crypto.randomUUID()}`;
  await page.addScriptTag({
    type: 'module',
    content: `
      const output = document.createElement('pre');
      output.id = ${JSON.stringify(resultId)};
      output.hidden = true;
      document.body.appendChild(output);
      try {
        const result = await Promise.resolve(${script});
        output.textContent = JSON.stringify(result);
        output.dataset.status = 'success';
      } catch (error) {
        output.textContent = error instanceof Error ? error.stack ?? error.message : String(error);
        output.dataset.status = 'error';
      }
    `,
  });
  const output = page.locator(`#${resultId}`);
  await output.waitFor({ state: 'attached' });
  await expect(output).toHaveAttribute('data-status', /success|error/);
  const status = await output.getAttribute('data-status');
  const text = (await output.textContent()) ?? '';

  if (status !== 'success') throw new Error(text);

  return JSON.parse(text) as T;
}
