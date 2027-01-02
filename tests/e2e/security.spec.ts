import { expect, test } from '@playwright/test';

test.describe('Segurança HTTP, headers Helmet e rotas protegidas', () => {
  test('aplica headers de segurança e oculta X-Powered-By em /api/health', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.ok()).toBeTruthy();

    const headers = res.headers();
    expect(headers['x-powered-by']).toBeUndefined();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(headers['permissions-policy']).toContain('geolocation=()');
    expect(headers['x-frame-options']).toBeUndefined();
  });

  test('serve HTML principal com favicon e metadados esperados', async ({ request }) => {
    const res = await request.get('/');
    expect(res.ok()).toBeTruthy();
    const html = await res.text();
    expect(html).toContain('<title>Wazzima Desktop</title>');
    expect(html).toContain('/assets/aistudio/image_e9672e74.png');
    expect(html).toContain('lang="pt-BR"');

    const favRes = await request.get('/assets/aistudio/image_e9672e74.png');
    expect(favRes.ok()).toBeTruthy();
    expect(favRes.headers()['content-type']).toContain('image/png');
  });

  test('bloqueia path traversal, dotfiles e arquivos não-mp3 em /music', async ({ request }) => {
    const attacks = [
      '/music/..%2f..%2fpackage.json',
      '/music/%2e%2e/%2e%2e/server.ts',
      '/music/.env',
      '/music/test.js',
    ];
    for (const url of attacks) {
      const res = await request.get(url);
      expect([403, 404]).toContain(res.status());
      const body = await res.text();
      expect(body).not.toContain('"dependencies"');
      expect(body).not.toContain('createHelmetMiddleware');
    }
  });

  test('valida entrada inválida em /api/dictionary e retorna 404 em rotas inexistentes', async ({
    request,
  }) => {
    const badDict = await request.get('/api/dictionary?word=12345!!!');
    expect(badDict.status()).toBe(400);

    const missing = await request.get('/api/does-not-exist');
    expect(missing.status()).toBe(404);
  });

  test('retorna metadados de IP com Cache-Control no-store em /api/client-ip', async ({ request }) => {
    const res = await request.get('/api/client-ip');
    expect(res.ok()).toBeTruthy();
    expect(res.headers()['cache-control']).toContain('no-store');

    const body = (await res.json()) as {
      ip: string;
      ipPrefix: string;
      ipHash: string;
      serverTime: string;
    };
    expect(typeof body.ip).toBe('string');
    expect(body.ip.length).toBeGreaterThan(0);
    expect(typeof body.ipPrefix).toBe('string');
    expect(body.ipHash).toMatch(/^[0-9a-f]{32}$/);
    expect(Number.isNaN(Date.parse(body.serverTime))).toBe(false);
  });
});

test.describe('Interface inicial (AuthGateScreen)', () => {
  test.skip(
    process.env.PLAYWRIGHT_SKIP_BROWSER === '1',
    'Execução sem binário de navegador neste ambiente.'
  );

  test('exibe tela de login Google sem erros de console', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByText('Wazzima Desktop')).toBeVisible();
    await expect(page.getByRole('button', { name: /Entrar com Google/i })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
