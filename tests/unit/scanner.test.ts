import { describe, it, expect } from 'vitest';
import { scanHtml } from '../../src/services/scanner';

describe('scanHtml', () => {
  it('extracts data-edit text keys with current text as the default-language value', () => {
    const html = `<html><body><h1 data-edit="hero.title">Bienvenue</h1></body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.textKeys).toEqual(['hero.title']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
  });

  it('extracts data-edit-img keys as shared image entries', () => {
    const html = `<html><body><img data-edit-img="hero.image" src="hero.jpg" /></body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.imageKeys).toEqual(['hero.image']);
    expect(result.content['hero.image']).toEqual({ shared: 'hero.jpg' });
  });

  it('extracts an existing background-image url from a non-img data-edit-img element', () => {
    const html = `<html><body><div data-edit-img="hero.bg" style="background-image: url(hero.jpg); height: 200px;"></div></body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.imageKeys).toEqual(['hero.bg']);
    expect(result.content['hero.bg']).toEqual({ shared: 'hero.jpg' });
  });

  it('handles multiple keys and trims whitespace from text', () => {
    const html = `
      <html><body>
        <h1 data-edit="hero.title">  Bienvenue  </h1>
        <p data-edit="hero.subtitle">Cuisine</p>
        <img data-edit-img="about.image" src="about.jpg" />
      </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.textKeys).toEqual(['hero.title', 'hero.subtitle']);
    expect(result.content['hero.title']).toEqual({ fr: 'Bienvenue' });
    expect(result.content['about.image']).toEqual({ shared: 'about.jpg' });
  });

  it('seeds a data-edit-state field from the linked script literal, not the {{ }} placeholder text', () => {
    const html = `<html><body>
      <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
      <script type="text/x-dc">
class Component extends DCLogic {
  state = { shareLabel: 'Share this card' };
}
      </script>
    </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.content['dynamic.share-label']).toEqual({ fr: 'Share this card' });
  });

  it('seeds an empty string when the linked script literal cannot be found', () => {
    const html = `<html><body>
      <button data-edit="dynamic.share-label" data-edit-state="shareLabel">{{ shareLabel }}</button>
    </body></html>`;
    const result = scanHtml(html, 'fr');
    expect(result.content['dynamic.share-label']).toEqual({ fr: '' });
  });
});
