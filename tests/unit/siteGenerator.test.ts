import { describe, it, expect } from 'vitest';
import { renderHtmlForLanguage } from '../../src/services/siteGenerator';

describe('renderHtmlForLanguage', () => {
  const content = {
    'hero.title': { fr: 'Bienvenue', en: 'Welcome' },
    'hero.subtitle': { fr: 'Cuisine méditerranéenne', en: '' },
    'hero.image': { shared: 'assets/hero.jpg' },
  };

  it('injects the text value for the requested language', () => {
    const html = `<h1 data-edit="hero.title">placeholder</h1>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Welcome');
    expect(result).not.toContain('data-edit');
  });

  it('falls back to the default language when the translation is missing or empty', () => {
    const html = `<p data-edit="hero.subtitle">placeholder</p>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('Cuisine méditerranéenne');
  });

  it('sets the img src from a shared image entry', () => {
    const html = `<img data-edit-img="hero.image" src="old.jpg" />`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('src="assets/hero.jpg"');
    expect(result).not.toContain('data-edit-img');
  });

  it('sets background-image on non-img elements', () => {
    const html = `<div data-edit-img="hero.image" style="height:200px;"></div>`;
    const result = renderHtmlForLanguage(html, content, 'en', 'fr');
    expect(result).toContain('background-image: url(assets/hero.jpg)');
  });
});
