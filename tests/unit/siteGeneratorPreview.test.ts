import { describe, it, expect } from 'vitest';
import { renderPreviewHtml } from '../../src/services/siteGenerator';
import type { ContentMap } from '../../src/types/project';

describe('renderPreviewHtml', () => {
  const content: ContentMap = {
    'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
    'hero.image': { shared: '/assets/shared/hero.jpg' },
  };

  it('substitutes content but keeps data-edit/data-edit-img attributes for the injected editor script', () => {
    const html = `<html><body><h1 data-edit="hero.title">x</h1><img data-edit-img="hero.image" src="old.jpg"></body></html>`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('data-edit="hero.title"');
    expect(result).toContain('data-edit-img="hero.image"');
    expect(result).toContain('Bienvenue');
  });

  it('falls back to the default language when the active language is missing', () => {
    const html = `<h1 data-edit="hero.title">x</h1>`;
    const result = renderPreviewHtml(html, content, 'km', 'fr', '/api/edit/le-basilic/preview/km');
    expect(result).toContain('Bienvenue');
  });

  it('rewrites root-relative link/script/img/a references to resolve through the preview base path', () => {
    const html = `<html><head><link rel="stylesheet" href="/css/style.css"><script src="/js/app.js"></script></head><body><img src="/img/logo.png"><a href="/about.html">About</a></body></html>`;
    const result = renderPreviewHtml(html, {}, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('href="/api/edit/le-basilic/preview/fr/css/style.css"');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/js/app.js"');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/img/logo.png"');
    expect(result).toContain('href="/api/edit/le-basilic/preview/fr/about.html"');
  });

  it('leaves relative, protocol-relative, and absolute-http references untouched', () => {
    const html = `<link href="css/style.css"><img src="//cdn.example.com/x.png"><a href="https://example.com">External</a>`;
    const result = renderPreviewHtml(html, {}, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('href="css/style.css"');
    expect(result).toContain('src="//cdn.example.com/x.png"');
    expect(result).toContain('href="https://example.com"');
  });

  it('rewrites the computed data-edit-img src through the preview base path', () => {
    const html = `<img data-edit-img="hero.image" src="placeholder.jpg">`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('src="/api/edit/le-basilic/preview/fr/assets/shared/hero.jpg"');
  });

  it('rewrites a background-image style on a non-img data-edit-img element', () => {
    const html = `<div data-edit-img="hero.image" style="background-image: url(old.jpg);"></div>`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('/api/edit/le-basilic/preview/fr/assets/shared/hero.jpg');
  });

  it('leaves an entirely unknown data-edit-img key untouched rather than blanking it', () => {
    const html = `<img data-edit-img="unknown.key" src="placeholder.jpg">`;
    const result = renderPreviewHtml(html, content, 'fr', 'fr', '/api/edit/le-basilic/preview/fr');
    expect(result).toContain('src="placeholder.jpg"');
  });
});

describe('renderPreviewHtml: state-bound text', () => {
  const stateBoundHtml = `<html><body>
    <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
  renderVals() {
    return { shareLabel: this.state.shareLabel };
  }
}
    </script>
  </body></html>`;

  it('patches the script default but keeps data-edit and strips data-edit-state', () => {
    const stateContent = { 'dynamic.share-label': { fr: 'Partager cette carte' } };
    const result = renderPreviewHtml(stateBoundHtml, stateContent, 'fr', 'fr', '/api/edit/x/preview/fr');

    expect(result).toContain("shareLabel: 'Partager cette carte'");
    expect(result).toContain('data-edit="dynamic.share-label"');
    expect(result).not.toContain('data-edit-state');
  });
});
