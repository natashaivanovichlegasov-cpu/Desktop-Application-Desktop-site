// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeDocHtml } from '../../src/lib/docsCodec';

describe('docsCodec — sanitizeDocHtml (proteção XSS)', () => {
  it('remove scripts, iframes, svgs, eventos inline e URLs javascript:', () => {
    const dirty = `
      <div>
        <script>alert('xss')</script>
        <iframe src="https://evil.example"></iframe>
        <svg onload="alert(1)"><circle /></svg>
        <p onclick="alert(1)" style="background:url(javascript:alert(1))">Texto seguro</p>
        <a href="javascript:alert(2)" target="_blank">Link malicioso</a>
        <img src="x" onerror="alert(3)" />
        <img src="javascript:alert(4)" />
        <a href="https://example.com" target="_blank">Link válido</a>
      </div>`;

    const clean = sanitizeDocHtml(dirty);
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).not.toMatch(/onclick=/i);
    expect(clean).not.toMatch(/onerror=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).toContain('Texto seguro');
    expect(clean).toContain('rel="noopener noreferrer"');
  });

  it('preserva formatação segura e imagens data:image/png;base64', () => {
    const safe =
      '<p><strong>Negrito</strong> e <img src="data:image/png;base64,iVBORw0KGgo=" alt="ok"></p>';
    const clean = sanitizeDocHtml(safe);
    expect(clean).toContain('<strong>Negrito</strong>');
    expect(clean).toContain('data:image/png;base64,iVBORw0KGgo=');
  });
});
