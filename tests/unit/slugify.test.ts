import { describe, it, expect } from 'vitest';
import { slugify } from '../../src/utils/slugify';

describe('slugify', () => {
  it('lowercases and hyphenates spaces', () => {
    expect(slugify('Restaurant Le Basilic')).toBe('restaurant-le-basilic');
  });

  it('strips accents', () => {
    expect(slugify('Café Été')).toBe('cafe-ete');
  });

  it('collapses non-alphanumeric runs into a single hyphen and trims edges', () => {
    expect(slugify('  Hello, World!! ')).toBe('hello-world');
  });
});
